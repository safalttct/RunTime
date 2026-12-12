import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonDirective } from '../ui/button.directive';
import { EmptyState } from '../ui/empty-state';

export type DonutTone = 'primary' | 'secondary';

export interface DonutSegment {
  label: string;
  value: number;
  detail: string;
  tone: DonutTone;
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
              stroke-width="12"
              stroke-linecap="round"
              [class]="arc.stroke"
              [attr.stroke-dasharray]="arc.dash"
              [attr.stroke-dashoffset]="arc.offset"
            />
          }
        </svg>
        <div class="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span class="font-mono text-lg font-medium tabular-nums text-foreground sm:text-xl">{{ centerValue() }}</span>
          <span class="mt-0.5 text-xs text-muted">{{ centerLabel() }}</span>
        </div>
      </div>

      <ul class="flex w-full min-w-0 flex-col gap-3">
        @for (segment of segments(); track segment.label) {
          <li class="flex items-start justify-between gap-3 text-sm">
            <span class="flex min-w-0 items-center gap-2.5">
              <span class="size-2.5 shrink-0 rounded-full" [class]="dot(segment.tone)" aria-hidden="true"></span>
              <span class="min-w-0 break-words text-foreground">{{ segment.label }}</span>
            </span>
            <span class="shrink-0 font-mono text-xs tabular-nums text-muted">{{ segment.detail }}</span>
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
}
