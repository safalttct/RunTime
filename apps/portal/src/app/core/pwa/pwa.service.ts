import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';
import { filter } from 'rxjs/operators';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/**
 * Handles optional install prompts, iOS Add-to-Home-Screen hints, and deferred
 * service-worker updates. Safe to inject when the SW is disabled in development.
 */
@Injectable({ providedIn: 'root' })
export class PwaService {
  private readonly document = inject(DOCUMENT);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly swUpdate = inject(SwUpdate, { optional: true });
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private dirtyCheck: (() => boolean) | null = null;

  readonly canInstall = signal(false);
  readonly installed = signal(false);
  readonly updateReady = signal(false);
  readonly showIosHint = signal(false);

  constructor() {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    const win = this.document.defaultView;
    if (!win) {
      return;
    }

    const standalone =
      win.matchMedia('(display-mode: standalone)').matches ||
      ('standalone' in win.navigator && Boolean((win.navigator as Navigator & { standalone?: boolean }).standalone));
    this.installed.set(standalone);

    const isIos = /iphone|ipad|ipod/i.test(win.navigator.userAgent);
    this.showIosHint.set(isIos && !standalone);

    win.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      this.deferredPrompt = event as BeforeInstallPromptEvent;
      this.canInstall.set(true);
    });

    win.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      this.canInstall.set(false);
      this.installed.set(true);
      this.showIosHint.set(false);
    });

    if (this.swUpdate?.isEnabled) {
      this.swUpdate.versionUpdates
        .pipe(filter((event): event is VersionReadyEvent => event.type === 'VERSION_READY'))
        .subscribe(() => this.updateReady.set(true));
    }
  }

  /** Register a form-dirty check so updates wait for open manual entries. */
  setDirtyCheck(check: (() => boolean) | null): void {
    this.dirtyCheck = check;
  }

  async promptInstall(): Promise<void> {
    if (!this.deferredPrompt) {
      return;
    }
    await this.deferredPrompt.prompt();
    await this.deferredPrompt.userChoice;
    this.deferredPrompt = null;
    this.canInstall.set(false);
  }

  dismissUpdate(): void {
    this.updateReady.set(false);
  }

  async applyUpdate(): Promise<void> {
    if (this.dirtyCheck?.()) {
      const proceed = this.document.defaultView?.confirm(
        'You have an unfinished form. Refreshing will discard it. Continue?',
      );
      if (!proceed) {
        return;
      }
    }
    this.updateReady.set(false);
    if (this.swUpdate?.isEnabled) {
      try {
        await this.swUpdate.activateUpdate();
      } catch {
        // Fall through to a hard reload.
      }
    }
    this.document.defaultView?.location.reload();
  }
}
