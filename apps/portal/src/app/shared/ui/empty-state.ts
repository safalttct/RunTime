import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Shown when a widget has no real data yet. Explain what will appear and how to get it. */
@Component({
  selector: 'app-empty-state',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex min-h-40 flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-glass-line px-6 py-8 text-center"
    >
      <span class="flex size-11 items-center justify-center rounded-2xl bg-accent/12 text-accent-text empty:hidden"><ng-content select="[icon]" /></span>
      <div class="max-w-sm">
        <h3 class="font-heading text-base font-medium text-foreground">{{ title() }}</h3>
        <p class="mt-1 text-sm leading-relaxed text-muted">{{ description() }}</p>
      </div>
      <div class="mt-1 flex flex-wrap justify-center gap-2">
        <ng-content />
      </div>
    </div>
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly description = input.required<string>();
}
