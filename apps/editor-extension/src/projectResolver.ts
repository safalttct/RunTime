import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProjectAliasRow, ProjectRow } from './api';

export interface ResolvedProject {
  projectId: string | undefined;
  label: string;
  gitRoot: string | undefined;
  workspaceFolder: string | undefined;
  /** Git remote / folder basename used for auto project matching. */
  repoName: string | undefined;
}

type GitRemote = { name: string; fetchUrl?: string; pushUrl?: string };
type GitRepository = {
  rootUri: { fsPath: string };
  state?: { remotes?: GitRemote[] };
};

function normalizeKey(value: string): string {
  return value.replace(/\\/g, '/').toLowerCase();
}

function findGitRootSync(folderPath: string): string | undefined {
  let dir = folderPath;
  for (let i = 0; i < 40; i += 1) {
    const gitPath = path.join(dir, '.git');
    if (fs.existsSync(gitPath)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return undefined;
}

function tryGitExtensionRepo(folderPath: string): GitRepository | undefined {
  const gitExt = vscode.extensions.getExtension('vscode.git')?.exports as
    | { getAPI: (version: 1) => { repositories: GitRepository[] } }
    | undefined;
  if (!gitExt) {
    return undefined;
  }
  try {
    const api = gitExt.getAPI(1);
    return api.repositories.find(
      (r) =>
        folderPath === r.rootUri.fsPath ||
        folderPath.startsWith(`${r.rootUri.fsPath}${path.sep}`),
    );
  } catch {
    return undefined;
  }
}

/** Extract repository name from a git remote URL (HTTPS or SSH). */
export function repoNameFromRemoteUrl(url: string): string | undefined {
  const cleaned = url.trim().replace(/\.git$/i, '');
  if (!cleaned) {
    return undefined;
  }
  const withoutQuery = cleaned.split('?')[0]?.split('#')[0] ?? cleaned;
  const parts = withoutQuery.split(/[/:]/).filter(Boolean);
  const name = parts[parts.length - 1];
  return name || undefined;
}

function readOriginUrlFromGitConfig(gitRoot: string): string | undefined {
  try {
    const gitPath = path.join(gitRoot, '.git');
    let configPath = path.join(gitRoot, '.git', 'config');
    if (fs.existsSync(gitPath) && fs.statSync(gitPath).isFile()) {
      const contents = fs.readFileSync(gitPath, 'utf8');
      const match = contents.match(/gitdir:\s*(.+)/i);
      if (match?.[1]) {
        const gitDir = path.resolve(gitRoot, match[1].trim());
        configPath = path.join(gitDir, 'config');
      }
    }
    if (!fs.existsSync(configPath)) {
      return undefined;
    }
    const config = fs.readFileSync(configPath, 'utf8');
    const remoteBlock = config.match(/\[remote\s+"origin"\]([\s\S]*?)(?=\n\[|$)/i);
    if (!remoteBlock?.[1]) {
      return undefined;
    }
    const urlMatch = remoteBlock[1].match(/^\s*url\s*=\s*(.+)$/im);
    return urlMatch?.[1]?.trim();
  } catch {
    return undefined;
  }
}

function resolveRepoName(gitRoot: string | undefined, gitRepo: GitRepository | undefined): string | undefined {
  if (gitRepo?.state?.remotes?.length) {
    const origin =
      gitRepo.state.remotes.find((r) => r.name === 'origin') ?? gitRepo.state.remotes[0];
    const url = origin?.fetchUrl ?? origin?.pushUrl;
    if (url) {
      const fromRemote = repoNameFromRemoteUrl(url);
      if (fromRemote) {
        return fromRemote;
      }
    }
  }

  if (gitRoot) {
    const configUrl = readOriginUrlFromGitConfig(gitRoot);
    if (configUrl) {
      const fromConfig = repoNameFromRemoteUrl(configUrl);
      if (fromConfig) {
        return fromConfig;
      }
    }
    const base = path.basename(gitRoot);
    return base || undefined;
  }

  return undefined;
}

const UNASSIGNED: ResolvedProject = {
  projectId: undefined,
  label: 'Unassigned',
  gitRoot: undefined,
  workspaceFolder: undefined,
  repoName: undefined,
};

/**
 * Matches standalone document basenames (e.g. `foo.plan.md`, `notes.md`, `draft.txt`)
 * so an external document can never auto-create a team project.
 * Legitimate repo/project names containing dots (e.g. `RunTime.Web`, `Next.js`, `api.v2`)
 * and explicit user aliases are NOT matched here.
 */
export function isStandaloneDocumentBasename(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return /\.(plan\.md|md|markdown|txt|rst|adoc|pdf|log)$/i.test(lower);
}

export class ProjectResolver {
  private aliases: ProjectAliasRow[] = [];
  private projects: ProjectRow[] = [];
  private catalogFetchedAt = 0;
  private ensureInFlight = new Map<string, Promise<ProjectRow | undefined>>();
  /** Most recently resolved in-workspace project in this IDE window (used for multi-root plan attribution). */
  private lastWorkspaceContext: ResolvedProject | undefined;

  constructor(
    private readonly catalogTtlMs = 15 * 60_000,
    private readonly ensureProject?: (name: string) => Promise<ProjectRow | undefined>,
  ) {}

  setAliases(rows: ProjectAliasRow[]): void {
    this.aliases = rows;
    this.catalogFetchedAt = Date.now();
  }

  setProjects(rows: ProjectRow[]): void {
    this.projects = rows;
    this.catalogFetchedAt = Date.now();
  }

  needsCatalogRefresh(): boolean {
    return this.catalogFetchedAt === 0 || Date.now() - this.catalogFetchedAt > this.catalogTtlMs;
  }

  /** @deprecated use needsCatalogRefresh */
  needsAliasRefresh(): boolean {
    return this.needsCatalogRefresh();
  }

  findProjectByName(name: string): ProjectRow | undefined {
    const key = normalizeKey(name);
    return this.projects.find((p) => normalizeKey(p.name) === key);
  }

  async ensureNamedProject(name: string): Promise<ProjectRow | undefined> {
    const existing = this.findProjectByName(name);
    if (existing) {
      return existing;
    }
    if (!this.ensureProject) {
      return undefined;
    }
    const key = normalizeKey(name);
    const pending = this.ensureInFlight.get(key);
    if (pending) {
      return pending;
    }
    const task = this.ensureProject(name)
      .then((row) => {
        if (row) {
          const without = this.projects.filter((p) => normalizeKey(p.name) !== normalizeKey(row.name));
          this.projects = [...without, row];
        }
        return row;
      })
      .finally(() => {
        this.ensureInFlight.delete(key);
      });
    this.ensureInFlight.set(key, task);
    return task;
  }

  /**
   * Resolve from an open document, or fall back to an unambiguous workspace folder.
   * - Single-root window: out-of-workspace plans/docs (e.g. `~/.cursor/plans/*.plan.md`)
   *   attribute to that window's workspace project.
   * - Multi-root window: requires evidence of the originating workspace (the last active
   *   in-workspace project in this window, or a unique workspace reference in the document).
   *   If ambiguous, returns Unassigned so it flows through the existing review inbox.
   * - No workspace: returns Unassigned and never auto-creates a project from a filename.
   */
  resolveBest(doc?: vscode.TextDocument): ResolvedProject {
    const folders = vscode.workspace.workspaceFolders ?? [];

    if (doc && doc.uri.scheme === 'file') {
      const fromDoc = this.resolveForPath(doc.uri.fsPath, { assumeFile: true });
      if (fromDoc.repoName || fromDoc.workspaceFolder || fromDoc.gitRoot) {
        this.lastWorkspaceContext = fromDoc;
        return fromDoc;
      }

      if (folders.length === 1) {
        return this.resolveForPath(folders[0].uri.fsPath, { assumeFile: false });
      }
      if (folders.length > 1) {
        const fromHistory = this.matchingLastWorkspaceContext(folders);
        if (fromHistory) {
          return fromHistory;
        }
        const fromEvidence = this.inferWorkspaceFromDocument(doc, folders);
        if (fromEvidence) {
          return fromEvidence;
        }
      }
      return { ...UNASSIGNED };
    }

    if (folders.length === 1) {
      return this.resolveForPath(folders[0].uri.fsPath, { assumeFile: false });
    }
    if (folders.length > 1) {
      const fromHistory = this.matchingLastWorkspaceContext(folders);
      if (fromHistory) {
        return fromHistory;
      }
    }

    return { ...UNASSIGNED };
  }

  private matchingLastWorkspaceContext(
    folders: readonly vscode.WorkspaceFolder[],
  ): ResolvedProject | undefined {
    const prev = this.lastWorkspaceContext;
    if (!prev?.workspaceFolder) {
      return undefined;
    }
    const prevNorm = normalizeKey(prev.workspaceFolder);
    const match = folders.find((f) => normalizeKey(f.uri.fsPath) === prevNorm);
    return match ? this.resolveForPath(match.uri.fsPath, { assumeFile: false }) : undefined;
  }

  private inferWorkspaceFromDocument(
    doc: vscode.TextDocument,
    folders: readonly vscode.WorkspaceFolder[],
  ): ResolvedProject | undefined {
    let text = '';
    try {
      text = typeof doc.getText === 'function' ? doc.getText().slice(0, 16_000) : '';
    } catch {
      return undefined;
    }
    if (!text) {
      return undefined;
    }
    const lowerText = text.replace(/\\/g, '/').toLowerCase();
    const hits: vscode.WorkspaceFolder[] = [];
    for (const folder of folders) {
      const normPath = normalizeKey(folder.uri.fsPath);
      const base = path.basename(folder.uri.fsPath).toLowerCase();
      if (
        (normPath && lowerText.includes(normPath)) ||
        (base.length >= 3 && new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text))
      ) {
        hits.push(folder);
      }
    }
    if (hits.length === 1) {
      return this.resolveForPath(hits[0].uri.fsPath, { assumeFile: false });
    }
    return undefined;
  }

  resolveForDocument(doc: vscode.TextDocument | undefined): ResolvedProject {
    return this.resolveBest(doc);
  }

  resolveForPath(folderOrFilePath: string, opts?: { assumeFile?: boolean }): ResolvedProject {
    const folder =
      vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folderOrFilePath)) ??
      vscode.workspace.workspaceFolders?.find(
        (f) =>
          folderOrFilePath === f.uri.fsPath ||
          folderOrFilePath.startsWith(`${f.uri.fsPath}${path.sep}`),
      );
    let statIsFile = false;
    try {
      statIsFile = fs.existsSync(folderOrFilePath) && fs.statSync(folderOrFilePath).isFile();
    } catch {
      statIsFile = false;
    }
    const isFile = opts?.assumeFile === true || statIsFile;
    const startPath = isFile ? path.dirname(folderOrFilePath) : folderOrFilePath;
    const workspacePath = folder?.uri.fsPath ?? (isFile ? undefined : folderOrFilePath);

    const gitRepo =
      tryGitExtensionRepo(startPath) ??
      (workspacePath ? tryGitExtensionRepo(workspacePath) : undefined);
    const gitRoot =
      gitRepo?.rootUri.fsPath ??
      findGitRootSync(startPath) ??
      (workspacePath ? findGitRootSync(workspacePath) : undefined);

    // Never turn an out-of-workspace file (such as ~/.cursor/plans/*.plan.md) into a project name.
    if (isFile && !folder && !gitRoot) {
      return { ...UNASSIGNED };
    }

    const repoName =
      resolveRepoName(gitRoot, gitRepo) ??
      (workspacePath ? path.basename(workspacePath) || undefined : undefined) ??
      (gitRoot ? path.basename(gitRoot) || undefined : undefined);

    const mappings = vscode.workspace.getConfiguration('runtime').get<Record<string, string>>(
      'projectMappings',
      {},
    );

    const candidates: string[] = [];
    if (repoName) {
      candidates.push(repoName);
    }
    if (gitRoot) {
      candidates.push(gitRoot, path.basename(gitRoot));
    }
    if (workspacePath) {
      candidates.push(workspacePath, path.basename(workspacePath));
    }

    const label = repoName || path.basename(gitRoot ?? workspacePath ?? 'Unassigned') || 'Unassigned';

    for (const candidate of candidates) {
      const direct = mappings[candidate] ?? mappings[candidate.replace(/\\/g, '/')];
      if (direct) {
        return {
          projectId: direct,
          label,
          gitRoot,
          workspaceFolder: workspacePath,
          repoName,
        };
      }
    }

    for (const candidate of candidates) {
      const key = normalizeKey(candidate);
      const alias = this.aliases.find((a) => normalizeKey(a.alias) === key);
      if (alias) {
        const named = this.projects.find((p) => p.id === alias.projectId);
        return {
          projectId: alias.projectId,
          label: named?.name ?? label,
          gitRoot,
          workspaceFolder: workspacePath,
          repoName,
        };
      }
    }

    if (repoName) {
      const byName = this.findProjectByName(repoName);
      if (byName) {
        return {
          projectId: byName.id,
          label: byName.name,
          gitRoot,
          workspaceFolder: workspacePath,
          repoName,
        };
      }
    }

    return {
      projectId: undefined,
      label,
      gitRoot,
      workspaceFolder: workspacePath,
      repoName,
    };
  }

  /** Match or auto-create team project for a resolved workspace/repo. */
  async assignProject(resolved: ResolvedProject): Promise<ResolvedProject> {
    if (resolved.projectId || !resolved.repoName) {
      return resolved;
    }
    // Never auto-create a project from a standalone document basename without a git/workspace root.
    if (!resolved.gitRoot && !resolved.workspaceFolder) {
      return resolved;
    }
    if (!resolved.gitRoot && isStandaloneDocumentBasename(resolved.repoName)) {
      return resolved;
    }
    const ensured = await this.ensureNamedProject(resolved.repoName);
    if (!ensured) {
      return resolved;
    }
    return {
      ...resolved,
      projectId: ensured.id,
      label: ensured.name,
    };
  }
}
