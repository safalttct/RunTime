import type { ActivityEvent } from '@runtime/tracking-core';
import type { ProjectRow } from './api';

export interface CallSessionState {
  sessionId: string;
  ownerTabId: number;
  projectId?: string;
  joinedAt: string;
  lastCheckpointAt: string;
  pickerShown: boolean;
  manual?: boolean;
  elapsedSeconds: number;
}

/** Absolute device-session lifetime after enroll/pair (12 hours). */
export const DEVICE_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface RuntimeStorage {
  supabaseUrl?: string;
  deviceToken?: string;
  /** ISO timestamp when the device was enrolled or paired. */
  enrolledAt?: string;
  /** ISO timestamp when the device session expires. */
  sessionExpiresAt?: string;
  eventQueue?: ActivityEvent[];
  projects?: ProjectRow[];
  sessions?: Record<string, CallSessionState>;
  syncError?: string;
}

const DEFAULTS: RuntimeStorage = {
  eventQueue: [],
  sessions: {},
  projects: [],
};

const STORAGE_KEYS: (keyof RuntimeStorage)[] = [
  'supabaseUrl',
  'deviceToken',
  'enrolledAt',
  'sessionExpiresAt',
  'eventQueue',
  'projects',
  'sessions',
  'syncError',
];

/** Serialize session read-modify-write so project assignment can't be clobbered. */
let sessionWriteChain: Promise<unknown> = Promise.resolve();

export function deviceSessionTimestamps(
  now = Date.now(),
  opts?: { sessionExpiresAt?: string; sessionTtlHours?: number },
): {
  enrolledAt: string;
  sessionExpiresAt: string;
} {
  let sessionExpiresAt = opts?.sessionExpiresAt?.trim() || undefined;
  if (sessionExpiresAt) {
    const parsed = Date.parse(sessionExpiresAt);
    if (!Number.isFinite(parsed)) {
      sessionExpiresAt = undefined;
    }
  }
  if (!sessionExpiresAt) {
    const ttlHours = opts?.sessionTtlHours;
    const ttlMs =
      typeof ttlHours === 'number' && Number.isFinite(ttlHours) && ttlHours > 0
        ? Math.round(ttlHours) * 60 * 60 * 1000
        : DEVICE_SESSION_TTL_MS;
    sessionExpiresAt = new Date(now + ttlMs).toISOString();
  }
  return {
    enrolledAt: new Date(now).toISOString(),
    sessionExpiresAt,
  };
}

export async function readStorage(): Promise<RuntimeStorage> {
  const data = await chrome.storage.local.get(STORAGE_KEYS);
  return { ...DEFAULTS, ...data } as RuntimeStorage;
}

export async function patchStorage(patch: Partial<RuntimeStorage>): Promise<RuntimeStorage> {
  const toSet: Record<string, unknown> = {};
  const toRemove: string[] = [];
  for (const [key, value] of Object.entries(patch) as [keyof RuntimeStorage, RuntimeStorage[keyof RuntimeStorage]][]) {
    if (value === undefined) {
      toRemove.push(key);
    } else {
      toSet[key] = value;
    }
  }
  if (toRemove.length > 0) {
    await chrome.storage.local.remove(toRemove);
  }
  if (Object.keys(toSet).length > 0) {
    await chrome.storage.local.set(toSet);
  }
  return readStorage();
}

/**
 * Atomically update the sessions map. All call-session mutations must go through here
 * so mid-call project assignment is not overwritten by elapsed/checkpoint writes.
 */
export async function updateSessions<T>(
  updater: (
    sessions: Record<string, CallSessionState>,
  ) => { sessions: Record<string, CallSessionState>; result: T } | Promise<{ sessions: Record<string, CallSessionState>; result: T }>,
): Promise<T> {
  const run = sessionWriteChain.then(async () => {
    const storage = await readStorage();
    const current = { ...(storage.sessions ?? {}) };
    const { sessions, result } = await updater(current);
    await chrome.storage.local.set({ sessions });
    return result;
  });
  sessionWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Device sessions do not expire on a client timer; only sign-out, uninstall, or server 401 clears them. */
export async function clearExpiredDeviceSession(
  storage?: RuntimeStorage,
): Promise<{ storage: RuntimeStorage; expired: boolean }> {
  const current = storage ?? (await readStorage());
  return { storage: current, expired: false };
}

/**
 * Drops the device token but keeps the offline queue, so queued activity survives a revoked
 * token and uploads resume after the same account signs in again.
 */
export async function pauseDeviceSession(): Promise<RuntimeStorage> {
  return patchStorage({
    deviceToken: undefined,
    enrolledAt: undefined,
    sessionExpiresAt: undefined,
  });
}

/** Clears local device auth and the queue (used on disconnect and fresh install). */
export async function clearDeviceSession(): Promise<RuntimeStorage> {
  return patchStorage({
    deviceToken: undefined,
    enrolledAt: undefined,
    sessionExpiresAt: undefined,
    projects: [],
    sessions: {},
    eventQueue: [],
    syncError: undefined,
  });
}
