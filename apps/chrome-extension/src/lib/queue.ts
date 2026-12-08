import type { ActivityEvent } from '@runtime/tracking-core';
import { ingestEvents, isDeviceAuthError } from './api';
import { clearDeviceSession, clearExpiredDeviceSession, patchStorage, readStorage } from './storage';

const BATCH_SIZE = 40;
const MIN_FLUSH_MS = 5_000;

let backoffMs = MIN_FLUSH_MS;
let flushing = false;

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error';

export async function enqueueEvents(events: ActivityEvent[]): Promise<number> {
  const storage = await readStorage();
  const queue = [...(storage.eventQueue ?? []), ...events];
  await patchStorage({ eventQueue: queue });
  void scheduleFlush(0);
  return queue.length;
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
    return { state: depth > 0 ? 'offline' : 'offline', depth };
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

export async function flushQueue(): Promise<void> {
  flushTimer = undefined;
  if (flushing) {
    return;
  }
  const { storage, expired } = await clearExpiredDeviceSession();
  if (expired) {
    return;
  }
  const { supabaseUrl, deviceToken, eventQueue = [] } = storage;
  if (!supabaseUrl || !deviceToken || eventQueue.length === 0) {
    return;
  }

  flushing = true;
  await patchStorage({ syncError: undefined });

  const batch = eventQueue.slice(0, BATCH_SIZE);
  try {
    const acknowledged = new Set(await ingestEvents(supabaseUrl, deviceToken, batch));
    if (acknowledged.size === 0) {
      throw new Error('Ingest returned no acknowledgements.');
    }
    const remaining = eventQueue.filter((e) => !acknowledged.has(e.id));
    await patchStorage({ eventQueue: remaining, syncError: undefined });
    backoffMs = MIN_FLUSH_MS;
    if (remaining.length > 0) {
      scheduleFlush(250);
    }
  } catch (err) {
    if (isDeviceAuthError(err)) {
      await clearDeviceSession();
      backoffMs = MIN_FLUSH_MS;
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