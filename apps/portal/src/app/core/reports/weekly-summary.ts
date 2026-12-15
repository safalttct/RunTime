/**
 * Pure Monday-Sunday Asia/Kolkata weekly summary helpers and WhatsApp formatter.
 * No Angular or network imports so all formatting and date-boundary rules are unit-tested directly.
 */

export interface IstWeekBounds {
  /** Monday YYYY-MM-DD in Asia/Kolkata. */
  weekStart: string;
  /** Sunday YYYY-MM-DD in Asia/Kolkata. */
  weekEnd: string;
  fromIso: string;
  toIso: string;
  year: number;
  label: string;
  isCurrentWeek: boolean;
}

export interface WeeklyProjectSummaryRow {
  projectId: string | null;
  projectName: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds: number;
  combinedSeconds: number;
  commitCount?: number;
  pushCount?: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function shiftYmdDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function mondayOfIstWeek(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offset = weekday === 0 ? -6 : 1 - weekday;
  return shiftYmdDate(ymd, offset);
}

export function formatShortDate(ymd: string): string {
  const [, m, d] = ymd.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${Number(d)}`;
}

export function istWeekBounds(weekStartYmd: string, todayYmd: string): IstWeekBounds {
  const monday = mondayOfIstWeek(weekStartYmd);
  const sunday = shiftYmdDate(monday, 6);
  const currentMonday = mondayOfIstWeek(todayYmd);
  const startYear = Number(monday.slice(0, 4));
  const endYear = Number(sunday.slice(0, 4));
  const label =
    startYear === endYear
      ? `${formatShortDate(monday)} – ${formatShortDate(sunday)}, ${endYear}`
      : `${formatShortDate(monday)}, ${startYear} – ${formatShortDate(sunday)}, ${endYear}`;

  return {
    weekStart: monday,
    weekEnd: sunday,
    fromIso: `${monday}T00:00:00+05:30`,
    toIso: `${sunday}T23:59:59.999+05:30`,
    year: endYear,
    label,
    isCurrentWeek: monday === currentMonday,
  };
}

/** Returns current week first followed by `count - 1` previous Monday-Sunday weeks. */
export function recentIstWeeks(todayYmd: string, count = 8): IstWeekBounds[] {
  const currentMonday = mondayOfIstWeek(todayYmd);
  const weeks: IstWeekBounds[] = [];
  for (let i = 0; i < count; i += 1) {
    weeks.push(istWeekBounds(shiftYmdDate(currentMonday, -7 * i), todayYmd));
  }
  return weeks;
}

export function formatHoursMinutes(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return minutes === 0 ? `${hours}h` : `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/** One-line project share detail, e.g. "4h 20m coding · 3 commits · 1 push · 42%". */
export function projectShareDetail(
  row: {
    codingSeconds: number;
    combinedSeconds: number;
    commitCount?: number;
    pushCount?: number;
  },
  fractionLabel: string,
): string {
  const parts: string[] = [];
  if (row.codingSeconds > 0) {
    parts.push(`${formatHoursMinutes(row.codingSeconds)} coding`);
  } else {
    parts.push(formatHoursMinutes(row.combinedSeconds));
  }
  const commits = row.commitCount ?? 0;
  const pushes = row.pushCount ?? 0;
  if (commits > 0) parts.push(`${commits} commit${commits === 1 ? '' : 's'}`);
  if (pushes > 0) parts.push(`${pushes} push${pushes === 1 ? '' : 'es'}`);
  parts.push(fractionLabel);
  return parts.join(' · ');
}

/**
 * Formats the Friday Work Summary for WhatsApp using the exact same filtered report payload
 * as Excel and PDF exports so equivalent totals agree.
 */
export function formatWhatsAppSummary(input: {
  weekLabel: string;
  memberName?: string;
  rows: readonly WeeklyProjectSummaryRow[];
  notesByProjectKey: ReadonlyMap<string, string>;
  totalCombinedSeconds: number;
}): string {
  const lines: string[] = [];
  const header = input.memberName
    ? `Weekly Summary (${input.weekLabel}) — ${input.memberName}`
    : `Weekly Summary (${input.weekLabel})`;
  lines.push(header);
  lines.push('');

  const activeRows = input.rows.filter(
    (r) => r.combinedSeconds > 0 || (r.commitCount ?? 0) > 0 || (r.pushCount ?? 0) > 0,
  );
  if (activeRows.length === 0) {
    lines.push('No tracked work recorded for this week.');
  } else {
    for (const row of activeRows) {
      const parts: string[] = [];
      if (row.codingSeconds > 0) parts.push(`${formatHoursMinutes(row.codingSeconds)} coding`);
      if (row.meetingSeconds > 0) parts.push(`${formatHoursMinutes(row.meetingSeconds)} meetings`);
      if (row.manualSeconds > 0) parts.push(`${formatHoursMinutes(row.manualSeconds)} manual`);
      const commits = row.commitCount ?? 0;
      const pushes = row.pushCount ?? 0;
      if (commits > 0) parts.push(`${commits} commit${commits === 1 ? '' : 's'}`);
      if (pushes > 0) parts.push(`${pushes} push${pushes === 1 ? '' : 'es'}`);
      const summary = parts.length > 0 ? parts.join(' · ') : formatHoursMinutes(row.combinedSeconds);
      lines.push(`• ${row.projectName} · ${summary}`);
      const note = input.notesByProjectKey.get(row.projectId ?? 'unassigned')?.trim();
      if (note) {
        lines.push(`  Note: ${note}`);
      }
    }
  }

  lines.push('');
  lines.push(`Total (combined): ${formatHoursMinutes(input.totalCombinedSeconds)}`);
  return lines.join('\n');
}
