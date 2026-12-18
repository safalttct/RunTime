import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LucideCalendar, LucideChevronLeft, LucideChevronRight, LucideX } from '@lucide/angular';
import { formatDuration } from '@runtime/tracking-core';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  BrowsingVisit,
  MeetingProvider,
  meetingProviderColor,
} from '../../core/analytics/activity-analytics.service';
import {
  reportTimeZone,
  shiftYmd,
  ymdInReportZone,
  zonedDayEndMs,
  zonedDayStartMs,
} from '../../core/analytics/dashboard-math';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import { isIstWeekend } from '../../core/reports/weekend-support';
import { ManualWorkEntryRow, ReportService } from '../../core/reports/report.service';
import { TeamDataService } from '../../core/team/team-data.service';
import { formatShortOrdinalDate } from '../ui/activity-overview-hero';
import { GlassCard } from '../ui/glass-card';
import { Skeleton } from '../ui/skeleton';

type SegmentKind = 'coding' | 'meeting' | 'manual' | 'browsing';
type LegendKey = 'coding' | 'google_meet' | 'zoom' | 'microsoft_teams' | 'browsing';

interface CategoryBreakdown {
  codingSeconds: number;
  meetingSeconds: number;
  browsingSeconds: number;
  manualSeconds: number;
}

interface TimelinePage {
  title: string;
  url: string;
}

interface TimelineSegment {
  startMin: number;
  endMin: number;
  leftPct: number;
  widthPct: number;
  tooltip: string;
  startClock: string;
  endClock: string;
  durationMinutes: number;
  languages: string[];
  sources: string[];
  eventCount: number;
  kind: SegmentKind;
  pages: TimelinePage[];
  provider: MeetingProvider | null;
}

interface SelectedSegmentDetail {
  projectLabel: string;
  segment: TimelineSegment;
}

interface TimelineRow {
  key: string;
  label: string;
  durationSeconds: number;
  durationShort: string;
  segments: TimelineSegment[];
  /** Per-site rows shown when a grouped browsing row is expanded. */
  children: TimelineRow[];
}

const MINUTES_PER_DAY = 1440;
/** Align with report-engine / tracking-core CODING_GAP_SECONDS (5 min). */
const CODING_GAP_MIN = 5;
/** Finalized reports never invent idle tail after the last evidence. */
const TAIL_CREDIT_MIN = 0;

const HOUR_TICKS = [
  '12a', '1a', '2a', '3a', '4a', '5a', '6a', '7a', '8a', '9a', '10a', '11a',
  '12p', '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '10p', '11p', '12a',
] as const;

function minuteOfIstDay(iso: string, dayStartMs: number): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return 0;
  }
  return Math.max(0, Math.min(MINUTES_PER_DAY, (ms - dayStartMs) / 60_000));
}

function formatHm(totalSeconds: number): string {
  // Match formatDuration: floor seconds so row totals and the headline sub-line agree.
  const mins = Math.floor(Math.max(0, totalSeconds) / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

function formatClock(minutes: number): string {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(minutes)));
  const h = Math.floor(clamped / 60) % 24;
  const m = clamped % 60;
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')}${suffix}`;
}

interface RawInterval {
  startMin: number;
  endMin: number;
  projectKey: string;
  projectLabel: string;
  language: string | null;
  source: 'editor' | 'meet' | 'manual' | 'browsing';
  kind: SegmentKind;
  pageTitle: string | null;
  pageUrl: string | null;
  provider: MeetingProvider | null;
  ownerUserId: string;
}

interface MergedRange {
  startMin: number;
  endMin: number;
  languages: string[];
  sources: string[];
  eventCount: number;
  kind: SegmentKind;
  pages: TimelinePage[];
  provider: MeetingProvider | null;
}

function sourceDisplayLabel(interval: Pick<RawInterval, 'source' | 'provider'>): string {
  if (interval.source === 'meet') {
    if (interval.provider === 'zoom') return 'Zoom';
    if (interval.provider === 'microsoft_teams') return 'Microsoft Teams';
    return 'Google Meet';
  }
  if (interval.source === 'manual') return 'Manual';
  if (interval.source === 'browsing') return 'Browsing';
  return 'Coding';
}

function meetingColor(provider: MeetingProvider | null): string {
  return meetingProviderColor(provider);
}

function kindLabel(kind: SegmentKind): string {
  if (kind === 'meeting') return 'Meeting';
  if (kind === 'browsing') return 'Browsing';
  if (kind === 'manual') return 'Manual';
  return 'Coding';
}

/** Merge overlapping or touching intervals into contiguous visual blocks. */
function mergeIntervals(intervals: readonly RawInterval[]): MergedRange[] {
  if (intervals.length === 0) {
    return [];
  }
  const sorted = [...intervals].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const ranges: MergedRange[] = [];

  let start = sorted[0].startMin;
  let end = sorted[0].endMin;
  let kind = sorted[0].kind;
  let provider = sorted[0].provider;
  let langs = new Set<string>(sorted[0].language ? [sorted[0].language] : []);
  let srcs = new Set<string>([sourceDisplayLabel(sorted[0])]);
  let pages = new Map<string, TimelinePage>();
  const rememberPage = (iv: RawInterval): void => {
    if (iv.pageUrl) {
      pages.set(iv.pageUrl, { title: iv.pageTitle || iv.pageUrl, url: iv.pageUrl });
    }
  };
  rememberPage(sorted[0]);
  let count = 1;

  const pushRange = (): void => {
    ranges.push({
      startMin: start,
      endMin: end,
      languages: [...langs],
      sources: [...srcs],
      eventCount: count,
      kind,
      pages: [...pages.values()],
      provider,
    });
  };

  for (let i = 1; i < sorted.length; i += 1) {
    const iv = sorted[i];
    const sameMeeting = kind !== 'meeting' || iv.provider === provider;
    if (iv.kind === kind && sameMeeting && iv.startMin <= end + 0.01) {
      end = Math.min(MINUTES_PER_DAY, Math.max(end, iv.endMin));
      if (iv.language) {
        langs.add(iv.language);
      }
      srcs.add(sourceDisplayLabel(iv));
      rememberPage(iv);
      count += 1;
    } else {
      pushRange();
      start = iv.startMin;
      end = iv.endMin;
      kind = iv.kind;
      provider = iv.provider;
      langs = new Set<string>(iv.language ? [iv.language] : []);
      srcs = new Set<string>([sourceDisplayLabel(iv)]);
      pages = new Map<string, TimelinePage>();
      rememberPage(iv);
      count = 1;
    }
  }
  pushRange();
  return ranges;
}

function segmentsFromIntervals(intervals: readonly RawInterval[]): {
  segments: TimelineSegment[];
  durationSeconds: number;
} {
  const merged = mergeIntervals(intervals);
  const durationSeconds = Math.round(merged.reduce((sum, range) => sum + (range.endMin - range.startMin) * 60, 0));
  const kindOrder: Record<SegmentKind, number> = { coding: 0, manual: 1, browsing: 2, meeting: 3 };
  const segments: TimelineSegment[] = merged
    .map((range) => {
      const startClock = formatClock(range.startMin);
      const endClock = formatClock(range.endMin);
      return {
        startMin: range.startMin,
        endMin: range.endMin,
        leftPct: (range.startMin / MINUTES_PER_DAY) * 100,
        widthPct: Math.max(0.25, ((range.endMin - range.startMin) / MINUTES_PER_DAY) * 100),
        tooltip: `${startClock} – ${endClock}`,
        startClock,
        endClock,
        durationMinutes: Math.max(1, Math.round(range.endMin - range.startMin)),
        languages: range.languages,
        sources: range.sources,
        eventCount: range.eventCount,
        kind: range.kind,
        pages: range.pages,
        provider: range.provider,
      };
    })
    .sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.startMin - b.startMin);
  return { segments, durationSeconds };
}

function projectRows(intervals: readonly RawInterval[]): TimelineRow[] {
  const grouped = new Map<string, { label: string; intervals: RawInterval[] }>();
  for (const iv of intervals) {
    const bucket = grouped.get(iv.projectKey);
    if (bucket) {
      bucket.intervals.push(iv);
    } else {
      grouped.set(iv.projectKey, { label: iv.projectLabel, intervals: [iv] });
    }
  }
  const built: TimelineRow[] = [];
  const browseChildren: TimelineRow[] = [];
  const browseIntervals: RawInterval[] = [];
  for (const [key, bucket] of grouped) {
    if (key.startsWith('browse:')) {
      browseChildren.push(timelineRow(key, bucket.label, bucket.intervals));
      browseIntervals.push(...bucket.intervals);
    } else {
      built.push(timelineRow(key, bucket.label, bucket.intervals));
    }
  }
  if (browseChildren.length > 0) {
    browseChildren.sort((a, b) => b.durationSeconds - a.durationSeconds || a.label.localeCompare(b.label));
    built.push(timelineRow('browse', 'Browsing', browseIntervals, browseChildren));
  }
  built.sort((a, b) => {
    if (a.key === 'browse') return 1;
    if (b.key === 'browse') return -1;
    return b.durationSeconds - a.durationSeconds || a.label.localeCompare(b.label);
  });
  return built;
}

function memberRows(intervals: readonly RawInterval[], names: ReadonlyMap<string, string>): TimelineRow[] {
  const byOwner = new Map<string, RawInterval[]>();
  for (const interval of intervals) {
    const list = byOwner.get(interval.ownerUserId) ?? [];
    list.push(interval);
    byOwner.set(interval.ownerUserId, list);
  }
  return [...byOwner.entries()]
    .map(([ownerId, owned]) => {
      const children = projectRows(owned).flatMap((row) =>
        row.children.length > 0 ? row.children.map((child) => ({ ...child, children: [] as TimelineRow[] })) : [row],
      );
      const name = names.get(ownerId)?.trim() || 'Team member';
      return timelineRow(`user:${ownerId}`, name, owned, children);
    })
    .sort((a, b) => b.durationSeconds - a.durationSeconds || a.label.localeCompare(b.label));
}

function timelineRow(key: string, label: string, intervals: readonly RawInterval[], children: TimelineRow[] = []): TimelineRow {
  const { segments, durationSeconds } = segmentsFromIntervals(intervals);
  return {
    key,
    label,
    durationSeconds,
    durationShort: formatHm(durationSeconds),
    segments,
    children,
  };
}

/**
 * Per-day 24-hour activity timeline card (first section on Reports).
 * Shows total active time for a single day with prev/next day controls and per-project activity blocks.
 */
@Component({
  selector: 'app-daily-timeline-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlassCard, Skeleton, LucideCalendar, LucideChevronLeft, LucideChevronRight, LucideX],
  host: {
    class: 'block',
    '(document:keydown.escape)': 'clearSelection()',
    '(document:keydown.arrowleft)': 'onKeyArrowLeft($event)',
    '(document:keydown.arrowright)': 'onKeyArrowRight($event)',
  },
  template: `
    <app-glass-card tier="elevated" padding="lg">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            (click)="prevDay()"
            aria-label="Previous day"
            title="Previous day (←)"
            class="flex size-8 items-center justify-center rounded-full border border-accent/40 bg-accent-soft text-accent-text transition-colors hover:bg-accent-strong hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <svg lucideChevronLeft [size]="16"></svg>
          </button>

          @if (loading()) {
            <app-skeleton class="h-6 w-64" />
          } @else {
            <h2 class="font-heading text-base font-semibold tracking-tight text-foreground sm:text-lg">
              <span class="tabular-nums">{{ totalLabel() }}</span>
              <span class="font-normal text-muted"> on </span>
              <label
                class="relative inline-flex cursor-pointer items-center gap-1 text-accent-text underline decoration-accent/40 underline-offset-4 transition-colors hover:decoration-accent"
                title="Pick a date"
              >
                <span>{{ dateLabel() }}</span>
                <svg lucideCalendar [size]="14" class="opacity-70" aria-hidden="true"></svg>
                <input
                  type="date"
                  [value]="selectedYmd()"
                  [max]="todayYmd()"
                  (change)="onDatePick($event)"
                  aria-label="Jump to date"
                  class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
            </h2>
            @if (!isToday()) {
              <button
                type="button"
                (click)="jumpToToday()"
                class="rounded-full border border-glass-line bg-foreground/[0.04] px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Today
              </button>
            }
            @if (isWeekendDay()) {
              <span
                class="rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-xs font-medium text-accent-text"
                title="Saturday or Sunday"
              >
                Weekend support
              </span>
            }
            @if (hasOverlap()) {
              <span
                class="rounded-full border border-glass-line bg-foreground/[0.04] px-2.5 py-0.5 text-xs text-muted tabular-nums"
                title="Net time after removing overlapping coding, meeting, and browsing intervals"
              >
                Net {{ netLabel() }}
              </span>
            }
          }

          <button
            type="button"
            (click)="nextDay()"
            [disabled]="isToday()"
            aria-label="Next day"
            title="Next day (→)"
            class="flex size-8 items-center justify-center rounded-full border border-accent/40 bg-accent-soft text-accent-text transition-colors hover:bg-accent-strong hover:text-white disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <svg lucideChevronRight [size]="16"></svg>
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          @if (!loading() && rows().length > 0) {
            <div
              class="inline-flex items-center rounded-full border border-glass-line bg-foreground/[0.03] p-0.5 text-[11px]"
              role="group"
              aria-label="Timeline zoom"
            >
              <button
                type="button"
                (click)="setZoomMode('24h')"
                [class]="zoomMode() === '24h' ? 'bg-accent-strong text-white shadow-xs' : 'text-muted hover:text-foreground'"
                class="rounded-full px-2.5 py-0.5 font-medium transition-colors"
              >
                24h
              </button>
              <button
                type="button"
                (click)="setZoomMode('active')"
                [class]="zoomMode() === 'active' ? 'bg-accent-strong text-white shadow-xs' : 'text-muted hover:text-foreground'"
                class="rounded-full px-2.5 py-0.5 font-medium transition-colors"
              >
                Active
              </button>
            </div>
          }
          <span class="text-xs text-muted">{{ zoomLabel() }} · {{ zoneLabel() }}</span>
        </div>
      </div>

      @if (!loading() && breakdownSummary().length > 0) {
        <p class="mt-2 text-xs text-muted tabular-nums">
          {{ breakdownSummary() }}
        </p>
      }

      @if (browsingWarning(); as warn) {
        <p role="status" class="mt-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {{ warn }}
        </p>
      }

      @if (error(); as message) {
        <p role="alert" class="mt-4 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {{ message }}
        </p>
      } @else if (loading()) {
        <div class="mt-5 flex flex-col gap-3" role="status" aria-label="Loading daily timeline">
          <app-skeleton class="h-4 w-full" />
          <app-skeleton class="h-7 w-full" />
          <app-skeleton class="h-7 w-full" />
          <app-skeleton class="h-7 w-full" />
        </div>
      } @else if (rows().length === 0) {
        <div class="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-glass-line bg-foreground/[0.02] px-4 py-8 text-center">
          <p class="text-sm text-muted">No tracked activity on {{ dateLabel() }}.</p>
          <div class="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              (click)="prevDay()"
              class="rounded-full border border-glass-line bg-foreground/[0.04] px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.08]"
            >
              Previous day
            </button>
            @if (!isToday()) {
              <button
                type="button"
                (click)="jumpToToday()"
                class="rounded-full border border-accent/40 bg-accent-soft px-3 py-1 text-xs font-medium text-accent-text transition-colors hover:bg-accent-strong hover:text-white"
              >
                Jump to today
              </button>
            }
          </div>
        </div>
      } @else {
        <div class="mt-5 overflow-x-auto">
          @if (selectedDetail(); as detail) {
            <div
              role="dialog"
              aria-label="Activity session details"
              class="mb-4 rounded-2xl border border-accent/40 bg-glass-strong p-4 shadow-glass backdrop-blur-xl"
            >
              <div class="flex items-start justify-between gap-3 border-b border-glass-line pb-3">
                <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <span class="font-heading text-base font-semibold text-foreground">{{ detail.projectLabel }}</span>
                  <span class="text-xs text-muted">
                    {{ detail.segment.durationMinutes }}
                    {{ detail.segment.durationMinutes === 1 ? 'minute' : 'minutes' }}
                    from {{ detail.segment.startClock }} until {{ detail.segment.endClock }}
                  </span>
                </div>
                <button
                  type="button"
                  (click)="clearSelection()"
                  aria-label="Close session details"
                  class="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <svg lucideX [size]="15"></svg>
                </button>
              </div>

              <div class="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
                <div class="flex items-center gap-1.5">
                  <span
                    class="size-2.5 rounded-sm"
                    [class]="kindSwatch(detail.segment)"
                    [style.background-color]="segmentColor(detail.segment)"
                    aria-hidden="true"
                  ></span>
                  <span class="font-medium text-foreground">{{ kindName(detail.segment) }}</span>
                </div>
                <div>
                  <span class="text-muted">Source: </span>
                  <span class="font-medium text-foreground">{{ detail.segment.sources.join(', ') }}</span>
                </div>
                <div>
                  <span class="text-muted">Events: </span>
                  <span class="font-mono font-medium text-foreground">{{ detail.segment.eventCount }}</span>
                </div>
                @if (detail.segment.languages.length > 0) {
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-muted">Languages:</span>
                    @for (lang of detail.segment.languages; track lang) {
                      <span
                        class="rounded-md border border-glass-line bg-foreground/[0.04] px-2 py-0.5 font-mono text-[11px] text-foreground"
                      >
                        {{ lang }}
                      </span>
                    }
                  </div>
                }
                @if (detail.segment.pages.length > 0) {
                  <ul class="flex w-full flex-col gap-1">
                    @for (page of detail.segment.pages; track page.url) {
                      <li>
                        <p class="font-medium text-foreground">{{ page.title }}</p>
                        <p class="truncate font-mono text-[11px] text-muted" [title]="page.url">{{ page.url }}</p>
                      </li>
                    }
                  </ul>
                }
              </div>
            </div>
          }

          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <ul class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" aria-label="Activity colors">
              @for (item of legendItems; track item.key) {
                <li>
                  <button
                    type="button"
                    (click)="toggleLegendFilter(item.key)"
                    [attr.aria-pressed]="activeLegendFilter() === item.key"
                    [class.opacity-40]="!hasLegendKind(item.key) && activeLegendFilter() !== item.key"
                    [class.ring-1]="activeLegendFilter() === item.key"
                    [class.ring-accent]="activeLegendFilter() === item.key"
                    [class.bg-foreground/[0.06]]="activeLegendFilter() === item.key"
                    [class.text-foreground]="activeLegendFilter() === item.key"
                    class="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  >
                    <span
                      class="size-2.5 rounded-sm"
                      [class]="item.swatchClass"
                      [style.background-color]="item.swatchColor"
                      aria-hidden="true"
                    ></span>
                    {{ item.label }}
                  </button>
                </li>
              }
              @if (activeLegendFilter()) {
                <li>
                  <button
                    type="button"
                    (click)="clearLegendFilter()"
                    class="cursor-pointer rounded-full px-2 py-0.5 text-[11px] text-accent-text hover:underline"
                  >
                    Show all
                  </button>
                </li>
              }
            </ul>

            @if (hasExpandableRows()) {
              <button
                type="button"
                (click)="toggleExpandAll()"
                class="cursor-pointer rounded-full border border-glass-line bg-foreground/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
              >
                {{ allExpanded() ? 'Collapse all' : 'Expand all' }}
              </button>
            }
          </div>

          <div class="min-w-[36rem] sm:min-w-[680px]">
            <!-- Hour axis -->
            <div class="grid grid-cols-[7.5rem_1fr] items-end gap-2 pb-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
              <span class="sticky left-0 z-10 bg-glass-solid pr-1 text-[11px] font-medium uppercase tracking-[0.12em] text-muted sm:static sm:bg-transparent">
                {{ groupByMember() ? 'Member' : 'Project' }}
              </span>
              <div class="flex justify-between text-[10px] font-mono text-muted">
                @for (tick of visibleHourTicks(); track $index) {
                  <span>{{ tick }}</span>
                }
              </div>
            </div>

            <!-- Project rows -->
            <div class="divide-y divide-glass-line border-y border-glass-line">
              @for (row of rows(); track row.key) {
                <div>
                  <div class="grid grid-cols-[7.5rem_1fr] items-center gap-2 py-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
                    <div class="sticky left-0 z-10 flex items-center justify-between gap-1 bg-glass-solid pr-1 sm:static sm:gap-2 sm:bg-transparent">
                      @if (row.children.length > 0) {
                        <button
                          type="button"
                          (click)="toggleRow(row.key)"
                          [attr.aria-expanded]="isExpanded(row.key)"
                          class="flex min-h-11 min-w-0 items-center gap-1 text-left text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0 sm:text-sm"
                          [attr.aria-label]="(isExpanded(row.key) ? 'Collapse ' : 'Expand ') + row.label"
                        >
                          <svg
                            lucideChevronRight
                            [size]="14"
                            class="shrink-0 text-muted transition-transform"
                            [class.rotate-90]="isExpanded(row.key)"
                          ></svg>
                          <span class="truncate" [title]="row.label">{{ row.label }}</span>
                        </button>
                      } @else {
                        <span class="truncate text-xs font-medium text-foreground sm:text-sm" [title]="row.label">
                          {{ row.label }}
                        </span>
                      }
                      <span class="shrink-0 font-mono text-xs tabular-nums text-muted">
                        {{ row.durationShort }}
                      </span>
                    </div>

                    <div class="relative h-5 overflow-hidden rounded-md bg-foreground/[0.03]">
                      @for (pct of gridLinePositions(); track $index) {
                        <span
                          class="pointer-events-none absolute top-0 bottom-0 w-px bg-foreground/[0.06]"
                          [style.left.%]="pct"
                          aria-hidden="true"
                        ></span>
                      }
                      @if (nowLinePct(); as nowPct) {
                        <span
                          class="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-accent/70"
                          [style.left.%]="nowPct"
                          title="Current time"
                          aria-hidden="true"
                        ></span>
                      }
                      @for (seg of row.segments; track $index) {
                        <button
                          type="button"
                          (click)="selectSegment(row.label, seg)"
                          class="absolute top-0.5 bottom-0.5 cursor-pointer rounded-[3px] transition-all hover:ring-2 hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                          [class]="segmentTone(seg)"
                          [class.opacity-20]="isSegmentDimmed(seg)"
                          [class.ring-2]="selectedDetail()?.segment === seg"
                          [class.ring-foreground]="selectedDetail()?.segment === seg"
                          [style.left.%]="segmentLeftPct(seg)"
                          [style.width.%]="segmentWidthPct(seg)"
                          [style.background-color]="segmentColor(seg)"
                          [title]="kindName(seg) + ' · ' + row.label + ' · ' + seg.tooltip + '. Click for details.'"
                          [attr.aria-label]="kindName(seg) + ' ' + row.label + ' ' + seg.tooltip + '. Click for details.'"
                        ></button>
                      }
                    </div>
                  </div>

                  @if (row.children.length > 0 && isExpanded(row.key)) {
                    @for (child of row.children; track child.key) {
                      <div class="grid grid-cols-[7.5rem_1fr] items-center gap-2 bg-foreground/[0.02] py-1.5 sm:grid-cols-[12rem_1fr] sm:gap-3">
                        <div class="sticky left-0 z-10 flex items-center justify-between gap-1 bg-glass-solid pr-1 pl-3 sm:static sm:gap-2 sm:bg-transparent sm:pl-5">
                          <span class="truncate text-xs text-foreground/80" [title]="child.label">{{ child.label }}</span>
                          <span class="shrink-0 font-mono text-[11px] tabular-nums text-muted">{{ child.durationShort }}</span>
                        </div>
                        <div class="relative h-4 overflow-hidden rounded-md bg-foreground/[0.03]">
                          @for (pct of gridLinePositions(); track $index) {
                            <span
                              class="pointer-events-none absolute top-0 bottom-0 w-px bg-foreground/[0.06]"
                              [style.left.%]="pct"
                              aria-hidden="true"
                            ></span>
                          }
                          @if (nowLinePct(); as nowPct) {
                            <span
                              class="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-accent/70"
                              [style.left.%]="nowPct"
                              aria-hidden="true"
                            ></span>
                          }
                          @for (seg of child.segments; track $index) {
                            <button
                              type="button"
                              (click)="selectSegment(child.label, seg)"
                              class="absolute top-0.5 bottom-0.5 cursor-pointer rounded-[3px] transition-all hover:ring-2 hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                              [class]="segmentTone(seg)"
                              [class.opacity-20]="isSegmentDimmed(seg)"
                              [class.ring-2]="selectedDetail()?.segment === seg"
                              [class.ring-foreground]="selectedDetail()?.segment === seg"
                              [style.left.%]="segmentLeftPct(seg)"
                              [style.width.%]="segmentWidthPct(seg)"
                              [style.background-color]="segmentColor(seg)"
                              [title]="kindName(seg) + ' · ' + child.label + ' · ' + seg.tooltip + '. Click for details.'"
                              [attr.aria-label]="kindName(seg) + ' ' + child.label + ' ' + seg.tooltip + '. Click for details.'"
                            ></button>
                          }
                        </div>
                      </div>
                    }
                  }
                </div>
              }
            </div>
          </div>
        </div>
      }
    </app-glass-card>
  `,
})
export class DailyTimelineCard {
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly settings = inject(TeamSettingsService);

  readonly ownerUserId = input<string | undefined>(undefined);
  /** One row per person. Expand a member to see their projects and sites. */
  readonly groupByMember = input(false);
  readonly source = input<'all' | 'editor' | 'meet' | 'manual' | 'browsing'>('all');
  readonly projectId = input<string | undefined>(undefined);

  protected readonly legendItems: readonly {
    key: LegendKey;
    label: string;
    swatchClass: string;
    swatchColor: string | null;
  }[] = [
    { key: 'coding', label: 'Coding', swatchClass: 'bg-accent-strong', swatchColor: null },
    { key: 'google_meet', label: 'Google Meet', swatchClass: '', swatchColor: '#FFBA00' },
    { key: 'zoom', label: 'Zoom', swatchClass: '', swatchColor: '#0B5CFF' },
    { key: 'microsoft_teams', label: 'Teams', swatchClass: '', swatchColor: '#5B5FC7' },
    { key: 'browsing', label: 'Browsing', swatchClass: 'bg-foreground/45', swatchColor: null },
  ];

  protected readonly selectedYmd = signal(ymdInReportZone(new Date()));
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly browsingWarning = signal<string | null>(null);
  protected readonly rows = signal<TimelineRow[]>([]);
  /** Gross WakaTime-style total (sum of rows). */
  protected readonly totalSeconds = signal(0);
  /** Net total with overlapping coding/meeting/browsing minutes removed. */
  protected readonly netSeconds = signal(0);
  protected readonly breakdown = signal<CategoryBreakdown>({
    codingSeconds: 0,
    meetingSeconds: 0,
    browsingSeconds: 0,
    manualSeconds: 0,
  });
  protected readonly selectedDetail = signal<SelectedSegmentDetail | null>(null);
  protected readonly expandedKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly zoomMode = signal<'24h' | 'active'>('24h');
  protected readonly activeLegendFilter = signal<LegendKey | null>(null);
  protected readonly zoneLabel = computed(() => this.settings.settings().reportTimeZone || reportTimeZone());
  protected readonly todayYmd = computed(() => {
    this.settings.settings().reportTimeZone;
    return ymdInReportZone(new Date());
  });

  protected readonly isToday = computed(() => this.selectedYmd() >= this.todayYmd());
  protected readonly isWeekendDay = computed(() => isIstWeekend(this.selectedYmd()));
  protected readonly totalLabel = computed(() => formatDuration(this.totalSeconds()));
  protected readonly netLabel = computed(() => formatDuration(this.netSeconds()));
  protected readonly hasOverlap = computed(() => Math.abs(this.totalSeconds() - this.netSeconds()) >= 60);
  protected readonly dateLabel = computed(() => {
    const ymd = this.selectedYmd();
    const year = ymd.slice(0, 4);
    return `${formatShortOrdinalDate(ymd)} ${year}`;
  });

  protected readonly breakdownSummary = computed(() => {
    const b = this.breakdown();
    const parts: string[] = [];
    if (b.codingSeconds >= 60) parts.push(`Coding ${formatDuration(b.codingSeconds)}`);
    if (b.meetingSeconds >= 60) parts.push(`Meetings ${formatDuration(b.meetingSeconds)}`);
    if (b.browsingSeconds >= 60) parts.push(`Browsing ${formatDuration(b.browsingSeconds)}`);
    if (b.manualSeconds >= 60) parts.push(`Manual ${formatDuration(b.manualSeconds)}`);
    return parts.join(' · ');
  });

  protected readonly viewBounds = computed(() => {
    if (this.zoomMode() === '24h') {
      return { startMin: 0, endMin: MINUTES_PER_DAY };
    }
    let minStart = MINUTES_PER_DAY;
    let maxEnd = 0;
    for (const row of this.rows()) {
      for (const seg of row.segments) {
        if (seg.startMin < minStart) minStart = seg.startMin;
        if (seg.endMin > maxEnd) maxEnd = seg.endMin;
      }
    }
    if (minStart >= maxEnd) {
      return { startMin: 0, endMin: MINUTES_PER_DAY };
    }
    const startHour = Math.max(0, Math.floor((minStart - 30) / 60));
    const endHour = Math.min(24, Math.ceil((maxEnd + 30) / 60));
    const adjustedEnd = Math.min(24, Math.max(startHour + 2, endHour));
    return { startMin: startHour * 60, endMin: adjustedEnd * 60 };
  });

  protected readonly zoomLabel = computed(() => {
    if (this.zoomMode() === '24h') return '24-hour activity';
    const { startMin, endMin } = this.viewBounds();
    return `${HOUR_TICKS[startMin / 60]}–${HOUR_TICKS[endMin / 60]}`;
  });

  protected readonly visibleHourTicks = computed(() => {
    const { startMin, endMin } = this.viewBounds();
    return HOUR_TICKS.slice(startMin / 60, endMin / 60 + 1);
  });

  protected readonly gridLinePositions = computed(() => {
    const ticks = this.visibleHourTicks();
    const intervals = ticks.length - 1;
    if (intervals <= 1) return [];
    const lines: number[] = [];
    for (let i = 1; i < intervals; i += 1) {
      lines.push((i / intervals) * 100);
    }
    return lines;
  });

  protected readonly nowLinePct = computed<number | null>(() => {
    if (!this.isToday()) return null;
    const dayStartMs = zonedDayStartMs(this.selectedYmd());
    const nowMin = (Date.now() - dayStartMs) / 60_000;
    const { startMin, endMin } = this.viewBounds();
    if (nowMin < startMin || nowMin > endMin) return null;
    return ((nowMin - startMin) / (endMin - startMin)) * 100;
  });

  protected readonly presentLegendKinds = computed<ReadonlySet<LegendKey>>(() => {
    const set = new Set<LegendKey>();
    for (const row of this.rows()) {
      for (const seg of row.segments) {
        set.add(this.legendKeyFor(seg));
      }
    }
    return set;
  });

  protected readonly hasExpandableRows = computed(() => this.rows().some((row) => row.children.length > 0));
  protected readonly allExpanded = computed(() => {
    const expandable = this.rows().filter((row) => row.children.length > 0);
    if (expandable.length === 0) return false;
    const expanded = this.expandedKeys();
    return expandable.every((row) => expanded.has(row.key));
  });

  private loadSeq = 0;

  constructor() {
    effect(() => {
      const ymd = this.selectedYmd();
      const ownerUserId = this.ownerUserId();
      const groupByMember = this.groupByMember();
      const source = this.source();
      const projectId = this.projectId();
      this.settings.settings().reportTimeZone;
      void this.loadDay(ymd, ownerUserId, groupByMember, source, projectId);
    });
  }

  protected prevDay(): void {
    this.selectedDetail.set(null);
    this.selectedYmd.update((d) => shiftYmd(d, -1));
  }

  protected nextDay(): void {
    if (this.isToday()) {
      return;
    }
    this.selectedDetail.set(null);
    this.selectedYmd.update((d) => shiftYmd(d, 1));
  }

  protected jumpToToday(): void {
    if (this.isToday()) return;
    this.selectedDetail.set(null);
    this.selectedYmd.set(this.todayYmd());
  }

  protected onDatePick(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (!value) return;
    const clamped = value > this.todayYmd() ? this.todayYmd() : value;
    this.selectedDetail.set(null);
    this.selectedYmd.set(clamped);
  }

  protected onKeyArrowLeft(event: Event): void {
    if (this.isEditableTarget(event.target)) return;
    this.prevDay();
  }

  protected onKeyArrowRight(event: Event): void {
    if (this.isEditableTarget(event.target)) return;
    this.nextDay();
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  protected setZoomMode(mode: '24h' | 'active'): void {
    this.zoomMode.set(mode);
  }

  protected toggleLegendFilter(key: LegendKey): void {
    this.activeLegendFilter.update((current) => (current === key ? null : key));
  }

  protected clearLegendFilter(): void {
    this.activeLegendFilter.set(null);
  }

  protected hasLegendKind(key: LegendKey): boolean {
    return this.presentLegendKinds().has(key);
  }

  protected isSegmentDimmed(segment: TimelineSegment): boolean {
    const filter = this.activeLegendFilter();
    return filter !== null && this.legendKeyFor(segment) !== filter;
  }

  private legendKeyFor(segment: TimelineSegment): LegendKey {
    if (segment.kind === 'browsing') return 'browsing';
    if (segment.kind === 'meeting') {
      if (segment.provider === 'zoom') return 'zoom';
      if (segment.provider === 'microsoft_teams') return 'microsoft_teams';
      return 'google_meet';
    }
    return 'coding';
  }

  protected segmentLeftPct(segment: TimelineSegment): number {
    const { startMin, endMin } = this.viewBounds();
    const span = endMin - startMin;
    if (span <= 0) return segment.leftPct;
    return ((segment.startMin - startMin) / span) * 100;
  }

  protected segmentWidthPct(segment: TimelineSegment): number {
    const { startMin, endMin } = this.viewBounds();
    const span = endMin - startMin;
    if (span <= 0) return segment.widthPct;
    return Math.max(0.25, ((segment.endMin - segment.startMin) / span) * 100);
  }

  protected toggleExpandAll(): void {
    if (this.allExpanded()) {
      this.expandedKeys.set(new Set());
      return;
    }
    const keys = this.rows()
      .filter((row) => row.children.length > 0)
      .map((row) => row.key);
    this.expandedKeys.set(new Set(keys));
  }

  protected toggleRow(key: string): void {
    this.expandedKeys.update((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  protected isExpanded(key: string): boolean {
    return this.expandedKeys().has(key);
  }

  protected selectSegment(projectLabel: string, segment: TimelineSegment): void {
    const current = this.selectedDetail();
    if (current?.segment === segment) {
      this.selectedDetail.set(null);
      return;
    }
    this.selectedDetail.set({ projectLabel, segment });
  }

  protected clearSelection(): void {
    this.selectedDetail.set(null);
  }

  protected kindName(segment: TimelineSegment): string {
    if (segment.kind === 'meeting') {
      return segment.provider === 'zoom'
        ? 'Zoom'
        : segment.provider === 'microsoft_teams'
          ? 'Microsoft Teams'
          : 'Google Meet';
    }
    return kindLabel(segment.kind);
  }

  protected kindSwatch(segment: TimelineSegment): string {
    return this.segmentTone(segment);
  }

  protected segmentColor(segment: TimelineSegment): string | null {
    return segment.kind === 'meeting' ? meetingColor(segment.provider) : null;
  }

  protected segmentTone(segment: TimelineSegment): string {
    if (segment.kind === 'meeting') {
      return 'hover:brightness-110';
    }
    if (segment.kind === 'browsing') {
      return 'bg-foreground/45 hover:bg-foreground/60';
    }
    return 'bg-accent-strong hover:bg-accent';
  }

  private async loadDay(
    ymd: string,
    ownerUserId: string | undefined,
    groupByMember: boolean,
    source: 'all' | 'editor' | 'meet' | 'manual' | 'browsing',
    projectId: string | undefined,
  ): Promise<void> {
    const seq = ++this.loadSeq;
    this.expandedKeys.set(new Set());
    this.activeLegendFilter.set(null);
    this.loading.set(true);
    this.error.set(null);
    this.browsingWarning.set(null);

    const dayFromIso = new Date(zonedDayStartMs(ymd)).toISOString();
    const dayToIso = new Date(zonedDayEndMs(ymd)).toISOString();

    const includeBrowsing = (source === 'all' || source === 'browsing') && !projectId;
    const [res, manualRes, browsingRes] = await Promise.all([
      source === 'manual' || source === 'browsing'
        ? Promise.resolve({ data: [] as ActivityEvent[], error: null })
        : this.activity.dayEvents({ ymd, ownerUserId, source: source === 'all' ? 'all' : source, projectId }),
      source === 'editor' || source === 'meet' || source === 'browsing'
        ? Promise.resolve({ data: [] as ManualWorkEntryRow[] })
        : this.reports.listManualEntries({ fromIso: dayFromIso, toIso: dayToIso, ownerUserId }),
      includeBrowsing
        ? this.activity.dayBrowsingVisits({ ymd, ownerUserId })
        : Promise.resolve({ data: [] as BrowsingVisit[], error: null }),
    ]);
    if (seq !== this.loadSeq) {
      return;
    }
    if (res.error) {
      this.error.set(res.error);
      this.rows.set([]);
      this.totalSeconds.set(0);
      this.netSeconds.set(0);
      this.breakdown.set({ codingSeconds: 0, meetingSeconds: 0, browsingSeconds: 0, manualSeconds: 0 });
      this.loading.set(false);
      return;
    }
    if (browsingRes.error) {
      this.browsingWarning.set(`Browsing activity could not be loaded: ${browsingRes.error}`);
    }

    const events = res.data;
    const manualEntries = (manualRes.data ?? []).filter(
      (entry) => !projectId || entry.projectId === projectId,
    );
    const projectIds = [
      ...events.map((e) => e.projectId).filter((id): id is string => Boolean(id)),
      ...manualEntries.map((m) => m.projectId),
    ];
    const visits = browsingRes.data ?? [];
    const projectNames = await this.team.projectNamesFor(projectIds);
    const memberNames = groupByMember
      ? await this.team.displayNamesFor([
          ...events.map((event) => event.ownerUserId),
          ...manualEntries.map((entry) => entry.ownerUserId),
          ...visits.map((visit) => visit.ownerUserId),
        ])
      : new Map<string, string>();
    if (seq !== this.loadSeq) {
      return;
    }

    this.buildTimeline(ymd, events, manualEntries, visits, projectNames, groupByMember, memberNames);
    this.loading.set(false);
  }

  private buildTimeline(
    ymd: string,
    events: ActivityEvent[],
    manualEntries: ManualWorkEntryRow[],
    browsingVisits: BrowsingVisit[],
    projectNames: Map<string, string>,
    groupByMember: boolean,
    memberNames: ReadonlyMap<string, string>,
  ): void {
    const dayStartMs = zonedDayStartMs(ymd);
    const allIntervals: RawInterval[] = [];

    const resolveBucket = (ev: ActivityEvent): { projectKey: string; projectLabel: string } => {
      if (ev.projectId) {
        return { projectKey: `p:${ev.projectId}`, projectLabel: projectNames.get(ev.projectId) ?? 'Project' };
      }
      if (ev.source === 'meet') {
        if (ev.provider === 'zoom') return { projectKey: 'meet:zoom', projectLabel: 'Zoom' };
        if (ev.provider === 'microsoft_teams') return { projectKey: 'meet:teams', projectLabel: 'Microsoft Teams' };
        return { projectKey: 'meet:google', projectLabel: 'Google Meet' };
      }
      return { projectKey: 'unassigned', projectLabel: 'Unassigned' };
    };

    // 1. Editor intervals: 5-min focused gap, 0s idle tail, git milestones excluded.
    const editorBySession = new Map<string, ActivityEvent[]>();
    for (const ev of events) {
      if (ev.source !== 'editor') continue;
      if (ev.type === 'git_commit' || ev.type === 'git_push') continue;
      const sid = `${ev.ownerUserId}:${ev.sessionId ?? ev.key}`;
      const list = editorBySession.get(sid) ?? [];
      list.push(ev);
      editorBySession.set(sid, list);
    }

    for (const [, list] of editorBySession) {
      list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      for (let i = 0; i < list.length; i += 1) {
        const cur = list[i];
        if (cur.type === 'context_stop') continue;
        const startMin = minuteOfIstDay(cur.occurredAt, dayStartMs);
        const next = list[i + 1];
        let endMin: number;
        if (next) {
          const nextMin = minuteOfIstDay(next.occurredAt, dayStartMs);
          const gap = nextMin - startMin;
          if (gap <= 0) continue;
          if (next.type === 'context_stop') {
            endMin = nextMin;
          } else if (gap <= CODING_GAP_MIN) {
            endMin = nextMin;
          } else {
            endMin = Math.min(MINUTES_PER_DAY, startMin + TAIL_CREDIT_MIN);
          }
        } else {
          endMin = Math.min(MINUTES_PER_DAY, startMin + TAIL_CREDIT_MIN);
        }
        if (endMin <= startMin) continue;
        const { projectKey, projectLabel } = resolveBucket(cur);
        allIntervals.push({
          startMin,
          endMin,
          projectKey,
          projectLabel,
          language: cur.language ?? null,
          source: 'editor',
          kind: 'coding',
          pageTitle: null,
          pageUrl: null,
          provider: null,
          ownerUserId: cur.ownerUserId,
        });
      }
    }

    // 2. Meet intervals: pair meet_join -> meet_checkpoint -> meet_leave (matching report-engine).
    const meetBySession = new Map<string, ActivityEvent[]>();
    for (const ev of events) {
      if (ev.source !== 'meet') continue;
      const sid = `${ev.ownerUserId}:${ev.sessionId ?? ev.key}`;
      const list = meetBySession.get(sid) ?? [];
      list.push(ev);
      meetBySession.set(sid, list);
    }

    for (const [, list] of meetBySession) {
      list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      let open: ActivityEvent | null = null;
      let emitted = false;
      for (const ev of list) {
        if (ev.type === 'meet_join' || (ev.type === 'meet_checkpoint' && !open)) {
          open = ev;
        }
        if ((ev.type === 'meet_leave' || ev.type === 'meet_checkpoint') && open) {
          const startMin = minuteOfIstDay(open.occurredAt, dayStartMs);
          const endMin = minuteOfIstDay(ev.occurredAt, dayStartMs);
          if (endMin > startMin) {
            const { projectKey, projectLabel } = resolveBucket(open.projectId ? open : ev);
            allIntervals.push({
              startMin,
              endMin,
              projectKey,
              projectLabel,
              language: null,
              source: 'meet',
              kind: 'meeting',
              pageTitle: null,
              pageUrl: null,
              provider: open.provider ?? ev.provider ?? 'google_meet',
              ownerUserId: open.ownerUserId,
            });
            emitted = true;
          }
          open = ev.type === 'meet_leave' ? null : ev;
        }
      }
      // Single open meet_join without leave/checkpoint yet: credit 2-min tail so it is visible.
      if (open && !emitted) {
        const startMin = minuteOfIstDay(open.occurredAt, dayStartMs);
        const endMin = Math.min(MINUTES_PER_DAY, startMin + TAIL_CREDIT_MIN);
        if (endMin > startMin) {
          const { projectKey, projectLabel } = resolveBucket(open);
          allIntervals.push({
            startMin,
            endMin,
            projectKey,
            projectLabel,
            language: null,
            source: 'meet',
            kind: 'meeting',
            pageTitle: null,
            pageUrl: null,
            provider: open.provider ?? 'google_meet',
            ownerUserId: open.ownerUserId,
          });
        }
      }
    }

    // 3. Manual work entries (clipped to this Asia/Kolkata day; clearly labeled Manual).
    for (const entry of manualEntries) {
      const startMin = minuteOfIstDay(entry.startsAt, dayStartMs);
      const endMin = minuteOfIstDay(entry.endsAt, dayStartMs);
      if (endMin <= startMin) continue;
      const baseName = projectNames.get(entry.projectId) ?? 'Project';
      allIntervals.push({
        startMin,
        endMin,
        projectKey: `manual:${entry.projectId}`,
        projectLabel: `${baseName} (Manual)`,
        language: null,
        source: 'manual',
        kind: 'manual',
        pageTitle: null,
        pageUrl: null,
        provider: null,
        ownerUserId: entry.ownerUserId,
      });
    }

    for (const visit of browsingVisits) {
      const startMin = minuteOfIstDay(visit.startedAt, dayStartMs);
      const endMin = minuteOfIstDay(visit.endedAt, dayStartMs);
      if (endMin <= startMin) continue;
      const domain = visit.domain || 'Browsing';
      allIntervals.push({
        startMin,
        endMin,
        projectKey: `browse:${domain}`,
        projectLabel: domain,
        language: null,
        source: 'browsing',
        kind: 'browsing',
        pageTitle: visit.pageTitle || domain,
        pageUrl: visit.sanitizedUrl,
        provider: null,
        ownerUserId: visit.ownerUserId,
      });
    }

    const built = groupByMember
      ? memberRows(allIntervals, memberNames)
      : projectRows(allIntervals);

    const grossTotal = built.reduce((sum, row) => sum + row.durationSeconds, 0);
    const unionRanges = mergeIntervals(allIntervals.map((interval) => ({ ...interval, kind: 'coding' as const })));
    const netTotal = Math.round(unionRanges.reduce((sum, r) => sum + (r.endMin - r.startMin) * 60, 0));

    const sumKind = (kind: SegmentKind): number => {
      const merged = mergeIntervals(allIntervals.filter((interval) => interval.kind === kind));
      return Math.round(merged.reduce((sum, r) => sum + (r.endMin - r.startMin) * 60, 0));
    };

    this.rows.set(built);
    this.totalSeconds.set(grossTotal);
    this.netSeconds.set(netTotal);
    this.breakdown.set({
      codingSeconds: sumKind('coding'),
      meetingSeconds: sumKind('meeting'),
      browsingSeconds: sumKind('browsing'),
      manualSeconds: sumKind('manual'),
    });
  }
}
