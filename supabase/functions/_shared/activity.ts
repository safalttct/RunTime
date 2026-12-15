const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SOURCES = new Set(['editor', 'meet']);

const EVENT_TYPES = new Set([
  'heartbeat',
  'context_start',
  'context_stop',
  'meet_join',
  'meet_checkpoint',
  'meet_leave',
  'git_commit',
  'git_push',
]);

export const INGEST_BATCH_MAX = 100;

export interface RawActivityEvent {
  id?: unknown;
  occurredAt?: unknown;
  source?: unknown;
  type?: unknown;
  projectId?: unknown;
  language?: unknown;
  sessionId?: unknown;
  provider?: unknown;
}

export interface ParsedActivityEvent {
  id: string;
  occurredAt: string;
  source: 'editor' | 'meet';
  type: string;
  projectId?: string;
  language?: string;
  sessionId?: string;
  provider?: 'google_meet' | 'zoom' | 'microsoft_teams';
}

export function parseActivityEvent(raw: RawActivityEvent): ParsedActivityEvent | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!UUID_RE.test(id)) return null;

  const occurredAt = typeof raw.occurredAt === 'string' ? raw.occurredAt : '';
  const occurredMs = Date.parse(occurredAt);
  if (!Number.isFinite(occurredMs)) return null;

  const source = typeof raw.source === 'string' ? raw.source : '';
  if (!SOURCES.has(source)) return null;

  const type = typeof raw.type === 'string' ? raw.type : '';
  if (!EVENT_TYPES.has(type)) return null;

  let projectId: string | undefined;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    if (typeof raw.projectId !== 'string' || !UUID_RE.test(raw.projectId)) return null;
    projectId = raw.projectId;
  }

  let language: string | undefined;
  if (raw.language !== undefined && raw.language !== null) {
    if (typeof raw.language !== 'string' || raw.language.length > 64) return null;
    language = raw.language;
  }

  let sessionId: string | undefined;
  if (raw.sessionId !== undefined && raw.sessionId !== null) {
    if (typeof raw.sessionId !== 'string' || raw.sessionId.length > 256) return null;
    sessionId = raw.sessionId;
  }

  let provider: 'google_meet' | 'zoom' | 'microsoft_teams' | undefined;
  if (raw.provider !== undefined && raw.provider !== null) {
    if (raw.provider !== 'google_meet' && raw.provider !== 'zoom' && raw.provider !== 'microsoft_teams') return null;
    if (source !== 'meet') return null;
    provider = raw.provider;
  }

  return {
    id,
    occurredAt: new Date(occurredMs).toISOString(),
    source: source as 'editor' | 'meet',
    type,
    projectId,
    language,
    sessionId,
    provider,
  };
}