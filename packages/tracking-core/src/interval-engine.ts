/**
 * Canonical coding-interval rules shared by collectors, report-engine, and portal.
 *
 * Timing contract (see Reliable Cross-IDE Activity Tracking plan):
 * - Pair consecutive events within (owner, session_id) up to CODING_GAP_SECONDS.
 * - Closed sessions (context_stop) and open/crash sessions get 0s idle tail.
 * - Union intervals within each project for per-project effort.
 * - Union again across projects/devices for the member's combined elapsed total.
 * - Git milestones never contribute duration.
 */

import { isGitMilestoneType } from './git-milestones.js';

/** Focused idle / gap limit between heartbeats (5 minutes). */
export const CODING_GAP_SECONDS = 5 * 60;

/** Finalized reports never invent idle tail after the last evidence. */
export const TAIL_CREDIT_SECONDS = 0;

/** Human blur grace used by collectors (60s) — documented for shared consumers. */
export const HUMAN_BLUR_GRACE_SECONDS = 60;

/** Human focused idle used by collectors (5 minutes). */
export const HUMAN_IDLE_SECONDS = 5 * 60;

export type SessionKind = 'human' | 'agent' | 'operation';

export type IntervalEvent = {
  id: string;
  owner_user_id: string;
  source: 'editor' | 'meet' | string;
  type: string;
  occurred_at: string;
  project_id: string | null;
  session_id: string | null;
  /** Optional; used to distinguish agent vs human when present. */
  language?: string | null;
};

export type CodingInterval = {
  startMs: number;
  endMs: number;
  ownerId: string;
  projectId: string | null;
  kind: SessionKind;
};

export type ProjectCodingTotals = {
  projectId: string | null;
  codingSeconds: number;
  humanCodingSeconds: number;
  operationCodingSeconds: number;
};

export type CodingTotals = {
  /** Union of all coding intervals across projects (each elapsed second once). */
  codingSeconds: number;
  /** Sum of per-project codingSeconds (overlapping multi-project effort counted in each). */
  summedProjectCodingSeconds: number;
  humanCodingSeconds: number;
  operationCodingSeconds: number;
  projects: ProjectCodingTotals[];
  intervals: CodingInterval[];
};

/**
 * Classify a session from opaque session_id / language conventions.
 * Existing installed clients remain valid; unknown sessions default to human.
 */
export function sessionKindFromEvent(ev: {
  session_id?: string | null;
  language?: string | null;
}): SessionKind {
  const language = (ev.language ?? '').toLowerCase();
  if (language === 'cursor-agent' || language.endsWith('-agent')) return 'agent';
  if (language.endsWith('-op') || language === 'build' || language === 'test') return 'operation';

  const sid = ev.session_id ?? '';
  if (sid.includes(':agent:') || sid.includes('_agent_') || /:agent(?:$|:)/.test(sid)) {
    return 'agent';
  }
  if (sid.includes(':op:') || sid.includes('_op_') || /:op(?:$|:)/.test(sid)) {
    return 'operation';
  }
  return 'human';
}

export function isOperationKind(kind: SessionKind): boolean {
  return kind === 'agent' || kind === 'operation';
}

/** Merge overlapping [start,end) intervals (same owner/project optional). */
export function unionIntervals<T extends { startMs: number; endMs: number }>(
  intervals: readonly T[],
): { startMs: number; endMs: number }[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const out: { startMs: number; endMs: number }[] = [];
  let cur = { startMs: sorted[0]!.startMs, endMs: sorted[0]!.endMs };
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    if (next.startMs <= cur.endMs) {
      cur.endMs = Math.max(cur.endMs, next.endMs);
    } else {
      out.push(cur);
      cur = { startMs: next.startMs, endMs: next.endMs };
    }
  }
  out.push(cur);
  return out;
}

export function sumIntervalSeconds(intervals: readonly { startMs: number; endMs: number }[]): number {
  return intervals.reduce((sum, iv) => sum + Math.max(0, iv.endMs - iv.startMs) / 1000, 0);
}

/**
 * Build coding intervals from raw editor events.
 * Git milestones are ignored. context_stop closes a segment with 0s tail.
 */
export function computeCodingIntervals(
  events: readonly IntervalEvent[],
  options?: {
    gapSeconds?: number;
    tailSeconds?: number;
    projectFilter?: string;
  },
): CodingInterval[] {
  const gapSeconds = options?.gapSeconds ?? CODING_GAP_SECONDS;
  const tailSeconds = options?.tailSeconds ?? TAIL_CREDIT_SECONDS;
  const projectFilter = options?.projectFilter;

  const bySession = new Map<string, IntervalEvent[]>();
  for (const ev of events) {
    if (ev.source !== 'editor') continue;
    if (isGitMilestoneType(ev.type)) continue;
    const sid = `${ev.owner_user_id}:${ev.session_id ?? ev.id}`;
    const list = bySession.get(sid) ?? [];
    list.push(ev);
    bySession.set(sid, list);
  }

  const intervals: CodingInterval[] = [];
  for (const [, list] of bySession) {
    list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    for (let i = 0; i < list.length; i++) {
      const cur = list[i]!;
      if (cur.type === 'context_stop') continue;
      const startMs = Date.parse(cur.occurred_at);
      if (!Number.isFinite(startMs)) continue;

      const next = list[i + 1];
      let endMs: number;
      if (next) {
        const nextMs = Date.parse(next.occurred_at);
        if (!Number.isFinite(nextMs) || nextMs <= startMs) continue;
        const seconds = (nextMs - startMs) / 1000;
        if (next.type === 'context_stop') {
          // Closed session: credit exactly until the stop stamp (collectors stamp lastActivityAt).
          endMs = nextMs;
        } else if (seconds <= gapSeconds) {
          endMs = nextMs;
        } else {
          endMs = startMs + tailSeconds * 1000;
        }
      } else {
        // Open / crash / in-flight: no invented tail in finalized reports.
        endMs = startMs + tailSeconds * 1000;
      }

      if (endMs <= startMs) continue;
      const projectId = cur.project_id ?? null;
      if (projectFilter && projectId !== projectFilter) continue;
      intervals.push({
        startMs,
        endMs,
        ownerId: cur.owner_user_id,
        projectId,
        kind: sessionKindFromEvent(cur),
      });
    }
  }

  return intervals.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * Compute per-project unions and cross-project combined totals.
 * Overlapping work in A and B counts fully in each project and once in codingSeconds.
 */
export function computeProjectAndCombinedTotals(
  intervals: readonly CodingInterval[],
): CodingTotals {
  const byProject = new Map<string, CodingInterval[]>();
  for (const iv of intervals) {
    const key = iv.projectId ?? 'unassigned';
    const list = byProject.get(key) ?? [];
    list.push(iv);
    byProject.set(key, list);
  }

  const projects: ProjectCodingTotals[] = [];
  for (const [key, list] of byProject) {
    const unioned = unionIntervals(list);
    const human = unionIntervals(list.filter((iv) => iv.kind === 'human'));
    const operation = unionIntervals(list.filter((iv) => isOperationKind(iv.kind)));
    projects.push({
      projectId: key === 'unassigned' ? null : key,
      codingSeconds: sumIntervalSeconds(unioned),
      humanCodingSeconds: sumIntervalSeconds(human),
      operationCodingSeconds: sumIntervalSeconds(operation),
    });
  }
  projects.sort((a, b) => b.codingSeconds - a.codingSeconds);

  const combinedUnion = unionIntervals(intervals);
  const humanUnion = unionIntervals(intervals.filter((iv) => iv.kind === 'human'));
  const operationUnion = unionIntervals(intervals.filter((iv) => isOperationKind(iv.kind)));

  return {
    codingSeconds: sumIntervalSeconds(combinedUnion),
    summedProjectCodingSeconds: projects.reduce((sum, p) => sum + p.codingSeconds, 0),
    humanCodingSeconds: sumIntervalSeconds(humanUnion),
    operationCodingSeconds: sumIntervalSeconds(operationUnion),
    projects,
    intervals: [...intervals],
  };
}

/** Convenience: events → totals in one call. */
export function computeCodingTotalsFromEvents(
  events: readonly IntervalEvent[],
  options?: {
    gapSeconds?: number;
    tailSeconds?: number;
    projectFilter?: string;
  },
): CodingTotals {
  return computeProjectAndCombinedTotals(computeCodingIntervals(events, options));
}
