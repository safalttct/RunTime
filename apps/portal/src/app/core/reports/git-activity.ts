/**
 * Pure Git milestone aggregators for the reports Git tab.
 * Counts one stored activity row as one milestone (ingest already dedupes).
 */

export type GitMilestoneKind = 'commit' | 'push';

export interface GitMilestoneRow {
  key: string;
  ownerUserId: string;
  kind: GitMilestoneKind;
  occurredAt: string;
  projectId: string | null;
}

export interface GitProjectCount {
  projectId: string | null;
  projectName: string;
  commits: number;
  pushes: number;
}

export interface GitMemberCount {
  userId: string;
  displayName: string;
  commits: number;
  pushes: number;
}

export function parseGitMilestoneType(type: string): GitMilestoneKind | null {
  if (type === 'git_commit') return 'commit';
  if (type === 'git_push') return 'push';
  return null;
}

export function summarizeGitMilestones(rows: readonly GitMilestoneRow[]): {
  commitCount: number;
  pushCount: number;
} {
  let commitCount = 0;
  let pushCount = 0;
  for (const row of rows) {
    if (row.kind === 'commit') commitCount += 1;
    else pushCount += 1;
  }
  return { commitCount, pushCount };
}

export function groupGitByProject(
  rows: readonly GitMilestoneRow[],
  projectNames: ReadonlyMap<string, string>,
): GitProjectCount[] {
  const map = new Map<string, GitProjectCount>();
  for (const row of rows) {
    const key = row.projectId ?? 'unassigned';
    const current = map.get(key) ?? {
      projectId: row.projectId,
      projectName: row.projectId ? (projectNames.get(row.projectId) ?? 'Project') : 'Unassigned',
      commits: 0,
      pushes: 0,
    };
    if (row.kind === 'commit') current.commits += 1;
    else current.pushes += 1;
    map.set(key, current);
  }
  return [...map.values()].sort(
    (a, b) => b.commits + b.pushes - (a.commits + a.pushes) || a.projectName.localeCompare(b.projectName),
  );
}

export function groupGitByMember(
  rows: readonly GitMilestoneRow[],
  memberNames: ReadonlyMap<string, string>,
): GitMemberCount[] {
  const map = new Map<string, GitMemberCount>();
  for (const row of rows) {
    const current = map.get(row.ownerUserId) ?? {
      userId: row.ownerUserId,
      displayName: memberNames.get(row.ownerUserId)?.trim() || 'Team member',
      commits: 0,
      pushes: 0,
    };
    if (row.kind === 'commit') current.commits += 1;
    else current.pushes += 1;
    map.set(row.ownerUserId, current);
  }
  return [...map.values()].sort(
    (a, b) => b.commits + b.pushes - (a.commits + a.pushes) || a.displayName.localeCompare(b.displayName),
  );
}
