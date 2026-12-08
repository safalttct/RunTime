import { signal } from '@angular/core';
import type { Page } from './cursor';

/**
 * Holds the rows of a cursor-paginated list screen.
 *
 * - `reset()` loads the first page and replaces loaded rows (use after mutations or on init).
 * - `loadMore()` appends the next page. No-op while loading or when no further page exists.
 *
 * A reset that starts while a load-more is in flight discards the stale response.
 */
export class PagedList<T> {
  readonly items = signal<readonly T[]>([]);
  readonly hasMore = signal(false);
  /** Starts true: screens call `reset()` on init, and this avoids an empty-state flash before that. */
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  private cursor: string | null = null;
  private generation = 0;

  constructor(private readonly fetchPage: (cursor: string | null) => Promise<Page<T>>) {}

  reset(): Promise<void> {
    return this.fetch(null, true);
  }

  loadMore(): Promise<void> {
    if (!this.hasMore() || this.loading()) {
      return Promise.resolve();
    }
    return this.fetch(this.cursor, false);
  }

  private async fetch(cursor: string | null, replace: boolean): Promise<void> {
    const generation = replace ? ++this.generation : this.generation;
    this.loading.set(true);
    const page = await this.fetchPage(cursor);
    if (generation !== this.generation) {
      return;
    }
    this.error.set(page.error);
    this.items.update((current) => (replace ? page.items : [...current, ...page.items]));
    this.cursor = page.nextCursor;
    this.hasMore.set(page.nextCursor !== null);
    this.loading.set(false);
  }
}
