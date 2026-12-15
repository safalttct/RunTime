/**
 * Small request caches for the portal's existing services (no library).
 *
 * Both caches store the in-flight promise, so concurrent callers share one request.
 * Failed loads are never kept, so the next call retries. Entries expire after `ttlMs`.
 */

/** Caches one value per key, e.g. a team's project list. */
export class TimedCache<V> {
  private readonly entries = new Map<string, { at: number; promise: Promise<V> }>();
  private readonly ttlMs: number;

  constructor(ttlMs: number) {
    this.ttlMs = ttlMs;
  }

  get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) {
      return hit.promise;
    }

    const entry = { at: Date.now(), promise: load() };
    this.entries.set(key, entry);
    // Keep the rejection handled here; callers still receive it through their own await.
    entry.promise.catch(() => {
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
    });
    return entry.promise;
  }

  /** Drops entries whose key starts with `prefix`, or everything when no prefix is given. */
  invalidate(prefix = ''): void {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }
}

/**
 * Caches many keys (for example profile names by user id). Callers pass a batch of keys; keys
 * that are fresh or already being loaded are reused, and only the rest go to `load` in one call.
 * `load` returns null on failure, which leaves the keys uncached.
 */
export class KeyedCache<V> {
  private readonly values = new Map<string, { at: number; value: V }>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly ttlMs: number;

  constructor(ttlMs: number) {
    this.ttlMs = ttlMs;
  }

  async getMany(
    keys: readonly string[],
    load: (missing: readonly string[]) => Promise<Map<string, V> | null>,
  ): Promise<Map<string, V>> {
    const unique = [...new Set(keys)];
    const now = Date.now();
    const stale = unique.filter((key) => {
      const hit = this.values.get(key);
      return !hit || now - hit.at >= this.ttlMs;
    });
    const toRequest = stale.filter((key) => !this.inFlight.has(key));

    if (toRequest.length > 0) {
      const batch: Promise<void> = load(toRequest)
        .then((found) => {
          if (!found) {
            return;
          }
          const at = Date.now();
          for (const key of toRequest) {
            const value = found.get(key);
            // Keys the loader did not return are not cached, so they are looked up again next time.
            if (value !== undefined) {
              this.values.set(key, { at, value });
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          for (const key of toRequest) {
            if (this.inFlight.get(key) === batch) {
              this.inFlight.delete(key);
            }
          }
        });
      for (const key of toRequest) {
        this.inFlight.set(key, batch);
      }
    }

    await Promise.all(stale.map((key) => this.inFlight.get(key)).filter(Boolean));

    const result = new Map<string, V>();
    for (const key of unique) {
      const hit = this.values.get(key);
      if (hit) {
        result.set(key, hit.value);
      }
    }
    return result;
  }

  clear(): void {
    this.values.clear();
  }

  forget(key: string): void {
    this.values.delete(key);
  }
}
