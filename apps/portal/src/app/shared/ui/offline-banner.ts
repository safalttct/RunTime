import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LucideCloudOff, LucideRefreshCw } from '@lucide/angular';
import { NetworkStatusService } from '../../core/pwa/network-status.service';
import { ButtonDirective } from './button.directive';

/** Shown while the browser reports offline. Retry reloads the current page. */
@Component({
  selector: 'app-offline-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonDirective, LucideCloudOff, LucideRefreshCw],
  host: { class: 'block empty:hidden' },
  template: `
    @if (!network.online()) {
      <div
        role="status"
        class="flex flex-col gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="flex min-w-0 items-start gap-3">
          <svg lucideCloudOff [size]="18" class="mt-0.5 shrink-0 text-warning"></svg>
          <div class="min-w-0">
            <p class="text-sm font-medium text-foreground">You are offline</p>
            <p class="mt-0.5 text-xs text-muted">
              Reports and live totals need a connection. Cached pages stay available until you reconnect.
            </p>
          </div>
        </div>
        <button appButton variant="secondary" type="button" class="shrink-0" (click)="retry()">
          <svg lucideRefreshCw [size]="16" class="shrink-0"></svg>
          Retry
        </button>
      </div>
    }
  `,
})
export class OfflineBanner {
  protected readonly network = inject(NetworkStatusService);

  protected retry(): void {
    this.network.retry();
  }
}
