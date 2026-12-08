import { Directive, booleanAttribute, computed, input } from '@angular/core';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'md' | 'lg';

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow] duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100';

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    'bg-accent-strong text-white shadow-glass-accent hover:bg-accent-pressed',
  secondary:
    'border border-glass-line bg-glass-strong text-foreground shadow-glass backdrop-blur-md hover:border-accent/40 hover:bg-foreground/[0.06]',
  ghost: 'text-muted hover:bg-foreground/[0.06] hover:text-foreground',
  danger: 'border border-danger/40 text-danger hover:bg-danger/10',
};

const SIZE: Record<ButtonSize, string> = {
  md: 'min-h-11 px-4 text-sm',
  lg: 'min-h-12 px-6 text-base',
};

/** Glass-aware button styling for <button> and <a> elements. Minimum 44px touch target. */
@Directive({
  selector: 'button[appButton], a[appButton]',
  host: { '[class]': 'classes()' },
})
export class ButtonDirective {
  readonly variant = input<ButtonVariant>('primary');
  readonly size = input<ButtonSize>('md');
  readonly block = input(false, { transform: booleanAttribute });

  protected readonly classes = computed(() =>
    [BASE, VARIANT[this.variant()], SIZE[this.size()], this.block() ? 'w-full' : '']
      .filter(Boolean)
      .join(' '),
  );
}
