import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Skeleton } from './skeleton';

const range = (count: number): number[] => Array.from({ length: Math.max(0, count) }, (_, index) => index);

/*
 * Composed loading placeholders built only from the Skeleton primitive. Each one mirrors the
 * real widget's line heights, gaps, and chart/donut dimensions so content replaces it without
 * layout shift. Each root is a polite status region carrying a visually hidden label.
 */

/** Matches ShareList: 20px label row, 8px gap, 8px progress bar, 16px between rows. */
@Component({
  selector: 'app-skeleton-share-list',
  host: { class: 'block', role: 'status', 'aria-live': 'polite' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Skeleton],
  template: `
    <span class="sr-only">{{ label() }}</span>
    <ul class="flex flex-col gap-4" aria-hidden="true">
      @for (i of items(); track i) {
        <li class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-3">
            <app-skeleton class="h-5 w-2/5" />
            <app-skeleton class="h-4 w-16" />
          </div>
          <app-skeleton class="h-2 w-full" shape="circle" />
        </li>
      }
    </ul>
  `,
})
export class SkeletonShareList {
  readonly rows = input(4);
  readonly label = input('Loading');
  protected readonly items = computed(() => range(this.rows()));
}

/** Matches ActivityFeed: 20px title, 16px meta line, 20px spacing between items. */
@Component({
  selector: 'app-skeleton-activity-feed',
  host: { class: 'block', role: 'status', 'aria-live': 'polite' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Skeleton],
  template: `
    <span class="sr-only">{{ label() }}</span>
    <ol class="flex flex-col" aria-hidden="true">
      @for (i of items(); track i) {
        <li class="flex items-start gap-4 pb-5 last:pb-0">
          <app-skeleton shape="circle" class="mt-1.5 size-3 shrink-0" />
          <div class="flex min-w-0 flex-1 flex-col">
            <app-skeleton class="h-5 w-3/5" />
            <app-skeleton class="h-4 w-2/5" />
          </div>
          <app-skeleton class="mt-0.5 h-4 w-14 shrink-0" />
        </li>
      }
    </ol>
  `,
})
export class SkeletonActivityFeed {
  readonly rows = input(5);
  readonly label = input('Loading');
  protected readonly items = computed(() => range(this.rows()));
}

/** Matches BarChart: h-52 on mobile, h-64 from sm, with a label row beneath. */
@Component({
  selector: 'app-skeleton-bar-chart',
  host: { class: 'block', role: 'status', 'aria-live': 'polite' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Skeleton],
  template: `
    <span class="sr-only">{{ label() }}</span>
    <div class="flex flex-col gap-3" aria-hidden="true">
      <div class="flex h-52 items-end gap-3 border-b border-glass-line sm:h-64">
        @for (height of heights; track $index) {
          <div class="flex h-full flex-1 items-end">
            <div class="w-full" [class]="height">
              <app-skeleton class="block h-full w-full" />
            </div>
          </div>
        }
      </div>
      <div class="flex gap-3">
        @for (day of heights; track $index) {
          <app-skeleton class="h-4 flex-1" />
        }
      </div>
    </div>
  `,
})
export class SkeletonBarChart {
  readonly label = input('Loading chart');
  /** Static heights so Tailwind can see every class. Varied to read as a chart, not a block. */
  protected readonly heights = ['h-2/5', 'h-3/5', 'h-1/2', 'h-4/5', 'h-1/3', 'h-1/4', 'h-2/5'];
}

/** Matches DonutChart: 176px ring (192px from sm) above a two-row legend. */
@Component({
  selector: 'app-skeleton-donut',
  host: { class: 'block', role: 'status', 'aria-live': 'polite' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Skeleton],
  template: `
    <span class="sr-only">{{ label() }}</span>
    <div class="flex flex-col items-center gap-5" aria-hidden="true">
      <app-skeleton shape="circle" class="aspect-square w-44 shrink-0 sm:w-48" />
      <div class="flex w-full flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <app-skeleton class="h-5 w-32" />
          <app-skeleton class="h-4 w-20" />
        </div>
        <div class="flex items-center justify-between gap-3">
          <app-skeleton class="h-5 w-24" />
          <app-skeleton class="h-4 w-20" />
        </div>
      </div>
    </div>
  `,
})
export class SkeletonDonut {
  readonly label = input('Loading distribution');
}

/** Matches ActivityHeatmap: five week columns of 7 rows plus a legend line. */
@Component({
  selector: 'app-skeleton-heatmap',
  host: { class: 'block', role: 'status', 'aria-live': 'polite' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Skeleton],
  template: `
    <span class="sr-only">{{ label() }}</span>
    <div class="flex flex-col gap-4" aria-hidden="true">
      <div class="flex items-start gap-2 pb-1">
        <div class="grid w-6 grid-rows-7 gap-1 pt-px">
          @for (row of rows; track $index) {
            <span class="h-3.5 sm:h-4"></span>
          }
        </div>
        <div class="grid grid-flow-col grid-rows-7 gap-1">
          @for (cell of cells; track $index) {
            <app-skeleton class="size-3.5 sm:size-4" />
          }
        </div>
      </div>
      <div class="flex justify-end">
        <app-skeleton class="h-4 w-44" />
      </div>
    </div>
  `,
})
export class SkeletonHeatmap {
  readonly label = input('Loading contribution grid');
  protected readonly rows = range(7);
  protected readonly cells = range(35);
}
