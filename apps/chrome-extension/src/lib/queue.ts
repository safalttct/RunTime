import {
  INGEST_BATCH_MAX,
  deviceQueueReport,
  isTrustedSupabaseUrl,
  sendBatchWithIsolation,
  type ActivityEvent,
} from '@runtime/tracking-core';
import { ingestBrowsingVisits, ingestEvents, isDeviceAuthError, isPermanentIngestRejection } from './api';
import { clearExpiredDeviceSession, pauseDeviceSession, patchStorage, readStorage } from './storage';

const BATCH_SIZE = Math.min(40, INGEST_BATCH_MAX);
const MIN_FLUSH_MS = 5_000;

let backoffMs = MIN_FLUSH_MS;
let flushing = false;
let lastQueueReportKey = '';

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error';

/**
 * Every eventQueue read-modify-write goes through this chain. Chrome can run enqueue and
 * flush concurrently inside the service worker, and an unserialized write would drop events.
 */
let queueLock: Promise<unknown> = Promise.resolve();
function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueLock.catch(() => undefined).then(fn);
  queueLock = run.catch(() => undefined);
  return run;
}

/** Persist first, then schedule upload. Duplicate ids are ignored so retries cannot double-queue. */
export async function enqueueEvents(events: ActivityEvent[]): Promise<number> {
  const depth = await withQueueLock(async () => {
    const storage = await readStorage();
    const existing = storage.eventQueue ?? [];
    const seen = new Set(existing.map((event) => event.id));
    const queue = [...existing, ...events.filter((event) => !seen.has(event.id))];
    await patchStorage({ eventQueue: queue });
    return queue.length;
  });
  void scheduleFlush(0);
  return depth;
}

export async function getQueueDepth(): Promise<number> {
  const storage = await readStorage();
  return storage.eventQueue?.length ?? 0;
}

export async function getSyncState(): Promise<{
  state: SyncState;
  error?: string;
  depth: number;
}> {
  const storage = await readStorage();
  const depth = storage.eventQueue?.length ?? 0;
  if (!storage.deviceToken) {
    return { state: 'offline', depth };
  }
  // An empty queue has nothing left to retry. Drop a leftover error so the popup
  // does not stay on "Error (0)" after the failed events were already handled.
  if (storage.syncError && depth === 0) {
    await patchStorage({ syncError: undefined });
    return { state: flushing ? 'syncing' : 'idle', depth };
  }
  if (storage.syncError) {
    return { state: 'error', error: storage.syncError, depth };
  }
  return { state: flushing ? 'syncing' : 'idle', depth };
}

let flushTimer: ReturnType<typeof setTimeout> | undefined;

export function scheduleFlush(delayMs = MIN_FLUSH_MS): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
  }
  flushTimer = setTimeout(() => {
    void flushQueue();
  }, delayMs);
}

export async function reportSignedOutQueue(): Promise<void> {
  const storage = await readStorage();
  const { supabaseUrl, deviceToken, eventQueue = [] } = storage;
  if (!deviceToken || !supabaseUrl || !isTrustedSupabaseUrl(supabaseUrl)) {
    return;
  }
  await reportQueue(supabaseUrl, deviceToken, eventQueue, true);
}

async function flushBrowsingQueue(
  supabaseUrl: string,
  deviceToken: string,
  events: readonly ActivityEvent[],
): Promise<void> {
  const storage = await readStorage();
  const queued = storage.browsingQueue ?? [];
  if (queued.length === 0) {
    return;
  }
  const batch = queued.slice(0, BATCH_SIZE);
  const visitIds = await ingestBrowsingVisits(
    supabaseUrl,
    deviceToken,
    batch,
    deviceQueueReport(events, false),
  );
  if (!visitIds) {
    return;
  }
  const acked = new Set(visitIds);
  const latest = (await readStorage()).browsingQueue ?? [];
  await patchStorage({
    browsingQueue: latest.filter((visit) => !(visit.ended && acked.has(visit.id))),
  });
}

async function reportQueue(
  supabaseUrl: string,
  deviceToken: string,
  events: readonly ActivityEvent[],
  authBlocked: boolean,
): Promise<void> {
  const report = deviceQueueReport(events, authBlocked);
  const key = JSON.stringify(report);
  if (!authBlocked && key === lastQueueReportKey) {
    return;
  }
  try {
    await ingestEvents(supabaseUrl, deviceToken, [], report);
    lastQueueReportKey = key;
  } catch {
    // The next flush retries. A failed status report must not drop events.
  }
}

export async function flushQueue(): Promise<void> {
  flushTimer = undefined;
  if (flushing) {
    return;
  }
  flushing = true;
  try {
    const { storage } = await clearExpiredDeviceSession();
    const { supabaseUrl, deviceToken, eventQueue = [] } = storage;
    if (!deviceToken) {
      // Signed out or paused after a 401: keep the queue, do not upload.
      return;
    }
    // Never send the device token anywhere except a trusted backend.
    if (!supabaseUrl || !isTrustedSupabaseUrl(supabaseUrl)) {
      return;
    }
    if (eventQueue.length === 0) {
      await flushBrowsingQueue(supabaseUrl, deviceToken, eventQueue);
      await reportQueue(supabaseUrl, deviceToken, eventQueue, false);
      if (storage.syncError) {
        await patchStorage({ syncError: undefined });
      }
      return;
    }

    await patchStorage({ syncError: undefined });
    const batch = eventQueue.slice(0, BATCH_SIZE);
    const result = await sendBatchWithIsolation(
      batch,
      async (events) => {
        const ids = await ingestEvents(supabaseUrl!, deviceToken, events);
        if (ids.length === 0) {
          throw new Error('Ingest returned no acknowledgements.');
        }
        return ids;
      },
      isPermanentIngestRejection,
    );

    const finished = new Set<string>([...result.acked, ...result.rejected.map((event) => event.id)]);
    if (finished.size > 0) {
      // Re-read under the lock: events enqueued while the request was in flight must survive.
      await withQueueLock(async () => {
        const latest = (await readStorage()).eventQueue ?? [];
        await patchStorage({ eventQueue: latest.filter((event) => !finished.has(event.id)) });
      });
    }

    if (result.error !== undefined) {
      throw result.error;
    }

    backoffMs = MIN_FLUSH_MS;
    if (result.rejected.length > 0) {
      await patchStorage({
        syncError: `${result.rejected.length} event(s) rejected by the server and dropped; other events still sync.`,
      });
    }

    const remainingQueue = (await readStorage()).eventQueue ?? [];
    await flushBrowsingQueue(supabaseUrl, deviceToken, remainingQueue);
    await reportQueue(supabaseUrl, deviceToken, remainingQueue, false);
    if (remainingQueue.length > 0) {
      scheduleFlush(250);
    }
  } catch (err) {
    if (isDeviceAuthError(err)) {
      // Pause uploads but keep the queue: the same account resumes after it signs in again.
      await pauseDeviceSession();
      backoffMs = MIN_FLUSH_MS;
      await patchStorage({
        syncError: 'Device token rejected. Sign in to resume syncing queued activity.',
      });
      return;
    }
    backoffMs = Math.min(backoffMs * 2, 5 * 60_000);
    await patchStorage({
      syncError: err instanceof Error ? err.message : String(err),
    });
    scheduleFlush(backoffMs);
  } finally {
    flushing = false;
  }
}
