import { Injectable, inject } from '@angular/core';
import { CODING_GAP_SECONDS } from '@runtime/tracking-core';
import { AuthService } from '../auth/auth.service';
import { zonedDayEndMs, zonedDayStartMs } from './dashboard-math';

export type ActivitySource = 'editor' | 'meet';
export type MeetingProvider = 'google_meet' | 'zoom' | 'microsoft_teams';

export interface ActivityEvent {
  key: string;
  ownerUserId: string;
  source: ActivitySource;
  type: string;
  occurredAt: string;
  language: string | null;
  projectId: string | null;
  /** Opaque RunTime session key from activity_events.session_id (not a Meet join code). */
  sessionId: string | null;
  /** Meet rows only. Older clients stored null, which means Google Meet. */
  provider: MeetingProvider | null;
}

export interface MeetCallRow {
  meetId: string;
  ownerUserId: string;
  projectId: string | null;
  startedAt: string;
  endedAt: string;
  seconds: number;
  provider: MeetingProvider;
}

export interface BrowsingVisit {
  id: string;
  ownerUserId: string;
  startedAt: string;
  endedAt: string;
  domain: string;
  sanitizedUrl: string;
  pageTitle: string;
}

export interface LanguageShare {
  language: string;
  share: number;
  events: number;
}

export interface AnalyticsResult<T> {
  data: T;
  error: string | null;
}

interface ActivityRecord {
  device_id: string;
  id: string;
  owner_user_id: string;
  source: ActivitySource;
  type: string;
  occurred_at: string;
  language: string | null;
  project_id: string | null;
  session_id: string | null;
  provider: string | null;
}

const EVENT_LABELS: Record<string, string> = {
  heartbeat: 'Active coding',
  context_start: 'Started a coding session',
  context_stop: 'Ended a coding session',
  meet_join: 'Joined a meeting',
  meet_checkpoint: 'In a meeting',
  meet_leave: 'Left a meeting',
  git_commit: 'Git commit',
  git_push: 'Git push',
};

export function activityLabel(type: string): string {
  return EVENT_LABELS[type] ?? 'Recorded activity';
}

function meetingProvider(source: ActivitySource, value: string | null | undefined): MeetingProvider | null {
  if (source !== 'meet') {
    return null;
  }
  return normalizeMeetingProvider(value);
}

const MEETING_PROVIDER_COLOR: Record<MeetingProvider, string> = {
  google_meet: '#FFBA00',
  zoom: '#0B5CFF',
  microsoft_teams: '#5B5FC7',
};

/** Neutral tone used for browsing on the timeline and dashboard charts. */
export const BROWSING_COLOR = '#A1A1AA';

/** Seconds of each visit that fall inside [fromMs, toMs). */
/**
 * Host label for a visit. An explicit port stays on the name, so localhost:4200
 * and localhost:4300 are different sites. Older rows stored the hostname only;
 * the port is recovered from the sanitized address when it is still there.
 */
export function browsingOriginLabel(domain: string, sanitizedUrl?: string | null): string {
  const stored = domain.trim();
  if (sanitizedUrl) {
    try {
      const url = new URL(sanitizedUrl);
      const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '').replace(/^\[|\]$/g, '');
      if (hostname) {
        if (!url.port) {
          return hostname;
        }
        return hostname.includes(':') ? `[${hostname}]:${url.port}` : `${hostname}:${url.port}`;
      }
    } catch {
      // Keep the stored domain when the address cannot be parsed.
    }
  }
  return stored || 'unknown';
}

/** Domain totals for visits clipped to [fromMs, toMs). */
export function summarizeVisitDomains(
  visits: readonly { domain: string; startedAt: string; endedAt: string; sanitizedUrl?: string | null }[],
  fromMs: number,
  toMs: number,
): { domain: string; seconds: number }[] {
  const byDomain = new Map<string, number>();
  for (const visit of visits) {
    const seconds = clippedVisitSeconds([visit], fromMs, toMs);
    if (seconds <= 0) {
      continue;
    }
    const domain = browsingOriginLabel(visit.domain, visit.sanitizedUrl);
    byDomain.set(domain, (byDomain.get(domain) ?? 0) + seconds);
  }
  return [...byDomain.entries()]
    .map(([domain, seconds]) => ({ domain, seconds }))
    .sort((a, b) => b.seconds - a.seconds || a.domain.localeCompare(b.domain));
}

export function clippedVisitSeconds(
  visits: readonly { startedAt: string; endedAt: string }[],
  fromMs: number,
  toMs: number,
): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return 0;
  }
  return visits.reduce((sum, visit) => {
    const start = Math.max(Date.parse(visit.startedAt), fromMs);
    const end = Math.min(Date.parse(visit.endedAt), toMs);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return sum;
    }
    return sum + Math.max(0, Math.round((end - start) / 1000));
  }, 0);
}

export function normalizeMeetingProvider(value: string | null | undefined): MeetingProvider {
  return value === 'zoom' ? 'zoom' : value === 'microsoft_teams' ? 'microsoft_teams' : 'google_meet';
}

export function meetingProviderLabel(provider: MeetingProvider | string | null | undefined): string {
  const kind = normalizeMeetingProvider(provider);
  if (kind === 'zoom') return 'Zoom';
  if (kind === 'microsoft_teams') return 'Microsoft Teams';
  return 'Google Meet';
}

export function meetingProviderColor(provider: MeetingProvider | string | null | undefined): string {
  return MEETING_PROVIDER_COLOR[normalizeMeetingProvider(provider)];
}

/** Non-zero meeting totals in a stable provider order. */
export function secondsByMeetingProvider(
  calls: readonly { provider: MeetingProvider; seconds: number }[],
): { provider: MeetingProvider; seconds: number }[] {
  const totals: Record<MeetingProvider, number> = { google_meet: 0, zoom: 0, microsoft_teams: 0 };
  for (const call of calls) {
    totals[call.provider] += Math.max(0, call.seconds);
  }
  return (['google_meet', 'zoom', 'microsoft_teams'] as const)
    .filter((provider) => totals[provider] > 0)
    .map((provider) => ({ provider, seconds: totals[provider] }));
}

/**
 * Reads raw activity rows through the existing RLS policies: members see their own
 * events, team admins see team events. Nothing is synthesised when data is missing.
 */
@Injectable({ providedIn: 'root' })
export class ActivityAnalyticsService {
  private readonly auth = inject(AuthService);

  async recentEvents(options: {
    ownerUserId?: string;
    limit: number;
  }): Promise<AnalyticsResult<ActivityEvent[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('activity_events')
      .select('device_id, id, owner_user_id, source, type, occurred_at, language, project_id, session_id, provider')
      .order('occurred_at', { ascending: false })
      .limit(options.limit);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as ActivityRecord[];
    return {
      data: rows.map((row) => ({
        key: `${row.device_id}:${row.id}`,
        ownerUserId: row.owner_user_id,
        source: row.source,
        type: row.type,
        occurredAt: row.occurred_at,
        language: row.language,
        projectId: row.project_id,
        sessionId: row.session_id,
        provider: meetingProvider(row.source, row.provider),
      })),
      error: null,
    };
  }

  /**
   * Browsing visits that overlap one report-timezone day.
   * Members read their own rows. Team admins also read rows for their team.
   */
  async dayBrowsingVisits(options: {
    ymd: string;
    ownerUserId?: string;
  }): Promise<AnalyticsResult<BrowsingVisit[]>> {
    const fromIso = new Date(zonedDayStartMs(options.ymd)).toISOString();
    const toIso = new Date(zonedDayEndMs(options.ymd)).toISOString();
    return this.browsingVisits({ fromIso, toIso, ownerUserId: options.ownerUserId, order: 'asc' });
  }

  /**
   * Browsing visits that overlap a time window.
   * Members read their own rows. Team admins also read rows for their team.
   */
  async browsingVisits(options: {
    fromIso: string;
    toIso: string;
    ownerUserId?: string;
    order?: 'asc' | 'desc';
  }): Promise<AnalyticsResult<BrowsingVisit[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('browsing_visits')
      .select('id, owner_user_id, started_at, ended_at, domain, sanitized_url, page_title')
      .lt('started_at', options.toIso)
      .gt('ended_at', options.fromIso)
      .order('started_at', { ascending: options.order === 'asc' })
      .limit(2000);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      owner_user_id: string;
      started_at: string;
      ended_at: string;
      domain: string;
      sanitized_url: string;
      page_title: string;
    }>;
    return {
      data: rows.map((row) => ({
        id: row.id,
        ownerUserId: row.owner_user_id,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        domain: browsingOriginLabel(row.domain, row.sanitized_url),
        sanitizedUrl: row.sanitized_url,
        pageTitle: row.page_title,
      })),
      error: null,
    };
  }

  /** All activity events for one report-timezone calendar day (YYYY-MM-DD), ordered oldest-first. */
  async dayEvents(options: {
    ymd: string;
    ownerUserId?: string;
    source?: 'all' | 'editor' | 'meet';
    projectId?: string;
  }): Promise<AnalyticsResult<ActivityEvent[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    // Pad by one coding gap so intervals straddling midnight are clipped accurately
    // by the timeline card (same approach as report-request / today-summary).
    const padMs = CODING_GAP_SECONDS * 1000;
    const dayStart = zonedDayStartMs(options.ymd);
    const dayEnd = zonedDayEndMs(options.ymd);
    let query = client
      .from('activity_events')
      .select('device_id, id, owner_user_id, source, type, occurred_at, language, project_id, session_id, provider')
      .gte('occurred_at', new Date(dayStart - padMs).toISOString())
      .lte('occurred_at', new Date(dayEnd + padMs).toISOString())
      .order('occurred_at', { ascending: true })
      .limit(5000);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }
    if (options.source && options.source !== 'all') {
      query = query.eq('source', options.source);
    }
    if (options.projectId) {
      query = query.eq('project_id', options.projectId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as ActivityRecord[];
    return {
      data: rows.map((row) => ({
        key: `${row.device_id}:${row.id}`,
        ownerUserId: row.owner_user_id,
        source: row.source,
        type: row.type,
        occurredAt: row.occurred_at,
        language: row.language,
        projectId: row.project_id,
        sessionId: row.session_id,
        provider: meetingProvider(row.source, row.provider),
      })),
      error: null,
    };
  }

  /** Activity events for a custom ISO timestamp range, ordered oldest-first. */
  async rangeEvents(options: {
    fromIso: string;
    toIso: string;
    ownerUserId?: string;
    limit?: number;
  }): Promise<AnalyticsResult<ActivityEvent[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('activity_events')
      .select('device_id, id, owner_user_id, source, type, occurred_at, language, project_id, session_id, provider')
      .gte('occurred_at', options.fromIso)
      .lte('occurred_at', options.toIso)
      .order('occurred_at', { ascending: true })
      .limit(options.limit ?? 5000);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as ActivityRecord[];
    return {
      data: rows.map((row) => ({
        key: `${row.device_id}:${row.id}`,
        ownerUserId: row.owner_user_id,
        source: row.source,
        type: row.type,
        occurredAt: row.occurred_at,
        language: row.language,
        projectId: row.project_id,
        sessionId: row.session_id,
        provider: meetingProvider(row.source, row.provider),
      })),
      error: null,
    };
  }

  /**
   * Zero-minute Git milestones (commit / push) in a time window.
   * Members read their own rows. Team admins also read rows for their team via RLS.
   */
  async gitMilestones(options: {
    fromIso: string;
    toIso: string;
    ownerUserId?: string;
    projectId?: string;
    limit?: number;
  }): Promise<AnalyticsResult<ActivityEvent[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('activity_events')
      .select('device_id, id, owner_user_id, source, type, occurred_at, language, project_id, session_id, provider')
      .eq('source', 'editor')
      .in('type', ['git_commit', 'git_push'])
      .gte('occurred_at', options.fromIso)
      .lte('occurred_at', options.toIso)
      .order('occurred_at', { ascending: false })
      .limit(options.limit ?? 5000);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }
    if (options.projectId) {
      query = query.eq('project_id', options.projectId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as ActivityRecord[];
    return {
      data: rows.map((row) => ({
        key: `${row.device_id}:${row.id}`,
        ownerUserId: row.owner_user_id,
        source: row.source,
        type: row.type,
        occurredAt: row.occurred_at,
        language: row.language,
        projectId: row.project_id,
        sessionId: row.session_id,
        provider: meetingProvider(row.source, row.provider),
      })),
      error: null,
    };
  }

  /**
   * Meet calls derived from tracked session_id rows (join → leave/checkpoint).
   * Uses existing activity_events only — no extra tables.
   */
  async meetCalls(options: {
    ownerUserId?: string;
    sinceIso: string;
    untilIso?: string;
    limit?: number;
  }): Promise<AnalyticsResult<MeetCallRow[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('activity_events')
      .select('owner_user_id, type, occurred_at, project_id, session_id, provider')
      .eq('source', 'meet')
      .not('session_id', 'is', null)
      .gte('occurred_at', options.sinceIso)
      .order('occurred_at', { ascending: true })
      .limit(options.limit ?? 2000);

    if (options.untilIso) {
      query = query.lte('occurred_at', options.untilIso);
    }
    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    type MeetEvent = {
      owner_user_id: string;
      type: string;
      occurred_at: string;
      project_id: string | null;
      session_id: string;
      provider: string | null;
    };

    const byKey = new Map<string, MeetEvent[]>();
    for (const row of (data ?? []) as MeetEvent[]) {
      if (!row.session_id) {
        continue;
      }
      const key = `${row.owner_user_id}:${row.session_id}`;
      const list = byKey.get(key) ?? [];
      list.push(row);
      byKey.set(key, list);
    }

    const calls: MeetCallRow[] = [];
    for (const [, list] of byKey) {
      list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
      const first = list[0];
      const last = list[list.length - 1];
      const projectId =
        [...list].reverse().find((row) => row.project_id)?.project_id ??
        list.find((row) => row.project_id)?.project_id ??
        null;
      const startMs = Date.parse(first.occurred_at);
      const endMs = Date.parse(last.occurred_at);
      calls.push({
        meetId: first.session_id,
        ownerUserId: first.owner_user_id,
        projectId,
        startedAt: first.occurred_at,
        endedAt: last.occurred_at,
        seconds: Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, Math.floor((endMs - startMs) / 1000)) : 0,
        provider: meetingProvider('meet', list.find((row) => row.provider)?.provider ?? first.provider) ?? 'google_meet',
      });
    }

    calls.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return { data: calls, error: null };
  }

  /**
   * Language share by editor events since `sinceIso`. Based on event counts, not
   * duration, and capped at `limit` rows so very large teams stay responsive.
   */
  async languageShares(options: {
    ownerUserId?: string;
    sinceIso: string;
    limit?: number;
  }): Promise<AnalyticsResult<LanguageShare[]>> {
    const client = this.auth.getClient();
    if (!client) {
      return { data: [], error: 'Not signed in.' };
    }

    let query = client
      .from('activity_events')
      .select('language, type')
      .eq('source', 'editor')
      .not('language', 'is', null)
      .neq('type', 'context_stop')
      .gte('occurred_at', options.sinceIso)
      .limit(options.limit ?? 2000);

    if (options.ownerUserId) {
      query = query.eq('owner_user_id', options.ownerUserId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }

    const counts = new Map<string, number>();
    for (const row of (data ?? []) as { language: string | null }[]) {
      if (!row.language) {
        continue;
      }
      counts.set(row.language, (counts.get(row.language) ?? 0) + 1);
    }

    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const shares = [...counts.entries()]
      .map(([language, events]) => ({ language, events, share: total > 0 ? events / total : 0 }))
      .sort((a, b) => b.events - a.events)
      .slice(0, 6);

    return { data: shares, error: null };
  }

  /** Latest activity timestamp per member, read one row per member under RLS. */
  async lastActivityByOwner(ownerIds: readonly string[]): Promise<Map<string, string>> {
    const client = this.auth.getClient();
    const result = new Map<string, string>();
    if (!client) {
      return result;
    }

    const lookups = await Promise.all(
      ownerIds.map(async (ownerId) => {
        const { data } = await client
          .from('activity_events')
          .select('occurred_at')
          .eq('owner_user_id', ownerId)
          .order('occurred_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        return { ownerId, occurredAt: (data?.occurred_at as string | undefined) ?? null };
      }),
    );

    for (const { ownerId, occurredAt } of lookups) {
      if (occurredAt) {
        result.set(ownerId, occurredAt);
      }
    }
    return result;
  }
}
