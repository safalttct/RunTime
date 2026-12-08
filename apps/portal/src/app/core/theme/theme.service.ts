import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, signal } from '@angular/core';

export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

/** Must match the inline bootstrap script in index.html. */
const STORAGE_KEY = 'runtime-theme';
const DARK_THEME_COLOR = '#111111';
const LIGHT_THEME_COLOR = '#F3EEE3';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly systemQuery = this.document.defaultView?.matchMedia?.(
    '(prefers-color-scheme: dark)',
  );

  readonly preference = signal<ThemePreference>(this.readStoredPreference());
  private readonly systemPrefersDark = signal(this.systemQuery?.matches ?? true);

  readonly resolved = computed<ResolvedTheme>(() => {
    const pref = this.preference();
    if (pref === 'system') {
      return this.systemPrefersDark() ? 'dark' : 'light';
    }
    return pref;
  });

  readonly isDark = computed(() => this.resolved() === 'dark');

  constructor() {
    this.systemQuery?.addEventListener?.('change', (event) => {
      this.systemPrefersDark.set(event.matches);
    });

    effect(() => this.applyToDocument(this.resolved()));
  }

  setPreference(next: ThemePreference): void {
    this.preference.set(next);
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable (private mode); the choice still applies for this session.
    }
  }

  private readStoredPreference(): ThemePreference {
    try {
      const stored = this.document.defaultView?.localStorage.getItem(STORAGE_KEY);
      if (stored === 'dark' || stored === 'light' || stored === 'system') {
        return stored;
      }
    } catch {
      // Fall through to the system default.
    }
    return 'system';
  }

  private applyToDocument(theme: ResolvedTheme): void {
    const root = this.document.documentElement;
    root.setAttribute('data-theme', theme);
    this.document
      .getElementById('theme-color')
      ?.setAttribute('content', theme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
  }
}
