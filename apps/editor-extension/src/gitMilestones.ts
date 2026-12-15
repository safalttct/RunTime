import * as fs from 'node:fs';
import {
  gitMilestoneEventId,
  gitMilestoneEventType,
  gitMilestoneSessionId,
  type ActivityEvent,
  type GitMilestoneKind,
} from '@runtime/tracking-core';
import * as vscode from 'vscode';
import type { EventQueue } from './queue';
import type { ProjectResolver, ResolvedProject } from './projectResolver';
import { GitReflogScanner, resolveGitDirs } from './gitReflogScanner';

type GitAPI = {
  repositories: GitRepository[];
  onDidOpenRepository: vscode.Event<GitRepository>;
  onDidCloseRepository: vscode.Event<GitRepository>;
};

type GitRepository = {
  rootUri: { fsPath: string };
  state: {
    HEAD?: { commit?: string; name?: string } | null;
    onDidChange: vscode.Event<void>;
  };
  onDidCommit?: vscode.Event<void>;
};

type RepoWatch = {
  repoPath: string;
  scanner: GitReflogScanner | undefined;
  disposables: vscode.Disposable[];
  fsWatchers: fs.FSWatcher[];
  scanTimer: ReturnType<typeof setTimeout> | undefined;
};

const REFLOG_DEBOUNCE_MS = 120;
const MAX_EMITTED_CACHE = 500;

/**
 * Detects successful Git commits and advancing pushes for open repositories.
 *
 * Primary signal: Git's own reflogs (`.git/logs/HEAD` for `commit:` entries and
 * `.git/logs/refs/remotes/**` for `update by push` entries), initialized at watch-start
 * so historical activity is never backfilled. This captures Source Control UI
 * (Commit, Commit & Push, Push, Sync), integrated terminal, agent shells, and
 * external terminal operations uniformly, while ignoring checkout, pull, merge,
 * reset, rebase, fetch, and up-to-date or rejected pushes.
 *
 * Secondary commit signal: `vscode.git`'s `onDidCommit` event (for repos where
 * reflogs are disabled). Both paths share the same deterministic UUID so dual
 * signals dedupe locally and at ingest.
 */
export class GitMilestoneTracker {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly watches = new Map<string, RepoWatch>();
  private readonly emittedIds = new Set<string>();
  private api: GitAPI | undefined;

  constructor(
    private readonly queue: EventQueue,
    private readonly resolver: ProjectResolver,
  ) {}

  start(): void {
    const attachGitApi = () => {
      if (this.api) return;
      const ext = vscode.extensions.getExtension<{ getAPI: (v: number) => GitAPI }>('vscode.git');
      if (!ext) return;
      void ext.activate().then(() => {
        try {
          this.api = ext.exports.getAPI(1);
        } catch {
          return;
        }
        for (const repo of this.api.repositories) {
          this.watchRepo(repo.rootUri.fsPath, repo);
        }
        this.disposables.push(
          this.api.onDidOpenRepository((repo) => this.watchRepo(repo.rootUri.fsPath, repo)),
          this.api.onDidCloseRepository((repo) => this.unwatchRepo(repo.rootUri.fsPath)),
        );
      });
    };

    // Also watch workspace Git roots directly so detection works before or without vscode.git.
    const watchWorkspaceFolders = () => {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const resolved = this.resolver.resolveForPath(folder.uri.fsPath, { assumeFile: false });
        if (resolved.gitRoot) {
          this.watchRepo(resolved.gitRoot);
        }
      }
    };

    watchWorkspaceFolders();
    attachGitApi();
    this.disposables.push(
      vscode.extensions.onDidChange(() => attachGitApi()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => watchWorkspaceFolders()),
    );
  }

  dispose(): void {
    for (const watch of this.watches.values()) {
      disposeWatch(watch);
    }
    this.watches.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }

  private watchRepo(repoPath: string, gitRepo?: GitRepository): void {
    const key = normalizePath(repoPath);
    let watch = this.watches.get(key);

    if (!watch) {
      const dirs = resolveGitDirs(repoPath);
      const scanner = dirs ? new GitReflogScanner(dirs) : undefined;
      scanner?.init();

      watch = {
        repoPath,
        scanner,
        disposables: [],
        fsWatchers: [],
        scanTimer: undefined,
      };

      if (scanner) {
        const logDirs = new Set([scanner.headLogsDir, scanner.commonLogsDir]);
        for (const dir of logDirs) {
          this.attachFsWatcher(watch, dir);
        }
      }

      this.watches.set(key, watch);
    }

    if (gitRepo) {
      this.attachGitRepoEvents(watch, gitRepo);
    }
  }

  private attachFsWatcher(watch: RepoWatch, logsDir: string): void {
    if (!fs.existsSync(logsDir)) return;
    try {
      const watcher = fs.watch(logsDir, { recursive: true }, () => {
        this.scheduleScan(watch);
      });
      watcher.on('error', () => {
        // Ignore transient OS watcher errors; repo.state.onDidChange still triggers scans.
      });
      watch.fsWatchers.push(watcher);
    } catch {
      // Fallback to repo.state.onDidChange when recursive fs.watch is unavailable.
    }
  }

  private attachGitRepoEvents(watch: RepoWatch, repo: GitRepository): void {
    const marker = repo as GitRepository & { __runtimeGitWatched?: boolean };
    if (marker.__runtimeGitWatched) return;
    marker.__runtimeGitWatched = true;

    if (typeof repo.onDidCommit === 'function') {
      watch.disposables.push(
        repo.onDidCommit(() => {
          const commitId = repo.state.HEAD?.commit;
          if (commitId) {
            void this.emit('commit', watch.repoPath, commitId);
          }
          this.scheduleScan(watch);
        }),
      );
    }

    watch.disposables.push(
      repo.state.onDidChange(() => {
        this.scheduleScan(watch);
      }),
    );
  }

  private scheduleScan(watch: RepoWatch): void {
    if (!watch.scanner) return;
    if (watch.scanTimer) {
      clearTimeout(watch.scanTimer);
    }
    watch.scanTimer = setTimeout(() => {
      watch.scanTimer = undefined;
      void this.scanNow(watch);
    }, REFLOG_DEBOUNCE_MS);
  }

  private async scanNow(watch: RepoWatch): Promise<void> {
    if (!watch.scanner) return;
    const decisions = watch.scanner.scan();
    for (const decision of decisions) {
      await this.emit(decision.kind, watch.repoPath, decision.tipOrCommitId);
    }
  }

  private unwatchRepo(repoPath: string): void {
    const key = normalizePath(repoPath);
    const watch = this.watches.get(key);
    if (!watch) return;
    disposeWatch(watch);
    this.watches.delete(key);
  }

  private async emit(kind: GitMilestoneKind, repoPath: string, tipOrCommitId: string): Promise<void> {
    let resolved: ResolvedProject = this.resolver.resolveForPath(repoPath, { assumeFile: false });
    resolved = await this.resolver.assignProject(resolved);
    const repoKey = resolved.gitRoot || resolved.repoName || repoPath;
    const sessionId = gitMilestoneSessionId(kind, repoKey, tipOrCommitId);
    const id = gitMilestoneEventId(sessionId);
    if (!sessionId || !id) return;
    if (this.emittedIds.has(id)) return;
    this.emittedIds.add(id);
    if (this.emittedIds.size > MAX_EMITTED_CACHE) {
      const oldest = this.emittedIds.values().next().value;
      if (oldest) this.emittedIds.delete(oldest);
    }

    const event: ActivityEvent = {
      id,
      occurredAt: new Date().toISOString(),
      source: 'editor',
      type: gitMilestoneEventType(kind),
      sessionId,
    };
    if (resolved.projectId) {
      event.projectId = resolved.projectId;
    }
    await this.queue.enqueue(event);
  }
}

function disposeWatch(watch: RepoWatch): void {
  if (watch.scanTimer) {
    clearTimeout(watch.scanTimer);
    watch.scanTimer = undefined;
  }
  for (const w of watch.fsWatchers) {
    try {
      w.close();
    } catch {
      // ignore
    }
  }
  watch.fsWatchers.length = 0;
  for (const d of watch.disposables) d.dispose();
  watch.disposables.length = 0;
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
