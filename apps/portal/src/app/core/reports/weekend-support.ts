/**
 * Pure Asia/Kolkata weekend support helpers (Saturday 00:00 through Monday 00:00 IST,
 * Monday 00:00 excluded). No Angular, network, or relative imports so all boundary rules
 * are directly unit-tested under both Node and Angular.
 */

const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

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
  return `${MONTHS[(m ?? 1) - 1]} ${Number(d)}`;
}

export interface IstWeekendBounds {
  /** Saturday YYYY-MM-DD in Asia/Kolkata. */
  saturday: string;
  /** Sunday YYYY-MM-DD in Asia/Kolkata. */
  sunday: string;
  fromIso: string;
  toIso: string;
  year: number;
  label: string;
  isCurrentWeekend: boolean;
}

export interface WeekendMemberRow {
  userId: string;
  displayName: string;
  saturdaySeconds: number;
  sundaySeconds: number;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds: number;
  combinedSeconds: number;
}

export interface WeekendReportLike {
  contributors?: ReadonlyArray<{
    userId: string;
    displayName: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds?: number;
    combinedSeconds: number;
  }>;
  contributorDays?: ReadonlyArray<{
    userId: string;
    date: string;
    codingSeconds: number;
    meetingSeconds: number;
    manualSeconds?: number;
    combinedSeconds: number;
  }>;
}

/** Calendar day (YYYY-MM-DD) in Asia/Kolkata for a UTC epoch ms timestamp. */
export function kolkataYmdFromMs(ms: number): string {
  const local = new Date(ms + KOLKATA_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, '0');
  const d = String(local.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** True when YYYY-MM-DD is Saturday (6) or Sunday (0). */
export function isIstWeekend(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 6 || day === 0;
}

/** True when epoch ms falls in Saturday 00:00 through Sunday 23:59:59.999 Asia/Kolkata (Monday 00:00 excluded). */
export function isIstWeekendAt(ms: number): boolean {
  return isIstWeekend(kolkataYmdFromMs(ms));
}

/**
 * Computes elapsed weekday-only milliseconds between `startMs` and `endMs` in Asia/Kolkata,
 * excluding Saturday 00:00 through Monday 00:00 IST.
 */
export function weekdayElapsedMs(startMs: number, endMs: number): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }
  let total = 0;
  let cursor = startMs;
  while (cursor < endMs) {
    const ymd = kolkataYmdFromMs(cursor);
    const nextYmd = shiftYmdDate(ymd, 1);
    const [ny, nm, nd] = nextYmd.split('-').map(Number);
    const dayEndMs = Date.UTC(ny, nm - 1, nd) - KOLKATA_OFFSET_MS;
    const segEnd = Math.min(endMs, dayEndMs);
    if (!isIstWeekend(ymd) && segEnd > cursor) {
      total += segEnd - cursor;
    }
    cursor = segEnd;
  }
  return total;
}

/**
 * Returns the Saturday–Sunday bounds for the week containing `anchorYmd`.
 * `toIso` uses 23:59:59.999+05:30 which `report-engine` treats as exclusive Monday 00:00+05:30.
 */
export function istWeekendBounds(anchorYmd: string, todayYmd: string): IstWeekendBounds {
  const monday = mondayOfIstWeek(anchorYmd);
  const saturday = shiftYmdDate(monday, 5);
  const sunday = shiftYmdDate(monday, 6);
  const currentSaturday = shiftYmdDate(mondayOfIstWeek(todayYmd), 5);
  const satYear = Number(saturday.slice(0, 4));
  const sunYear = Number(sunday.slice(0, 4));
  const label =
    satYear === sunYear
      ? `${formatShortDate(saturday)} – ${formatShortDate(sunday)}, ${sunYear}`
      : `${formatShortDate(saturday)}, ${satYear} – ${formatShortDate(sunday)}, ${sunYear}`;

  return {
    saturday,
    sunday,
    fromIso: `${saturday}T00:00:00+05:30`,
    toIso: `${sunday}T23:59:59.999+05:30`,
    year: sunYear,
    label,
    isCurrentWeekend: saturday === currentSaturday && isIstWeekend(todayYmd),
  };
}

/**
 * Returns the most relevant recent weekends first:
 * - On Saturday/Sunday: starts with this weekend, then prior weekends.
 * - On Monday–Friday: starts with the most recently completed weekend (last Sat–Sun).
 */
export function recentIstWeekends(todayYmd: string, count = 6): IstWeekendBounds[] {
  const currentMonday = mondayOfIstWeek(todayYmd);
  const firstAnchor = isIstWeekend(todayYmd) ? currentMonday : shiftYmdDate(currentMonday, -7);
  const weekends: IstWeekendBounds[] = [];
  for (let i = 0; i < count; i += 1) {
    weekends.push(istWeekendBounds(shiftYmdDate(firstAnchor, -7 * i), todayYmd));
  }
  return weekends;
}

/**
 * Aggregates per-member weekend support rows (Saturday vs Sunday + combined) from a report payload.
 * Uses `contributorDays` when present and falls back to `contributors` if an older backend omits it.
 */
export function buildWeekendMemberRows(
  payload: WeekendReportLike | null,
  bounds: IstWeekendBounds,
): WeekendMemberRow[] {
  if (!payload) {
    return [];
  }
  const contributors = payload.contributors ?? [];
  const names = new Map(contributors.map((c) => [c.userId, c.displayName]));
  const satByUser = new Map<string, number>();
  const sunByUser = new Map<string, number>();

  for (const day of payload.contributorDays ?? []) {
    if (day.date === bounds.saturday) {
      satByUser.set(day.userId, (satByUser.get(day.userId) ?? 0) + day.combinedSeconds);
    } else if (day.date === bounds.sunday) {
      sunByUser.set(day.userId, (sunByUser.get(day.userId) ?? 0) + day.combinedSeconds);
    }
  }

  return contributors
    .filter((c) => c.combinedSeconds > 0)
    .map((c) => ({
      userId: c.userId,
      displayName: names.get(c.userId) ?? c.displayName,
      saturdaySeconds: satByUser.get(c.userId) ?? 0,
      sundaySeconds: sunByUser.get(c.userId) ?? 0,
      codingSeconds: c.codingSeconds,
      meetingSeconds: c.meetingSeconds,
      manualSeconds: c.manualSeconds ?? 0,
      combinedSeconds: c.combinedSeconds,
    }))
    .sort((a, b) => b.combinedSeconds - a.combinedSeconds || a.displayName.localeCompare(b.displayName));
}
