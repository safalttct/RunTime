import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input } from '@angular/core';

export type GlassTier = 'standard' | 'elevated' | 'nav' | 'accent';
export type GlassPadding = 'none' | 'sm' | 'md' | 'lg';

/*
 * Liquid Glass surface. Browsers without backdrop-filter get the opaque
 * *-solid fill via the supports-[...] fallback, so text contrast holds everywhere.
 * Blur is lighter on small screens to keep mobile GPU cost down.
 */
const BASE =
  'relative isolate block overflow-hidden rounded-3xl border border-glass-line shadow-glass before:pointer-events-none before:absolute before:inset-x-10 before:top-0 before:h-px before:bg-linear-to-r before:from-transparent before:via-glass-highlight before:to-transparent';

const TIER: Record<GlassTier, string> = {
  standard:
    'bg-glass-solid supports-[backdrop-filter:blur(1px)]:bg-glass backdrop-blur-md md:backdrop-blur-lg',
  elevated:
    'bg-glass-strong supports-[backdrop-filter:blur(1px)]:bg-glass-strong backdrop-blur-lg md:backdrop-blur-xl after:pointer-events-none after:absolute after:-right-20 after:-top-24 after:size-56 after:rounded-full after:bg-accent/15 after:blur-3xl',
  nav: 'rounded-2xl bg-glass-strong supports-[backdrop-filter:blur(1px)]:bg-glass-strong backdrop-blur-lg md:backdrop-blur-xl',
  accent:
    'border-accent/30 bg-glass-strong supports-[backdrop-filter:blur(1px)]:bg-glass-strong backdrop-blur-lg md:backdrop-blur-xl shadow-glass-accent after:pointer-events-none after:absolute after:-right-16 after:-top-20 after:size-64 after:rounded-full after:bg-accent/25 after:blur-3xl',
};

const PADDING: Record<GlassPadding, string> = {
  none: '',
  sm: 'p-3.5 sm:p-4',
  md: 'p-4 sm:p-6',
  lg: 'p-5 sm:p-8',
};

const INTERACTIVE =
  'transition-[transform,border-color] duration-300 ease-out hover:-translate-y-0.5 hover:border-accent/40 motion-reduce:transition-none motion-reduce:translate-none';

@Component({
  selector: 'app-glass-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'classes()' },
  template: `<ng-content />`,
})
export class GlassCard {
  readonly tier = input<GlassTier>('standard');
  readonly padding = input<GlassPadding>('md');
  readonly interactive = input(false, { transform: booleanAttribute });

  protected readonly classes = computed(() =>
    [
      BASE,
      TIER[this.tier()],
      PADDING[this.padding()],
      this.interactive() ? INTERACTIVE : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}
