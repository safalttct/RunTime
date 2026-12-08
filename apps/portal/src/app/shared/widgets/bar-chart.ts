import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export interface BarDatum {
  label: string;
  value: number;
  detail: string;
  highlight?: boolean;
}

const SLOT = 48;
const BAR = 26;
const HEIGHT = 200;
const TOP_PADDING = 16;

/**
 * Responsive SVG bar chart. Geometry comes from attributes, so no inline styles are needed.
 * Each bar has a native tooltip, and a visually hidden list gives screen readers the values.
 */
@Component({
  selector: 'app-bar-chart',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (hasData()) {
      <figure class="flex flex-col gap-3">
        <svg
          role="img"
          [attr.aria-label]="ariaLabel()"
          [attr.viewBox]="viewBox()"
          preserveAspectRatio="none"
          class="h-52 w-full overflow-visible sm:h-64"
        >
          <line
            [attr.x1]="0"
            [attr.x2]="width()"
            [attr.y1]="height()"
            [attr.y2]="height()"
            class="stroke-glass-line"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          @for (bar of bars(); track bar.label) {
            <rect
              [attr.x]="bar.x"
              [attr.y]="bar.y"
              [attr.width]="bar.width"
              [attr.height]="bar.height"
              rx="7"
              [class]="bar.highlight ? 'fill-accent' : 'fill-accent/45'"
            >
              <title>{{ bar.label }}: {{ bar.detail }}</title>
            </rect>
          }
        </svg>
        <figcaption class="sr-only">
          @for (bar of data(); track bar.label) {
            <span>{{ bar.label }}: {{ bar.detail }}. </span>
          }
        </figcaption>
        <ol class="flex" aria-hidden="true">
          @for (bar of data(); track bar.label) {
            <li
              class="flex-1 text-center text-xs"
              [class]="bar.highlight ? 'font-medium text-foreground' : 'text-muted'"
            >
              {{ bar.label }}
            </li>
          }
        </ol>
      </figure>
    } @else {
      <p class="text-sm text-muted">{{ emptyText() }}</p>
    }
  `,
})
export class BarChart {
  readonly data = input.required<readonly BarDatum[]>();
  readonly ariaLabel = input<string>('Bar chart');
  readonly emptyText = input<string>('No data for this period yet.');

  protected readonly hasData = computed(() => this.data().some((bar) => bar.value > 0));

  protected readonly width = computed(() => Math.max(1, this.data().length) * SLOT);
  protected readonly height = computed(() => HEIGHT);
  protected readonly viewBox = computed(() => `0 0 ${this.width()} ${HEIGHT}`);

  protected readonly bars = computed(() => {
    const max = Math.max(1, ...this.data().map((bar) => bar.value));
    const usable = HEIGHT - TOP_PADDING;
    return this.data().map((bar, index) => {
      const barHeight = bar.value > 0 ? Math.max(4, (bar.value / max) * usable) : 0;
      return {
        label: bar.label,
        detail: bar.detail,
        highlight: bar.highlight ?? false,
        x: index * SLOT + (SLOT - BAR) / 2,
        y: HEIGHT - barHeight,
        width: BAR,
        height: barHeight,
      };
    });
  });
}
