import { formatDuration } from '@runtime/tracking-core';
import type { ReportDaySlice } from '../reports/report.service';

/** Default report day boundary. Team settings can replace this for the signed-in session. */
export const REPORT_TIME_ZONE = 'Asia/Kolkata';

let activeReportTimeZone = REPORT_TIME_ZONE;

export function reportTimeZone(): string {
  return activeReportTimeZone;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) {
    return false;
  }
  try {
    Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Apply the team timezone used by day labels, greetings, and manual entry times. */
export function setActiveReportTimeZone(timeZone: string): void {
  activeReportTimeZone = isValidTimeZone(timeZone) ? timeZone : REPORT_TIME_ZONE;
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
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  const hour = map['hour'] === '24' ? 0 : Number(map['hour']);
  const asUtc = Date.UTC(
    Number(map['year']),
    Number(map['month']) - 1,
    Number(map['day']),
    hour,
    Number(map['minute']),
    Number(map['second']),
  );
  return asUtc - instant.getTime();
}

/** UTC epoch ms at 00:00 on ymd in the report timezone. Kolkata keeps the fixed +05:30 offset. */
export function zonedDayStartMs(ymd: string, timeZone = activeReportTimeZone): number {
  if (timeZone === REPORT_TIME_ZONE) {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - 5.5 * 60 * 60 * 1000;
  }
  const [y, m, d] = ymd.split('-').map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  const first = utcMidnight - tzOffsetMs(new Date(utcMidnight), timeZone);
  return utcMidnight - tzOffsetMs(new Date(first), timeZone);
}

export function zonedDayEndMs(ymd: string, timeZone = activeReportTimeZone): number {
  const [y, m, d] = ymd.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const nextYmd = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
  return zonedDayStartMs(nextYmd, timeZone) - 1;
}

/** Local clock time in the report zone, as YYYY-MM-DD and HH:mm. */
export function zonedParts(ms: number, timeZone = activeReportTimeZone): { ymd: string; hm: string } {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const map: Record<string, string> = {};
  for (const part of dtf.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  const hour = map['hour'] === '24' ? '00' : map['hour'];
  return {
    ymd: `${map['year']}-${map['month']}-${map['day']}`,
    hm: `${hour}:${map['minute']}`,
  };
}

/** UTC ms for a report-zone wall clock time on a calendar day. */
export function zonedDateTimeMs(ymd: string, hm: string, timeZone = activeReportTimeZone): number {
  const [hh, mm] = hm.split(':').map(Number);
  return zonedDayStartMs(ymd, timeZone) + ((hh * 60 + mm) * 60_000);
}

export interface TimeTotals {
  coding: number;
  meeting: number;
  combined: number;
}

export interface ProjectTotal {
  key: string;
  label: string;
  combined: number;
}

const ZERO: TimeTotals = { coding: 0, meeting: 0, combined: 0 };

export function ymdInReportZone(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: activeReportTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function shiftYmd(ymd: string, days: number): string {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** 0 = Monday … 6 = Sunday, matching the Monday-first weeks used by reports. */
export function mondayIndex(ymd: string): number {
  return (new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7;
}

export function sumTimeline(rows: readonly ReportDaySlice[]): TimeTotals {
  return rows.reduce<TimeTotals>(
    (acc, row) => ({
      coding: acc.coding + row.codingSeconds,
      meeting: acc.meeting + row.meetingSeconds,
      combined: acc.combined + (row.combinedSeconds ?? 0),
    }),
    { ...ZERO },
  );
}

export function totalsByDate(rows: readonly ReportDaySlice[]): Map<string, TimeTotals> {
  const map = new Map<string, TimeTotals>();
  for (const row of rows) {
    const current = map.get(row.date) ?? { ...ZERO };
    map.set(row.date, {
      coding: current.coding + row.codingSeconds,
      meeting: current.meeting + row.meetingSeconds,
      combined: current.combined + (row.combinedSeconds ?? 0),
    });
  }
  return map;
}

/** Combined time with meeting overlap removed, i.e. time spent coding and not in a meeting. */
export function netCodingSeconds(totals: TimeTotals): number {
  return Math.max(0, totals.combined - totals.meeting);
}

function normalizeProjectLabel(label: string): string {
  return label.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/** Short stable label when two projects share a name and neither has a distinct alias. */
export function shortProjectId(id: string): string {
  if (!id || id === 'unassigned') {
    return 'Unassigned';
  }
  return id.replace(/-/g, '').slice(0, 8);
}

/**
 * Second line for rows that share a display name.
 * Prefers a repo-style alias (`owner/name`), then any other alias, then a short id.
 * The same project id repeated across days counts once.
 */
export function hintForDuplicateLabels(
  rows: readonly { id: string; label: string }[],
  aliasesById: ReadonlyMap<string, readonly string[]> = new Map(),
): Map<string, string> {
  const idsByLabel = new Map<string, Set<string>>();
  const labelById = new Map<string, string>();
  for (const row of rows) {
    const key = normalizeProjectLabel(row.label);
    if (!key) {
      continue;
    }
    const ids = idsByLabel.get(key) ?? new Set<string>();
    ids.add(row.id);
    idsByLabel.set(key, ids);
    labelById.set(row.id, row.label);
  }

  const hints = new Map<string, string>();
  for (const [key, ids] of idsByLabel) {
    if (ids.size < 2) {
      continue;
    }
    for (const id of ids) {
      const label = labelById.get(id) ?? '';
      const distinct = (aliasesById.get(id) ?? [])
        .map((alias) => alias.trim())
        .filter((alias) => alias && normalizeProjectLabel(alias) !== key && normalizeProjectLabel(alias) !== normalizeProjectLabel(label));
      const repo = distinct.find((alias) => alias.includes('/')) ?? distinct[0];
      hints.set(id, repo ?? shortProjectId(id));
    }
  }
  return hints;
}

export function projectTotals(rows: readonly ReportDaySlice[]): ProjectTotal[] {
  const map = new Map<string, ProjectTotal>();
  for (const row of rows) {
    const key = row.projectId ?? 'unassigned';
    const current = map.get(key) ?? { key, label: row.projectName, combined: 0 };
    current.combined += row.combinedSeconds ?? 0;
    map.set(key, current);
  }
  return [...map.values()].sort((a, b) => b.combined - a.combined);
}

export function share(part: number, total: number): number {
  return total > 0 ? part / total : 0;
}

export function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - Date.parse(iso));
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return `${days} d ago`;
  }
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: activeReportTimeZone,
    day: 'numeric',
    month: 'short',
  }).format(new Date(iso));
}

/** Human label for a report-zone calendar day, e.g. "8 Dec 2026". */
export function formatYmd(ymd: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${ymd}T00:00:00Z`));
}

/** Start of the 5-week contribution window: the Monday four weeks before this one, clamped to 1 January. */
export function heatmapWindowStart(todayYmd: string): string {
  const monday = shiftYmd(todayYmd, -mondayIndex(todayYmd));
  const start = shiftYmd(monday, -28);
  const yearStart = `${todayYmd.slice(0, 4)}-01-01`;
  return start < yearStart ? yearStart : start;
}

export function greetingFor(date: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: activeReportTimeZone, hour: 'numeric', hourCycle: 'h23' }).format(date),
  );
  if (hour < 12) {
    return 'Good morning';
  }
  if (hour < 17) {
    return 'Good afternoon';
  }
  return 'Good evening';
}

export { formatDuration };
