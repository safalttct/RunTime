import { Injectable, inject, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';

/** Tracks browser online/offline so the shell can show a clear connection state. */
@Injectable({ providedIn: 'root' })
export class NetworkStatusService {
  private readonly document = inject(DOCUMENT);
  private readonly win = this.document.defaultView;

  readonly online = signal(this.win?.navigator.onLine ?? true);

  constructor() {
    this.win?.addEventListener('online', () => this.online.set(true));
    this.win?.addEventListener('offline', () => this.online.set(false));
  }

  /** Soft retry: reload when the browser reports online again. */
  retry(): void {
    if (this.win?.navigator.onLine) {
      this.online.set(true);
      this.win.location.reload();
      return;
    }
    this.online.set(false);
  }
}
