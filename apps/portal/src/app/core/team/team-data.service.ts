import { Injectable, effect, inject } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { KeyedCache, TimedCache } from '../cache/request-cache';
import { type Page, PAGE_SIZE, decodeCursor, encodeCursor, pageFromRows } from '../pagination/cursor';
import { DEFAULT_TEAM_SETTINGS, TeamSettingsService } from '../settings/team-settings.service';

/** Team lists (members, projects) are reused for this long before the next request. */
const LIST_TTL_MS = 30_000;
/** Display and project names change rarely, so they are kept longer. */
const NAME_TTL_MS = 60_000;

/** Returns the decoded ordering value, null for "first page", or undefined for a malformed cursor. */
function decodeAfter(cursor: string | null): string | null | undefined {
  if (cursor === null) {
    return null;
  }
  const decoded = decodeCursor(cursor);
  return decoded === null ? undefined : decoded;
}

function errorPage<T>(message: string): Page<T> {
  return { items: [], nextCursor: null, error: message };
}

export interface TeamMemberRow {
  userId: string;
  role: 'admin' | 'member';
  displayName: string | null;
  email?: string | null;
}

export interface ProjectRow {
  id: string;
  name: string;
  ownerUserId?: string;
  archivedAt: string | null;
  aliases: string[];
}

/** Columns selected from public.devices for member device lists. */
interface DeviceDbRow {
  id: string;
  source: 'editor' | 'meet';
  label: string | null;
  created_at: string;
  revoked_at: string | null;
  client_app: string | null;
  client_version: string | null;
  queue_depth?: number | null;
  oldest_queued_at?: string | null;
  queue_auth_blocked?: boolean | null;
  queue_reported_at?: string | null;
}

const DEVICE_COLUMNS =
  'id, source, label, created_at, revoked_at, client_app, client_version, queue_depth, oldest_queued_at, queue_auth_blocked, queue_reported_at';
const DEVICE_COLUMNS_WITHOUT_QUEUE =
  'id, source, label, created_at, revoked_at, client_app, client_version';

function missingQueueColumn(message: string | undefined): boolean {
  return /queue_/i.test(message ?? '');
}

export interface DeviceRow {
  id: string;
  source: 'editor' | 'meet';
  label: string | null;
  createdAt: string;
  revokedAt: string | null;
  /** Null for devices paired before the client was reported (editor and Chrome today). */
  clientApp: string | null;
  /** Version the device reported when it was paired. Null when not reported. */
  clientVersion: string | null;
  /** Newest synced event for this device. Null until the first activity syncs. */
  lastActivityAt: string | null;
  /** Project ID from the newest synced event for this device, if any. */
  lastProjectId: string | null;
  /** Resolved project name for lastProjectId, if any. */
  lastProjectName: string | null;
  /** Events still on the device. Null until the client reports a queue. */
  queueDepth: number | null;
  oldestQueuedAt: string | null;
  queueAuthBlocked: boolean;
  queueReportedAt: string | null;
}

export type TeamDeviceStatus = 'active' | 'inactive' | 'revoked';

export interface TeamDeviceRow {
  id: string;
  ownerUserId: string;
  ownerName: string;
  ownerRole: 'admin' | 'member';
  source: 'editor' | 'meet';
  label: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastActivityAt: string | null;
  status: TeamDeviceStatus;
  queueDepth: number | null;
  oldestQueuedAt: string | null;
  queueAuthBlocked: boolean;
  queueReportedAt: string | null;
}

/** Default inactive threshold when team settings are unavailable. */
export const DEVICE_INACTIVE_AFTER_MS =
  DEFAULT_TEAM_SETTINGS.deviceInactiveHours * 60 * 60 * 1000;

@Injectable({ providedIn: 'root' })
export class TeamDataService {
  private readonly auth = inject(AuthService);
  private readonly teamSettings = inject(TeamSettingsService);

  // Concurrent callers share one in-flight request; repeat calls within the TTL reuse the result.
  // Writes below invalidate the list they change.
  private readonly membersCache = new TimedCache<TeamMemberRow[]>(LIST_TTL_MS);
  private readonly projectsCache = new TimedCache<ProjectRow[]>(LIST_TTL_MS);
  private readonly displayNameCache = new KeyedCache<string | null>(NAME_TTL_MS);
  private readonly projectNameCache = new KeyedCache<string>(NAME_TTL_MS);

  constructor() {
    // Never let one user's cached team data show up after sign-out.
    effect(() => {
      if (this.auth.user() === null) {
        this.clearCaches();
      }
    });
  }

  async listMembers(): Promise<TeamMemberRow[]> {
    const membership = this.auth.membership();
    if (!this.auth.getClient() || !membership) {
      return [];
    }
    return this.membersCache
      .get(membership.teamId, () => this.fetchMembers(membership.teamId))
      .catch((error: unknown) => {
        console.error('listMembers failed', error);
        return [];
      });
  }

  private async fetchMembers(teamId: string): Promise<TeamMemberRow[]> {
    const client = this.auth.getClient();
    if (!client) {
      throw new Error('Not signed in.');
    }

    // Do not embed profiles(…) — team_memberships.user_id FKs auth.users, not profiles,
    // so PostgREST rejects the relationship and this used to return [] silently.
    const { data, error } = await client
      .from('team_memberships')
      .select('user_id, role')
      .eq('team_id', teamId)
      .order('created_at', { ascending: true });

    if (error || !data) {
      throw new Error(error?.message ?? 'team_memberships query failed');
    }

    const names = await this.displayNamesFor(data.map((row) => row.user_id as string));
    return data.map((row) => {
      const userId = row.user_id as string;
      return {
        userId,
        role: row.role as 'admin' | 'member',
        displayName: names.get(userId) ?? null,
      };
    });
  }

  async listProjects(): Promise<ProjectRow[]> {
    const membership = this.auth.membership();
    const userId = this.auth.user()?.id;
    if (!this.auth.getClient() || !membership || !userId) {
      return [];
    }
    // Cache key includes role + user so admin "all projects" never bleeds into a member view.
    return this.projectsCache
      .get(`${membership.teamId}:${membership.role}:${userId}`, () =>
        this.fetchProjects(membership.teamId),
      )
      .catch((error: unknown) => {
        console.error('listProjects failed', error);
        return [];
      });
  }

  private async fetchProjects(teamId: string): Promise<ProjectRow[]> {
    const client = this.auth.getClient();
    if (!client) {
      throw new Error('Not signed in.');
    }

    const { data, error } = await client
      .from('projects')
      .select('id, name, owner_user_id, archived_at, project_aliases(alias)')
      .eq('team_id', teamId)
      .order('name');

    if (error || !data) {
      throw new Error(error?.message ?? 'projects query failed');
    }

    return data.map((row) => {
      const aliases = (row.project_aliases as unknown as { alias: string }[] | null) ?? [];
      return {
        id: row.id as string,
        name: row.name as string,
        ownerUserId: (row.owner_user_id as string | undefined) ?? undefined,
        archivedAt: (row.archived_at as string | null) ?? null,
        aliases: aliases.map((a) => a.alias),
      };
    });
  }

  /** One page of projects (including archived, like `listProjects`), ordered by name. */
  async listProjectsPage(cursor: string | null, size = PAGE_SIZE): Promise<Page<ProjectRow>> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return errorPage('Not signed in.');
    }
    const after = decodeAfter(cursor);
    if (after === undefined) {
      return errorPage('Invalid cursor.');
    }

    let query = client
      .from('projects')
      .select('id, name, archived_at, project_aliases(alias)')
      .eq('team_id', membership.teamId)
      .order('name')
      .limit(size + 1);
    if (after !== null) {
      query = query.gt('name', after);
    }

    const { data, error } = await query;
    if (error || !data) {
      return errorPage(error?.message ?? 'Could not load projects.');
    }

    const rows: ProjectRow[] = data.map((row) => {
      const aliases = (row.project_aliases as unknown as { alias: string }[] | null) ?? [];
      return {
        id: row.id as string,
        name: row.name as string,
        archivedAt: (row.archived_at as string | null) ?? null,
        aliases: aliases.map((a) => a.alias),
      };
    });
    return { error: null, ...pageFromRows(rows, size, (row) => row.name) };
  }

  /**
   * One page of team members ordered by user_id (unique per team, so keyset-safe).
   * Display order is therefore by user id, not by join date.
   */
  async listMembersPage(
    cursor: string | null,
    size = PAGE_SIZE,
    options?: { role?: 'admin' | 'member'; search?: string },
  ): Promise<Page<TeamMemberRow>> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return errorPage('Not signed in.');
    }
    const after = decodeAfter(cursor);
    if (after === undefined) {
      return errorPage('Invalid cursor.');
    }

    let query = client
      .from('team_memberships')
      .select('user_id, role')
      .eq('team_id', membership.teamId)
      .order('user_id')
      .limit(size + 1);
    if (options?.role) {
      query = query.eq('role', options.role);
    }
    const search = options?.search?.trim() ?? '';
    if (search) {
      const ids = await this.profileIdsMatchingName(search);
      if (ids.length === 0) {
        return { items: [], nextCursor: null, error: null };
      }
      query = query.in('user_id', ids);
    }
    if (after !== null) {
      query = query.gt('user_id', after);
    }

    const { data, error } = await query;
    if (error || !data) {
      return errorPage(error?.message ?? 'Could not load members.');
    }

    const rows = data.map((row) => ({ userId: row.user_id as string, role: row.role as 'admin' | 'member' }));
    const page = pageFromRows(rows, size, (row) => row.userId);
    const names = await this.displayNamesFor(page.items.map((row) => row.userId));
    return {
      error: null,
      nextCursor: page.nextCursor,
      items: page.items.map((row) => ({
        userId: row.userId,
        role: row.role,
        displayName: names.get(row.userId) ?? null,
      })),
    };
  }

  /** Exact member count for KPI denominators. Returns null if the count could not be read. */
  async countMembers(): Promise<number | null> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return null;
    }
    const { count, error } = await client
      .from('team_memberships')
      .select('user_id', { count: 'exact', head: true })
      .eq('team_id', membership.teamId);
    if (error) {
      console.error('countMembers failed', error);
      return null;
    }
    return count ?? null;
  }

  /**
   * Display names for specific users (bounded lookup; used for feed owners and loaded pages).
   * Names already loaded recently are reused; only unknown users are requested, in one query.
   */
  /** Drops a cached display name so the next lookup reads the profile row. */
  forgetDisplayName(userId: string): void {
    this.displayNameCache.forget(userId);
  }

  async displayNamesFor(userIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (!this.auth.getClient() || userIds.length === 0) {
      return names;
    }
    const found = await this.displayNameCache.getMany(userIds, (missing) => this.fetchDisplayNames(missing));
    for (const [userId, name] of found) {
      if (name) {
        names.set(userId, name);
      }
    }
    return names;
  }

  private async fetchDisplayNames(userIds: readonly string[]): Promise<Map<string, string | null> | null> {
    const client = this.auth.getClient();
    if (!client) {
      return null;
    }
    const { data, error } = await client.from('profiles').select('user_id, display_name').in('user_id', [...userIds]);
    if (error) {
      console.error('displayNamesFor: profiles query failed', error);
      return null;
    }
    // Every requested id gets an entry, so users without a profile name are not requested again.
    const result = new Map<string, string | null>();
    for (const userId of userIds) {
      result.set(userId, null);
    }
    for (const profile of data ?? []) {
      result.set(profile.user_id as string, (profile.display_name as string | null)?.trim() || null);
    }
    return result;
  }

  /** Project names for specific project ids (bounded lookup). */
  async projectNamesFor(projectIds: readonly string[]): Promise<Map<string, string>> {
    if (!this.auth.getClient() || projectIds.length === 0) {
      return new Map();
    }
    return this.projectNameCache.getMany(projectIds, (missing) => this.fetchProjectNames(missing));
  }

  private async fetchProjectNames(projectIds: readonly string[]): Promise<Map<string, string> | null> {
    const client = this.auth.getClient();
    if (!client) {
      return null;
    }
    const { data, error } = await client.from('projects').select('id, name').in('id', [...projectIds]);
    if (error) {
      console.error('projectNamesFor: projects query failed', error);
      return null;
    }
    const result = new Map<string, string>();
    for (const project of data ?? []) {
      result.set(project.id as string, project.name as string);
    }
    return result;
  }

  private clearCaches(): void {
    this.membersCache.invalidate();
    this.projectsCache.invalidate();
    this.displayNameCache.clear();
    this.projectNameCache.clear();
  }

  async createProject(name: string): Promise<{ error: string | null; id?: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { error: 'Not signed in.' };
    }

    const userId = this.auth.user()?.id;
    if (!userId) {
      return { error: 'Not signed in.' };
    }

    const { data, error } = await client
      .from('projects')
      .insert({
        team_id: membership.teamId,
        name: name.trim(),
        owner_user_id: userId,
      })
      .select('id')
      .single();

    this.projectsCache.invalidate();
    if (error) {
      return { error: error.message };
    }
    return { error: null, id: data.id as string };
  }

  async addAlias(projectId: string, alias: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('project_aliases')
      .insert({ project_id: projectId, alias: alias.trim() });
    this.projectsCache.invalidate();
    return { error: error?.message ?? null };
  }

  async restoreProject(projectId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client.from('projects').update({ archived_at: null }).eq('id', projectId);
    this.projectsCache.invalidate();
    return { error: error?.message ?? null };
  }

  async mergeProjects(sourceId: string, targetId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client.rpc('merge_projects', { source_id: sourceId, target_id: targetId });
    this.projectsCache.invalidate();
    return { error: error?.message ?? null };
  }

  async archiveProject(projectId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('projects')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', projectId);
    this.projectsCache.invalidate();
    return { error: error?.message ?? null };
  }

  /**
   * One page of the signed-in user's devices, newest first.
   * Keyset on created_at (served by devices_owner_created_at_idx).
   */
  async listDevicesPage(cursor: string | null, size = PAGE_SIZE): Promise<Page<DeviceRow>> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) {
      return errorPage('Not signed in.');
    }
    const after = decodeAfter(cursor);
    if (after === undefined) {
      return errorPage('Invalid cursor.');
    }

    let query = client
      .from('devices')
      .select(DEVICE_COLUMNS)
      .eq('owner_user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(size + 1);
    if (after !== null) {
      query = query.lt('created_at', after);
    }

    let { data, error } = await query;
    if (error && missingQueueColumn(error.message)) {
      let retry = client
        .from('devices')
        .select(DEVICE_COLUMNS_WITHOUT_QUEUE)
        .eq('owner_user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(size + 1);
      if (after !== null) {
        retry = retry.lt('created_at', after);
      }
      const fallback = await retry;
      data = fallback.data as typeof data;
      error = fallback.error;
    }
    if (error || !data) {
      return errorPage(error?.message ?? 'Could not load devices.');
    }

    const pageRows = data.slice(0, size);
    const detailsByDevice = await this.lastActivityDetailsByDevice(pageRows.map((row) => row.id as string));
    const projectIds = [...detailsByDevice.values()]
      .map((d) => d.projectId)
      .filter((id): id is string => Boolean(id));
    const projectNames = await this.projectNamesFor(projectIds);
    const rows = data.map((row) => {
      const detail = detailsByDevice.get(row.id as string);
      const lastProjectId = detail?.projectId ?? null;
      return this.toDeviceRow(row, {
        lastActivityAt: detail?.occurredAt ?? null,
        lastProjectId,
        lastProjectName: lastProjectId ? (projectNames.get(lastProjectId) ?? 'Project') : null,
      });
    });
    return { error: null, ...pageFromRows(rows, size, (row) => row.createdAt) };
  }

  /**
   * Every device of the signed-in member (revoked included), newest first. Used by the dashboard
   * update notice, which needs the full set to compare installed versions. Members rarely exceed a
   * few devices, so one bounded query is enough.
   */
  async listOwnDevicesForUpdates(limit = 200): Promise<{ devices: DeviceRow[]; error: string | null }> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) {
      return { devices: [], error: 'Not signed in.' };
    }
    let { data, error } = await client
      .from('devices')
      .select(DEVICE_COLUMNS)
      .eq('owner_user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error && missingQueueColumn(error.message)) {
      const fallback = await client
        .from('devices')
        .select(DEVICE_COLUMNS_WITHOUT_QUEUE)
        .eq('owner_user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(limit);
      data = fallback.data as typeof data;
      error = fallback.error;
    }
    if (error || !data) {
      return { devices: [], error: error?.message ?? 'Could not load devices.' };
    }
    return {
      devices: data.map((row) =>
        this.toDeviceRow(row, { lastActivityAt: null, lastProjectId: null, lastProjectName: null }),
      ),
      error: null,
    };
  }

  private toDeviceRow(
    row: DeviceDbRow,
    activity: { lastActivityAt: string | null; lastProjectId: string | null; lastProjectName: string | null },
  ): DeviceRow {
    return {
      id: row.id,
      source: row.source,
      label: row.label ?? null,
      createdAt: row.created_at,
      revokedAt: row.revoked_at ?? null,
      clientApp: row.client_app ?? null,
      clientVersion: row.client_version ?? null,
      queueDepth: row.queue_depth ?? null,
      oldestQueuedAt: row.oldest_queued_at ?? null,
      queueAuthBlocked: row.queue_auth_blocked === true,
      queueReportedAt: row.queue_reported_at ?? null,
      lastActivityAt: activity.lastActivityAt,
      lastProjectId: activity.lastProjectId,
      lastProjectName: activity.lastProjectName,
    };
  }

  async startPairing(): Promise<{ code?: string; expiresAt?: string; error?: string }> {
    const session = this.auth.session();
    if (!session) {
      return { error: 'Not signed in.' };
    }

    try {
      const res = await fetch(`${this.auth.functionsBaseUrl()}/pair-start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      const body = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          await this.auth.handleUnauthorized();
          return { error: 'Session expired. Please sign in again.' };
        }
        return { error: body.error ?? 'Could not create pairing code.' };
      }
      return { code: body.code, expiresAt: body.expiresAt };
    } catch {
      return { error: 'Could not reach pairing service.' };
    }
  }

  async revokeDevice(deviceId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('devices')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', deviceId)
      .eq('owner_user_id', this.auth.user()!.id);
    return { error: error?.message ?? null };
  }

  /**
   * One page of team devices for admins, newest first.
   * Keyset on created_at. Search matches device label, owner name, or source.
   * Active and inactive are derived from last activity, so those filters scan forward until the page fills.
   */
  async listTeamDevicesPage(
    cursor: string | null,
    options?: { status?: 'all' | TeamDeviceStatus; search?: string; size?: number },
  ): Promise<Page<TeamDeviceRow>> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return errorPage('Not signed in.');
    }
    if (membership.role !== 'admin') {
      return errorPage('Admin only.');
    }
    const after = decodeAfter(cursor);
    if (after === undefined) {
      return errorPage('Invalid cursor.');
    }

    const size = options?.size ?? PAGE_SIZE;
    const status = options?.status ?? 'all';
    const search = options?.search?.trim() ?? '';
    const settings = await this.teamSettings.ensureLoaded();
    const inactiveAfterMs = settings.deviceInactiveHours * 60 * 60 * 1000;

    if (status === 'all' || status === 'revoked') {
      const batch = await this.fetchTeamDeviceBatch(after, size + 1, search, status === 'revoked' ? 'revoked' : 'any');
      if (batch.error) {
        return errorPage(batch.error);
      }
      const hydrated = await this.hydrateTeamDevices(batch.rows, inactiveAfterMs);
      return { error: null, ...pageFromRows(hydrated, size, (row) => row.createdAt) };
    }

    const matches: TeamDeviceRow[] = [];
    let scanAfter = after;
    let exhausted = false;
    const batchSize = Math.max(size * 2, 40);
    for (let pass = 0; pass < 8 && matches.length <= size && !exhausted; pass++) {
      const batch = await this.fetchTeamDeviceBatch(scanAfter, batchSize, search, 'open');
      if (batch.error) {
        return errorPage(batch.error);
      }
      if (batch.rows.length === 0) {
        exhausted = true;
        break;
      }
      const hydrated = await this.hydrateTeamDevices(batch.rows, inactiveAfterMs);
      for (const row of hydrated) {
        if (row.status === status) {
          matches.push(row);
        }
      }
      scanAfter = batch.rows[batch.rows.length - 1].created_at;
      exhausted = batch.rows.length < batchSize;
    }

    const items = matches.slice(0, size);
    const last = items[items.length - 1];
    const hasMore = matches.length > size || (!exhausted && last !== undefined);
    return {
      items,
      nextCursor: hasMore && last !== undefined ? encodeCursor(last.createdAt) : null,
      error: null,
    };
  }

  /** Team-wide active / inactive / revoked totals. Does not return device rows. */
  async countTeamDeviceStatuses(): Promise<{
    active: number;
    inactive: number;
    revoked: number;
    error: string | null;
  }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { active: 0, inactive: 0, revoked: 0, error: 'Not signed in.' };
    }
    if (membership.role !== 'admin') {
      return { active: 0, inactive: 0, revoked: 0, error: 'Admin only.' };
    }

    const settings = await this.teamSettings.ensureLoaded();
    const inactiveAfterMs = settings.deviceInactiveHours * 60 * 60 * 1000;
    const now = Date.now();
    let active = 0;
    let inactive = 0;
    let revoked = 0;
    const pageSize = 200;

    for (let from = 0; from < 5000; from += pageSize) {
      const { data, error } = await client
        .from('devices')
        .select('id, revoked_at')
        .eq('team_id', membership.teamId)
        .range(from, from + pageSize - 1);
      if (error) {
        return { active: 0, inactive: 0, revoked: 0, error: error.message };
      }
      const rows = data ?? [];
      const openIds: string[] = [];
      for (const row of rows) {
        if (row.revoked_at) {
          revoked += 1;
        } else {
          openIds.push(row.id as string);
        }
      }
      const lastByDevice = await this.lastActivityByDevice(openIds);
      for (const id of openIds) {
        const lastActivityAt = lastByDevice.get(id) ?? null;
        if (!lastActivityAt || now - Date.parse(lastActivityAt) > inactiveAfterMs) {
          inactive += 1;
        } else {
          active += 1;
        }
      }
      if (rows.length < pageSize) {
        break;
      }
    }

    return { active, inactive, revoked, error: null };
  }

  /**
   * Team-wide device list for admins (requires devices_select_team_admin RLS).
   * Status: revoked | inactive (no events past team inactive threshold) | active.
   */
  async listTeamDevices(): Promise<{ devices: TeamDeviceRow[]; error: string | null }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { devices: [], error: 'Not signed in.' };
    }
    if (membership.role !== 'admin') {
      return { devices: [], error: 'Admin only.' };
    }

    const settings = await this.teamSettings.ensureLoaded();
    const inactiveAfterMs = settings.deviceInactiveHours * 60 * 60 * 1000;

    let { data, error } = await client
      .from('devices')
      .select(
        'id, owner_user_id, source, label, created_at, revoked_at, queue_depth, oldest_queued_at, queue_auth_blocked, queue_reported_at',
      )
      .eq('team_id', membership.teamId)
      .order('created_at', { ascending: false });

    if (error && missingQueueColumn(error.message)) {
      const fallback = await client
        .from('devices')
        .select('id, owner_user_id, source, label, created_at, revoked_at')
        .eq('team_id', membership.teamId)
        .order('created_at', { ascending: false });
      data = fallback.data as typeof data;
      error = fallback.error;
    }

    if (error || !data) {
      return { devices: [], error: error?.message ?? 'Could not load team devices.' };
    }

    const ownerIds = [...new Set(data.map((row) => row.owner_user_id as string))];
    const names = await this.displayNamesFor(ownerIds);
    const roles = await this.rolesFor(ownerIds);
    const lastByDevice = await this.lastActivityByDevice(data.map((row) => row.id as string));
    const now = Date.now();

    const devices: TeamDeviceRow[] = data.map((row) => {
      const id = row.id as string;
      const ownerUserId = row.owner_user_id as string;
      const revokedAt = (row.revoked_at as string | null) ?? null;
      const lastActivityAt = lastByDevice.get(id) ?? null;
      let status: TeamDeviceStatus = 'active';
      if (revokedAt) {
        status = 'revoked';
      } else if (!lastActivityAt || now - Date.parse(lastActivityAt) > inactiveAfterMs) {
        status = 'inactive';
      }
      return {
        id,
        ownerUserId,
        ownerName: names.get(ownerUserId) || 'Unnamed member',
        ownerRole: roles.get(ownerUserId) ?? 'member',
        source: row.source as 'editor' | 'meet',
        label: (row.label as string | null) ?? null,
        createdAt: row.created_at as string,
        revokedAt,
        lastActivityAt,
        status,
        queueDepth: (row.queue_depth as number | null | undefined) ?? null,
        oldestQueuedAt: (row.oldest_queued_at as string | null | undefined) ?? null,
        queueAuthBlocked: row.queue_auth_blocked === true,
        queueReportedAt: (row.queue_reported_at as string | null | undefined) ?? null,
      };
    });

    return { devices, error: null };
  }

  private async profileIdsMatchingName(raw: string): Promise<string[]> {
    const client = this.auth.getClient();
    const cleaned = raw.replace(/[%_\\,]/g, '').trim();
    if (!client || !cleaned) {
      return [];
    }
    const { data, error } = await client
      .from('profiles')
      .select('user_id')
      .ilike('display_name', `%${cleaned}%`)
      .limit(100);
    if (error || !data) {
      return [];
    }
    return data.map((row) => row.user_id as string);
  }

  private async fetchTeamDeviceBatch(
    after: string | null,
    limit: number,
    search: string,
    revoked: 'any' | 'open' | 'revoked' = 'any',
  ): Promise<{ rows: TeamDeviceDbRow[]; error: string | null }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { rows: [], error: 'Not signed in.' };
    }

    const cleaned = search.replace(/[%_\\,."()]/g, '').trim();
    const ownerIds = cleaned ? await this.profileIdsMatchingName(cleaned) : [];
    const source = deviceSourceFromSearch(cleaned);

    const run = (columns: string) => {
      let query = client
        .from('devices')
        .select(columns)
        .eq('team_id', membership.teamId)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (revoked === 'open') {
        query = query.is('revoked_at', null);
      } else if (revoked === 'revoked') {
        query = query.not('revoked_at', 'is', null);
      }
      if (after !== null) {
        query = query.lt('created_at', after);
      }
      if (cleaned) {
        const clauses = [`label.ilike."%${cleaned}%"`];
        if (ownerIds.length > 0) {
          clauses.push(`owner_user_id.in.(${ownerIds.join(',')})`);
        }
        if (source) {
          clauses.push(`source.eq.${source}`);
        }
        query = query.or(clauses.join(','));
      }
      return query;
    };

    let { data, error } = await run(TEAM_DEVICE_COLUMNS);
    if (error && missingQueueColumn(error.message)) {
      const fallback = await run(TEAM_DEVICE_COLUMNS_WITHOUT_QUEUE);
      data = fallback.data as typeof data;
      error = fallback.error;
    }
    if (error || !data) {
      return { rows: [], error: error?.message ?? 'Could not load team devices.' };
    }
    return { rows: data as unknown as TeamDeviceDbRow[], error: null };
  }

  private async hydrateTeamDevices(rows: readonly TeamDeviceDbRow[], inactiveAfterMs: number): Promise<TeamDeviceRow[]> {
    const ownerIds = [...new Set(rows.map((row) => row.owner_user_id))];
    const names = await this.displayNamesFor(ownerIds);
    const roles = await this.rolesFor(ownerIds);
    const lastByDevice = await this.lastActivityByDevice(rows.map((row) => row.id));
    const now = Date.now();
    return rows.map((row) => {
      const revokedAt = row.revoked_at ?? null;
      const lastActivityAt = lastByDevice.get(row.id) ?? null;
      let status: TeamDeviceStatus = 'active';
      if (revokedAt) {
        status = 'revoked';
      } else if (!lastActivityAt || now - Date.parse(lastActivityAt) > inactiveAfterMs) {
        status = 'inactive';
      }
      return {
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: names.get(row.owner_user_id) || 'Unnamed member',
        ownerRole: roles.get(row.owner_user_id) ?? 'member',
        source: row.source,
        label: row.label ?? null,
        createdAt: row.created_at,
        revokedAt,
        lastActivityAt,
        status,
        queueDepth: row.queue_depth ?? null,
        oldestQueuedAt: row.oldest_queued_at ?? null,
        queueAuthBlocked: row.queue_auth_blocked === true,
        queueReportedAt: row.queue_reported_at ?? null,
      };
    });
  }

  private async rolesFor(userIds: readonly string[]): Promise<Map<string, 'admin' | 'member'>> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    const result = new Map<string, 'admin' | 'member'>();
    if (!client || !membership || userIds.length === 0) {
      return result;
    }
    const { data } = await client
      .from('team_memberships')
      .select('user_id, role')
      .eq('team_id', membership.teamId)
      .in('user_id', [...userIds]);
    for (const row of data ?? []) {
      result.set(row.user_id as string, row.role as 'admin' | 'member');
    }
    return result;
  }

  async revokeTeamDevice(deviceId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { error: 'Not signed in.' };
    }
    if (membership.role !== 'admin') {
      return { error: 'Admin only.' };
    }

    const { error } = await client
      .from('devices')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', deviceId)
      .eq('team_id', membership.teamId);
    return { error: error?.message ?? null };
  }

  private async lastActivityByDevice(deviceIds: readonly string[]): Promise<Map<string, string>> {
    const details = await this.lastActivityDetailsByDevice(deviceIds);
    const result = new Map<string, string>();
    for (const [id, detail] of details) {
      result.set(id, detail.occurredAt);
    }
    return result;
  }

  private async lastActivityDetailsByDevice(
    deviceIds: readonly string[],
  ): Promise<Map<string, { occurredAt: string; projectId: string | null }>> {
    const client = this.auth.getClient();
    const result = new Map<string, { occurredAt: string; projectId: string | null }>();
    if (!client || deviceIds.length === 0) {
      return result;
    }

    const chunkSize = 15;
    for (let index = 0; index < deviceIds.length; index += chunkSize) {
      const lookups = await Promise.all(
        deviceIds.slice(index, index + chunkSize).map(async (deviceId) => {
          const { data } = await client
            .from('activity_events')
            .select('occurred_at, project_id')
            .eq('device_id', deviceId)
            .order('occurred_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          return {
            deviceId,
            occurredAt: (data?.occurred_at as string | undefined) ?? null,
            projectId: (data?.project_id as string | null | undefined) ?? null,
          };
        }),
      );
      for (const { deviceId, occurredAt, projectId } of lookups) {
        if (occurredAt) {
          result.set(deviceId, { occurredAt, projectId });
        }
      }
    }
    return result;
  }
}

interface TeamDeviceDbRow {
  id: string;
  owner_user_id: string;
  source: 'editor' | 'meet';
  label: string | null;
  created_at: string;
  revoked_at: string | null;
  queue_depth?: number | null;
  oldest_queued_at?: string | null;
  queue_auth_blocked?: boolean | null;
  queue_reported_at?: string | null;
}

const TEAM_DEVICE_COLUMNS =
  'id, owner_user_id, source, label, created_at, revoked_at, queue_depth, oldest_queued_at, queue_auth_blocked, queue_reported_at';
const TEAM_DEVICE_COLUMNS_WITHOUT_QUEUE = 'id, owner_user_id, source, label, created_at, revoked_at';

function deviceSourceFromSearch(value: string): 'editor' | 'meet' | null {
  const normalized = value.toLowerCase();
  if (normalized === 'meet' || normalized === 'chrome') {
    return 'meet';
  }
  if (normalized === 'editor') {
    return 'editor';
  }
  return null;
}
