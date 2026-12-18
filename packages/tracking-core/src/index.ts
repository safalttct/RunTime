/**
 * Shared activity contracts for editor and Meet collectors.
 * Keep platform APIs out of this package.
 */

export type ActivitySource = 'editor' | 'meet';

export type ClientApp =
  | 'vscode'
  | 'cursor'
  | 'antigravity'
  /** VS Code–compatible host that is not Cursor or Antigravity (rebrand / fork). */
  | 'vscode_compatible'
  | 'visual_studio'
  | 'android_studio'
  | 'chrome_meet';

/** Canonical editor-family ClientApp values accepted by enroll/pair. */
export const EDITOR_CLIENT_APPS = [
  'vscode',
  'cursor',
  'antigravity',
  'vscode_compatible',
] as const satisfies readonly ClientApp[];

/** Safe slug check matching the Postgres devices_client_app_check regex. */
export function isSafeClientAppSlug(value: string): boolean {
  return /^[a-z0-9_]{1,32}$/.test(value);
}

export type ActivityEventType =
  | 'heartbeat'
  | 'context_start'
  | 'context_stop'
  | 'meet_join'
  | 'meet_checkpoint'
  | 'meet_leave'
  /** Successful local commit. Zero coding minutes. */
  | 'git_commit'
  /** Successful push that advanced the remote. Zero coding minutes. */
  | 'git_push';

/** Null on older meet events means Google Meet. */
export type MeetingProvider = 'google_meet' | 'zoom' | 'microsoft_teams';

export interface ActivityEvent {
  /** Stable client-generated UUID; reused on retries. */
  id: string;
  /** UTC occurrence time as an ISO-8601 string. */
  occurredAt: string;
  source: ActivitySource;
  type: ActivityEventType;
  projectId?: string;
  language?: string;
  /** Opaque session or call key for local deduplication. */
  sessionId?: string;
  /** Meeting provider. Omitted by older clients; the server treats that as Google Meet. */
  provider?: MeetingProvider;
}

export interface BrowsingVisitPayload {
  id: string;
  startedAt: string;
  endedAt: string;
  domain: string;
  sanitizedUrl: string;
  pageTitle: string;
  ended: boolean;
}

/** Offline queue snapshot a device reports with ingest. */
export interface DeviceQueueReport {
  depth: number;
  oldestOccurredAt: string | null;
  authBlocked: boolean;
}

export function deviceQueueReport(
  events: readonly { occurredAt: string }[],
  authBlocked = false,
): DeviceQueueReport {
  let oldest: string | null = null;
  for (const event of events) {
    if (oldest === null || event.occurredAt < oldest) {
      oldest = event.occurredAt;
    }
  }
  return {
    depth: events.length,
    oldestOccurredAt: events.length > 0 ? oldest : null,
    authBlocked,
  };
}

/** Outbound batch accepted by the ingest Edge Function. */
export interface IngestBatchPayload {
  events: ActivityEvent[];
  queue?: DeviceQueueReport;
}

/** Acknowledgement for successfully stored (or duplicate) event IDs. */
export interface IngestAckResponse {
  ackedIds: string[];
}

/** Durable local queue row before ingest acknowledgement. */
export interface QueueItem {
  event: ActivityEvent;
  enqueuedAt: string;
  attempts?: number;
  lastError?: string;
}

/** Response from POST /functions/v1/pair-start (portal, user JWT). */
export interface PairStartResponse {
  code: string;
  expiresAt: string;
}

/** Body for POST /functions/v1/pair-complete (collector, no user JWT). */
export interface PairCompleteRequest {
  code: string;
  source: ActivitySource;
  label: string;
  clientApp?: ClientApp;
  clientVersion?: string;
}

/** One-time enrollment payload returned by pair-complete. */
export interface PairCompleteResponse {
  deviceId: string;
  token: string;
  teamId: string;
  ownerUserId?: string;
  /** Absolute session end from team settings (device_session_ttl_hours). */
  sessionExpiresAt?: string;
  sessionTtlHours?: number;
}

/** Persisted installation metadata (no secret token). */
export interface EnrolledDevice {
  id: string;
  source: ActivitySource;
  label: string;
  teamId: string;
  revokedAt?: string;
  createdAt: string;
}

export const INGEST_BATCH_MAX = 100;

/** Human-readable hours/minutes (second-level input; display rounds down). */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** Excel [h]:mm:ss cells use a fraction of a 24h day. */
export function secondsToExcelDayFraction(totalSeconds: number): number {
  return totalSeconds / (24 * 60 * 60);
}
export * from './queue-core.js';
export * from './git-milestones.js';
export * from './interval-engine.js';
