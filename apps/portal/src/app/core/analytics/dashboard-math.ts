import { formatDuration } from '@runtime/tracking-core';
import type { ReportDaySlice } from '../reports/report.service';

/** Report day boundaries and "today" are always evaluated in the report time zone. */
export const REPORT_TIME_ZONE = 'Asia/Kolkata';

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
    timeZone: REPORT_TIME_ZONE,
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
    timeZone: REPORT_TIME_ZONE,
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
    new Intl.DateTimeFormat('en-GB', { timeZone: REPORT_TIME_ZONE, hour: 'numeric', hourCycle: 'h23' }).format(date),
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
