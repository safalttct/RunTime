import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Decorative flowing shapes behind every page. Built from Tailwind gradients and blur only.
 * Fixed, pointer-events-free, and clipped so it never causes horizontal scrolling.
 * Mobile renders at lower opacity and skips the largest blurs.
 */
@Component({
  selector: 'app-background-effects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div aria-hidden="true" class="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div
        class="ambient-drift absolute -bottom-40 -left-1/4 h-[55%] w-[150%] -rotate-[8deg] rounded-[50%] bg-linear-to-t from-accent/30 via-accent/10 to-transparent opacity-50 blur-2xl md:opacity-100 md:blur-3xl dark:from-accent/40"
      ></div>
      <div
        class="ambient-drift-slow absolute -top-32 -right-24 size-[24rem] rounded-full bg-accent/20 opacity-60 blur-3xl md:size-[34rem] md:opacity-100 dark:bg-accent/25"
      ></div>
      <div
        class="absolute top-[38%] -left-[10%] hidden h-[38%] w-[120%] rotate-[7deg] rounded-[50%] border-t border-accent/25 md:block dark:border-accent/35"
      ></div>
      @if (variant() === 'auth') {
        <div
          class="absolute -right-1/4 top-1/3 h-[60%] w-[90%] rotate-[-14deg] rounded-[50%] bg-linear-to-b from-accent/25 via-transparent to-transparent opacity-40 blur-3xl md:opacity-80 dark:from-accent/30"
        ></div>
      }
      <div
        class="absolute inset-0 bg-linear-to-b from-background/0 via-background/0 to-background/70 dark:to-background/60"
      ></div>
    </div>
  `,
})
export class BackgroundEffects {
  readonly variant = input<'auth' | 'app'>('app');
}
