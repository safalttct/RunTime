import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import {
  CHROME_EXTENSION_UPDATED_IN_RELEASE,
  CHROME_EXTENSION_VERSION,
  EDITOR_EXTENSION_UPDATED_IN_RELEASE,
  EDITOR_EXTENSION_VERSION,
} from '../../pages/setup/extension-versions';

export interface ExtensionUpdateItem {
  kind: 'chrome' | 'editor';
  name: string;
  version: string;
}

interface ReadState {
  chrome?: string;
  editor?: string;
}

const STORAGE_PREFIX = 'runtime:ext-update-read:';

function readStoredState(userId: string): ReadState | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${userId}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return parsed as ReadState;
  } catch {
    return null;
  }
}

function writeStoredState(userId: string, state: ReadState): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${userId}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Tracks whether the signed-in member has an unread Chrome or IDE extension update.
 * Admins are intentionally excluded — only regular members see the dashboard alert.
 */
@Injectable({ providedIn: 'root' })
export class ExtensionUpdateAlertService {
  private readonly auth = inject(AuthService);
  private readonly revision = signal(0);

  readonly updates = computed<readonly ExtensionUpdateItem[]>(() => {
    // Re-evaluate after markAsRead().
    this.revision();

    const user = this.auth.user();
    const membership = this.auth.membership();
    if (!user || membership?.role !== 'member') {
      return [];
    }

    const stored = readStoredState(user.id);
    if (stored === null) {
      // First visit: only alert if an extension actually changed in this deploy.
      // Otherwise seed the baseline so future extension version bumps are detected.
      const items: ExtensionUpdateItem[] = [];
      if (CHROME_EXTENSION_UPDATED_IN_RELEASE) {
        items.push({ kind: 'chrome', name: 'Chrome Extension', version: CHROME_EXTENSION_VERSION });
      }
      if (EDITOR_EXTENSION_UPDATED_IN_RELEASE) {
        items.push({ kind: 'editor', name: 'VS Code / Cursor / Antigravity Extension', version: EDITOR_EXTENSION_VERSION });
      }
      if (items.length === 0) {
        writeStoredState(user.id, {
          chrome: CHROME_EXTENSION_VERSION,
          editor: EDITOR_EXTENSION_VERSION,
        });
      }
      return items;
    }

    const items: ExtensionUpdateItem[] = [];
    if (stored.chrome !== CHROME_EXTENSION_VERSION) {
      items.push({ kind: 'chrome', name: 'Chrome Extension', version: CHROME_EXTENSION_VERSION });
    }
    if (stored.editor !== EDITOR_EXTENSION_VERSION) {
      items.push({ kind: 'editor', name: 'VS Code / Cursor / Antigravity Extension', version: EDITOR_EXTENSION_VERSION });
    }
    return items;
  });

  readonly hasUpdates = computed(() => this.updates().length > 0);

  markAsRead(): void {
    const user = this.auth.user();
    if (!user) {
      return;
    }
    writeStoredState(user.id, {
      chrome: CHROME_EXTENSION_VERSION,
      editor: EDITOR_EXTENSION_VERSION,
    });
    this.revision.update((n) => n + 1);
  }
}
