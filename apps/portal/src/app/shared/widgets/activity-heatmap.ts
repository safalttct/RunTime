import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { formatDuration } from '@runtime/tracking-core';
import { mondayIndex } from '../../core/analytics/dashboard-math';

export interface HeatDay {
  /** Report-zone calendar day, YYYY-MM-DD. Days must be contiguous and ascending. */
  date: string;
  seconds: number;
}

interface HeatCell {
  level: 0 | 1 | 2 | 3 | 4;
  title: string;
}

const LEVEL_CLASS: Record<HeatCell['level'], string> = {
  0: 'bg-foreground/[0.07]',
  1: 'bg-accent/25',
  2: 'bg-accent/50',
  3: 'bg-accent/75',
  4: 'bg-accent',
};

const ROW_LABELS = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'];

/** Contribution-style grid: one column per week, rows Monday to Sunday. */
@Component({
  selector: 'app-activity-heatmap',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (days().length > 0) {
      <div class="flex flex-col gap-4">
        <div class="flex items-start gap-2 overflow-x-auto pb-1">
          <div class="grid grid-rows-7 gap-1 pt-px text-[11px] leading-none text-muted" aria-hidden="true">
            @for (label of rowLabels; track $index) {
              <span class="flex h-3.5 items-center sm:h-4">{{ label }}</span>
            }
          </div>
          <div
            role="img"
            [attr.aria-label]="summary()"
            class="grid grid-flow-col grid-rows-7 gap-1"
          >
            @for (cell of cells(); track $index) {
              @if (cell) {
                <span
                  class="size-3.5 rounded-[5px] sm:size-4"
                  [class]="levelClass(cell.level)"
                  [attr.title]="cell.title"
                ></span>
              } @else {
                <span class="size-3.5 sm:size-4" aria-hidden="true"></span>
              }
            }
          </div>
        </div>
        <div class="flex items-center justify-end gap-2 text-xs text-muted" aria-hidden="true">
          <span>Less</span>
          <span class="size-3 rounded-[4px] bg-foreground/[0.07]"></span>
          <span class="size-3 rounded-[4px] bg-accent/25"></span>
          <span class="size-3 rounded-[4px] bg-accent/50"></span>
          <span class="size-3 rounded-[4px] bg-accent/75"></span>
          <span class="size-3 rounded-[4px] bg-accent"></span>
          <span>More</span>
        </div>
      </div>
    } @else {
      <p class="text-sm text-muted">No days in this window yet.</p>
    }
  `,
})
export class ActivityHeatmap {
  readonly days = input.required<readonly HeatDay[]>();

  protected readonly rowLabels = ROW_LABELS;

  protected readonly cells = computed<(HeatCell | null)[]>(() => {
    const days = this.days();
    if (days.length === 0) {
      return [];
    }
    const max = Math.max(1, ...days.map((day) => day.seconds));
    const leading = mondayIndex(days[0].date);
    const cells: (HeatCell | null)[] = Array.from({ length: leading }, () => null);

    for (const day of days) {
      const ratio = day.seconds / max;
      const level: HeatCell['level'] =
        day.seconds <= 0 ? 0 : ratio < 0.25 ? 1 : ratio < 0.5 ? 2 : ratio < 0.75 ? 3 : 4;
      cells.push({ level, title: `${day.date}: ${formatDuration(day.seconds)}` });
    }

    while (cells.length % 7 !== 0) {
      cells.push(null);
    }
    return cells;
  });

  protected readonly summary = computed(() => {
    const days = this.days();
    const active = days.filter((day) => day.seconds > 0).length;
    return `Coding activity for ${days.length} days, ${active} with tracked time.`;
  });

  protected levelClass(level: HeatCell['level']): string {
    return LEVEL_CLASS[level];
  }
}
