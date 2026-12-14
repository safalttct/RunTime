/**
 * Shared activity contracts for editor and Meet collectors.
 * Keep platform APIs out of this package.
 */

export type ActivitySource = 'editor' | 'meet';

export type MeetingProvider = 'google_meet' | 'zoom';

export type ClientApp = 'vscode' | 'cursor' | 'visual_studio' | 'android_studio' | 'chrome_meet';

export type ActivityEventType =
  | 'heartbeat'
  | 'context_start'
  | 'context_stop'
  | 'meet_join'
  | 'meet_checkpoint'
  | 'meet_leave';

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
  /** Meeting provider. Omitted by older clients; treated as Google Meet. */
  provider?: MeetingProvider;
}

/** One active browsing visit checkpoint. URLs must already be sanitized by the client. */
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
  browsingVisits?: BrowsingVisitPayload[];
  browsingTrackingEnabled?: boolean;
}

/** Acknowledgement for successfully stored (or duplicate) event IDs. */
export interface IngestAckResponse {
  ackedIds: string[];
  ackedVisitIds?: string[];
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
  /** @deprecated Device tokens no longer expire on a fixed schedule. Kept optional for older clients. */
  sessionExpiresAt?: string;
  /** @deprecated Device tokens no longer expire on a fixed schedule. Kept optional for older clients. */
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
