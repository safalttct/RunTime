import * as fs from 'node:fs';
import * as path from 'node:path';
import { decideGitMilestones, type GitMilestoneDecision } from '@runtime/tracking-core';

const OID_RE = /^[0-9a-f]{40,64}$/i;
const ZERO_OID_RE = /^0+$/;
const COMMIT_MSG_RE = /^commit(?:\s+\([^)]+\))?:/;
const PUSH_MSG_RE = /^update by push\b/i;

export interface ParsedReflogLine {
  oldSha: string;
  newSha: string;
  message: string;
}

export interface GitDirs {
  /** Per-worktree .git directory (contains logs/HEAD). */
  gitDir: string;
  /** Shared .git directory (contains logs/refs/remotes). Equals gitDir for standard repos. */
  commonDir: string;
}

/** Resolve .git and commondir for standard repos, worktrees, and submodules. */
export function resolveGitDirs(repoRoot: string): GitDirs | undefined {
  try {
    const dotGit = path.join(repoRoot, '.git');
    if (!fs.existsSync(dotGit)) return undefined;
    const stat = fs.statSync(dotGit);
    let gitDir: string;
    if (stat.isDirectory()) {
      gitDir = dotGit;
    } else if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (!match?.[1]) return undefined;
      gitDir = path.resolve(repoRoot, match[1].trim());
    } else {
      return undefined;
    }

    let commonDir = gitDir;
    const commonDirFile = path.join(gitDir, 'commondir');
    if (fs.existsSync(commonDirFile) && fs.statSync(commonDirFile).isFile()) {
      const rel = fs.readFileSync(commonDirFile, 'utf8').trim();
      if (rel) {
        commonDir = path.resolve(gitDir, rel);
      }
    }
    return { gitDir, commonDir };
  } catch {
    return undefined;
  }
}

export function parseReflogLine(line: string): ParsedReflogLine | undefined {
  const tab = line.indexOf('\t');
  if (tab <= 0) return undefined;
  const header = line.slice(0, tab).trim();
  const message = line.slice(tab + 1).trim();
  const parts = header.split(/\s+/);
  if (parts.length < 2) return undefined;
  const oldSha = parts[0]!;
  const newSha = parts[1]!;
  if (!OID_RE.test(oldSha) || !OID_RE.test(newSha)) return undefined;
  return { oldSha: oldSha.toLowerCase(), newSha: newSha.toLowerCase(), message };
}

export function isCommitReflogMessage(message: string): boolean {
  return COMMIT_MSG_RE.test(message);
}

export function isPushReflogMessage(message: string): boolean {
  return PUSH_MSG_RE.test(message);
}

/**
 * Watches Git's own reflogs (logs/HEAD and logs/refs/remotes/**) starting from
 * the byte offsets present at initialization.
 *
 * - Never backfills historical commits or pushes from before init().
 * - Works identically for IDE Source Control UI, Commit & Push, Sync,
 *   integrated terminal, agent shells, and external terminals.
 * - Ignores checkout, pull, merge, reset, rebase, fetch, and up-to-date/rejected pushes.
 * - Requires zero Git hooks and zero repo config changes.
 */
export class GitReflogScanner {
  private readonly headLogPath: string;
  private readonly remotesLogsDir: string;
  private readonly offsets = new Map<string, number>();
  private initialized = false;

  constructor(private readonly dirs: GitDirs) {
    this.headLogPath = path.join(dirs.gitDir, 'logs', 'HEAD');
    this.remotesLogsDir = path.join(dirs.commonDir, 'logs', 'refs', 'remotes');
  }

  get headLogsDir(): string {
    return path.join(this.dirs.gitDir, 'logs');
  }

  get commonLogsDir(): string {
    return path.join(this.dirs.commonDir, 'logs');
  }

  init(): void {
    this.offsets.clear();
    if (fs.existsSync(this.headLogPath)) {
      this.offsets.set(this.headLogPath, fileSizeSafe(this.headLogPath));
    }
    for (const file of listFilesRecursive(this.remotesLogsDir)) {
      this.offsets.set(file, fileSizeSafe(file));
    }
    this.initialized = true;
  }

  scan(): GitMilestoneDecision[] {
    if (!this.initialized) {
      this.init();
      return [];
    }

    const out: GitMilestoneDecision[] = [];

    // 1. Local commits from logs/HEAD
    if (fs.existsSync(this.headLogPath)) {
      const lines = this.readAppendedLines(this.headLogPath);
      for (const line of lines) {
        const parsed = parseReflogLine(line);
        if (!parsed) continue;
        if (ZERO_OID_RE.test(parsed.newSha) || parsed.newSha === parsed.oldSha) continue;
        if (!isCommitReflogMessage(parsed.message)) continue;
        out.push(
          ...decideGitMilestones({
            commitSucceeded: true,
            commitId: parsed.newSha,
            pushSucceeded: false,
            remoteAdvanced: false,
          }),
        );
      }
    }

    // 2. Advancing pushes from logs/refs/remotes/**
    for (const file of listFilesRecursive(this.remotesLogsDir)) {
      const lines = this.readAppendedLines(file);
      for (const line of lines) {
        const parsed = parseReflogLine(line);
        if (!parsed) continue;
        if (ZERO_OID_RE.test(parsed.newSha) || parsed.newSha === parsed.oldSha) continue;
        if (!isPushReflogMessage(parsed.message)) continue;
        out.push(
          ...decideGitMilestones({
            commitSucceeded: false,
            pushSucceeded: true,
            remoteAdvanced: true,
            remoteTip: parsed.newSha,
          }),
        );
      }
    }

    return out;
  }

  private readAppendedLines(filePath: string): string[] {
    const size = fileSizeSafe(filePath);
    const prev = this.offsets.get(filePath) ?? 0;
    const start = size < prev ? 0 : prev;
    if (size <= start) {
      this.offsets.set(filePath, size);
      return [];
    }
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const length = size - start;
        const buf = Buffer.alloc(length);
        const bytesRead = fs.readSync(fd, buf, 0, length, start);
        this.offsets.set(filePath, start + bytesRead);
        return buf
          .toString('utf8', 0, bytesRead)
          .split(/\r?\n/)
          .filter((l) => l.length > 0);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return [];
    }
  }
}

function fileSizeSafe(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function listFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...listFilesRecursive(full));
      } else if (entry.isFile()) {
        results.push(full);
      }
    }
  } catch {
    // Ignore transient filesystem errors during Git ref updates.
  }
  return results;
}
