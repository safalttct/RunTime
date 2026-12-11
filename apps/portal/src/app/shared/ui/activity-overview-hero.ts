import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { GlassCard } from './glass-card';
import { Skeleton } from './skeleton';

export interface OverviewStat {
  label: string;
  value: string;
  hint?: string;
}

/**
 * Formats a YYYY-MM-DD date string as "Tue Dec 8th" for the Most Active card.
 */
export function formatShortOrdinalDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) {
    return ymd;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const month = date.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  const suffix =
    d % 100 >= 11 && d % 100 <= 13
      ? 'th'
      : d % 10 === 1
        ? 'st'
        : d % 10 === 2
          ? 'nd'
          : d % 10 === 3
            ? 'rd'
            : 'th';
  return `${weekday} ${month} ${d}${suffix}`;
}

/**
 * Unified top-of-dashboard Activity Overview hero card:
 * prominent combined total on the left, 3 summary tiles on the right,
 * and an optional compact breakdown strip along the bottom (zero duplication).
 */
@Component({
  selector: 'app-activity-overview-hero',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlassCard, Skeleton],
  host: { class: 'block' },
  template: `
    <app-glass-card tier="elevated" padding="md">
      <div class="grid gap-5 lg:grid-cols-12 lg:items-center">
        <div class="flex flex-col gap-1 lg:col-span-5">
          <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Combined time</p>
          @if (loading()) {
            <app-skeleton class="h-11 w-52 sm:h-12" />
            <app-skeleton class="mt-1 h-4 w-36" />
          } @else {
            <p class="font-heading text-4xl font-semibold tracking-tight tabular-nums text-foreground sm:text-5xl">
              {{ totalValue() }}
            </p>
            <p class="text-sm text-muted">over the {{ rangeLabel() }} · overlap removed</p>
          }
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-7">
          <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] px-4 py-3">
            <p class="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">Current day</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-6 w-20" />
              <app-skeleton class="mt-1.5 h-3.5 w-12" />
            } @else {
              <p class="mt-1 font-heading text-lg font-semibold tabular-nums text-foreground sm:text-xl">
                {{ currentDayValue() }}
              </p>
              <p class="mt-0.5 text-xs text-muted">Today</p>
            }
          </div>

          <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] px-4 py-3">
            <p class="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">Average per active day</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-6 w-24" />
              <app-skeleton class="mt-1.5 h-3.5 w-20" />
            } @else {
              <p class="mt-1 font-heading text-lg font-semibold tabular-nums text-foreground sm:text-xl">
                {{ dailyAverageValue() }}
              </p>
              <p class="mt-0.5 text-xs text-muted">{{ activeDaysHint() }}</p>
            }
          </div>

          <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] px-4 py-3">
            <p class="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">Most active</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-6 w-28" />
              <app-skeleton class="mt-1.5 h-3.5 w-14" />
            } @else {
              <p class="mt-1 font-heading text-lg font-semibold tabular-nums text-foreground sm:text-xl">
                {{ mostActiveValue() }}
              </p>
              <p class="mt-0.5 text-xs text-muted">top day</p>
            }
          </div>
        </div>
      </div>

      @if (stats().length > 0) {
        <div
          class="mt-5 grid grid-cols-1 gap-3 border-t border-glass-line pt-4 sm:grid-cols-3"
          [class.xl:grid-cols-4]="stats().length === 4"
        >
          @for (stat of stats(); track stat.label) {
            <div class="flex items-baseline justify-between gap-2 rounded-xl bg-foreground/[0.02] px-3.5 py-2.5 sm:flex-col sm:gap-0.5">
              <span class="text-xs font-medium text-muted">{{ stat.label }}</span>
              @if (loading()) {
                <app-skeleton class="h-5 w-16" />
              } @else {
                <div class="flex items-baseline gap-2">
                  <span class="font-heading text-base font-semibold tabular-nums text-foreground sm:text-lg">
                    {{ stat.value }}
                  </span>
                  @if (stat.hint) {
                    <span class="truncate text-xs text-muted">{{ stat.hint }}</span>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </app-glass-card>
  `,
})
export class ActivityOverviewHero {
  readonly loading = input(false);
  readonly totalValue = input.required<string>();
  readonly rangeLabel = input.required<string>();
  readonly currentDayValue = input.required<string>();
  readonly dailyAverageValue = input.required<string>();
  readonly activeDaysHint = input.required<string>();
  readonly mostActiveValue = input.required<string>();
  readonly stats = input<readonly OverviewStat[]>([]);
}
