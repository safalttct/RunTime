export const REPORT_TIME_ZONE = 'Asia/Kolkata';
/**
 * Focused idle / gap limit between heartbeats (5 minutes).
 * Matches packages/tracking-core interval-engine CODING_GAP_SECONDS.
 */
export const CODING_GAP_SECONDS = 5 * 60;
/**
 * Finalized reports never invent idle tail after the last evidence (0 seconds).
 * Matches packages/tracking-core interval-engine TAIL_CREDIT_SECONDS.
 */
export const TAIL_CREDIT_SECONDS = 0;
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
  /** Optional; used to distinguish human vs agent/operation time when present. */
  language?: string | null;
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

type TimedInterval = {
  startMs: number;
  endMs: number;
  ownerId: string;
  projectId: string | null;
  kind: 'coding' | 'meeting' | 'manual';
  /** Present on coding intervals when language/session_id encodes human vs operation. */
  sessionKind?: 'human' | 'agent' | 'operation';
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
    /** Human-track coding seconds within this project (when language/session kind is known). */
    humanCodingSeconds?: number;
    /** Agent/build/test operation coding seconds within this project. */
    operationCodingSeconds?: number;
    /** Successful local commits in range. Do not add minutes. */
    commitCount?: number;
    /** Successful pushes that advanced a remote. Do not add minutes. */
    pushCount?: number;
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
    combinedSeconds: number;
  }[];
  contributorDays?: {
    userId: string;
    date: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds: number;
    combinedSeconds: number;
  }[];
  unassignedSeconds: number;
  timeZone: string;
  from: string;
  to: string;
  /** Active browsing inside the report window. Kept out of combinedSeconds. */
  browsingSeconds?: number;
  browsingDomains?: { domain: string; seconds: number }[];
};

export type BrowsingVisitRow = {
  owner_user_id: string;
  started_at: string;
  ended_at: string;
  domain: string;
  sanitized_url?: string | null;
};

/** Keep an explicit port. Older rows stored the hostname only; recover it from the address. */
export function browsingOriginLabel(domain: string, sanitizedUrl?: string | null): string {
  const stored = domain.trim();
  if (sanitizedUrl) {
    try {
      const url = new URL(sanitizedUrl);
      const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '').replace(/^\[|\]$/g, '');
      if (hostname) {
        if (!url.port) return hostname;
        return hostname.includes(':') ? `[${hostname}]:${url.port}` : `${hostname}:${url.port}`;
      }
    } catch {
      // Keep the stored domain when the address cannot be parsed.
    }
  }
  return stored || 'Unknown';
}

/** Clip visits to the report window and total them by domain. */
export function summarizeBrowsing(
  visits: readonly BrowsingVisitRow[],
  from: Date,
  to: Date,
): { browsingSeconds: number; browsingDomains: { domain: string; seconds: number }[] } {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const byDomain = new Map<string, number>();
  for (const visit of visits) {
    const start = Math.max(Date.parse(visit.started_at), fromMs);
    const end = Math.min(Date.parse(visit.ended_at), toMs);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const domain = browsingOriginLabel(visit.domain, visit.sanitized_url);
    const seconds = Math.round((end - start) / 1000);
    byDomain.set(domain, (byDomain.get(domain) ?? 0) + seconds);
  }
  const browsingDomains = [...byDomain.entries()]
    .map(([domain, seconds]) => ({ domain, seconds }))
    .sort((a, b) => b.seconds - a.seconds || a.domain.localeCompare(b.domain));
  return {
    browsingSeconds: browsingDomains.reduce((sum, row) => sum + row.seconds, 0),
    browsingDomains,
  };
}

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
    sessionKind: row.sessionKind,
  });
}

function isGitMilestone(type: string): boolean {
  return type === 'git_commit' || type === 'git_push';}

/** Count git milestones per project. Never contributes coding seconds. */
export function countGitMilestones(
  events: EventRow[],
  adjustments: AdjRow[],
  from: Date,
  to: Date,
  projectFilter?: string,
): Map<string, { commits: number; pushes: number }> {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const counts = new Map<string, { commits: number; pushes: number }>();
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.source !== 'editor' || !isGitMilestone(ev.type)) continue;
    const at = Date.parse(ev.occurred_at);
    if (!Number.isFinite(at) || at < fromMs || at > toMs) continue;
    const dedupe = `${ev.owner_user_id}:${ev.id}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const projectId = applyAdjustments(ev.project_id, new Date(at), ev.owner_user_id, adjustments);
    if (projectFilter && projectId !== projectFilter) continue;
    const key = projectId ?? 'unassigned';
    const row = counts.get(key) ?? { commits: 0, pushes: 0 };
    if (ev.type === 'git_commit') row.commits += 1;
    if (ev.type === 'git_push') row.pushes += 1;
    counts.set(key, row);
  }
  return counts;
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
    // Git milestones are markers only — never start or extend coding intervals.
    if (isGitMilestone(ev.type)) continue;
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
        if (next.type === 'context_stop') {
          // Closed session: credit exactly until the stop stamp (collectors stamp lastActivityAt).
          endMs = nextMs;
        } else if (seconds <= CODING_GAP_SECONDS) {
          // Within focused gap: credit full span between heartbeats.
          endMs = nextMs;
        } else {
          // Beyond gap: no invented idle tail in finalized reports.
          endMs = startMs + TAIL_CREDIT_SECONDS * 1000;
        }
      } else {
        // Open / crash / in-flight: bound strictly to last evidence (0s tail).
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
        sessionKind: sessionKindFromEvent(cur),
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
    // Keep human vs agent/operation separate so both can contribute to a project
    // while remaining distinguishable in humanCodingSeconds / operationCodingSeconds.
    const key = `${iv.ownerId}:${iv.kind}:${iv.projectId ?? ''}:${iv.sessionKind ?? ''}`;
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
 * Union overlapping intervals per owner across projects/devices so each elapsed
 * second counts once in the member's combined total. Per-project totals keep
 * their own unions (see mergeOverlapping) so concurrent project effort is preserved.
 */
function unionIntervalsPerOwner(intervals: TimedInterval[]): TimedInterval[] {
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

/** @deprecated Use unionIntervalsPerOwner. Kept as alias for meeting call sites. */
function mergeMeetingUnionPerOwner(intervals: TimedInterval[]): TimedInterval[] {
  return unionIntervalsPerOwner(intervals);
}

function sessionKindFromEvent(ev: EventRow): 'human' | 'agent' | 'operation' {
  const language = (ev.language ?? '').toLowerCase();
  if (language === 'cursor-agent' || language.endsWith('-agent')) return 'agent';
  if (language.endsWith('-op') || language === 'build' || language === 'test') return 'operation';
  const sid = ev.session_id ?? '';
  if (sid.includes(':agent:') || sid.includes('_agent_') || /:agent(?:$|:)/.test(sid)) return 'agent';
  if (sid.includes(':op:') || sid.includes('_op_') || /:op(?:$|:)/.test(sid)) return 'operation';
  return 'human';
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
        sessionKind: item.sessionKind,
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
        sessionKind: iv.sessionKind,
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
): ReportPayload {
  const zone = isValidTimeZone(timeZone) ? timeZone : REPORT_TIME_ZONE;
  let codingRaw = buildEditorIntervals(events, adjustments, projectFilter);
  let meetingRaw = buildMeetIntervals(events, adjustments, projectFilter);
  let manualRaw = buildManualIntervals(manualEntries, projectFilter);

  if (sourceFilter === 'editor') {
    meetingRaw = [];
    manualRaw = [];
  } else if (sourceFilter === 'meet') {
    codingRaw = [];
    manualRaw = [];
  } else if (sourceFilter === 'manual' || sourceFilter === 'browsing') {
    codingRaw = [];
    meetingRaw = [];
    manualRaw = sourceFilter === 'browsing' ? [] : manualRaw;
  }

  // Per-project unions keep concurrent multi-project effort. Cross-project unions
  // (below) count each elapsed second once for the member's combined total.
  codingRaw = mergeOverlapping(codingRaw);
  meetingRaw = mergeMeetingUnionPerOwner(mergeOverlapping(meetingRaw));
  manualRaw = mergeOverlapping(manualRaw);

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

  /** Per-project coding intervals (overlaps across projects preserved). */
  const codingYear = scopeToRange(codingRaw);
  /** Cross-project union: each elapsed second once for member totals. */
  const codingYearUnion = scopeToRange(unionIntervalsPerOwner(codingRaw));
  const meetingYear = scopeToRange(meetingRaw);
  const manualYear = scopeToRange(manualRaw);
  const manualYearUnion = scopeToRange(unionIntervalsPerOwner(manualRaw));

  const netCodingByOwner = new Map<string, TimedInterval[]>();
  const netManualByOwner = new Map<string, TimedInterval[]>();
  const owners = new Set(
    [...codingYearUnion, ...meetingYear, ...manualYearUnion].map((iv) => iv.ownerId),
  );

  for (const ownerId of owners) {
    const coding = codingYearUnion.filter((iv) => iv.ownerId === ownerId);
    const meetings = meetingYear.filter((iv) => iv.ownerId === ownerId);
    const manual = manualYearUnion.filter((iv) => iv.ownerId === ownerId);
    netCodingByOwner.set(ownerId, subtractOverlap(coding, meetings));
    netManualByOwner.set(ownerId, subtractOverlap(manual, [...meetings, ...coding]));
  }

  const allNetCoding = [...netCodingByOwner.values()].flat();
  const allNetManual = [...netManualByOwner.values()].flat();

  const codingSeconds = sumSeconds(codingYearUnion);
  const meetingSeconds = sumSeconds(meetingYear);
  const manualSeconds = sumSeconds(manualYearUnion);

  let combinedSeconds = 0;
  const contributorMap = new Map<
    string,
    { coding: number; meeting: number; manual: number; combined: number }
  >();

  for (const ownerId of owners) {
    const cSec = sumSeconds(codingYearUnion.filter((iv) => iv.ownerId === ownerId));
    const mSec = sumSeconds(meetingYear.filter((iv) => iv.ownerId === ownerId));
    const manSec = sumSeconds(manualYearUnion.filter((iv) => iv.ownerId === ownerId));
    const nSec = sumSeconds(netCodingByOwner.get(ownerId) ?? []);
    const nManSec = sumSeconds(netManualByOwner.get(ownerId) ?? []);
    const combined = nSec + mSec + nManSec;
    combinedSeconds += combined;
    contributorMap.set(ownerId, { coding: cSec, meeting: mSec, manual: manSec, combined });
  }

  const projectKey = (ownerId: string, projectId: string | null) =>
    `${ownerId}:${projectId ?? 'unassigned'}`;

  const codingByProj = new Map<string, number>();
  const humanCodingByProj = new Map<string, number>();
  const operationCodingByProj = new Map<string, number>();
  const meetingByProj = new Map<string, number>();
  const manualByProj = new Map<string, number>();
  const combinedByProj = new Map<string, number>();

  for (const iv of codingYear) {
    const key = projectKey(iv.ownerId, iv.projectId);
    codingByProj.set(key, (codingByProj.get(key) ?? 0) + durationMs(iv) / 1000);
    const sk = iv.sessionKind ?? 'human';
    if (sk === 'human') {
      humanCodingByProj.set(key, (humanCodingByProj.get(key) ?? 0) + durationMs(iv) / 1000);
    } else {
      operationCodingByProj.set(key, (operationCodingByProj.get(key) ?? 0) + durationMs(iv) / 1000);
    }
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

  const gitByProject = countGitMilestones(events, adjustments, from, to, projectFilter);

  const projectIds = new Set<string | null>();
  for (const key of new Set([...codingByProj.keys(), ...meetingByProj.keys(), ...manualByProj.keys()])) {
    const pid = key.split(':').slice(1).join(':');
    projectIds.add(pid === 'unassigned' ? null : pid);
  }
  for (const key of gitByProject.keys()) {
    projectIds.add(key === 'unassigned' ? null : key);
  }

  const projects = [...projectIds].map((projectUuid) => {
    let coding = 0;
    let humanCoding = 0;
    let operationCoding = 0;
    let meeting = 0;
    let manual = 0;
    let combined = 0;
    for (const [key, sec] of codingByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) coding += sec;
    }
    for (const [key, sec] of humanCodingByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) humanCoding += sec;
    }
    for (const [key, sec] of operationCodingByProj) {
      const pid = key.split(':').slice(1).join(':');
      const id = pid === 'unassigned' ? null : pid;
      if (id === projectUuid) operationCoding += sec;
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
    const git = gitByProject.get(projectUuid ?? 'unassigned') ?? { commits: 0, pushes: 0 };
    return {
      projectId: projectUuid,
      projectName: projectUuid ? projectName.get(projectUuid) ?? 'Project' : 'Unassigned',
      codingSeconds: coding,
      meetingSeconds: meeting,
      manualSeconds: manual,
      combinedSeconds: combined,
      humanCodingSeconds: humanCoding,
      operationCodingSeconds: operationCoding,
      commitCount: git.commits,
      pushCount: git.pushes,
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
    { userId: string; date: string; coding: number; meeting: number; manual: number; combined: number }
  >();

  const addContributorDay = (iv: TimedInterval, field: 'coding' | 'meeting' | 'manual' | 'combined') => {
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
        combined: 0,
      };
      row[field] += durationMs(part) / 1000;
      contributorDayMap.set(cKey, row);
    }
  };

  for (const iv of codingYear) {
    addTimeline(iv, 'coding');
  }
  for (const iv of codingYearUnion) {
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

  const contributorDays = [...contributorDayMap.values()]
    .map((d) => ({
      userId: d.userId,
      date: d.date,
      codingSeconds: d.coding,
      meetingSeconds: d.meeting,
      manualSeconds: d.manual,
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