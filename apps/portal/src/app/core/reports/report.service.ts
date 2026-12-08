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

  async fetchReport(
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
      owner_user_id: user.id,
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
