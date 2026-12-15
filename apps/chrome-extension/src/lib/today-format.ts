export const DEFAULT_REPORT_TIME_ZONE = 'Asia/Kolkata';

export interface CachedTodaySummary {
  ownerUserId: string;
  date: string;
  timeZone: string;
  /** Meeting seconds for the report day. Coding time is not included. */
  meetingSeconds: number;
  syncedAt: string;
}

export interface TodaySummaryView {
  meetingSeconds: number | null;
  stale: boolean;
  syncedAt?: string;
}

/**
 * Format Today's logged duration per popup spec:
 * "0 mins", "1 min", "28 mins", "1 hr", "1 hr 1 min", "1 hr 28 mins".
 * Reserves "0 mins" for a confirmed zero; returns "—" when unavailable.
 */
export function formatTodayDuration(totalSeconds: number | null | undefined): string {
  if (
    totalSeconds === null ||
    totalSeconds === undefined ||
    !Number.isFinite(totalSeconds) ||
    totalSeconds < 0
  ) {
    return '—';
  }
  const totalMinutes = Math.floor(Math.floor(totalSeconds) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) {
    return mins === 1 ? '1 min' : `${mins} mins`;
  }
  const hrLabel = hours === 1 ? '1 hr' : `${hours} hrs`;
  if (mins === 0) {
    return hrLabel;
  }
  const minLabel = mins === 1 ? '1 min' : `${mins} mins`;
  return `${hrLabel} ${minLabel}`;
}

/** YYYY-MM-DD for `now` in the report time zone (defaults to Asia/Kolkata). */
export function todayDateInTimeZone(
  timeZone = DEFAULT_REPORT_TIME_ZONE,
  now: Date = new Date(),
): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? '';
    const m = parts.find((p) => p.type === 'month')?.value ?? '';
    const d = parts.find((p) => p.type === 'day')?.value ?? '';
    if (y && m && d) {
      return `${y}-${m}-${d}`;
    }
  } catch {
    // Fall back to UTC date string if Intl zone is unavailable.
  }
  return now.toISOString().slice(0, 10);
}

/**
 * Resolve the cached Today summary for display (e.g. offline fallback).
 * Returns null meetingSeconds if the cache is missing or from a prior local date.
 */
export function resolveCachedTodaySummary(
  cached: CachedTodaySummary | undefined,
  stale: boolean,
  now: Date = new Date(),
): TodaySummaryView {
  if (!cached || !Number.isFinite(cached.meetingSeconds) || cached.meetingSeconds < 0) {
    return { meetingSeconds: null, stale: false };
  }
  const tz = cached.timeZone || DEFAULT_REPORT_TIME_ZONE;
  const expectedDate = todayDateInTimeZone(tz, now);
  if (cached.date !== expectedDate) {
    return { meetingSeconds: null, stale: false };
  }
  return {
    meetingSeconds: Math.max(0, Math.floor(cached.meetingSeconds)),
    stale,
    syncedAt: cached.syncedAt,
  };
}
