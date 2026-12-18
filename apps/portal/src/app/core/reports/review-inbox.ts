/**
 * Pure Weekly Review Inbox helpers: groups unassigned coding sessions and meetings into
 * recognizable rows and detects possible duplicate project display names (read-only).
 */

export interface InboxEventInput {
  key: string;
  ownerUserId: string;
  source: 'editor' | 'meet';
  type: string;
  occurredAt: string;
  projectId: string | null;
  sessionId: string | null;
}

export interface InboxAdjustmentInput {
  fromProjectId: string | null;
  toProjectId: string;
  startsAt: string;
  endsAt: string;
}

export interface UnassignedSessionItem {
  id: string;
  date: string;
  startIso: string;
  endIso: string;
  timeRangeLabel: string;
  durationSeconds: number;
  source: 'editor' | 'meet';
  sourceLabel: string;
  eventCount: number;
}

export interface DuplicateProjectGroup {
  normalizedKey: string;
  projects: { id: string; name: string }[];
}

const CODING_GAP_MS = 5 * 60_000;
const TAIL_CREDIT_MS = 0;
const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function ymdIst(ms: number): string {
  const dt = new Date(ms + KOLKATA_OFFSET_MS);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function clockIst(ms: number): string {
  const dt = new Date(ms + KOLKATA_OFFSET_MS);
  const h = dt.getUTCHours();
  const m = dt.getUTCMinutes();
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function isCoveredByAdjustment(ms: number, adjustments: readonly InboxAdjustmentInput[]): boolean {
  for (const adj of adjustments) {
    if (adj.fromProjectId !== null) continue;
    const s = Date.parse(adj.startsAt);
    const e = Date.parse(adj.endsAt);
    if (Number.isFinite(s) && Number.isFinite(e) && ms >= s && ms <= e) {
      return true;
    }
  }
  return false;
}

/**
 * Builds recognizable unassigned coding sessions and meetings for the Weekly Review Inbox.
 * Excludes events already resolved by a time_adjustment.
 */
export function buildUnassignedInbox(
  events: readonly InboxEventInput[],
  adjustments: readonly InboxAdjustmentInput[],
): UnassignedSessionItem[] {
  const unassigned = events.filter((ev) => {
    if (ev.projectId !== null) return false;
    const ms = Date.parse(ev.occurredAt);
    if (!Number.isFinite(ms)) return false;
    return !isCoveredByAdjustment(ms, adjustments);
  });

  const items: UnassignedSessionItem[] = [];

  // 1. Editor sessions grouped by sessionId and split on >15m idle gaps
  const editorBySession = new Map<string, InboxEventInput[]>();
  for (const ev of unassigned) {
    if (ev.source !== 'editor') continue;
    const key = ev.sessionId ?? ev.key;
    const list = editorBySession.get(key) ?? [];
    list.push(ev);
    editorBySession.set(key, list);
  }

  for (const [sid, list] of editorBySession) {
    list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    let segStart: number | null = null;
    let segEnd: number | null = null;
    let count = 0;

    const flush = () => {
      if (segStart === null || segEnd === null) return;
      const durationSeconds = Math.max(60, Math.round((segEnd - segStart) / 1000));
      items.push({
        id: `editor:${sid}:${segStart}`,
        date: ymdIst(segStart),
        startIso: new Date(segStart).toISOString(),
        endIso: new Date(segEnd).toISOString(),
        timeRangeLabel: `${clockIst(segStart)} – ${clockIst(segEnd)}`,
        durationSeconds,
        source: 'editor',
        sourceLabel: 'IDE Coding',
        eventCount: count,
      });
      segStart = null;
      segEnd = null;
      count = 0;
    };

    for (let i = 0; i < list.length; i += 1) {
      const cur = list[i];
      if (cur.type === 'context_stop') continue;
      const startMs = Date.parse(cur.occurredAt);
      const next = list[i + 1];
      let endMs: number;
      if (next) {
        const nextMs = Date.parse(next.occurredAt);
        const gap = nextMs - startMs;
        if (gap <= 0) continue;
        if (next.type === 'context_stop') {
          endMs = nextMs;
        } else if (gap <= CODING_GAP_MS) {
          endMs = nextMs;
        } else {
          endMs = startMs + TAIL_CREDIT_MS;
        }
      } else {
        endMs = startMs + TAIL_CREDIT_MS;
      }

      if (segStart === null) {
        segStart = startMs;
        segEnd = endMs;
        count = 1;
      } else if (startMs - (segEnd ?? startMs) <= CODING_GAP_MS) {
        segEnd = Math.max(segEnd ?? endMs, endMs);
        count += 1;
      } else {
        flush();
        segStart = startMs;
        segEnd = endMs;
        count = 1;
      }
    }
    flush();
  }

  // 2. Meet sessions grouped by sessionId
  const meetBySession = new Map<string, InboxEventInput[]>();
  for (const ev of unassigned) {
    if (ev.source !== 'meet') continue;
    const key = ev.sessionId ?? ev.key;
    const list = meetBySession.get(key) ?? [];
    list.push(ev);
    meetBySession.set(key, list);
  }

  for (const [sid, list] of meetBySession) {
    list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    const startMs = Date.parse(list[0].occurredAt);
    const lastMs = Date.parse(list[list.length - 1].occurredAt);
    const endMs = lastMs > startMs ? lastMs : startMs + TAIL_CREDIT_MS;
    items.push({
      id: `meet:${sid}:${startMs}`,
      date: ymdIst(startMs),
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(endMs).toISOString(),
      timeRangeLabel: `${clockIst(startMs)} – ${clockIst(endMs)}`,
      durationSeconds: Math.max(60, Math.round((endMs - startMs) / 1000)),
      source: 'meet',
      sourceLabel: 'Google Meet',
      eventCount: list.length,
    });
  }

  return items.sort((a, b) => b.startIso.localeCompare(a.startIso));
}

/**
 * Surfaces possible duplicate project display names for the member's own projects.
 * Never merges automatically; merging stays under user control.
 */
export function findDuplicateProjectNames(
  projects: readonly { id: string; name: string }[],
): DuplicateProjectGroup[] {
  const byKey = new Map<string, { id: string; name: string }[]>();
  for (const project of projects) {
    const normalized = project.name
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
    if (!normalized) continue;
    const list = byKey.get(normalized) ?? [];
    list.push({ id: project.id, name: project.name });
    byKey.set(normalized, list);
  }

  return [...byKey.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([normalizedKey, list]) => ({ normalizedKey, projects: list }));
}
