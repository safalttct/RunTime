import type { ActivityEvent, DeviceQueueReport } from '@runtime/tracking-core';

export interface PairCompleteResult {
  deviceToken: string;
  deviceId?: string;
  sessionExpiresAt?: string;
  sessionTtlHours?: number;
}

export interface ProjectAliasRow {
  projectId: string;
  alias: string;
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

/** Client-side validation (4xx except auth and rate limits) — retrying the same payload cannot succeed. */
export function isPermanentIngestRejection(err: unknown): boolean {
  if (isDeviceAuthError(err)) {
    return false;
  }
  if (!(err instanceof IngestHttpError)) {
    return false;
  }
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

export function isDeviceAuthError(err: unknown): err is DeviceAuthError {
  return err instanceof DeviceAuthError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as DeviceAuthError).name === 'DeviceAuthError' &&
      typeof (err as DeviceAuthError).status === 'number');
}

export async function pairComplete(
  supabaseUrl: string,
  code: string,
  label: string,
): Promise<PairCompleteResult> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/pair-complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), source: 'editor', label }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Pairing failed (${res.status})`);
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

/** Optional team aliases endpoint; returns empty when unavailable. */
export async function fetchProjectAliases(
  supabaseUrl: string,
  deviceToken: string,
): Promise<ProjectAliasRow[]> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/project-aliases`, {
    headers: { Authorization: `Bearer ${deviceToken}` },
  });
  if (res.status === 401 || res.status === 403) {
    throw new DeviceAuthError(res.status, 'Device token rejected.');
  }
  if (res.status === 404 || res.status === 501) {
    return [];
  }
  if (!res.ok) {
    return [];
  }
  const data = (await res.json()) as { aliases?: ProjectAliasRow[] } | ProjectAliasRow[];
  if (Array.isArray(data)) {
    return data;
  }
  return data.aliases ?? [];
}

export async function fetchProjects(
  supabaseUrl: string,
  deviceToken: string,
): Promise<ProjectRow[]> {
  const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/projects`, {
    headers: { Authorization: `Bearer ${deviceToken}` },
  });
  if (res.status === 401 || res.status === 403) {
    throw new DeviceAuthError(res.status, 'Device token rejected.');
  }
  if (!res.ok) {
    return [];
  }
  const data = (await res.json()) as { projects?: ProjectRow[] } | ProjectRow[];
  if (Array.isArray(data)) {
    return data;
  }
  return data.projects ?? [];
}

export interface TodaySummaryProject {
  projectId: string | null;
  codingSeconds: number;
}

export interface TodaySummary {
  date: string;
  codingSeconds: number;
  timeZone?: string;
  projects?: TodaySummaryProject[];
}

/** Today's editor coding seconds (Asia/Kolkata day) for this device's user. */
export type TodaySummaryResult =
  | { ok: true; summary: TodaySummary }
  | { ok: false; unauthorized: boolean };

export async function fetchTodaySummary(
  supabaseUrl: string,
  deviceToken: string,
): Promise<TodaySummaryResult> {
  try {
    const res = await fetch(`${trimSlash(supabaseUrl)}/functions/v1/today-summary`, {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, unauthorized: true };
    }
    if (!res.ok) {
      return { ok: false, unauthorized: false };
    }
    const data = (await res.json()) as Partial<TodaySummary>;
    if (typeof data.date !== 'string' || typeof data.codingSeconds !== 'number') {
      return { ok: false, unauthorized: false };
    }
    const projects = Array.isArray(data.projects)
      ? data.projects
          .filter(
            (row): row is TodaySummaryProject =>
              row !== null &&
              typeof row === 'object' &&
              typeof (row as TodaySummaryProject).codingSeconds === 'number',
          )
          .map((row) => ({
            projectId: typeof row.projectId === 'string' ? row.projectId : null,
            codingSeconds: Math.max(0, Math.floor(row.codingSeconds)),
          }))
      : undefined;
    return {
      ok: true,
      summary: {
        date: data.date,
        codingSeconds: data.codingSeconds,
        timeZone: typeof data.timeZone === 'string' ? data.timeZone : undefined,
        projects,
      },
    };
  } catch {
    return { ok: false, unauthorized: false };
  }
}

/** Find or create a team project by git repository name (device token). */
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
    if (isDeviceAuthError(err)) {
      throw err;
    }
    console.warn('[Runtime] ensureProjectByName error', err);
    return undefined;
  }
}