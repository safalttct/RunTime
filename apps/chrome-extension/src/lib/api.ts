import type { ActivityEvent, BrowsingVisitPayload, DeviceQueueReport } from '@runtime/tracking-core';

export interface PairCompleteResult {
  deviceToken: string;
  deviceId?: string;
  sessionExpiresAt?: string;
  sessionTtlHours?: number;
}

export interface ProjectRow {
  id: string;
  name: string;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Thrown when the device token is rejected (revoked / invalid). */
export class DeviceAuthError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DeviceAuthError';
    this.status = status;
  }
}

/** Non-auth HTTP failure from ingest. 4xx validation errors are permanent for that event. */
export class IngestHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'IngestHttpError';
    this.status = status;
  }
}

/** Client-side validation (4xx except auth, timeout, and rate limit) — retrying the same payload cannot succeed. */
export function isPermanentIngestRejection(err: unknown): boolean {
  if (isDeviceAuthError(err) || !(err instanceof IngestHttpError)) {
    return false;
  }
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

export function isDeviceAuthError(err: unknown): err is DeviceAuthError {
  return (
    err instanceof DeviceAuthError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as DeviceAuthError).name === 'DeviceAuthError' &&
      typeof (err as DeviceAuthError).status === 'number')
  );
}

export async function pairComplete(
  supabaseUrl: string,
  code: string,
  label: string,
): Promise<PairCompleteResult> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/pair-complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), source: 'meet', label }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text || `Pairing failed (${res.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      /* keep raw text */
    }
    throw new Error(message);
  }
  const data = (await res.json()) as PairCompleteResult & { token?: string };
  const deviceToken = data.deviceToken ?? data.token;
  if (!deviceToken) {
    throw new Error('Pairing response did not include a device token.');
  }
  return {
    deviceToken,
    deviceId: data.deviceId,
    sessionExpiresAt: data.sessionExpiresAt,
    sessionTtlHours: data.sessionTtlHours,
  };
}

export async function ingestEvents(
  supabaseUrl: string,
  deviceToken: string,
  events: ActivityEvent[],
  queue?: DeviceQueueReport,
): Promise<string[]> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${deviceToken}`,
    },
    body: JSON.stringify(queue ? { events, queue } : { events }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new DeviceAuthError(res.status, text || 'Device token rejected.');
    }
    throw new IngestHttpError(res.status, text || `Ingest failed (${res.status})`);
  }
  const data = (await res.json()) as {
    ackedIds?: string[];
    acknowledgedIds?: string[];
    acknowledged?: string[];
  };
  return data.ackedIds ?? data.acknowledgedIds ?? data.acknowledged ?? [];
}

/** Upload browsing visits. Ended visits are removed locally only after the server acks them. */
export async function ingestBrowsingVisits(
  supabaseUrl: string,
  deviceToken: string,
  visits: BrowsingVisitPayload[],
  queue: DeviceQueueReport,
): Promise<string[] | null> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${deviceToken}`,
    },
    body: JSON.stringify({ events: [], queue, browsingVisits: visits }),
  });
  if (res.status === 401 || res.status === 403) {
    throw new DeviceAuthError(res.status, 'Device token rejected.');
  }
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as { visitIds?: string[] };
  return Array.isArray(data.visitIds) ? data.visitIds : null;
}

export async function fetchProjects(
  supabaseUrl: string,
  deviceToken: string,
): Promise<ProjectRow[]> {
  const base = `${trimSlash(supabaseUrl)}/functions/v1/projects`;
  const out: ProjectRow[] = [];
  let cursor: string | null = null;

  // Walk pages so deleted/stale rows are fully replaced, not merged with a partial cache.
  for (let page = 0; page < 20; page += 1) {
    const url = new URL(base);
    url.searchParams.set('limit', '100');
    if (cursor) {
      url.searchParams.set('cursor', cursor);
    }
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    if (res.status === 401 || res.status === 403) {
      throw new DeviceAuthError(res.status, 'Device token rejected.');
    }
    if (!res.ok) {
      return out;
    }
    const data = (await res.json()) as {
      projects?: ProjectRow[];
      nextCursor?: string | null;
    } | ProjectRow[];
    if (Array.isArray(data)) {
      out.push(...data);
      break;
    }
    out.push(...(data.projects ?? []));
    cursor = data.nextCursor ?? null;
    if (!cursor) {
      break;
    }
  }

  return out;
}

export interface TodaySummaryResult {
  date: string;
  ownerUserId: string;
  timeZone: string;
  meetingSeconds: number;
}

/** Today's meeting seconds. The popup adds this browser's browsing time itself. */
export async function fetchTodaySummary(
  supabaseUrl: string,
  deviceToken: string,
): Promise<TodaySummaryResult | null> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/today-summary`, {
    headers: { Authorization: `Bearer ${deviceToken}` },
  });
  if (res.status === 401 || res.status === 403) {
    throw new DeviceAuthError(res.status, 'Device token rejected.');
  }
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as Partial<TodaySummaryResult>;
  if (
    typeof data.date !== 'string' ||
    typeof data.meetingSeconds !== 'number' ||
    !Number.isFinite(data.meetingSeconds)
  ) {
    return null;
  }
  return {
    date: data.date,
    ownerUserId: typeof data.ownerUserId === 'string' ? data.ownerUserId : '',
    timeZone: typeof data.timeZone === 'string' && data.timeZone ? data.timeZone : 'Asia/Kolkata',
    meetingSeconds: Math.max(0, Math.floor(data.meetingSeconds)),
  };
}

/** Find or create a team project by name (device token). */
export async function ensureProjectByName(
  supabaseUrl: string,
  deviceToken: string,
  name: string,
): Promise<ProjectRow | undefined> {
  const trimmed = name.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${deviceToken}`,
      },
      body: JSON.stringify({ name: trimmed }),
    });
    if (res.status === 401 || res.status === 403) {
      throw new DeviceAuthError(res.status, 'Device token rejected.');
    }
    if (!res.ok) {
      console.warn(`[Runtime] ensureProjectByName failed (${res.status}) for ${trimmed}`);
      return undefined;
    }
    const data = (await res.json()) as { project?: ProjectRow };
    return data.project;
  } catch (err) {
    console.warn('[Runtime] ensureProjectByName error', err);
    return undefined;
  }
}