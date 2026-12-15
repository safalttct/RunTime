import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LucideChevronLeft, LucideChevronRight, LucideX } from '@lucide/angular';
import { formatDuration } from '@runtime/tracking-core';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  BrowsingVisit,
  MeetingProvider,
  meetingProviderColor,
} from '../../core/analytics/activity-analytics.service';
import { reportTimeZone, shiftYmd, ymdInReportZone, zonedDayStartMs } from '../../core/analytics/dashboard-math';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import { isIstWeekend } from '../../core/reports/weekend-support';
import { ManualWorkEntryRow, ReportService } from '../../core/reports/report.service';
import { TeamDataService } from '../../core/team/team-data.service';
import { formatShortOrdinalDate } from '../ui/activity-overview-hero';
import { GlassCard } from '../ui/glass-card';
import { Skeleton } from '../ui/skeleton';

type SegmentKind = 'coding' | 'meeting' | 'manual' | 'browsing';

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

interface GitMarker {
  minute: number;
  leftPct: number;
  kind: 'commit' | 'push';
  label: string;
}

interface TimelineRow {
  key: string;
  label: string;
  durationSeconds: number;
  durationShort: string;
  segments: TimelineSegment[];
  /** Zero-minute Git milestones (commit / push). */
  markers: GitMarker[];
  /** Per-site rows shown when a grouped browsing row is expanded. */
  children: TimelineRow[];
}

const MINUTES_PER_DAY = 1440;
/** Align with WakaTime idle timeout and report-engine CODING_GAP_SECONDS (15 min). */
const CODING_GAP_MIN = 15;
/** WakaTime-style tail credit after the final heartbeat of a session (2 min). */
const TAIL_CREDIT_MIN = 2;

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
  const mins = Math.round(totalSeconds / 60);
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

function projectRows(
  intervals: readonly RawInterval[],
  markersByProject: ReadonlyMap<string, GitMarker[]> = new Map(),
  labelsByProject: ReadonlyMap<string, string> = new Map(),
): TimelineRow[] {
  const grouped = new Map<string, { label: string; intervals: RawInterval[] }>();
  for (const iv of intervals) {
    const bucket = grouped.get(iv.projectKey);
    if (bucket) {
      bucket.intervals.push(iv);
    } else {
      grouped.set(iv.projectKey, { label: iv.projectLabel, intervals: [iv] });
    }
  }
  for (const [key, markers] of markersByProject) {
    if (markers.length === 0 || grouped.has(key)) continue;
    grouped.set(key, { label: labelsByProject.get(key) ?? 'Project', intervals: [] });
  }

  const built: TimelineRow[] = [];
  const browseChildren: TimelineRow[] = [];
  const browseIntervals: RawInterval[] = [];
  for (const [key, bucket] of grouped) {
    const markers = markersByProject.get(key) ?? [];
    if (key.startsWith('browse:')) {
      browseChildren.push(timelineRow(key, bucket.label, bucket.intervals));
      browseIntervals.push(...bucket.intervals);
    } else {
      built.push(timelineRow(key, bucket.label, bucket.intervals, [], markers));
    }
  }
  if (browseChildren.length > 0) {
    browseChildren.sort((a, b) => b.durationSeconds - a.durationSeconds || a.label.localeCompare(b.label));
    built.push(timelineRow('browse', 'Browsing', browseIntervals, browseChildren));
  }
  built.sort((a, b) => {
    if (a.key === 'browse') return 1;
    if (b.key === 'browse') return -1;
    const markerBoost = (row: TimelineRow) => (row.markers.length > 0 && row.durationSeconds === 0 ? 1 : 0);
    return (
      b.durationSeconds - a.durationSeconds ||
      markerBoost(b) - markerBoost(a) ||
      a.label.localeCompare(b.label)
    );
  });
  return built;
}

function memberRows(
  intervals: readonly RawInterval[],
  names: ReadonlyMap<string, string>,
  markersByOwnerProject: ReadonlyMap<string, ReadonlyMap<string, GitMarker[]>> = new Map(),
  labelsByProject: ReadonlyMap<string, string> = new Map(),
): TimelineRow[] {
  const byOwner = new Map<string, RawInterval[]>();
  for (const interval of intervals) {
    const list = byOwner.get(interval.ownerUserId) ?? [];
    list.push(interval);
    byOwner.set(interval.ownerUserId, list);
  }
  for (const ownerId of markersByOwnerProject.keys()) {
    if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
  }
  return [...byOwner.entries()]
    .map(([ownerId, owned]) => {
      const ownerMarkers = markersByOwnerProject.get(ownerId) ?? new Map<string, GitMarker[]>();
      const children = projectRows(owned, ownerMarkers, labelsByProject).flatMap((row) =>
        row.children.length > 0 ? row.children.map((child) => ({ ...child, children: [] as TimelineRow[] })) : [row],
      );
      const name = names.get(ownerId)?.trim() || 'Team member';
      const aggregatedMarkers = children.flatMap((child) => child.markers);
      const work = timelineRow(
        `user:${ownerId}`,
        name,
        owned.filter((interval) => interval.kind !== 'browsing'),
        children,
        aggregatedMarkers,
      );
      const full = timelineRow(`user:${ownerId}`, name, owned, children, aggregatedMarkers);
      return { ...full, durationSeconds: work.durationSeconds, durationShort: work.durationShort };
    })
    .sort((a, b) => b.durationSeconds - a.durationSeconds || a.label.localeCompare(b.label));
}

function timelineRow(
  key: string,
  label: string,
  intervals: readonly RawInterval[],
  children: TimelineRow[] = [],
  markers: GitMarker[] = [],
): TimelineRow {
  const { segments, durationSeconds } = segmentsFromIntervals(intervals);
  return {
    key,
    label,
    durationSeconds,
    durationShort: formatHm(durationSeconds),
    segments,
    markers,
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
  imports: [GlassCard, Skeleton, LucideChevronLeft, LucideChevronRight, LucideX],
  host: {
    class: 'block',
    '(document:keydown.escape)': 'clearSelection()',
  },
  template: `
    <app-glass-card tier="elevated" padding="lg">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            (click)="prevDay()"
            aria-label="Previous day"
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
              <span class="text-accent-text underline decoration-accent/40 underline-offset-4">{{ dateLabel() }}</span>
            </h2>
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
                title="Net time after removing overlapping coding and meeting intervals"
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
            class="flex size-8 items-center justify-center rounded-full border border-accent/40 bg-accent-soft text-accent-text transition-colors hover:bg-accent-strong hover:text-white disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <svg lucideChevronRight [size]="16"></svg>
          </button>
        </div>

        <span class="text-xs text-muted">24-hour activity · {{ zoneLabel() }}</span>
      </div>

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
        <div class="mt-5 rounded-2xl border border-glass-line bg-foreground/[0.02] px-4 py-8 text-center">
          <p class="text-sm text-muted">No tracked activity on {{ dateLabel() }}.</p>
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

          <ul class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" aria-label="Activity colors">
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-sm bg-accent-strong" aria-hidden="true"></span>
              Coding
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-sm" style="background-color: #FFBA00" aria-hidden="true"></span>
              Google Meet
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-sm" style="background-color: #0B5CFF" aria-hidden="true"></span>
              Zoom
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-sm" style="background-color: #5B5FC7" aria-hidden="true"></span>
              Teams
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-sm bg-foreground/45" aria-hidden="true"></span>
              Browsing
            </li>
          </ul>

          <div class="min-w-[36rem] sm:min-w-[680px]">
            <!-- Hour axis -->
            <div class="grid grid-cols-[7.5rem_1fr] items-end gap-2 pb-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
              <span class="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">{{ groupByMember() ? 'Member' : 'Project' }}</span>
              <div class="flex justify-between text-[10px] font-mono text-muted">
                @for (tick of hourTicks; track $index) {
                  <span>{{ tick }}</span>
                }
              </div>
            </div>

            <!-- Project rows -->
            <div class="divide-y divide-glass-line border-y border-glass-line">
              @for (row of rows(); track row.key) {
                <div>
                  <div class="grid grid-cols-[7.5rem_1fr] items-center gap-2 py-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
                    <div class="flex items-center justify-between gap-1 pr-1 sm:gap-2">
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

                    <div class="relative h-5 rounded-md bg-foreground/[0.03]">
                      @for (seg of row.segments; track $index) {
                        <button
                          type="button"
                          (click)="selectSegment(row.label, seg)"
                          class="absolute top-0.5 bottom-0.5 cursor-pointer rounded-[3px] transition-all hover:ring-2 hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                          [class]="segmentTone(seg)"
                        [class.ring-2]="selectedDetail()?.segment === seg"
                        [class.ring-foreground]="selectedDetail()?.segment === seg"
                        [style.left.%]="seg.leftPct"
                        [style.width.%]="seg.widthPct"
                        [style.background-color]="segmentColor(seg)"
                        [title]="kindName(seg) + ' · ' + row.label + ' · ' + seg.tooltip + '. Click for details.'"
                        [attr.aria-label]="kindName(seg) + ' ' + row.label + ' ' + seg.tooltip + '. Click for details.'"
                        ></button>
                      }
                      @for (marker of row.markers; track $index) {
                        <span
                          class="pointer-events-none absolute top-0.5 z-10 h-4 w-0.5 -translate-x-1/2 rounded-full"
                          [class.bg-emerald-500]="marker.kind === 'commit'"
                          [class.bg-sky-500]="marker.kind === 'push'"
                          [style.left.%]="marker.leftPct"
                          [title]="marker.label + ' · ' + row.label"
                          [attr.aria-label]="marker.label + ' on ' + row.label"
                        ></span>
                      }
                    </div>
                  </div>

                  @if (row.children.length > 0 && isExpanded(row.key)) {
                    @for (child of row.children; track child.key) {
                      <div class="grid grid-cols-[7.5rem_1fr] items-center gap-2 bg-foreground/[0.02] py-1.5 sm:grid-cols-[12rem_1fr] sm:gap-3">
                        <div class="flex items-center justify-between gap-1 pr-1 pl-3 sm:gap-2 sm:pl-5">
                          <span class="truncate text-xs text-foreground/80" [title]="child.label">{{ child.label }}</span>
                          <span class="shrink-0 font-mono text-[11px] tabular-nums text-muted">{{ child.durationShort }}</span>
                        </div>
                        <div class="relative h-4 rounded-md bg-foreground/[0.03]">
                          @for (seg of child.segments; track $index) {
                            <button
                              type="button"
                              (click)="selectSegment(child.label, seg)"
                              class="absolute top-0.5 bottom-0.5 cursor-pointer rounded-[3px] transition-all hover:ring-2 hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                              [class]="segmentTone(seg)"
                              [class.ring-2]="selectedDetail()?.segment === seg"
                              [class.ring-foreground]="selectedDetail()?.segment === seg"
                              [style.left.%]="seg.leftPct"
                              [style.width.%]="seg.widthPct"
                              [style.background-color]="segmentColor(seg)"
                              [title]="kindName(seg) + ' · ' + child.label + ' · ' + seg.tooltip + '. Click for details.'"
                              [attr.aria-label]="kindName(seg) + ' ' + child.label + ' ' + seg.tooltip + '. Click for details.'"
                            ></button>
                          }
                          @for (marker of child.markers; track $index) {
                            <span
                              class="pointer-events-none absolute top-0.5 z-10 h-3 w-0.5 -translate-x-1/2 rounded-full"
                              [class.bg-emerald-500]="marker.kind === 'commit'"
                              [class.bg-sky-500]="marker.kind === 'push'"
                              [style.left.%]="marker.leftPct"
                              [title]="marker.label + ' · ' + child.label"
                              [attr.aria-label]="marker.label + ' on ' + child.label"
                            ></span>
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

  protected readonly hourTicks = HOUR_TICKS;
  protected readonly selectedYmd = signal(ymdInReportZone(new Date()));
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = signal<TimelineRow[]>([]);
  /** Gross WakaTime-style total (sum of rows). */
  protected readonly totalSeconds = signal(0);
  /** Net total with overlapping coding/meeting minutes removed. */
  protected readonly netSeconds = signal(0);
  protected readonly selectedDetail = signal<SelectedSegmentDetail | null>(null);
  protected readonly expandedKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly zoneLabel = computed(() => this.settings.settings().reportTimeZone || reportTimeZone());

  protected readonly isToday = computed(() => this.selectedYmd() >= ymdInReportZone(new Date()));
  protected readonly isWeekendDay = computed(() => isIstWeekend(this.selectedYmd()));
  protected readonly totalLabel = computed(() => formatDuration(this.totalSeconds()));
  protected readonly netLabel = computed(() => formatDuration(this.netSeconds()));
  protected readonly hasOverlap = computed(() => Math.abs(this.totalSeconds() - this.netSeconds()) >= 60);
  protected readonly dateLabel = computed(() => {
    const ymd = this.selectedYmd();
    const year = ymd.slice(0, 4);
    return `${formatShortOrdinalDate(ymd)} ${year}`;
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
    this.loading.set(true);
    this.error.set(null);

    const dayFromIso = `${ymd}T00:00:00+05:30`;
    const dayToIso = `${ymd}T23:59:59.999+05:30`;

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
      this.loading.set(false);
      return;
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

    // Git milestones are markers only — never coding intervals.
    // Keyed by owner so admin member-grouped rows keep each person's markers.
    const markersByOwnerProject = new Map<string, Map<string, GitMarker[]>>();
    const markerLabels = new Map<string, string>();
    for (const ev of events) {
      if (ev.source !== 'editor') continue;
      if (ev.type !== 'git_commit' && ev.type !== 'git_push') continue;
      const { projectKey, projectLabel } = resolveBucket(ev);
      markerLabels.set(projectKey, projectLabel);
      const minute = minuteOfIstDay(ev.occurredAt, dayStartMs);
      const kind = ev.type === 'git_push' ? 'push' : 'commit';
      const byProject = markersByOwnerProject.get(ev.ownerUserId) ?? new Map<string, GitMarker[]>();
      const list = byProject.get(projectKey) ?? [];
      list.push({
        minute,
        leftPct: (minute / MINUTES_PER_DAY) * 100,
        kind,
        label: kind === 'push' ? 'Push' : 'Commit',
      });
      byProject.set(projectKey, list);
      markersByOwnerProject.set(ev.ownerUserId, byProject);
    }

    const markersByProject = new Map<string, GitMarker[]>();
    for (const byProject of markersByOwnerProject.values()) {
      for (const [projectKey, list] of byProject) {
        const merged = markersByProject.get(projectKey) ?? [];
        merged.push(...list);
        markersByProject.set(projectKey, merged);
      }
    }

    // 1. Editor intervals: WakaTime 15-min idle timeout + 2-min tail credit.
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
          endMin = gap <= CODING_GAP_MIN ? nextMin : Math.min(MINUTES_PER_DAY, startMin + TAIL_CREDIT_MIN);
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
      ? memberRows(allIntervals, memberNames, markersByOwnerProject, markerLabels)
      : projectRows(allIntervals, markersByProject, markerLabels);

    const workIntervals = allIntervals.filter((interval) => interval.kind !== 'browsing');
    const workRows = built.filter((row) => row.key !== 'browse');
    const grossTotal = workRows.reduce((sum, row) => sum + row.durationSeconds, 0);
    const unionRanges = mergeIntervals(workIntervals.map((interval) => ({ ...interval, kind: 'coding' as const })));
    const netTotal = Math.round(unionRanges.reduce((sum, r) => sum + (r.endMin - r.startMin) * 60, 0));

    this.rows.set(built);
    this.totalSeconds.set(grossTotal);
    this.netSeconds.set(netTotal);
  }
}
