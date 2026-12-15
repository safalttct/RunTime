import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonDirective } from '../ui/button.directive';
import { EmptyState } from '../ui/empty-state';

export interface BarBreakdownRow {
  label: string;
  detail: string;
}

export interface BarPart {
  value: number;
  color: string;
}

export interface BarDatum {
  label: string;
  value: number;
  detail: string;
  highlight?: boolean;
  breakdown?: readonly BarBreakdownRow[];
  /** Stacked slices, bottom to top. Used for meeting providers. */
  parts?: readonly BarPart[];
}

const SLOT = 48;
const BAR = 26;
const HEIGHT = 200;
const TOP_PADDING = 16;

/**
 * Responsive SVG bar chart. Geometry comes from attributes, so no inline styles are needed.
 * Hovering or focusing a bar shows a styled tooltip with optional per-user breakdown.
 */
@Component({
  selector: 'app-bar-chart',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ButtonDirective, EmptyState],
  template: `
    @if (hasData()) {
      <figure class="relative flex flex-col gap-3">
        @if (activeBar(); as hovered) {
          <div
            role="tooltip"
            class="pointer-events-none absolute top-0 right-0 z-20 min-w-44 max-w-64 rounded-2xl border border-glass-line bg-surface/95 px-3.5 py-2.5 text-xs shadow-glass backdrop-blur-md"
          >
            <div class="flex items-baseline justify-between gap-4 border-b border-glass-line/70 pb-1.5">
              <span class="font-medium text-foreground">{{ hovered.label }}</span>
              <span class="font-mono font-medium tabular-nums text-accent-text">{{ hovered.detail }}</span>
            </div>
            @if (hovered.breakdown.length) {
              <ul class="mt-2 flex flex-col gap-1">
                @for (row of hovered.breakdown; track row.label) {
                  <li class="flex items-baseline justify-between gap-3">
                    <span class="truncate text-muted">{{ row.label }}</span>
                    <span class="shrink-0 font-mono tabular-nums text-foreground">{{ row.detail }}</span>
                  </li>
                }
              </ul>
            }
          </div>
        }

        <svg
          role="img"
          [attr.aria-label]="ariaLabel()"
          [attr.viewBox]="viewBox()"
          preserveAspectRatio="none"
          class="h-52 w-full overflow-visible sm:h-64"
          (mouseleave)="hoveredIndex.set(null)"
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
          @for (bar of bars(); track bar.label; let i = $index) {
            <g
              class="cursor-pointer outline-none transition-opacity"
              tabindex="0"
              role="button"
              [attr.aria-pressed]="hoveredIndex() === i"
              [attr.opacity]="hoveredIndex() === null || hoveredIndex() === i ? 1 : 0.35"
              (mouseenter)="hoveredIndex.set(i)"
              (focus)="hoveredIndex.set(i)"
              (blur)="hoveredIndex.set(null)"
              (click)="toggleBar(i)"
              (keydown.enter)="toggleBar(i)"
              (keydown.space)="$event.preventDefault(); toggleBar(i)"
            >
              <!-- Full-column hit target so hovering above short or zero bars still works -->
              <rect
                [attr.x]="bar.slotX"
                [attr.y]="0"
                [attr.width]="bar.slotWidth"
                [attr.height]="height()"
                [class]="hoveredIndex() === i ? 'fill-foreground/10' : 'fill-transparent'"
              />
              @if (bar.parts.length) {
                @for (part of bar.parts; track $index) {
                  <rect
                    [attr.x]="bar.x"
                    [attr.y]="part.y"
                    [attr.width]="bar.width"
                    [attr.height]="part.height"
                    rx="4"
                    [attr.fill]="part.color"
                    [attr.stroke]="hoveredIndex() === i ? '#ffffff' : 'transparent'"
                    stroke-width="1.5"
                  >
                    <title>{{ bar.label }}: {{ bar.detail }}</title>
                  </rect>
                }
              } @else {
                <rect
                  [attr.x]="bar.x"
                  [attr.y]="bar.y"
                  [attr.width]="bar.width"
                  [attr.height]="bar.height"
                  rx="7"
                  [attr.stroke]="hoveredIndex() === i ? '#ffffff' : 'transparent'"
                  stroke-width="1.5"
                  [class]="
                    hoveredIndex() === i
                      ? 'fill-accent-strong transition-colors'
                      : bar.highlight
                        ? 'fill-accent transition-colors'
                        : 'fill-accent/45 transition-colors'
                  "
                >
                  <title>{{ bar.label }}: {{ bar.detail }}</title>
                </rect>
              }
            </g>
          }
        </svg>
        <figcaption class="sr-only">
          @for (bar of data(); track bar.label) {
            <span>{{ bar.label }}: {{ bar.detail }}. </span>
          }
        </figcaption>
        <ol class="flex" aria-hidden="true">
          @for (bar of data(); track bar.label; let i = $index) {
            <li
              class="flex-1 text-center text-xs"
              [class]="bar.highlight || hoveredIndex() === i ? 'font-medium text-foreground' : 'text-muted'"
            >
              {{ bar.label }}
            </li>
          }
        </ol>
      </figure>
    } @else {
      <app-empty-state [title]="emptyText()" [description]="emptyDescription()">
        @if (emptyActionLabel(); as label) {
          @if (emptyActionLink(); as link) {
            <a appButton variant="secondary" [routerLink]="link">{{ label }}</a>
          }
        }
      </app-empty-state>
    }
  `,
})
export class BarChart {
  readonly data = input.required<readonly BarDatum[]>();
  readonly ariaLabel = input<string>('Bar chart');
  readonly emptyText = input<string>('No data for this period yet.');
  readonly emptyDescription = input('Daily totals show up here once time is tracked in this period.');
  readonly emptyActionLabel = input<string | null>(null);
  readonly emptyActionLink = input<string | null>(null);

  protected readonly hoveredIndex = signal<number | null>(null);
  protected readonly hasData = computed(() => this.data().some((bar) => bar.value > 0));

  protected toggleBar(index: number): void {
    this.hoveredIndex.update((current) => (current === index ? null : index));
  }

  protected readonly width = computed(() => Math.max(1, this.data().length) * SLOT);
  protected readonly height = computed(() => HEIGHT);
  protected readonly viewBox = computed(() => `0 0 ${this.width()} ${HEIGHT}`);

  protected readonly bars = computed(() => {
    const max = Math.max(1, ...this.data().map((bar) => bar.value));
    const usable = HEIGHT - TOP_PADDING;
    return this.data().map((bar, index) => {
      const barHeight = bar.value > 0 ? Math.max(4, (bar.value / max) * usable) : 0;
      const x = index * SLOT + (SLOT - BAR) / 2;
      const slices = (bar.parts ?? []).filter((part) => part.value > 0);
      const sliceTotal = slices.reduce((sum, part) => sum + part.value, 0);
      let cursor = HEIGHT;
      const parts = slices.map((part) => {
        const height = sliceTotal > 0 ? (part.value / sliceTotal) * barHeight : 0;
        cursor -= height;
        return { color: part.color, y: cursor, height: Math.max(height, 0) };
      });
      return {
        label: bar.label,
        detail: bar.detail,
        highlight: bar.highlight ?? false,
        breakdown: bar.breakdown ?? [],
        parts,
        slotX: index * SLOT,
        slotWidth: SLOT,
        x,
        y: HEIGHT - barHeight,
        width: BAR,
        height: barHeight,
      };
    });
  });

  protected readonly activeBar = computed(() => {
    const index = this.hoveredIndex();
    if (index === null) {
      return null;
    }
    const bar = this.bars()[index];
    return bar && (bar.detail || bar.breakdown.length > 0) ? bar : null;
  });
}
