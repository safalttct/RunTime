import type { ActivityEvent } from '@runtime/tracking-core';
import * as vscode from 'vscode';
import { ingestEvents } from './api';

const QUEUE_KEY = 'runtime.eventQueue';
const BATCH_SIZE = 40;
const MIN_FLUSH_INTERVAL_MS = 5_000;

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error';

export class EventQueue {
  private queue: ActivityEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFlushAttempt = 0;
  private backoffMs = MIN_FLUSH_INTERVAL_MS;
  private _syncState: SyncState = 'idle';
  private _lastError: string | undefined;

  constructor(
    private readonly globalState: vscode.Memento,
    private readonly getConfig: () => { supabaseUrl: string; deviceToken: string | undefined },
    private readonly onStateChange: () => void,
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

  async load(): Promise<void> {
    const stored = this.globalState.get<ActivityEvent[]>(QUEUE_KEY);
    this.queue = stored ?? [];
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
    const { supabaseUrl, deviceToken } = this.getConfig();
    if (!supabaseUrl || !deviceToken || this.queue.length === 0) {
      if (!deviceToken && this.queue.length > 0) {
        this.setSyncState('offline');
      }
      return;
    }

    const now = Date.now();
    if (now - this.lastFlushAttempt < MIN_FLUSH_INTERVAL_MS) {
      this.scheduleFlush(MIN_FLUSH_INTERVAL_MS - (now - this.lastFlushAttempt));
      return;
    }
    this.lastFlushAttempt = now;

    const batch = this.queue.slice(0, BATCH_SIZE);
    this.setSyncState('syncing');

    try {
      const acknowledged = new Set(await ingestEvents(supabaseUrl, deviceToken, batch));
      if (acknowledged.size === 0) {
        // Server accepted but sent no IDs — keep batch for retry.
        throw new Error('Ingest returned no acknowledgements.');
      }
      const remaining = this.queue.filter((e) => !acknowledged.has(e.id));
      const ackedCount = this.queue.length - remaining.length;
      if (ackedCount === 0) {
        throw new Error('Ingest did not acknowledge any queued event IDs.');
      }
      this.queue = remaining;
      await this.persist();
      this.backoffMs = MIN_FLUSH_INTERVAL_MS;
      this._lastError = undefined;
      this.setSyncState(this.queue.length > 0 ? 'idle' : 'idle');
      this.onStateChange();
      if (this.queue.length > 0) {
        this.scheduleFlush(250);
      }
    } catch (err) {
      this.backoffMs = Math.min(this.backoffMs * 2, 5 * 60_000);
      this._lastError = err instanceof Error ? err.message : String(err);
      this.setSyncState('error');
      this.onStateChange();
      this.scheduleFlush(this.backoffMs);
    }
  }

  private setSyncState(state: SyncState): void {
    this._syncState = state;
  }

  private async persist(): Promise<void> {
    await this.globalState.update(QUEUE_KEY, this.queue);
  }
}