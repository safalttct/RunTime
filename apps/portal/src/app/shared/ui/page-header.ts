import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-page-header',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
      <div class="min-w-0">
        @if (eyebrow(); as text) {
          <p class="text-[11px] font-medium uppercase tracking-[0.16em] text-accent-text sm:text-xs">{{ text }}</p>
        }
        <h1
          class="font-heading text-xl font-medium tracking-tight text-foreground sm:text-3xl xl:text-4xl"
        >
          {{ title() }}
        </h1>
        @if (description(); as text) {
          <p class="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted sm:mt-2 sm:text-base">{{ text }}</p>
        }
      </div>
      <div class="flex flex-wrap items-center gap-2 sm:gap-3">
        <ng-content />
      </div>
    </div>
  `,
})
export class PageHeader {
  readonly title = input.required<string>();
  readonly description = input<string>('');
  readonly eyebrow = input<string>('');
}
