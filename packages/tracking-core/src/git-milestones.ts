/**
 * Zero-minute Git milestones. Same identity rules across IDE families so
 * retries and multiple windows observing one operation store one row.
 */

export type GitMilestoneKind = 'commit' | 'push';

const GIT_TYPES = new Set(['git_commit', 'git_push']);

export function isGitMilestoneType(type: string): boolean {
  return GIT_TYPES.has(type);
}

export function gitMilestoneEventType(kind: GitMilestoneKind): 'git_commit' | 'git_push' {
  return kind === 'commit' ? 'git_commit' : 'git_push';
}

/**
 * Opaque session key: kind + normalized repo key + commit/tip id.
 * Never includes messages, remotes, or credentials.
 */
export function gitMilestoneSessionId(
  kind: GitMilestoneKind,
  repoKey: string,
  tipOrCommitId: string,
): string {
  const tip = tipOrCommitId.trim().toLowerCase();
  const repo = normalizeRepoKey(repoKey);
  if (!tip || !repo) {
    return '';
  }
  return `git:${kind}:${fnv1aHex(`${repo}\0${tip}`)}`;
}

/** Deterministic UUID (version-5 style) from the opaque session key. */
export function gitMilestoneEventId(sessionId: string): string {
  if (!sessionId) {
    return '';
  }
  const hash = fnv1aBytes(`runtime-git-milestone\0${sessionId}`);
  // Set version (5) and variant (RFC 4122).
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface GitMilestoneDecision {
  kind: GitMilestoneKind;
  tipOrCommitId: string;
}

/**
 * Pure counting rules for one Git action outcome.
 * Combined Commit-and-Push that succeeds both steps returns both.
 * Up-to-date / rejected / cancelled push returns nothing for push.
 */
export function decideGitMilestones(input: {
  commitSucceeded: boolean;
  commitId?: string | null;
  pushSucceeded: boolean;
  remoteAdvanced: boolean;
  remoteTip?: string | null;
}): GitMilestoneDecision[] {
  const out: GitMilestoneDecision[] = [];
  if (input.commitSucceeded && input.commitId?.trim()) {
    out.push({ kind: 'commit', tipOrCommitId: input.commitId.trim() });
  }
  if (input.pushSucceeded && input.remoteAdvanced && input.remoteTip?.trim()) {
    out.push({ kind: 'push', tipOrCommitId: input.remoteTip.trim() });
  }
  return out;
}

function normalizeRepoKey(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function fnv1aHex(input: string): string {
  return [...fnv1aBytes(input)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 16-byte digest from repeated FNV-1a mixing (sync, no crypto dependency). */
function fnv1aBytes(input: string): number[] {
  const out = new Array<number>(16).fill(0);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0;
  }
  const mix = (h: number, salt: number) => Math.imul(h ^ salt, 0x01000193) >>> 0;
  const words = [
    h1,
    h2,
    mix(h1, 0xdeadbeef),
    mix(h2, 0xbadc0ffe),
  ];
  for (let i = 0; i < 4; i += 1) {
    const w = words[i]!;
    out[i * 4] = (w >>> 24) & 0xff;
    out[i * 4 + 1] = (w >>> 16) & 0xff;
    out[i * 4 + 2] = (w >>> 8) & 0xff;
    out[i * 4 + 3] = w & 0xff;
  }
  return out;
}
