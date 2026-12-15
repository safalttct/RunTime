import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { GlassCard, GlassTier } from './glass-card';
import { ScrollRevealDirective } from './scroll-reveal.directive';

/** Titled glass panel used for every dashboard widget. Put controls in an element with the `actions` attribute. */
@Component({
  selector: 'app-section-card',
  host: { class: 'block h-full' },
  hostDirectives: [ScrollRevealDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlassCard],
  template: `
    <app-glass-card [tier]="tier()" padding="md" class="flex h-full flex-col">
      <header class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="font-heading text-lg font-medium tracking-tight text-foreground">{{ title() }}</h2>
          @if (description(); as text) {
            <p class="mt-1 text-sm text-muted">{{ text }}</p>
          }
        </div>
        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <ng-content select="[actions]" />
        </div>
      </header>
      <div class="mt-5 flex min-h-0 min-w-0 flex-1 flex-col">
        <ng-content />
      </div>
    </app-glass-card>
  `,
})
export class SectionCard {
  readonly title = input.required<string>();
  readonly description = input<string>('');
  readonly tier = input<GlassTier>('standard');
}
