import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { relativeTime } from '../../core/analytics/dashboard-math';
import { ButtonDirective } from '../ui/button.directive';
import { EmptyState } from '../ui/empty-state';

export interface FeedItem {
  id: string;
  title: string;
  meta: string;
  occurredAt: string;
  /** Meeting provider color. Coding rows keep the accent dot. */
  color?: string;
}

@Component({
  selector: 'app-activity-feed',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ButtonDirective, EmptyState],
  template: `
    @if (items().length === 0) {
      <app-empty-state [title]="emptyText()" [description]="emptyDescription()">
        @if (emptyActionLabel(); as label) {
          @if (emptyActionLink(); as link) {
            <a appButton variant="secondary" [routerLink]="link">{{ label }}</a>
          }
        }
      </app-empty-state>
    } @else {
    <ol class="flex flex-col">
      @for (item of items(); track item.id; let last = $last) {
        <li class="relative flex items-start gap-4 pb-5 last:pb-0">
          @if (!last) {
            <span class="absolute start-[0.3125rem] top-4 bottom-0 w-px bg-glass-line" aria-hidden="true"></span>
          }
          <span class="relative mt-1.5 flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
            <span
              class="size-2.5 rounded-full ring-4"
              [class.bg-accent]="!item.color"
              [class.ring-accent/15]="!item.color"
              [style.background-color]="item.color || null"
              [style.box-shadow]="item.color ? '0 0 0 4px color-mix(in srgb, ' + item.color + ' 22%, transparent)' : null"
            ></span>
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
      }
    </ol>
    }
  `,
})
export class ActivityFeed {
  readonly items = input.required<readonly FeedItem[]>();
  readonly emptyText = input<string>('No recent activity yet.');
  readonly emptyDescription = input('Events from paired devices show up here after they sync.');
  readonly emptyActionLabel = input<string | null>(null);
  readonly emptyActionLink = input<string | null>(null);

  protected readonly relative = (iso: string) => relativeTime(iso);
}
