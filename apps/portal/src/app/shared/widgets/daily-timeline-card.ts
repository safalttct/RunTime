import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LucideChevronLeft, LucideChevronRight, LucideX } from '@lucide/angular';
import { formatDuration } from '@runtime/tracking-core';
import { ActivityAnalyticsService, ActivityEvent } from '../../core/analytics/activity-analytics.service';
import { shiftYmd, ymdInReportZone } from '../../core/analytics/dashboard-math';
import { TeamDataService } from '../../core/team/team-data.service';
import { formatShortOrdinalDate } from '../ui/activity-overview-hero';
import { GlassCard } from '../ui/glass-card';
import { Skeleton } from '../ui/skeleton';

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
}

const MINUTES_PER_DAY = 1440;
const MERGE_GAP_MIN = 2.5;
const MIN_BLOCK_MIN = 1;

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

interface EventPoint {
  min: number;
  language: string | null;
  source: 'editor' | 'meet';
}

interface MergedRange {
  startMin: number;
  endMin: number;
  languages: string[];
  sources: string[];
  eventCount: number;
}

function mergeEventPoints(points: EventPoint[]): MergedRange[] {
  if (points.length === 0) {
    return [];
  }
  const sorted = [...points].sort((a, b) => a.min - b.min);
  const ranges: MergedRange[] = [];

  let start = sorted[0].min;
  let end = Math.min(MINUTES_PER_DAY, start + MIN_BLOCK_MIN);
  let langs = new Set<string>(sorted[0].language ? [sorted[0].language] : []);
  let srcs = new Set<string>([sorted[0].source === 'meet' ? 'Google Meet' : 'IDE Editor']);
  let count = 1;

  for (let i = 1; i < sorted.length; i += 1) {
    const p = sorted[i];
    if (p.min - end <= MERGE_GAP_MIN) {
      end = Math.min(MINUTES_PER_DAY, Math.max(end, p.min + MIN_BLOCK_MIN));
      if (p.language) {
        langs.add(p.language);
      }
      srcs.add(p.source === 'meet' ? 'Google Meet' : 'IDE Editor');
      count += 1;
    } else {
      ranges.push({
        startMin: start,
        endMin: end,
        languages: [...langs],
        sources: [...srcs],
        eventCount: count,
      });
      start = p.min;
      end = Math.min(MINUTES_PER_DAY, p.min + MIN_BLOCK_MIN);
      langs = new Set<string>(p.language ? [p.language] : []);
      srcs = new Set<string>([p.source === 'meet' ? 'Google Meet' : 'IDE Editor']);
      count = 1;
    }
  }
  ranges.push({
    startMin: start,
    endMin: end,
    languages: [...langs],
    sources: [...srcs],
    eventCount: count,
  });
  return ranges;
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

        <span class="text-xs text-muted">24-hour activity · Asia/Kolkata</span>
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
              </div>
            </div>
          }

          <div class="min-w-[680px]">
            <!-- Hour axis -->
            <div class="grid grid-cols-[12rem_1fr] items-end gap-3 pb-2">
              <span class="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">Project</span>
              <div class="flex justify-between text-[10px] font-mono text-muted">
                @for (tick of hourTicks; track $index) {
                  <span>{{ tick }}</span>
                }
              </div>
            </div>

            <!-- Project rows -->
            <div class="divide-y divide-glass-line border-y border-glass-line">
              @for (row of rows(); track row.key) {
                <div class="grid grid-cols-[12rem_1fr] items-center gap-3 py-2">
                  <div class="flex items-center justify-between gap-2 pr-1">
                    <span class="truncate text-xs font-medium text-foreground sm:text-sm" [title]="row.label">
                      {{ row.label }}
                    </span>
                    <span class="shrink-0 font-mono text-xs tabular-nums text-muted">
                      {{ row.durationShort }}
                    </span>
                  </div>

                  <div class="relative h-5 rounded-md bg-foreground/[0.03]">
                    @for (seg of row.segments; track $index) {
                      <button
                        type="button"
                        (click)="selectSegment(row.label, seg)"
                        class="absolute top-0.5 bottom-0.5 cursor-pointer rounded-[3px] bg-accent-strong/90 transition-all hover:bg-accent hover:ring-2 hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                        [class.ring-2]="selectedDetail()?.segment === seg"
                        [class.ring-foreground]="selectedDetail()?.segment === seg"
                        [style.left.%]="seg.leftPct"
                        [style.width.%]="seg.widthPct"
                        [title]="row.label + ' · ' + seg.tooltip + ' (click for details)'"
                        [attr.aria-label]="row.label + ' ' + seg.tooltip"
                      ></button>
                    }
                  </div>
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
  private readonly team = inject(TeamDataService);

  readonly ownerUserId = input<string | undefined>(undefined);
  readonly source = input<'all' | 'editor' | 'meet'>('all');
  readonly projectId = input<string | undefined>(undefined);

  protected readonly hourTicks = HOUR_TICKS;
  protected readonly selectedYmd = signal(ymdInReportZone(new Date()));
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly rows = signal<TimelineRow[]>([]);
  protected readonly totalSeconds = signal(0);
  protected readonly selectedDetail = signal<SelectedSegmentDetail | null>(null);

  protected readonly isToday = computed(() => this.selectedYmd() >= ymdInReportZone(new Date()));
  protected readonly totalLabel = computed(() => formatDuration(this.totalSeconds()));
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
      const source = this.source();
      const projectId = this.projectId();
      void this.loadDay(ymd, ownerUserId, source, projectId);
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

  private async loadDay(
    ymd: string,
    ownerUserId: string | undefined,
    source: 'all' | 'editor' | 'meet',
    projectId: string | undefined,
  ): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.error.set(null);

    const res = await this.activity.dayEvents({ ymd, ownerUserId, source, projectId });
    if (seq !== this.loadSeq) {
      return;
    }
    if (res.error) {
      this.error.set(res.error);
      this.rows.set([]);
      this.totalSeconds.set(0);
      this.loading.set(false);
      return;
    }

    const events = res.data;
    const projectIds = events.map((e) => e.projectId).filter((id): id is string => Boolean(id));
    const projectNames = await this.team.projectNamesFor(projectIds);
    if (seq !== this.loadSeq) {
      return;
    }

    this.buildTimeline(ymd, events, projectNames);
    this.loading.set(false);
  }

  private buildTimeline(ymd: string, events: ActivityEvent[], projectNames: Map<string, string>): void {
    const dayStartMs = Date.parse(`${ymd}T00:00:00+05:30`);
    const grouped = new Map<string, { label: string; points: EventPoint[] }>();
    const allPoints: EventPoint[] = [];

    for (const event of events) {
      const point: EventPoint = {
        min: minuteOfIstDay(event.occurredAt, dayStartMs),
        language: event.language ?? null,
        source: event.source,
      };
      allPoints.push(point);

      let key: string;
      let label: string;
      if (event.projectId) {
        key = `p:${event.projectId}`;
        label = projectNames.get(event.projectId) ?? 'Project';
      } else if (event.source === 'meet') {
        key = 'meet';
        label = 'Google Meet';
      } else {
        key = 'unassigned';
        label = 'Unassigned';
      }

      const bucket = grouped.get(key);
      if (bucket) {
        bucket.points.push(point);
      } else {
        grouped.set(key, { label, points: [point] });
      }
    }

    const built: TimelineRow[] = [];
    for (const [key, bucket] of grouped) {
      const merged = mergeEventPoints(bucket.points);
      const durationSeconds = Math.round(
        merged.reduce((sum, r) => sum + (r.endMin - r.startMin) * 60, 0),
      );
      const segments: TimelineSegment[] = merged.map((r) => {
        const startClock = formatClock(r.startMin);
        const endClock = formatClock(r.endMin);
        return {
          startMin: r.startMin,
          endMin: r.endMin,
          leftPct: (r.startMin / MINUTES_PER_DAY) * 100,
          widthPct: Math.max(0.25, ((r.endMin - r.startMin) / MINUTES_PER_DAY) * 100),
          tooltip: `${startClock} – ${endClock}`,
          startClock,
          endClock,
          durationMinutes: Math.max(1, Math.round(r.endMin - r.startMin)),
          languages: r.languages,
          sources: r.sources,
          eventCount: r.eventCount,
        };
      });
      built.push({
        key,
        label: bucket.label,
        durationSeconds,
        durationShort: formatHm(durationSeconds),
        segments,
      });
    }

    built.sort((a, b) => b.durationSeconds - a.durationSeconds);

    const unionRanges = mergeEventPoints(allPoints);
    const total = Math.round(unionRanges.reduce((sum, r) => sum + (r.endMin - r.startMin) * 60, 0));

    this.rows.set(built);
    this.totalSeconds.set(total);
  }
}
