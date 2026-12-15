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
 * prominent combined total on the left, summary tiles on the right,
 * and an optional compact breakdown strip along the bottom.
 */
@Component({
  selector: 'app-activity-overview-hero',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlassCard, Skeleton],
  host: { class: 'block' },
  template: `
    <app-glass-card tier="elevated" padding="sm">
      <div class="grid gap-4 sm:gap-5 lg:grid-cols-12 lg:items-center">
        <div class="flex flex-col gap-1 lg:col-span-5">
          <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Combined time</p>
          @if (loading()) {
            <app-skeleton class="h-10 w-44 sm:h-12" />
            <app-skeleton class="mt-1 h-4 w-36" />
          } @else {
            <p class="font-heading text-3xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl lg:text-5xl">
              {{ totalValue() }}
            </p>
            <p class="text-sm text-muted">over the {{ rangeLabel() }} · overlap removed</p>
          }
        </div>

        <div class="grid grid-cols-2 gap-2 min-[360px]:gap-3 sm:grid-cols-3 lg:col-span-7">
          <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] px-3 py-2.5 sm:px-4 sm:py-3">
            <p class="text-[10px] font-medium uppercase tracking-[0.12em] text-muted sm:text-[11px]">Current day</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-5 w-16" />
              <app-skeleton class="mt-1 h-3 w-10" />
            } @else {
              <p class="mt-1 font-heading text-base font-semibold tabular-nums text-foreground sm:text-lg">
                {{ currentDayValue() }}
              </p>
              <p class="mt-0.5 text-xs text-muted">Today</p>
            }
          </div>

          <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] px-3 py-2.5 sm:px-4 sm:py-3">
            <p class="text-[10px] font-medium uppercase tracking-[0.12em] text-muted sm:text-[11px]">Avg / active day</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-5 w-16" />
              <app-skeleton class="mt-1 h-3 w-16" />
            } @else {
              <p class="mt-1 font-heading text-base font-semibold tabular-nums text-foreground sm:text-lg">
                {{ dailyAverageValue() }}
              </p>
              <p class="mt-0.5 truncate text-xs text-muted">{{ activeDaysHint() }}</p>
            }
          </div>

          <div class="col-span-2 rounded-2xl border border-glass-line bg-foreground/[0.03] px-3 py-2.5 sm:col-span-1 sm:px-4 sm:py-3">
            <p class="text-[10px] font-medium uppercase tracking-[0.12em] text-muted sm:text-[11px]">Most active</p>
            @if (loading()) {
              <app-skeleton class="mt-2 h-5 w-20" />
              <app-skeleton class="mt-1 h-3 w-12" />
            } @else {
              <p class="mt-1 font-heading text-base font-semibold tabular-nums text-foreground sm:text-lg">
                {{ mostActiveValue() }}
              </p>
              <p class="mt-0.5 text-xs text-muted">top day</p>
            }
          </div>
        </div>
      </div>

      @if (stats().length > 0) {
        <div
          class="mt-4 grid grid-cols-2 gap-2 border-t border-glass-line pt-3 min-[360px]:gap-3 sm:grid-cols-3"
          [class.xl:grid-cols-4]="stats().length === 4"
        >
          @for (stat of stats(); track stat.label) {
            <div class="flex min-w-0 flex-col gap-0.5 rounded-xl bg-foreground/[0.02] px-3 py-2">
              <span class="truncate text-[11px] font-medium text-muted">{{ stat.label }}</span>
              @if (loading()) {
                <app-skeleton class="h-5 w-14" />
              } @else {
                <div class="flex min-w-0 items-baseline gap-1.5">
                  <span class="font-heading text-sm font-semibold tabular-nums text-foreground sm:text-base">
                    {{ stat.value }}
                  </span>
                  @if (stat.hint) {
                    <span class="truncate text-[11px] text-muted">{{ stat.hint }}</span>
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
