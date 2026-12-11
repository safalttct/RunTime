/**
 * Pure helpers for:
 * - Feature 4: Manual Work Entries overlap preview & Asia/Kolkata midnight crossing detection
 * - Feature 5: Project Effort Trends (weekly buckets, partial current week, 6-month retention cutoff)
 */

const TREND_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function shiftYmdDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function mondayOfIstWeek(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offset = weekday === 0 ? -6 : 1 - weekday;
  return shiftYmdDate(ymd, offset);
}

function formatShortDate(ymd: string): string {
  const [, m, d] = ymd.split('-').map(Number);
  return `${TREND_MONTHS[(m ?? 1) - 1]} ${Number(d)}`;
}

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

export interface ManualOverlapPreview {
  entrySeconds: number;
  overlapSeconds: number;
  netAddedSeconds: number;
  combinedWithExistingSeconds: number;
  crossesMidnightIst: boolean;
}

export interface TrendDaySlice {
  date: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  combinedSeconds?: number;
}

export interface ProjectEffortWeek {
  weekStart: string;
  weekEnd: string;
  label: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds: number;
  combinedSeconds: number;
  partial: boolean;
  unavailable: boolean;
}

const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function ymdIstFromMs(ms: number): string {
  const dt = new Date(ms + KOLKATA_OFFSET_MS);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function mergeSpans(spans: readonly TimeSpan[]): TimeSpan[] {
  const valid = spans.filter((s) => s.endMs > s.startMs).sort((a, b) => a.startMs - b.startMs);
  if (valid.length === 0) return [];
  const merged: TimeSpan[] = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i += 1) {
    const cur = valid[i];
    const last = merged[merged.length - 1];
    if (cur.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cur.endMs);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Computes exact overlap between a candidate manual entry and existing recorded intervals
 * (coding, meeting, or other manual entries) before saving.
 * Example: coding 14:00-14:30 (30m) + manual 14:20-14:40 (20m) -> overlap 10m, netAdded 10m, combined 40m.
 */
export function previewManualOverlap(
  candidateStartMs: number,
  candidateEndMs: number,
  existingSpans: readonly TimeSpan[],
): ManualOverlapPreview {
  if (!Number.isFinite(candidateStartMs) || !Number.isFinite(candidateEndMs) || candidateEndMs <= candidateStartMs) {
    return {
      entrySeconds: 0,
      overlapSeconds: 0,
      netAddedSeconds: 0,
      combinedWithExistingSeconds: 0,
      crossesMidnightIst: false,
    };
  }

  const entrySeconds = Math.round((candidateEndMs - candidateStartMs) / 1000);
  const mergedExisting = mergeSpans(existingSpans);

  let overlapMs = 0;
  let existingTotalMs = 0;
  for (const span of mergedExisting) {
    existingTotalMs += span.endMs - span.startMs;
    const s = Math.max(candidateStartMs, span.startMs);
    const e = Math.min(candidateEndMs, span.endMs);
    if (e > s) {
      overlapMs += e - s;
    }
  }

  const overlapSeconds = Math.round(overlapMs / 1000);
  const netAddedSeconds = Math.max(0, entrySeconds - overlapSeconds);
  const combinedWithExistingSeconds = Math.round(existingTotalMs / 1000) + netAddedSeconds;
  const crossesMidnightIst = ymdIstFromMs(candidateStartMs) !== ymdIstFromMs(candidateEndMs - 1);

  return {
    entrySeconds,
    overlapSeconds,
    netAddedSeconds,
    combinedWithExistingSeconds,
    crossesMidnightIst,
  };
}

/**
 * Computes the 6-month retention cutoff date (YYYY-MM-DD in Asia/Kolkata) matching
 * public.purge_stale_work_data() (interval '6 months').
 */
export function retentionCutoffYmd(todayYmd: string, retentionMonths = 6): string {
  const [y, m, d] = todayYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 - retentionMonths, d));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Builds Monday-Sunday weekly trend rows for a single project ID.
 * Marks the current week as `partial: true` and any week ending before the retained history
 * cutoff as `unavailable: true`.
 */
export function buildProjectEffortTrend(
  timeline: readonly TrendDaySlice[],
  todayYmd: string,
  weekCount = 12,
  retentionMonths = 6,
): ProjectEffortWeek[] {
  const currentMonday = mondayOfIstWeek(todayYmd);
  const cutoff = retentionCutoffYmd(todayYmd, retentionMonths);

  const byWeek = new Map<
    string,
    { coding: number; meeting: number; manual: number; combined: number }
  >();
  for (const row of timeline) {
    const wk = mondayOfIstWeek(row.date);
    const cur = byWeek.get(wk) ?? { coding: 0, meeting: 0, manual: 0, combined: 0 };
    cur.coding += row.codingSeconds;
    cur.meeting += row.meetingSeconds;
    cur.manual += row.manualSeconds ?? 0;
    cur.combined += row.combinedSeconds ?? row.codingSeconds + row.meetingSeconds + (row.manualSeconds ?? 0);
    byWeek.set(wk, cur);
  }

  const weeks: ProjectEffortWeek[] = [];
  for (let i = weekCount - 1; i >= 0; i -= 1) {
    const weekStart = shiftYmdDate(currentMonday, -7 * i);
    const weekEnd = shiftYmdDate(weekStart, 6);
    const totals = byWeek.get(weekStart) ?? { coding: 0, meeting: 0, manual: 0, combined: 0 };
    weeks.push({
      weekStart,
      weekEnd,
      label: `${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}`,
      codingSeconds: totals.coding,
      meetingSeconds: totals.meeting,
      manualSeconds: totals.manual,
      combinedSeconds: totals.combined,
      partial: weekStart === currentMonday,
      unavailable: weekEnd < cutoff,
    });
  }
  return weeks;
}
