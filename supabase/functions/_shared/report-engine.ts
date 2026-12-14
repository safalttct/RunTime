export const REPORT_TIME_ZONE = 'Asia/Kolkata';
/** Align with WakaTime default keystroke timeout and editor IDLE_MS (15 minutes). */
export const CODING_GAP_SECONDS = 15 * 60;
/** WakaTime-style tail credit for the final heartbeat before idle or session end (2 minutes). */
export const TAIL_CREDIT_SECONDS = 2 * 60;
const SECONDS_PER_DAY = 24 * 60 * 60;
const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function ymdInZone(iso: string, timeZone = REPORT_TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function yearInZone(iso: string, timeZone = REPORT_TIME_ZONE): number {
  return Number(ymdInZone(iso, timeZone).slice(0, 4));
}

function nextYmd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

/** Start of a Kolkata calendar day (ymd) as UTC epoch ms. */
export function kolkataDayStartMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - KOLKATA_OFFSET_MS;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function tzOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const map: Record<string, string> = {};
  for (const part of dtf.formatToParts(instant)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? 0 : Number(map.hour);
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hour,
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - instant.getTime();
}

/** Start of a calendar day in an IANA zone. Asia/Kolkata uses the fixed offset. */
export function dayStartMs(ymd: string, timeZone = REPORT_TIME_ZONE): number {
  if (timeZone === REPORT_TIME_ZONE) return kolkataDayStartMs(ymd);
  const [y, m, d] = ymd.split('-').map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  const first = utcMidnight - tzOffsetMs(new Date(utcMidnight), timeZone);
  return utcMidnight - tzOffsetMs(new Date(first), timeZone);
}

function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

function rangeBoundsInZone(
  body: Record<string, unknown>,
  zone: string,
): { from: Date; to: Date; year: number } {
  const nowIso = new Date().toISOString();
  const today = ymdInZone(nowIso, zone);
  const year = Number(body.year) || yearInZone(nowIso, zone);
  const range = String(body.range ?? 'week');

  if (range === 'custom' && body.from && body.to) {
    return { from: new Date(String(body.from)), to: new Date(String(body.to)), year };
  }

  if (range === 'today') {
    const from = new Date(dayStartMs(today, zone));
    const to = new Date(dayStartMs(shiftYmd(today, 1), zone) - 1);
    return { from, to, year: Number(today.slice(0, 4)) };
  }

  if (range === 'week') {
    const [y, m, d] = today.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const offsetToMonday = weekday === 0 ? -6 : 1 - weekday;
    const monday = shiftYmd(today, offsetToMonday);
    const from = new Date(dayStartMs(monday, zone));
    const to = new Date(dayStartMs(shiftYmd(monday, 7), zone) - 1);
    return { from, to, year: Number(today.slice(0, 4)) };
  }

  const from = new Date(dayStartMs(`${year}-01-01`, zone));
  const to = new Date(dayStartMs(`${year + 1}-01-01`, zone) - 1);
  return { from, to, year };
}

export function rangeBounds(
  body: Record<string, unknown>,
  timeZone = REPORT_TIME_ZONE,
): { from: Date; to: Date; year: number } {
  const zone = isValidTimeZone(timeZone) ? timeZone : REPORT_TIME_ZONE;
  if (zone !== REPORT_TIME_ZONE) {
    return rangeBoundsInZone(body, zone);
  }
  const year = Number(body.year) || yearInZone(new Date().toISOString());
  const range = String(body.range ?? 'week');
  const now = new Date();

  if (range === 'custom' && body.from && body.to) {
    return { from: new Date(String(body.from)), to: new Date(String(body.to)), year };
  }

  const local = new Date(now.getTime() + KOLKATA_OFFSET_MS);

  if (range === 'today') {
    const y = local.getUTCFullYear();
    const m = local.getUTCMonth();
    const d = local.getUTCDate();
    const from = new Date(Date.UTC(y, m, d) - KOLKATA_OFFSET_MS);
    const to = new Date(Date.UTC(y, m, d + 1) - KOLKATA_OFFSET_MS - 1);
    return { from, to, year: y };
  }

  if (range === 'week') {
    const y = local.getUTCFullYear();
    const m = local.getUTCMonth();
    const d = local.getUTCDate();
    const weekday = new Date(Date.UTC(y, m, d)).getUTCDay();
    const offsetToMonday = weekday === 0 ? -6 : 1 - weekday;
    const from = new Date(Date.UTC(y, m, d + offsetToMonday) - KOLKATA_OFFSET_MS);
    const to = new Date(Date.UTC(y, m, d + offsetToMonday + 7) - KOLKATA_OFFSET_MS - 1);
    return { from, to, year: y };
  }

  const from = new Date(Date.UTC(year, 0, 1) - KOLKATA_OFFSET_MS);
  const to = new Date(Date.UTC(year + 1, 0, 1) - KOLKATA_OFFSET_MS - 1);
  return { from, to, year };
}

export type EventRow = {
  id: string;
  owner_user_id: string;
  source: 'editor' | 'meet';
  type: string;
  occurred_at: string;
  project_id: string | null;
  session_id: string | null;
};

export type AdjRow = {
  owner_user_id: string;
  from_project_id: string | null;
  to_project_id: string;
  starts_at: string;
  ends_at: string;
};

export type ManualRow = {
  id: string;
  owner_user_id: string;
  project_id: string;
  starts_at: string;
  ends_at: string;
  note?: string | null;
};

export type BrowsingVisitRow = {
  id: string;
  owner_user_id: string;
  started_at: string;
  ended_at: string;
  domain: string;
  sanitized_url: string;
  page_title: string;
};

export type BrowsingVisitDetail = {
  visitId: string;
  ownerUserId: string;
  date: string;
  startedAt: string;
  endedAt: string;
  domain: string;
  sanitizedUrl: string;
  pageTitle: string;
  seconds: number;
};

export type BuildReportOptions = {
  browsingVisits?: BrowsingVisitRow[];
  browsingEnabled?: boolean;
  includeVisitDetails?: boolean;
};

type TimedInterval = {
  startMs: number;
  endMs: number;
  ownerId: string;
  projectId: string | null;
  kind: 'coding' | 'meeting' | 'manual';
};

export type ReportPayload = {
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds: number;
  /** Gross WakaTime-style total: codingSeconds + meetingSeconds + manualSeconds (overlaps counted). */
  trackedSeconds: number;
  /** Net total with coding/meeting/manual overlap removed. */
  combinedSeconds: number;
  projects: {
    projectId: string | null;
    projectName: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds: number;
    combinedSeconds: number;
  }[];
  timeline: {
    date: string;
    projectId: string | null;
    projectName: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds: number;
    combinedSeconds: number;
  }[];
  contributors: {
    userId: string;
    displayName: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds: number;
    browsingSeconds?: number;
    combinedSeconds: number;
  }[];
  contributorDays?: {
    userId: string;
    date: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds: number;
    browsingSeconds?: number;
    combinedSeconds: number;
  }[];
  browsingSeconds: number;
  browsingRawSeconds: number;
  browsingEnabled: boolean;
  browsingVisits?: BrowsingVisitDetail[];
  unassignedSeconds: number;
  timeZone: string;
  from: string;
  to: string;
};

function applyAdjustments(
  projectId: string | null,
  at: Date,
  ownerId: string,
  adjustments: AdjRow[],
): string | null {
  for (const adj of adjustments) {
    if (adj.owner_user_id !== ownerId) continue;
    const start = new Date(adj.starts_at).getTime();
    const end = new Date(adj.ends_at).getTime();
    const t = at.getTime();
    if (t >= start && t <= end) {
      const from = adj.from_project_id;
      if (from === null || from === projectId) {
        return adj.to_project_id;
      }
    }
  }
  return projectId;
}

function pushInterval(out: TimedInterval[], row: Omit<TimedInterval, 'endMs'> & { endMs: number }) {
  if (row.endMs <= row.startMs) return;
  out.push({
    startMs: row.startMs,
    endMs: row.endMs,
    ownerId: row.ownerId,
    projectId: row.projectId,
    kind: row.kind,
  });
}

function buildEditorIntervals(
  events: EventRow[],
  adjustments: AdjRow[],
  projectFilter?: string,
): TimedInterval[] {
  const intervals: TimedInterval[] = [];
  const bySession = new Map<string, EventRow[]>();

  for (const ev of events) {
    if (ev.source !== 'editor') continue;
    const sid = `${ev.owner_user_id}:${ev.session_id ?? ev.id}`;
    const list = bySession.get(sid) ?? [];
    list.push(ev);
    bySession.set(sid, list);
  }

  for (const [, list] of bySession) {
    list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      if (cur.type === 'context_stop') continue;
      const startMs = new Date(cur.occurred_at).getTime();
      const next = list[i + 1];
      let endMs: number;
      if (next) {
        const nextMs = new Date(next.occurred_at).getTime();
        const seconds = (nextMs - startMs) / 1000;
        if (seconds <= 0) continue;
        // Within 15-min idle timeout: credit full gap (WakaTime rule).
        // Beyond 15-min break: credit 2-min tail for the final heartbeat before the break.
        endMs = seconds <= CODING_GAP_SECONDS ? nextMs : startMs + TAIL_CREDIT_SECONDS * 1000;
      } else {
        // Final heartbeat of the session: credit 2-min tail (WakaTime default).
        endMs = startMs + TAIL_CREDIT_SECONDS * 1000;
      }
      const projectId = applyAdjustments(cur.project_id, new Date(startMs), cur.owner_user_id, adjustments);
      if (projectFilter && projectId !== projectFilter) continue;
      pushInterval(intervals, {
        startMs,
        endMs,
        ownerId: cur.owner_user_id,
        projectId,
        kind: 'coding',
      });
    }
  }
  return intervals;
}

function buildMeetIntervals(
  events: EventRow[],
  adjustments: AdjRow[],
  projectFilter?: string,
): TimedInterval[] {
  const intervals: TimedInterval[] = [];
  const bySession = new Map<string, EventRow[]>();

  for (const ev of events) {
    if (ev.source !== 'meet') continue;
    const sid = `${ev.owner_user_id}:${ev.session_id ?? ev.id}`;
    const list = bySession.get(sid) ?? [];
    list.push(ev);
    bySession.set(sid, list);
  }

  for (const [, list] of bySession) {
    list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    let open: EventRow | null = null;
    for (const ev of list) {
      if (ev.type === 'meet_join' || (ev.type === 'meet_checkpoint' && !open)) {
        open = ev;
      }
      if ((ev.type === 'meet_leave' || ev.type === 'meet_checkpoint') && open) {
        const startMs = new Date(open.occurred_at).getTime();
        const endMs = new Date(ev.occurred_at).getTime();
        const projectId = applyAdjustments(
          open.project_id ?? ev.project_id,
          new Date(startMs),
          open.owner_user_id,
          adjustments,
        );
        if (!(projectFilter && projectId !== projectFilter)) {
          pushInterval(intervals, {
            startMs,
            endMs,
            ownerId: open.owner_user_id,
            projectId,
            kind: 'meeting',
          });
        }
        if (ev.type === 'meet_leave') open = null;
        else open = ev;
      }
    }
  }
  return intervals;
}

function buildManualIntervals(
  entries: ManualRow[],
  projectFilter?: string,
): TimedInterval[] {
  const intervals: TimedInterval[] = [];
  for (const entry of entries) {
    if (projectFilter && entry.project_id !== projectFilter) continue;
    const startMs = new Date(entry.starts_at).getTime();
    const endMs = new Date(entry.ends_at).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    pushInterval(intervals, {
      startMs,
      endMs,
      ownerId: entry.owner_user_id,
      projectId: entry.project_id,
      kind: 'manual',
    });
  }
  return intervals;
}

function mergeOverlapping(intervals: TimedInterval[]): TimedInterval[] {
  if (intervals.length === 0) return [];
  const groups = new Map<string, TimedInterval[]>();
  for (const iv of intervals) {
    const key = `${iv.ownerId}:${iv.kind}:${iv.projectId ?? ''}`;
    const list = groups.get(key) ?? [];
    list.push(iv);
    groups.set(key, list);
  }
  const merged: TimedInterval[] = [];
  for (const [, list] of groups) {
    const sorted = [...list].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    let last: TimedInterval = { ...sorted[0] };
    for (let i = 1; i < sorted.length; i++) {
      const cur = sorted[i];
      if (cur.startMs <= last.endMs) {
        last.endMs = Math.max(last.endMs, cur.endMs);
      } else {
        merged.push(last);
        last = { ...cur };
      }
    }
    merged.push(last);
  }
  return merged.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * Union overlapping coding intervals per owner across multiple IDEs/windows so a
 * developer using two IDEs during the same interval is never double-counted.
 * When two projects overlap, the most recently started interval wins that slice.
 */
function resolveCodingOverlapsPerOwner(
  intervals: TimedInterval[],
  kind: 'coding' | 'manual' = 'coding',
): TimedInterval[] {
  if (intervals.length === 0) return [];
  const byOwner = new Map<string, TimedInterval[]>();
  for (const iv of intervals) {
    const list = byOwner.get(iv.ownerId) ?? [];
    list.push(iv);
    byOwner.set(iv.ownerId, list);
  }

  const out: TimedInterval[] = [];
  for (const [ownerId, list] of byOwner) {
    const boundarySet = new Set<number>();
    for (const iv of list) {
      boundarySet.add(iv.startMs);
      boundarySet.add(iv.endMs);
    }
    const boundaries = [...boundarySet].sort((a, b) => a - b);
    let current: TimedInterval | null = null;

    for (let i = 0; i < boundaries.length - 1; i++) {
      const segStart = boundaries[i];
      const segEnd = boundaries[i + 1];
      if (segEnd <= segStart) continue;

      let winner: TimedInterval | null = null;
      for (const iv of list) {
        if (iv.startMs <= segStart && iv.endMs >= segEnd) {
          if (
            !winner ||
            iv.startMs > winner.startMs ||
            (iv.startMs === winner.startMs && !winner.projectId && Boolean(iv.projectId)) ||
            (iv.startMs === winner.startMs &&
              Boolean(iv.projectId) === Boolean(winner.projectId) &&
              (iv.projectId ?? '') < (winner.projectId ?? ''))
          ) {
            winner = iv;
          }
        }
      }
      if (!winner) continue;

      if (current && current.endMs === segStart && current.projectId === winner.projectId) {
        current.endMs = segEnd;
      } else {
        if (current) out.push(current);
        current = {
          startMs: segStart,
          endMs: segEnd,
          ownerId,
          projectId: winner.projectId,
          kind,
        };
      }
    }
    if (current) out.push(current);
  }
  return out;
}

/** Union overlapping meeting intervals per person (avoid double-counting parallel calls). */
function mergeMeetingUnionPerOwner(intervals: TimedInterval[]): TimedInterval[] {
  const byOwner = new Map<string, TimedInterval[]>();
  for (const iv of intervals) {
    const list = byOwner.get(iv.ownerId) ?? [];
    list.push(iv);
    byOwner.set(iv.ownerId, list);
  }
  const out: TimedInterval[] = [];
  for (const [, list] of byOwner) {
    const sorted = [...list].sort((a, b) => a.startMs - b.startMs);
    let cur: TimedInterval | null = null;
    for (const iv of sorted) {
      if (!cur) {
        cur = { ...iv };
        continue;
      }
      if (iv.startMs <= cur.endMs) {
        cur.endMs = Math.max(cur.endMs, iv.endMs);
        if (!cur.projectId && iv.projectId) cur.projectId = iv.projectId;
      } else {
        out.push(cur);
        cur = { ...iv };
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function rangeExclusiveEnd(to: Date): number {
  const toRaw = to.getTime();
  return toRaw % 1000 === 999 ? toRaw + 1 : toRaw;
}

function splitVisitAtMidnight(
  startMs: number,
  endMs: number,
  timeZone: string,
): { startMs: number; endMs: number }[] {
  const parts: { startMs: number; endMs: number }[] = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const date = ymdInZone(new Date(cursor).toISOString(), timeZone);
    const dayEnd = dayStartMs(nextYmd(date), timeZone);
    const segEnd = Math.min(endMs, dayEnd);
    if (segEnd > cursor) parts.push({ startMs: cursor, endMs: segEnd });
    cursor = segEnd;
  }
  return parts;
}

function buildBrowsingReport(
  visits: BrowsingVisitRow[],
  meetings: TimedInterval[],
  from: Date,
  to: Date,
  timeZone: string,
  year: number,
  singleYearRange: boolean,
): {
  browsingSeconds: number;
  browsingRawSeconds: number;
  net: TimedInterval[];
  details: BrowsingVisitDetail[];
} {
  const fromMs = from.getTime();
  const toExclusive = rangeExclusiveEnd(to);
  const rawDetails: BrowsingVisitDetail[] = [];
  const net: TimedInterval[] = [];
  let browsingRawSeconds = 0;
  let browsingSeconds = 0;

  for (const visit of visits) {
    const rawStart = Date.parse(visit.started_at);
    const rawEnd = Date.parse(visit.ended_at);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) continue;
    const startMs = Math.max(rawStart, fromMs);
    const endMs = Math.min(rawEnd, toExclusive);
    if (endMs <= startMs) continue;

    for (const part of splitVisitAtMidnight(startMs, endMs, timeZone)) {
      const date = ymdInZone(new Date(part.startMs).toISOString(), timeZone);
      if (singleYearRange && Number(date.slice(0, 4)) !== year) continue;
      const rawSeconds = (part.endMs - part.startMs) / 1000;
      browsingRawSeconds += rawSeconds;

      const clipped: TimedInterval = {
        startMs: part.startMs,
        endMs: part.endMs,
        ownerId: visit.owner_user_id,
        projectId: null,
        kind: 'manual',
      };
      const survivors = subtractOverlap([clipped], meetings);
      for (const survivor of survivors) {
        const seconds = durationMs(survivor) / 1000;
        if (seconds <= 0) continue;
        browsingSeconds += seconds;
        net.push(survivor);
        rawDetails.push({
          visitId: visit.id,
          ownerUserId: visit.owner_user_id,
          date,
          startedAt: new Date(survivor.startMs).toISOString(),
          endedAt: new Date(survivor.endMs).toISOString(),
          domain: visit.domain,
          sanitizedUrl: visit.sanitized_url,
          pageTitle: visit.page_title,
          seconds,
        });
      }
    }
  }

  rawDetails.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.visitId.localeCompare(b.visitId));
  return { browsingSeconds, browsingRawSeconds, net, details: rawDetails };
}

function durationMs(iv: { startMs: number; endMs: number }): number {
  return Math.max(0, iv.endMs - iv.startMs);
}

function subtractOverlap(base: TimedInterval[], blockers: TimedInterval[]): TimedInterval[] {
  if (blockers.length === 0) return base;
  const out: TimedInterval[] = [];
  for (const item of base) {
    let segments: { startMs: number; endMs: number }[] = [{ startMs: item.startMs, endMs: item.endMs }];
    for (const block of blockers) {
      if (block.ownerId !== item.ownerId) continue;
      const nextSegments: { startMs: number; endMs: number }[] = [];
      for (const seg of segments) {
        const overlapStart = Math.max(seg.startMs, block.startMs);
        const overlapEnd = Math.min(seg.endMs, block.endMs);
        if (overlapStart >= overlapEnd) {
          nextSegments.push(seg);
          continue;
        }
        if (seg.startMs < overlapStart) {
          nextSegments.push({ startMs: seg.startMs, endMs: overlapStart });
        }
        if (overlapEnd < seg.endMs) {
          nextSegments.push({ startMs: overlapEnd, endMs: seg.endMs });
        }
      }
      segments = nextSegments;
      if (segments.length === 0) break;
    }
    for (const seg of segments) {
      pushInterval(out, {
        startMs: seg.startMs,
        endMs: seg.endMs,
        ownerId: item.ownerId,
        projectId: item.projectId,
        kind: item.kind,
      });
    }
  }
  return out;
}

function splitAtKolkataMidnight(iv: TimedInterval, timeZone = REPORT_TIME_ZONE): TimedInterval[] {
  const parts: TimedInterval[] = [];
  let cursor = iv.startMs;
  while (cursor < iv.endMs) {
    const date = ymdInZone(new Date(cursor).toISOString(), timeZone);
    const dayEnd = dayStartMs(nextYmd(date), timeZone);
    const segEnd = Math.min(iv.endMs, dayEnd);
    if (segEnd > cursor) {
      parts.push({
        startMs: cursor,
        endMs: segEnd,
        ownerId: iv.ownerId,
        projectId: iv.projectId,
        kind: iv.kind,
      });
    }
    cursor = segEnd;
  }
  return parts;
}

function filterByReportYear(intervals: TimedInterval[], year: number, timeZone = REPORT_TIME_ZONE): TimedInterval[] {
  const out: TimedInterval[] = [];
  for (const iv of intervals) {
    for (const part of splitAtKolkataMidnight(iv, timeZone)) {
      const partYear = Number(ymdInZone(new Date(part.startMs).toISOString(), timeZone).slice(0, 4));
      if (partYear === year) out.push(part);
    }
  }
  return out;
}

/** Clip intervals strictly to [from, to] (treating .999ms inclusive bounds as exact next-ms boundary). */
function clipToRange(intervals: TimedInterval[], from: Date, to: Date): TimedInterval[] {
  const fromMs = from.getTime();
  const toRaw = to.getTime();
  const toExclusiveMs = toRaw % 1000 === 999 ? toRaw + 1 : toRaw;
  const out: TimedInterval[] = [];
  for (const iv of intervals) {
    const startMs = Math.max(iv.startMs, fromMs);
    const endMs = Math.min(iv.endMs, toExclusiveMs);
    if (endMs > startMs) {
      out.push({ ...iv, startMs, endMs });
    }
  }
  return out;
}

function sumSeconds(intervals: TimedInterval[]): number {
  return intervals.reduce((sum, iv) => sum + durationMs(iv) / 1000, 0);
}

export function buildReport(
  events: EventRow[],
  adjustments: AdjRow[],
  year: number,
  projectFilter: string | undefined,
  sourceFilter: string,
  projectName: Map<string, string>,
  displayName: Map<string, string>,
  from: Date,
  to: Date,
  manualEntries: ManualRow[] = [],
  timeZone = REPORT_TIME_ZONE,
  options: BuildReportOptions = {},
): ReportPayload {
  const zone = isValidTimeZone(timeZone) ? timeZone : REPORT_TIME_ZONE;
  let codingRaw = buildEditorIntervals(events, adjustments, projectFilter);
  let meetingRaw = buildMeetIntervals(events, adjustments, projectFilter);
  let manualRaw = buildManualIntervals(manualEntries, projectFilter);
  const meetingsForBrowsing = mergeMeetingUnionPerOwner(mergeOverlapping(meetingRaw));

  if (sourceFilter === 'editor') {
    meetingRaw = [];
    manualRaw = [];
  } else if (sourceFilter === 'meet') {
    codingRaw = [];
    manualRaw = [];
  } else if (sourceFilter === 'manual') {
    codingRaw = [];
    meetingRaw = [];
  }

  codingRaw = resolveCodingOverlapsPerOwner(mergeOverlapping(codingRaw), 'coding');
  meetingRaw = mergeMeetingUnionPerOwner(mergeOverlapping(meetingRaw));
  manualRaw = resolveCodingOverlapsPerOwner(mergeOverlapping(manualRaw), 'manual');

  const fromYear = Number(ymdInZone(from.toISOString(), zone).slice(0, 4));
  const toYear = Number(ymdInZone(to.toISOString(), zone).slice(0, 4));
  const singleYearRange = fromYear === toYear;

  const scopeToRange = (intervals: TimedInterval[]) =>
    singleYearRange
      ? clipToRange(filterByReportYear(intervals, year, zone), from, to)
      : clipToRange(
          intervals.flatMap((iv) => splitAtKolkataMidnight(iv, zone)),
          from,
          to,
        );

  const codingYear = scopeToRange(codingRaw);
  const meetingYear = scopeToRange(meetingRaw);
  const manualYear = scopeToRange(manualRaw);

  const netCodingByOwner = new Map<string, TimedInterval[]>();
  const netManualByOwner = new Map<string, TimedInterval[]>();
  const browsing = buildBrowsingReport(
    options.browsingVisits ?? [],
    scopeToRange(meetingsForBrowsing),
    from,
    to,
    zone,
    year,
    singleYearRange,
  );
  const owners = new Set([
    ...codingYear,
    ...meetingYear,
    ...manualYear,
    ...browsing.net.map((iv) => ({ ownerId: iv.ownerId })),
  ].map((iv) => iv.ownerId));

  for (const ownerId of owners) {
    const coding = codingYear.filter((iv) => iv.ownerId === ownerId);
    const meetings = meetingYear.filter((iv) => iv.ownerId === ownerId);
    const manual = manualYear.filter((iv) => iv.ownerId === ownerId);
    netCodingByOwner.set(ownerId, subtractOverlap(coding, meetings));
    netManualByOwner.set(ownerId, subtractOverlap(manual, [...meetings, ...coding]));
  }

  const allNetCoding = [...netCodingByOwner.values()].flat();
  const allNetManual = [...netManualByOwner.values()].flat();

  const codingSeconds = sumSeconds(codingYear);
  const meetingSeconds = sumSeconds(meetingYear);
  const manualSeconds = sumSeconds(manualYear);

  let combinedSeconds = 0;
  const contributorMap = new Map<
    string,
    { coding: number; meeting: number; manual: number; browsing: number; combined: number }
  >();
  const includeBrowsingInCombined = sourceFilter === 'all' || sourceFilter === 'browsing';

  for (const ownerId of owners) {
    const cSec = sumSeconds(codingYear.filter((iv) => iv.ownerId === ownerId));
    const mSec = sumSeconds(meetingYear.filter((iv) => iv.ownerId === ownerId));
    const manSec = sumSeconds(manualYear.filter((iv) => iv.ownerId === ownerId));
    const nSec = sumSeconds(netCodingByOwner.get(ownerId) ?? []);
    const nManSec = sumSeconds(netManualByOwner.get(ownerId) ?? []);
    const bSec = sumSeconds(browsing.net.filter((iv) => iv.ownerId === ownerId));
    const blockers = [...(codingYear.filter((iv) => iv.ownerId === ownerId)), ...(manualYear.filter((iv) => iv.ownerId === ownerId))];
    const netForCombined = subtractOverlap(
      browsing.net.filter((iv) => iv.ownerId === ownerId),
      blockers,
    );
    const combined = nSec + mSec + nManSec + (includeBrowsingInCombined ? sumSeconds(netForCombined) : 0);
    combinedSeconds += combined;
    contributorMap.set(ownerId, { coding: cSec, meeting: mSec, manual: manSec, browsing: bSec, combined });
  }

  const projectKey = (ownerId: string, projectId: string | null) =>
    `${ownerId}:${projectId ?? 'unassigned'}`;

  const codingByProj = new Map<string, number>();
  const meetingByProj = new Map<string, number>();
  const manualByProj = new Map<string, number>();
  const combinedByProj = new Map<string, number>();

  for (const iv of codingYear) {
    const key = projectKey(iv.ownerId, iv.projectId);
    codingByProj.set(key, (codingByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }
  for (const iv of meetingYear) {
    const key = projectKey(iv.ownerId, iv.projectId);
    meetingByProj.set(key, (meetingByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }
  for (const iv of manualYear) {
    const key = projectKey(iv.ownerId, iv.projectId);
    manualByProj.set(key, (manualByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }
  for (const iv of allNetCoding) {
    const key = projectKey(iv.ownerId, iv.projectId);
    combinedByProj.set(key, (combinedByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }
  for (const iv of meetingYear) {
    const key = projectKey(iv.ownerId, iv.projectId);
    combinedByProj.set(key, (combinedByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }
  for (const iv of allNetManual) {
    const key = projectKey(iv.ownerId, iv.projectId);
    combinedByProj.set(key, (combinedByProj.get(key) ?? 0) + durationMs(iv) / 1000);
  }

  const projectIds = new Set<string | null>();
  for (const key of new Set([...codingByProj.keys(), ...meetingByProj.keys(), ...manualByProj.keys()])) {
    const pid = key.split(':').slice(1).join(':');
    projectIds.add(pid === 'unassigned' ? null : pid);
  }

  const projects = [...projectIds].map((projectUuid) => {
    let coding = 0;
    let meeting = 0;
    let manual = 0;
    let combined = 0;
    for (const [key, sec] of codingByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) coding += sec;
    }
    for (const [key, sec] of meetingByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) meeting += sec;
    }
    for (const [key, sec] of manualByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) manual += sec;
    }
    for (const [key, sec] of combinedByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) combined += sec;
    }
    return {
      projectId: projectUuid,
      projectName: projectUuid ? projectName.get(projectUuid) ?? 'Project' : 'Unassigned',
      codingSeconds: coding,
      meetingSeconds: meeting,
      manualSeconds: manual,
      combinedSeconds: combined,
    };
  }).sort((a, b) => b.combinedSeconds - a.combinedSeconds);

  const timelineMap = new Map<
    string,
    { date: string; projectId: string | null; coding: number; meeting: number; manual: number; combined: number }
  >();

  const addTimeline = (iv: TimedInterval, field: 'coding' | 'meeting' | 'manual' | 'combined') => {
    for (const part of splitAtKolkataMidnight(iv, zone)) {
      if (singleYearRange && Number(ymdInZone(new Date(part.startMs).toISOString(), zone).slice(0, 4)) !== year) continue;
      const date = ymdInZone(new Date(part.startMs).toISOString(), zone);
      const tKey = `${date}:${part.projectId ?? 'unassigned'}`;
      const row = timelineMap.get(tKey) ?? {
        date,
        projectId: part.projectId,
        coding: 0,
        meeting: 0,
        manual: 0,
        combined: 0,
      };
      const sec = durationMs(part) / 1000;
      row[field] += sec;
      timelineMap.set(tKey, row);
    }
  };

  const contributorDayMap = new Map<
    string,
    { userId: string; date: string; coding: number; meeting: number; manual: number; browsing: number; combined: number }
  >();

  const addContributorDay = (iv: TimedInterval, field: 'coding' | 'meeting' | 'manual' | 'browsing' | 'combined') => {
    for (const part of splitAtKolkataMidnight(iv, zone)) {
      if (singleYearRange && Number(ymdInZone(new Date(part.startMs).toISOString(), zone).slice(0, 4)) !== year) continue;
      const date = ymdInZone(new Date(part.startMs).toISOString(), zone);
      const cKey = `${part.ownerId}:${date}`;
      const row = contributorDayMap.get(cKey) ?? {
        userId: part.ownerId,
        date,
        coding: 0,
        meeting: 0,
        manual: 0,
        browsing: 0,
        combined: 0,
      };
      row[field] += durationMs(part) / 1000;
      contributorDayMap.set(cKey, row);
    }
  };

  for (const iv of codingYear) {
    addTimeline(iv, 'coding');
    addContributorDay(iv, 'coding');
  }
  for (const iv of meetingYear) {
    addTimeline(iv, 'meeting');
    addContributorDay(iv, 'meeting');
  }
  for (const iv of manualYear) {
    addTimeline(iv, 'manual');
    addContributorDay(iv, 'manual');
  }
  for (const iv of allNetCoding) {
    addTimeline(iv, 'combined');
    addContributorDay(iv, 'combined');
  }
  for (const iv of meetingYear) {
    addTimeline(iv, 'combined');
    addContributorDay(iv, 'combined');
  }
  for (const iv of allNetManual) {
    addTimeline(iv, 'combined');
    addContributorDay(iv, 'combined');
  }
  for (const iv of browsing.net) {
    addContributorDay(iv, 'browsing');
  }
  if (includeBrowsingInCombined) {
    for (const ownerId of owners) {
      const blockers = [
        ...codingYear.filter((iv) => iv.ownerId === ownerId),
        ...manualYear.filter((iv) => iv.ownerId === ownerId),
      ];
      for (const iv of subtractOverlap(
        browsing.net.filter((item) => item.ownerId === ownerId),
        blockers,
      )) {
        addTimeline(iv, 'combined');
        addContributorDay(iv, 'combined');
      }
    }
  }

  const contributorDays = [...contributorDayMap.values()]
    .map((d) => ({
      userId: d.userId,
      date: d.date,
      codingSeconds: d.coding,
      meetingSeconds: d.meeting,
      manualSeconds: d.manual,
      browsingSeconds: d.browsing,
      combinedSeconds: d.combined,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.userId.localeCompare(b.userId));

  const timeline = [...timelineMap.values()]
    .map((t) => ({
      date: t.date,
      projectId: t.projectId,
      projectName: t.projectId ? projectName.get(t.projectId) ?? 'Project' : 'Unassigned',
      codingSeconds: t.coding,
      meetingSeconds: t.meeting,
      manualSeconds: t.manual,
      combinedSeconds: t.combined,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.projectName ?? '').localeCompare(b.projectName ?? ''));

  const contributors = [...contributorMap.entries()].map(([userId, v]) => ({
    userId,
    displayName: displayName.get(userId) ?? userId,
    codingSeconds: v.coding,
    meetingSeconds: v.meeting,
    manualSeconds: v.manual,
    browsingSeconds: v.browsing,
    combinedSeconds: v.combined,
  }));

  const unassignedSeconds = projects
    .filter((p) => p.projectId === null)
    .reduce((sum, p) => sum + p.combinedSeconds, 0);

  return {
    codingSeconds,
    meetingSeconds,
    manualSeconds,
    trackedSeconds: codingSeconds + meetingSeconds + manualSeconds,
    combinedSeconds,
    projects,
    timeline,
    contributors,
    contributorDays,
    browsingSeconds: browsing.browsingSeconds,
    browsingRawSeconds: browsing.browsingRawSeconds,
    browsingEnabled: options.browsingEnabled === true,
    ...(options.includeVisitDetails === false ? {} : { browsingVisits: browsing.details }),
    unassignedSeconds,
    timeZone: zone,
    from: from.toISOString(),
    to: to.toISOString(),
  };
}

/** Excel stores durations as fraction of a 24-hour day. */
export function secondsToExcelDayFraction(seconds: number): number {
  return seconds / SECONDS_PER_DAY;
}

export function formatDurationLabel(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}