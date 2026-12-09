/**
 * Pure queue helpers shared by the Cursor/VS Code and Chrome collectors.
 * No VS Code or Chrome APIs here so they can be unit-tested in Node.
 */

export interface QueueRecord {
  id: string;
  occurredAt: string;
}

/** Keep at most this many acknowledged-event tombstones per store. */
export const TOMBSTONE_LIMIT = 5000;

/**
 * Union by event id, oldest first. Later entries win on duplicate ids.
 * Ids in `tombstones` (already acknowledged by the server) are never returned,
 * so a stale snapshot from another window cannot resurrect sent events.
 */
export function mergeQueueById<T extends QueueRecord>(
  a: readonly T[],
  b: readonly T[],
  tombstones: ReadonlySet<string> = new Set(),
): T[] {
  const map = new Map<string, T>();
  for (const event of [...a, ...b]) {
    if (tombstones.has(event.id)) {
      continue;
    }
    map.set(event.id, event);
  }
  return [...map.values()].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
}

/** Append newly acknowledged ids, keeping only the most recent `TOMBSTONE_LIMIT`. */
export function addTombstones(existing: readonly string[], ids: Iterable<string>): string[] {
  const set = new Set(existing);
  for (const id of ids) {
    set.delete(id);
    set.add(id);
  }
  return [...set].slice(-TOMBSTONE_LIMIT);
}

export interface BatchSendResult<T> {
  /** Event ids the server acknowledged (stored or already stored). */
  acked: Set<string>;
  /** Events the server permanently rejected (validation). Removed from the queue, surfaced to the user. */
  rejected: T[];
  /** First non-permanent failure (network, 5xx, auth). Remaining events stay queued. */
  error?: unknown;
}

/**
 * Send one batch. When the server rejects the batch with a permanent (4xx validation) error,
 * split it in half and retry so one bad event cannot block the rest of the queue.
 * Transient errors stop the walk; events acknowledged before the failure are still reported.
 */
export async function sendBatchWithIsolation<T extends QueueRecord>(
  batch: readonly T[],
  send: (events: T[]) => Promise<string[]>,
  isPermanentRejection: (err: unknown) => boolean,
): Promise<BatchSendResult<T>> {
  const acked = new Set<string>();
  const rejected: T[] = [];
  let error: unknown;

  const visit = async (items: T[]): Promise<void> => {
    if (error !== undefined || items.length === 0) {
      return;
    }
    try {
      for (const id of await send(items)) {
        acked.add(id);
      }
    } catch (err) {
      if (!isPermanentRejection(err)) {
        error = err;
        return;
      }
      if (items.length === 1) {
        rejected.push(items[0] as T);
        return;
      }
      const mid = Math.ceil(items.length / 2);
      await visit(items.slice(0, mid));
      await visit(items.slice(mid));
    }
  };

  await visit([...batch]);
  return { acked, rejected, error };
}

/** Hosts that may receive a device token. Anything else is refused. */
export function isTrustedSupabaseUrl(raw: string | undefined): boolean {
  if (!raw) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.username || url.password) {
    return false;
  }
  if (url.protocol === 'https:') {
    return url.hostname.endsWith('.supabase.co');
  }
  // Local Supabase CLI stack only.
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

/** Portal origins allowed to start sign-in (opens the browser with the pending state). */
export function isTrustedPortalUrl(raw: string | undefined): boolean {
  if (!raw) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.username || url.password) {
    return false;
  }
  if (url.protocol === 'https:') {
    return url.hostname === 'myruntime.vercel.app';
  }
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}
