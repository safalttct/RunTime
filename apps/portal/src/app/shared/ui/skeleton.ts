import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type SkeletonShape = 'rounded' | 'circle';

const BASE = 'block animate-pulse bg-foreground/10 motion-reduce:animate-none';

const SHAPE: Record<SkeletonShape, string> = {
  rounded: 'rounded-lg',
  circle: 'rounded-full',
};

/**
 * Placeholder block for loading states. Size and spacing come from the consumer's `class`
 * (for example `class="h-4 w-32"`) so each skeleton can match the final layout exactly.
 * Shimmer is disabled under `prefers-reduced-motion`. Loading regions own the accessible
 * status text, so the block itself is hidden from assistive technology.
 */
@Component({
  selector: 'app-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'aria-hidden': 'true',
    '[class]': 'classes()',
  },
  template: '',
})
export class Skeleton {
  readonly shape = input<SkeletonShape>('rounded');

  protected readonly classes = computed(() => `${BASE} ${SHAPE[this.shape()]}`);
}
