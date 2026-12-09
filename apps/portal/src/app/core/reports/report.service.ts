import { Injectable, inject } from '@angular/core';
import { formatDuration } from '@runtime/tracking-core';
import { AuthService } from '../auth/auth.service';

export { formatDuration };

export interface ReportFilters {
  range: 'today' | 'week' | 'custom';
  year: number;
  source: 'all' | 'editor' | 'meet';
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
  combinedSeconds: number;
}

export interface ReportDaySlice {
  date: string;
  projectId: string | null;
  projectName: string;
  codingSeconds: number;
  meetingSeconds: number;
  combinedSeconds?: number;
}

export interface ReportContributor {
  userId: string;
  displayName: string;
  codingSeconds: number;
  meetingSeconds: number;
  combinedSeconds: number;
}

export interface ReportPayload {
  codingSeconds: number;
  meetingSeconds: number;
  combinedSeconds: number;
  projects: ReportProjectSlice[];
  timeline: ReportDaySlice[];
  contributors?: ReportContributor[];
  unassignedSeconds: number;
  timeZone: string;
  from: string;
  to: string;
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
      return { data: emptyReport(filters) };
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
    timeZone: 'Asia/Kolkata',
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  };
}
