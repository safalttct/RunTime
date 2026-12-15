import { Injectable, inject } from '@angular/core';
import { formatDuration } from '@runtime/tracking-core';
import { reportTimeZone } from '../analytics/dashboard-math';
import { AuthService } from '../auth/auth.service';

export { formatDuration };

export interface ReportFilters {
  range: 'today' | 'week' | 'custom';
  year: number;
  source: 'all' | 'editor' | 'meet' | 'manual' | 'browsing';
  projectId?: string;
  memberUserId?: string;
  from?: string;
  to?: string;
  scope?: 'self' | 'team';
}

export interface ReportProjectSlice {
  projectId: string | null;
  projectName: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  combinedSeconds: number;
  /** Successful local commits in range. Do not add minutes. */
  commitCount?: number;
  /** Successful pushes that advanced a remote. Do not add minutes. */
  pushCount?: number;
}

export interface ReportDaySlice {
  date: string;
  projectId: string | null;
  projectName: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  combinedSeconds?: number;
}

export interface ReportBrowsingVisit {
  visitId: string;
  date: string;
  startedAt: string;
  endedAt: string;
  pageTitle: string;
  domain: string;
  sanitizedUrl: string;
  seconds: number;
}

export interface ReportContributor {
  userId: string;
  displayName: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  browsingSeconds?: number;
  combinedSeconds: number;
}

export interface ReportContributorDay {
  userId: string;
  date: string;
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  combinedSeconds: number;
}

export interface ReportPayload {
  codingSeconds: number;
  meetingSeconds: number;
  manualSeconds?: number;
  /** Gross WakaTime-style total: codingSeconds + meetingSeconds + manualSeconds (overlaps counted). */
  trackedSeconds?: number;
  combinedSeconds: number;
  browsingEnabled?: boolean;
  browsingSeconds?: number;
  browsingRawSeconds?: number;
  browsingVisits?: ReportBrowsingVisit[];
  browsingDomains?: { domain: string; seconds: number }[];
  projects: ReportProjectSlice[];
  timeline: ReportDaySlice[];
  contributors?: ReportContributor[];
  contributorDays?: ReportContributorDay[];
  unassignedSeconds: number;
  timeZone: string;
  from: string;
  to: string;
}

export interface WeeklyProjectNoteRow {
  id: string;
  projectId: string | null;
  weekStart: string;
  note: string;
}

export interface ManualWorkEntryRow {
  id: string;
  ownerUserId: string;
  projectId: string;
  startsAt: string;
  endsAt: string;
  note: string;
}

export interface TimeAdjustmentRow {
  fromProjectId: string | null;
  toProjectId: string;
  startsAt: string;
  endsAt: string;
}

@Injectable({ providedIn: 'root' })
export class ReportService {
  private readonly auth = inject(AuthService);
  private readonly reportsInFlight = new Map<string, Promise<{ data?: ReportPayload; error?: string }>>();

  /**
   * Loads a report. Identical requests that are already in flight (same user, same filters)
   * share one network call, so a page that asks twice in the same moment only fetches once.
   * Results are not kept after the request settles, so each new user action still reloads.
   */
  fetchReport(filters: ReportFilters): Promise<{ data?: ReportPayload; error?: string }> {
    const key = `${this.auth.user()?.id ?? ''}|${JSON.stringify(filters, Object.keys(filters).sort())}`;
    const existing = this.reportsInFlight.get(key);
    if (existing) {
      return existing;
    }

    const request = this.requestReport(filters).finally(() => {
      if (this.reportsInFlight.get(key) === request) {
        this.reportsInFlight.delete(key);
      }
    });
    this.reportsInFlight.set(key, request);
    return request;
  }

  private async requestReport(
    filters: ReportFilters,
  ): Promise<{ data?: ReportPayload; error?: string }> {
    const session = this.auth.session();
    if (!session) {
      return { error: 'Not signed in.' };
    }

    try {
      const res = await fetch(`${this.auth.functionsBaseUrl()}/report`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(filters),
      });
      const body = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          await this.auth.handleUnauthorized();
          return { error: 'Session expired. Please sign in again.' };
        }
        // Graceful empty payload when report function is not deployed yet
        if (res.status === 404) {
          return { data: emptyReport(filters) };
        }
        return { error: body.error ?? 'Could not load report.' };
      }
      return { data: body as ReportPayload };
    } catch {
      // Never invent zero hours when the network fails — callers show an error/retry state.
      return { error: 'Could not reach the report service. Check your connection and try again.' };
    }
  }

  async exportReport(
    filters: ReportFilters,
    format: 'xlsx' | 'pdf',
  ): Promise<{ error?: string }> {
    const session = this.auth.session();
    if (!session) {
      return { error: 'Not signed in.' };
    }

    try {
      const res = await fetch(`${this.auth.functionsBaseUrl()}/report-export`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ...filters, format }),
      });

      if (!res.ok) {
        if (res.status === 401) {
          await this.auth.handleUnauthorized();
          return { error: 'Session expired. Please sign in again.' };
        }
        const body = await res.json().catch(() => ({}));
        return { error: body.error ?? `Export failed (${format}).` };
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `runtime-report.${format === 'xlsx' ? 'xlsx' : 'pdf'}`;
      a.click();
      URL.revokeObjectURL(url);
      return {};
    } catch {
      return { error: 'Could not export report.' };
    }
  }

  async assignUnassigned(input: {
    toProjectId: string;
    startsAt: string;
    endsAt: string;
    ownerUserId?: string;
    reason?: string;
  }): Promise<{ error?: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    const user = this.auth.user();
    if (!client || !membership || !user) {
      return { error: 'Not signed in.' };
    }

    const { error } = await client.from('time_adjustments').insert({
      team_id: membership.teamId,
      owner_user_id: input.ownerUserId || user.id,
      from_project_id: null,
      to_project_id: input.toProjectId,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      reason: input.reason ?? 'Unassigned resolver',
      created_by: user.id,
    });
    return { error: error?.message };
  }

  async listTimeAdjustments(ownerUserId?: string): Promise<TimeAdjustmentRow[]> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) return [];
    const targetOwner = ownerUserId ?? user.id;
    const { data, error } = await client
      .from('time_adjustments')
      .select('from_project_id, to_project_id, starts_at, ends_at')
      .eq('owner_user_id', targetOwner)
      .order('starts_at', { ascending: false })
      .limit(500);
    if (error || !data) return [];
    return data.map((row) => ({
      fromProjectId: (row.from_project_id as string | null) ?? null,
      toProjectId: row.to_project_id as string,
      startsAt: row.starts_at as string,
      endsAt: row.ends_at as string,
    }));
  }

  async listWeeklyNotes(
    weekStart: string,
    ownerUserId?: string,
  ): Promise<{ data: WeeklyProjectNoteRow[]; error?: string }> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) return { data: [] };
    const { data, error } = await client
      .from('weekly_project_notes')
      .select('id, project_id, week_start, note')
      .eq('owner_user_id', ownerUserId ?? user.id)
      .eq('week_start', weekStart);
    if (error) {
      return { data: [], error: error.message };
    }
    return {
      data: (data ?? []).map((row) => ({
        id: row.id as string,
        projectId: (row.project_id as string | null) ?? null,
        weekStart: row.week_start as string,
        note: (row.note as string) ?? '',
      })),
    };
  }

  async saveWeeklyNote(
    weekStart: string,
    projectId: string | null,
    note: string,
  ): Promise<{ error?: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    const user = this.auth.user();
    if (!client || !membership || !user) {
      return { error: 'Not signed in.' };
    }
    const trimmed = note.trim().slice(0, 280);

    // Find existing row for this (owner, week, projectId) so nullable project_id updates cleanly.
    let find = client
      .from('weekly_project_notes')
      .select('id')
      .eq('team_id', membership.teamId)
      .eq('owner_user_id', user.id)
      .eq('week_start', weekStart);
    find = projectId ? find.eq('project_id', projectId) : find.is('project_id', null);
    const { data: existing, error: findErr } = await find.maybeSingle();
    if (findErr) {
      return { error: findErr.message };
    }

    if (existing?.id) {
      const { error } = await client
        .from('weekly_project_notes')
        .update({ note: trimmed, updated_at: new Date().toISOString() })
        .eq('id', existing.id as string)
        .eq('owner_user_id', user.id);
      return { error: error?.message };
    }

    const { error } = await client.from('weekly_project_notes').insert({
      team_id: membership.teamId,
      owner_user_id: user.id,
      project_id: projectId,
      week_start: weekStart,
      note: trimmed,
    });
    return { error: error?.message };
  }

  async listManualEntries(options: {
    fromIso?: string;
    toIso?: string;
    ownerUserId?: string;
  } = {}): Promise<{ data: ManualWorkEntryRow[]; error?: string }> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) return { data: [] };

    let query = client
      .from('manual_work_entries')
      .select('id, owner_user_id, project_id, starts_at, ends_at, note')
      .eq('owner_user_id', options.ownerUserId ?? user.id)
      .order('starts_at', { ascending: false })
      .limit(200);

    if (options.toIso) {
      query = query.lt('starts_at', options.toIso);
    }
    if (options.fromIso) {
      query = query.gt('ends_at', options.fromIso);
    }

    const { data, error } = await query;
    if (error) {
      return { data: [], error: error.message };
    }
    return {
      data: (data ?? []).map((row) => ({
        id: row.id as string,
        ownerUserId: row.owner_user_id as string,
        projectId: row.project_id as string,
        startsAt: row.starts_at as string,
        endsAt: row.ends_at as string,
        note: (row.note as string) ?? '',
      })),
    };
  }

  async createManualEntry(input: {
    projectId: string;
    startsAt: string;
    endsAt: string;
    note: string;
  }): Promise<{ error?: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    const user = this.auth.user();
    if (!client || !membership || !user) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client.from('manual_work_entries').insert({
      team_id: membership.teamId,
      owner_user_id: user.id,
      project_id: input.projectId,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      note: input.note.trim().slice(0, 280),
    });
    return { error: error?.message };
  }

  async updateManualEntry(
    id: string,
    input: { projectId: string; startsAt: string; endsAt: string; note: string },
  ): Promise<{ error?: string }> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('manual_work_entries')
      .update({
        project_id: input.projectId,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        note: input.note.trim().slice(0, 280),
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('owner_user_id', user.id);
    return { error: error?.message };
  }

  async deleteManualEntry(id: string): Promise<{ error?: string }> {
    const client = this.auth.getClient();
    const user = this.auth.user();
    if (!client || !user) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('manual_work_entries')
      .delete()
      .eq('id', id)
      .eq('owner_user_id', user.id);
    return { error: error?.message };
  }
}

function emptyReport(filters: ReportFilters): ReportPayload {
  const year = filters.year;
  return {
    codingSeconds: 0,
    meetingSeconds: 0,
    combinedSeconds: 0,
    projects: [],
    timeline: [],
    contributors: [],
    unassignedSeconds: 0,
    timeZone: reportTimeZone(),
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  };
}
