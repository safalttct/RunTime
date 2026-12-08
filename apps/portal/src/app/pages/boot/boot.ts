import { ChangeDetectionStrategy, Component } from '@angular/core';

/** Transient shell while the root guard resolves the session. */
@Component({
  selector: 'app-boot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="flex min-h-dvh items-center justify-center bg-background px-4">
      <p role="status" class="flex items-center gap-3 text-sm text-muted">
        <span class="size-2 animate-pulse rounded-full bg-accent motion-reduce:animate-none" aria-hidden="true"></span>
        Loading RunTime…
      </p>
    </main>
  `,
})
export class BootPage {}
