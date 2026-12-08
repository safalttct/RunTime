import { Directive, booleanAttribute, computed, input } from '@angular/core';

const BASE =
  'block min-h-12 w-full rounded-xl border border-glass-line bg-foreground/[0.04] text-base text-foreground shadow-none transition-[border-color,box-shadow,background-color] duration-200 placeholder:text-muted/80 focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger sm:text-sm motion-reduce:transition-none';

/**
 * Shared form control styling. Set `leading` / `trailing` when an icon sits
 * inside the field so text never runs under the icon.
 */
@Directive({
  selector: 'input[appField], select[appField], textarea[appField]',
  host: { '[class]': 'classes()' },
})
export class FieldDirective {
  readonly leading = input(false, { transform: booleanAttribute });
  readonly trailing = input(false, { transform: booleanAttribute });

  protected readonly classes = computed(() =>
    [BASE, this.leading() ? 'pl-11' : 'pl-4', this.trailing() ? 'pr-11' : 'pr-4'].join(' '),
  );
}
