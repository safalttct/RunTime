import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { GlassCard } from './glass-card';

export type MetricStatus = 'ready' | 'loading' | 'error';

/** KPI tile with loading, error and value states. Pass the icon in an element with the `icon` attribute. */
@Component({
  selector: 'app-metric-card',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlassCard],
  template: `
    <app-glass-card interactive class="flex h-full flex-col gap-4">
      <div class="flex items-start justify-between gap-3">
        <p class="text-sm font-medium text-muted">{{ label() }}</p>
        <span
          class="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-accent/12 text-accent-text ring-1 ring-inset ring-accent/25"
        >
          <ng-content select="[icon]" />
        </span>
      </div>

      @switch (status()) {
        @case ('loading') {
          <span class="block h-9 w-28 animate-pulse rounded-lg bg-foreground/10" aria-hidden="true"></span>
          <span class="sr-only">Loading {{ label() }}</span>
        }
        @case ('error') {
          <p class="font-heading text-2xl font-medium text-danger">Unavailable</p>
        }
        @default {
          <p
            class="text-2xl font-medium tabular-nums tracking-tight text-foreground sm:text-3xl"
            [class.font-mono]="mono()"
            [class.font-heading]="!mono()"
          >
            {{ value() }}
          </p>
        }
      }

      @if (hint(); as text) {
        <p class="mt-auto text-xs leading-relaxed text-muted" [class.text-danger]="status() === 'error'">
          {{ status() === 'error' ? 'Could not load this figure. Try again shortly.' : text }}
        </p>
      }
    </app-glass-card>
  `,
})
export class MetricCard {
  readonly label = input.required<string>();
  readonly value = input<string>('—');
  readonly hint = input<string>('');
  readonly status = input<MetricStatus>('ready');
  readonly mono = input(true);
}
