import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { relativeTime } from '../../core/analytics/dashboard-math';

export interface FeedItem {
  id: string;
  title: string;
  meta: string;
  occurredAt: string;
}

@Component({
  selector: 'app-activity-feed',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="flex flex-col">
      @for (item of items(); track item.id; let last = $last) {
        <li class="relative flex items-start gap-4 pb-5 last:pb-0">
          @if (!last) {
            <span class="absolute start-[0.3125rem] top-4 bottom-0 w-px bg-glass-line" aria-hidden="true"></span>
          }
          <span class="relative mt-1.5 flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
            <span class="size-2.5 rounded-full bg-accent ring-4 ring-accent/15"></span>
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-foreground">{{ item.title }}</p>
            <p class="truncate text-xs text-muted">{{ item.meta }}</p>
          </div>
          <time
            [attr.datetime]="item.occurredAt"
            class="shrink-0 pt-0.5 font-mono text-xs tabular-nums text-muted"
            >{{ relative(item.occurredAt) }}</time
          >
        </li>
      } @empty {
        <li class="text-sm text-muted">{{ emptyText() }}</li>
      }
    </ol>
  `,
})
export class ActivityFeed {
  readonly items = input.required<readonly FeedItem[]>();
  readonly emptyText = input<string>('No recent activity yet.');

  protected readonly relative = (iso: string) => relativeTime(iso);
}
