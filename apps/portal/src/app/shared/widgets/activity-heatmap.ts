import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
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

/**
 * Contribution-style grid: one column per week, rows Monday to Sunday.
 * Fills the height and width of its parent so it lines up with sibling cards.
 */
@Component({
  selector: 'app-activity-heatmap',
  host: { class: 'block h-full' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (days().length > 0) {
      <div class="relative flex h-full min-h-0 flex-col gap-4">
        @if (hovered(); as cell) {
          <div
            role="tooltip"
            class="pointer-events-none absolute top-0 right-0 z-20 rounded-2xl border border-glass-line bg-surface/95 px-3 py-2 text-xs shadow-glass backdrop-blur-md"
          >
            <span class="font-medium text-foreground">{{ cell.title }}</span>
          </div>
        }
        <div class="flex min-h-[9rem] flex-1 items-stretch gap-3">
          <div class="grid grid-rows-7 gap-1.5 text-[11px] leading-none text-muted" aria-hidden="true">
            @for (label of rowLabels; track $index) {
              <span class="flex items-center">{{ label }}</span>
            }
          </div>
          <div
            role="img"
            [attr.aria-label]="summary()"
            class="grid min-w-0 flex-1 grid-flow-col auto-cols-fr grid-rows-7 gap-1.5"
          >
            @for (cell of cells(); track $index) {
              @if (cell) {
                <button
                  type="button"
                  class="h-full min-h-3 w-full cursor-pointer rounded-[6px] transition-transform duration-150 hover:scale-110 hover:ring-2 hover:ring-foreground/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  [class]="levelClass(cell.level)"
                  [class.scale-110]="hovered() === cell"
                  [style.outline]="hovered() === cell ? '2px solid color-mix(in oklab, var(--color-foreground) 70%, transparent)' : null"
                  [style.outline-offset]="hovered() === cell ? '1px' : null"
                  [attr.aria-label]="cell.title"
                  [attr.aria-pressed]="hovered() === cell"
                  (mouseenter)="hovered.set(cell)"
                  (mouseleave)="hovered.set(null)"
                  (focus)="hovered.set(cell)"
                  (blur)="hovered.set(null)"
                  (click)="toggleCell(cell)"
                ></button>
              } @else {
                <span class="h-full min-h-3 w-full" aria-hidden="true"></span>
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

  protected readonly hovered = signal<HeatCell | null>(null);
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

  protected toggleCell(cell: HeatCell): void {
    this.hovered.update((current) => (current === cell ? null : cell));
  }
}
