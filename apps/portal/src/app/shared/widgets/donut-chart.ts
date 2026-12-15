import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonDirective } from '../ui/button.directive';
import { EmptyState } from '../ui/empty-state';

export type DonutTone = 'primary' | 'secondary';

export interface DonutSegment {
  label: string;
  value: number;
  detail: string;
  tone: DonutTone;
  /** Overrides the tone color, used for meeting providers. */
  color?: string;
}

const RADIUS = 46;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const STROKE: Record<DonutTone, string> = {
  primary: 'stroke-accent',
  secondary: 'stroke-accent-text/55',
};

const DOT: Record<DonutTone, string> = {
  primary: 'bg-accent',
  secondary: 'bg-accent-text/55',
};

/** SVG donut with a centred total and an accessible text legend. */
@Component({
  selector: 'app-donut-chart',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ButtonDirective, EmptyState],
  template: `
    @if (hasTime()) {
    <div class="flex flex-col items-center gap-5">
      <div class="relative aspect-square w-44 shrink-0">
        <svg
          viewBox="0 0 120 120"
          role="img"
          [attr.aria-label]="ariaLabel()"
          class="size-full -rotate-90"
        >
          <circle cx="60" cy="60" r="46" fill="none" stroke-width="12" class="stroke-foreground/10" />
          @for (arc of arcs(); track arc.label) {
            <circle
              cx="60"
              cy="60"
              r="46"
              fill="none"
              stroke-linecap="round"
              class="cursor-pointer transition-[stroke-width,opacity] duration-150"
              [attr.stroke-width]="ringWidth(arc.label)"
              [attr.opacity]="ringOpacity(arc.label)"
              [class]="arc.color ? '' : arc.stroke"
              [attr.stroke]="arc.color || null"
              [attr.stroke-dasharray]="arc.dash"
              [attr.stroke-dashoffset]="arc.offset"
              (mouseenter)="hovered.set(arc.label)"
              (mouseleave)="hovered.set(null)"
              (click)="toggleSegment(arc.label)"
            />
          }
        </svg>
        <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
          @if (hoveredSegment(); as segment) {
            <span class="font-mono text-lg font-medium tabular-nums text-foreground sm:text-xl">{{ hoveredValue(segment) }}</span>
            <span class="mt-0.5 line-clamp-2 text-xs text-muted">{{ segment.label }}</span>
          } @else {
            <span class="font-mono text-lg font-medium tabular-nums text-foreground sm:text-xl">{{ centerValue() }}</span>
            <span class="mt-0.5 text-xs text-muted">{{ centerLabel() }}</span>
          }
        </div>
      </div>

      <ul class="flex w-full min-w-0 flex-col gap-1.5">
        @for (segment of segments(); track segment.label) {
          <li>
            <button
              type="button"
              class="flex w-full items-start justify-between gap-3 rounded-xl px-2 py-1.5 text-start text-sm transition-colors hover:bg-foreground/[0.06] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              [style.background-color]="hovered() === segment.label ? 'color-mix(in oklab, var(--color-foreground) 8%, transparent)' : null"
              (mouseenter)="hovered.set(segment.label)"
              (mouseleave)="hovered.set(null)"
              (focus)="hovered.set(segment.label)"
              (blur)="hovered.set(null)"
              (click)="toggleSegment(segment.label)"
            >
              <span class="flex min-w-0 items-center gap-2.5">
                <span
                  class="size-2.5 shrink-0 rounded-full transition-transform"
                  [class]="segment.color ? '' : dot(segment.tone)"
                  [class.scale-125]="hovered() === segment.label"
                  [style.background-color]="segment.color || null"
                  aria-hidden="true"
                ></span>
                <span class="min-w-0 break-words text-foreground">{{ segment.label }}</span>
              </span>
              <span class="shrink-0 font-mono text-xs tabular-nums text-muted">{{ segment.detail }}</span>
            </button>
          </li>
        }
      </ul>
    </div>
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
export class DonutChart {
  readonly segments = input.required<readonly DonutSegment[]>();
  readonly centerValue = input.required<string>();
  readonly centerLabel = input<string>('');
  readonly ariaLabel = input<string>('Time distribution');
  readonly emptyText = input<string>('No time recorded in this period.');
  readonly emptyDescription = input('Coding and meeting time will split this chart once activity syncs.');
  readonly emptyActionLabel = input<string | null>(null);
  readonly emptyActionLink = input<string | null>(null);

  protected readonly hovered = signal<string | null>(null);

  protected readonly hoveredSegment = computed(
    () => this.segments().find((segment) => segment.label === this.hovered() && segment.value > 0) ?? null,
  );

  protected readonly hasTime = computed(
    () => this.segments().reduce((sum, segment) => sum + Math.max(0, segment.value), 0) > 0,
  );

  protected readonly arcs = computed(() => {
    const total = this.segments().reduce((sum, segment) => sum + Math.max(0, segment.value), 0);
    if (total <= 0) {
      return [];
    }
    let consumed = 0;
    return this.segments()
      .filter((segment) => segment.value > 0)
      .map((segment) => {
        const length = (segment.value / total) * CIRCUMFERENCE;
        const arc = {
          label: segment.label,
          stroke: STROKE[segment.tone],
          color: segment.color,
          dash: `${length.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`,
          offset: (-consumed).toFixed(2),
        };
        consumed += length;
        return arc;
      });
  });

  protected dot(tone: DonutTone): string {
    return DOT[tone];
  }

  protected ringWidth(label: string): number {
    if (this.hovered() === label) {
      return 16;
    }
    return this.hovered() ? 10 : 12;
  }

  protected ringOpacity(label: string): number {
    return !this.hovered() || this.hovered() === label ? 1 : 0.35;
  }

  protected hoveredValue(segment: DonutSegment): string {
    const space = segment.detail.indexOf(' · ');
    return space === -1 ? segment.detail : segment.detail.slice(0, space);
  }

  protected toggleSegment(label: string): void {
    this.hovered.update((current) => (current === label ? null : label));
  }
}
