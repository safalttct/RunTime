import {
  INGEST_BATCH_MAX,
  addTombstones,
  deviceQueueReport,
  mergeQueueById,
  sendBatchWithIsolation,
  type ActivityEvent,
  type DeviceQueueReport,
} from '@runtime/tracking-core';
import * as vscode from 'vscode';
import { ingestEvents, isDeviceAuthError, isPermanentIngestRejection } from './api';

const QUEUE_KEY = 'runtime.eventQueue';
/** Event ids the server acknowledged (or rejected). Prevents stale snapshots from resurrecting them. */
const ACKED_KEY = 'runtime.ackedEventIds';
const REJECTED_COUNT_KEY = 'runtime.rejectedEventCount';
const BATCH_SIZE = Math.min(40, INGEST_BATCH_MAX);
const MIN_FLUSH_INTERVAL_MS = 5_000;

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error';

/**
 * Offline event buffer shared by every Cursor/VS Code window (globalState).
 *
 * Invariants:
 * - An event is written to globalState before any upload attempt.
 * - Only server-acknowledged (or permanently rejected) ids leave the queue, and they are
 *   tombstoned first so another window's snapshot cannot put them back.
 * - A device-auth rejection pauses uploads but keeps the queue for the same account to resume.
 */
export class EventQueue {
  private queue: ActivityEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFlushAttempt = 0;
  private backoffMs = MIN_FLUSH_INTERVAL_MS;
  private flushing = false;
  private _syncState: SyncState = 'idle';
  private _lastError: string | undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private lastQueueReportKey = '';

  constructor(
    private readonly globalState: vscode.Memento,
    private readonly getConfig: () => { supabaseUrl: string; deviceToken: string | undefined },
    private readonly onStateChange: () => void,
    private readonly onUnauthorized?: () => void | Promise<void>,
  ) {}

  get depth(): number {
    return this.queue.length;
  }

  get syncState(): SyncState {
    return this._syncState;
  }

  get lastError(): string | undefined {
    return this._lastError;
  }

  get rejectedTotal(): number {
    return this.globalState.get<number>(REJECTED_COUNT_KEY) ?? 0;
  }

  /** Tell the portal how many events are still local. Call before sign-out with authBlocked. */
  async reportQueue(authBlocked: boolean): Promise<void> {
    const { supabaseUrl, deviceToken } = this.getConfig();
    if (!supabaseUrl || !deviceToken) {
      return;
    }
    const report: DeviceQueueReport = deviceQueueReport(this.queue, authBlocked);
    const key = JSON.stringify(report);
    if (!authBlocked && key === this.lastQueueReportKey) {
      return;
    }
    try {
      await ingestEvents(supabaseUrl, deviceToken, [], report);
      this.lastQueueReportKey = key;
    } catch {
      // The next flush retries. A failed status report must not drop events.
    }
  }

  async load(): Promise<void> {
    this.queue = this.snapshot(this.queue);
    this.onStateChange();
  }

  async enqueue(event: ActivityEvent): Promise<void> {
    this.queue.push(event);
    await this.persist();
    this.onStateChange();
    this.scheduleFlush(0);
  }

  async enqueueMany(events: ActivityEvent[]): Promise<void> {
    if (events.length === 0) {
      return;
    }
    this.queue.push(...events);
    await this.persist();
    this.onStateChange();
    this.scheduleFlush(0);
  }

  scheduleFlush(delayMs?: number): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    const delay = delayMs ?? this.backoffMs;
    this.flushTimer = setTimeout(() => {
      void this.flush();
    }, delay);
  }

  async flush(): Promise<void> {
    this.flushTimer = undefined;
    if (this.flushing) {
      return;
    }
    // Pull sibling-window events before flushing so nothing is stranded.
    this.queue = this.snapshot(this.queue);

    const { supabaseUrl, deviceToken } = this.getConfig();
    if (!deviceToken) {
      if (this.queue.length > 0) {
        this.setSyncState('offline');
        this.onStateChange();
      }
      return;
    }
    if (!supabaseUrl) {
      return;
    }
    if (this.queue.length === 0) {
      await this.reportQueue(false);
      return;
    }

    const now = Date.now();
    if (now - this.lastFlushAttempt < MIN_FLUSH_INTERVAL_MS) {
      this.scheduleFlush(MIN_FLUSH_INTERVAL_MS - (now - this.lastFlushAttempt));
      return;
    }
    this.lastFlushAttempt = now;

    const batch = this.queue.slice(0, BATCH_SIZE);
    this.flushing = true;
    this.setSyncState('syncing');

    try {
      const result = await sendBatchWithIsolation(
        batch,
        async (events) => {
          const ids = await ingestEvents(supabaseUrl, deviceToken, events);
          if (ids.length === 0) {
            // Server accepted the request but acknowledged nothing — keep the events for retry.
            throw new Error('Ingest returned no acknowledgements.');
          }
          return ids;
        },
        isPermanentIngestRejection,
      );

      const rejectedIds = result.rejected.map((event) => event.id);
      if (result.acked.size > 0 || rejectedIds.length > 0) {
        await this.commitResults(result.acked, rejectedIds);
      }

      if (rejectedIds.length > 0) {
        await this.globalState.update(REJECTED_COUNT_KEY, this.rejectedTotal + rejectedIds.length);
      }

      if (result.error !== undefined) {
        throw result.error;
      }

      this.backoffMs = MIN_FLUSH_INTERVAL_MS;
      if (rejectedIds.length > 0) {
        this._lastError = `${rejectedIds.length} event(s) rejected by the server and dropped; other events still sync.`;
        this.setSyncState('error');
      } else {
        this._lastError = undefined;
        this.setSyncState('idle');
      }
      this.onStateChange();
      await this.reportQueue(false);
      if (this.queue.length > 0) {
        this.scheduleFlush(250);
      }
    } catch (err) {
      if (isDeviceAuthError(err)) {
        // Keep the queue. Uploads resume automatically when the same account signs in again.
        this.backoffMs = MIN_FLUSH_INTERVAL_MS;
        this._lastError = 'Device token rejected. Sign in to resume syncing queued activity.';
        this.setSyncState('offline');
        this.onStateChange();
        await this.onUnauthorized?.();
        return;
      }
      this.backoffMs = Math.min(this.backoffMs * 2, 5 * 60_000);
      this._lastError = err instanceof Error ? err.message : String(err);
      this.setSyncState('error');
      this.onStateChange();
      this.scheduleFlush(this.backoffMs);
    } finally {
      this.flushing = false;
    }
  }

  private setSyncState(state: SyncState): void {
    this._syncState = state;
  }

  private tombstones(): Set<string> {
    return new Set(this.globalState.get<string[]>(ACKED_KEY) ?? []);
  }

  /** Union of the shared stored queue and this window's in-memory view, minus sent ids. */
  private snapshot(extra: ActivityEvent[]): ActivityEvent[] {
    const stored = this.globalState.get<ActivityEvent[]>(QUEUE_KEY) ?? [];
    return mergeQueueById(stored, extra, this.tombstones());
  }

  /** Tombstone first, then drop the ids from the stored queue. Order matters. */
  private async commitResults(acked: Set<string>, rejectedIds: string[]): Promise<void> {
    const tombstones = addTombstones(this.globalState.get<string[]>(ACKED_KEY) ?? [], [
      ...acked,
      ...rejectedIds,
    ]);
    await this.globalState.update(ACKED_KEY, tombstones);
    await this.persist();
  }

  private async persist(): Promise<void> {
    this.persistChain = this.persistChain
      .catch(() => undefined)
      .then(async () => {
        this.queue = this.snapshot(this.queue);
        await this.globalState.update(QUEUE_KEY, this.queue);
      });
    await this.persistChain;
  }
}
