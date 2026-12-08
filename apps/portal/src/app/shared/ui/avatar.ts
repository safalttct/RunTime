import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span
    aria-hidden="true"
    class="inline-flex shrink-0 items-center justify-center rounded-full bg-accent/15 font-medium text-accent-text ring-1 ring-inset ring-accent/25"
    [class]="sizeClass()"
    >{{ initials() }}</span
  >`,
})
export class Avatar {
  readonly name = input<string | null>('');
  readonly size = input<'sm' | 'md'>('md');

  protected readonly initials = computed(() => {
    const parts = (this.name() ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      return '?';
    }
    const first = parts[0].charAt(0);
    const second = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (first + second).toUpperCase();
  });

  protected readonly sizeClass = computed(() =>
    this.size() === 'sm' ? 'size-8 text-xs' : 'size-10 text-sm',
  );
}
