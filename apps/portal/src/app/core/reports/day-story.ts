import { formatDuration } from '@runtime/tracking-core';

export interface DayBlock {
  label: string;
  startMin: number;
  endMin: number;
}

function clock(minutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(minutes)));
  if (clamped >= 24 * 60) {
    return '24:00';
  }
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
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
 * "1h 17m: RunTime 11:50–12:31, then a gap until 12:48, RunTime 12:48–13:06"
 * Gaps are the idle stretches the 15-minute join did not fill.
 */
export function describeDay(blocks: readonly DayBlock[]): string {
  const sorted = [...blocks]
    .filter((block) => block.endMin > block.startMin + 0.05)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  if (sorted.length === 0) {
    return '';
  }

  const parts: string[] = [];
  let coveredEnd = -1;
  for (const block of sorted) {
    if (coveredEnd >= 0 && block.startMin - coveredEnd > 1) {
      parts.push(`then a gap until ${clock(block.startMin)}`);
    }
    parts.push(`${block.label} ${clock(block.startMin)}–${clock(block.endMin)}`);
    coveredEnd = Math.max(coveredEnd, block.endMin);
  }

  const seconds = Math.round(coveredMinutes(sorted) * 60);
  return `${formatDuration(seconds)}: ${parts.join(', ')}`;
}
