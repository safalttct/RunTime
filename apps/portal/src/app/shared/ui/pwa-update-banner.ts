import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LucideRefreshCw } from '@lucide/angular';
import { PwaService } from '../../core/pwa/pwa.service';
import { ButtonDirective } from './button.directive';

/** Non-blocking prompt when a new service-worker version is ready. */
@Component({
  selector: 'app-pwa-update-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonDirective, LucideRefreshCw],
  host: { class: 'block empty:hidden' },
  template: `
    @if (pwa.updateReady()) {
      <div
        role="status"
        class="flex flex-col gap-3 rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="min-w-0">
          <p class="text-sm font-medium text-foreground">Update ready</p>
          <p class="mt-0.5 text-xs text-muted">
            A newer RunTime is ready. Finish any open form, then refresh.
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button appButton variant="ghost" type="button" (click)="pwa.dismissUpdate()">Later</button>
          <button appButton type="button" (click)="pwa.applyUpdate()">
            <svg lucideRefreshCw [size]="16" class="shrink-0"></svg>
            Refresh now
          </button>
        </div>
      </div>
    }
  `,
})
export class PwaUpdateBanner {
  protected readonly pwa = inject(PwaService);
}
