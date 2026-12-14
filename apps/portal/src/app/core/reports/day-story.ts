import { formatDuration } from '@runtime/tracking-core';

export interface DayBlock {
  label: string;
  startMin: number;
  endMin: number;
}

export interface DayProjectSummary {
  label: string;
  durationSeconds: number;
}

export type DayIntervalItem =
  | {
      kind: 'interval';
      label: string;
      startClock: string;
      endClock: string;
      durationLabel: string;
      durationSeconds: number;
    }
  | {
      kind: 'gap';
      untilClock: string;
      durationLabel: string;
    };

function clockHm(minutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(minutes)));
  if (clamped >= 24 * 60) {
    return '24:00';
  }
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function clockExact(minutes: number): string {
  const totalSec = Math.max(0, Math.min(24 * 3600, Math.round(minutes * 60)));
  if (totalSec >= 24 * 3600) {
    return '24:00:00';
  }
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Format a positive duration cleanly:
 * - 1..59 seconds -> "<1 min" (avoids confusing "0m" or "10:35–10:35")
 * - >= 60 seconds -> standard RunTime duration ("5m", "1h 12m")
 */
export function formatCompactDuration(seconds: number): string {
  const sec = Math.max(0, Math.round(seconds));
  if (sec === 0) {
    return '0m';
  }
  if (sec < 60) {
    return '<1 min';
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h === 0) {
    return `${m}m`;
  }
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** Overlap-free minutes covered by the blocks. */
export function coveredMinutes(blocks: readonly DayBlock[]): number {
  const sorted = [...blocks]
    .filter((block) => block.endMin > block.startMin)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  let total = 0;
  let end = -1;
  for (const block of sorted) {
    const start = Math.max(block.startMin, end);
    if (block.endMin > start) {
      total += block.endMin - start;
      end = block.endMin;
    }
  }
  return total;
}

/**
 * Concise default summary: daily total and short project breakdown.
 * Example: "1h 17m · RunTime 1h 12m, Unassigned 5m"
 */
export function summarizeDay(
  rows: readonly DayProjectSummary[],
  totalSeconds: number,
  maxProjects = 4,
): string {
  const active = rows.filter((r) => r.durationSeconds > 0);
  if (active.length === 0 || totalSeconds <= 0) {
    return '';
  }
  const totalLabel = totalSeconds < 60 ? '<1 min' : formatDuration(totalSeconds);
  const shown = active
    .slice(0, maxProjects)
    .map((r) => `${r.label} ${formatCompactDuration(r.durationSeconds)}`);
  if (active.length > maxProjects) {
    shown.push(`+${active.length - maxProjects} more`);
  }
  return `${totalLabel} · ${shown.join(', ')}`;
}

/**
 * Structured chronological interval list for the expanded "View intervals" drawer.
 * Preserves actual gaps and exact timestamps, formatting positive sub-minute durations as "<1 min".
 */
export function describeDayIntervals(blocks: readonly DayBlock[]): DayIntervalItem[] {
  const sorted = [...blocks]
    .filter((block) => block.endMin > block.startMin)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  if (sorted.length === 0) {
    return [];
  }

  const items: DayIntervalItem[] = [];
  let coveredEnd = -1;
  for (const block of sorted) {
    if (coveredEnd >= 0 && block.startMin - coveredEnd > 1) {
      const gapSec = Math.round((block.startMin - coveredEnd) * 60);
      items.push({
        kind: 'gap',
        untilClock: clockExact(block.startMin),
        durationLabel: formatCompactDuration(gapSec),
      });
    }
    const durationSeconds = Math.max(1, Math.round((block.endMin - block.startMin) * 60));
    items.push({
      kind: 'interval',
      label: block.label,
      startClock: clockExact(block.startMin),
      endClock: clockExact(block.endMin),
      durationLabel: formatCompactDuration(durationSeconds),
      durationSeconds,
    });
    coveredEnd = Math.max(coveredEnd, block.endMin);
  }
  return items;
}

/**
 * Legacy single-line narrative helper (kept for compatibility).
 * Positive sub-minute entries format as "<1 min" instead of confusing "10:35–10:35".
 */
export function describeDay(blocks: readonly DayBlock[]): string {
  const sorted = [...blocks]
    .filter((block) => block.endMin > block.startMin)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  if (sorted.length === 0) {
    return '';
  }

  const parts: string[] = [];
  let coveredEnd = -1;
  for (const block of sorted) {
    if (coveredEnd >= 0 && block.startMin - coveredEnd > 1) {
      parts.push(`then a gap until ${clockHm(block.startMin)}`);
    }
    const sec = Math.round((block.endMin - block.startMin) * 60);
    const startStr = clockHm(block.startMin);
    const endStr = clockHm(block.endMin);
    if (sec < 60 || startStr === endStr) {
      parts.push(`${block.label} (${formatCompactDuration(sec)} at ${clockExact(block.startMin)})`);
    } else {
      parts.push(`${block.label} ${startStr}–${endStr}`);
    }
    coveredEnd = Math.max(coveredEnd, block.endMin);
  }

  const seconds = Math.round(coveredMinutes(sorted) * 60);
  const totalLabel = seconds > 0 && seconds < 60 ? '<1 min' : formatDuration(seconds);
  return `${totalLabel}: ${parts.join(', ')}`;
}
