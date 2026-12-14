import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  buildReport,
  CODING_GAP_SECONDS,
  rangeBounds,
  type AdjRow,
  type EventRow,
  type ManualRow,
  type BrowsingVisitRow,
  type ReportPayload,
} from './report-engine.ts';
import { jsonResponse } from './http.ts';
import { loadTeamSettings } from './team-settings.ts';

export type ReportBody = Record<string, unknown>;

export async function authorizeReportRequest(
  req: Request,
): Promise<
  | {
      ok: true;
      body: ReportBody;
      membership: { team_id: string; role: string };
      userId: string;
      admin: ReturnType<typeof createClient>;
    }
  | { ok: false; response: Response }
> {
  const authHeader = req.headers.get('Authorization') ?? '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  const userClient = createClient(supabaseUrl, anon, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return { ok: false, response: jsonResponse(401, { error: 'Unauthorized' }) };
  }

  const body = await req.json().catch(() => ({}));
  const admin = createClient(supabaseUrl, service);
  const { data: membership } = await admin
    .from('team_memberships')
    .select('team_id, role')
    .eq('user_id', userData.user.id)
    .maybeSingle();

  if (!membership) {
    return { ok: false, response: jsonResponse(403, { error: 'No team membership' }) };
  }

  return {
    ok: true,
    body: body as ReportBody,
    membership,
    userId: userData.user.id,
    admin,
  };
}

export async function loadReportPayload(
  body: ReportBody,
  membership: { team_id: string; role: string },
  userId: string,
  admin: ReturnType<typeof createClient>,
): Promise<{ payload?: ReportPayload; response?: Response }> {
  const settings = await loadTeamSettings(admin, membership.team_id);
  const { from, to, year } = rangeBounds(body, settings.reportTimeZone);
  const scope = String(body.scope ?? 'self');
  const memberUserId = body.memberUserId ? String(body.memberUserId) : null;
  const projectId = body.projectId ? String(body.projectId) : undefined;
  const source = String(body.source ?? 'all');

  let ownerFilter = userId;
  if (scope === 'team') {
    if (membership.role !== 'admin') {
      return { response: jsonResponse(403, { error: 'Admin only' }) };
    }
    ownerFilter = memberUserId ?? '';
  }

  // Pad the fetch window by one idle gap so intervals straddling 00:00 IST (or range edges) are clipped accurately.
  const padMs = CODING_GAP_SECONDS * 1000;
  const fetchFrom = new Date(from.getTime() - padMs);
  const fetchTo = new Date(to.getTime() + padMs);

  let eventsQuery = admin
    .from('activity_events')
    .select('id, owner_user_id, source, type, occurred_at, project_id, session_id')
    .eq('team_id', membership.team_id)
    .gte('occurred_at', fetchFrom.toISOString())
    .lte('occurred_at', fetchTo.toISOString());

  if (ownerFilter) {
    eventsQuery = eventsQuery.eq('owner_user_id', ownerFilter);
  }

  const { data: events, error: eventsError } = await eventsQuery;
  if (eventsError) {
    return { response: jsonResponse(500, { error: eventsError.message }) };
  }

  const { data: adjustments } = await admin
    .from('time_adjustments')
    .select('owner_user_id, from_project_id, to_project_id, starts_at, ends_at')
    .eq('team_id', membership.team_id);

  let manualQuery = admin
    .from('manual_work_entries')
    .select('id, owner_user_id, project_id, starts_at, ends_at, note')
    .eq('team_id', membership.team_id)
    .lt('starts_at', fetchTo.toISOString())
    .gt('ends_at', fetchFrom.toISOString());

  if (ownerFilter) {
    manualQuery = manualQuery.eq('owner_user_id', ownerFilter);
  }

  // Backward-compatible: ignore missing-table errors until the additive migration is applied.
  const { data: manualEntries } = await manualQuery;

  const { data: projects } = await admin
    .from('projects')
    .select('id, name')
    .eq('team_id', membership.team_id);

  const { data: profiles } = await admin.from('profiles').select('user_id, display_name');

  let browsingEnabled = false;
  let devicesQuery = admin
    .from('devices')
    .select('browsing_tracking_enabled')
    .eq('team_id', membership.team_id);
  if (ownerFilter) {
    devicesQuery = devicesQuery.eq('owner_user_id', ownerFilter);
  }
  const { data: devices, error: devicesError } = await devicesQuery;
  if (!devicesError) {
    browsingEnabled = (devices ?? []).some((row) => row.browsing_tracking_enabled === true);
  }

  const teamScope = scope === 'team' && !memberUserId;
  const visitColumns = teamScope
    ? 'id, owner_user_id, started_at, ended_at'
    : 'id, owner_user_id, started_at, ended_at, domain, sanitized_url, page_title';
  let visitsQuery = admin
    .from('browsing_visits')
    .select(visitColumns)
    .eq('team_id', membership.team_id)
    .lt('started_at', fetchTo.toISOString())
    .gt('ended_at', fetchFrom.toISOString());
  if (ownerFilter) {
    visitsQuery = visitsQuery.eq('owner_user_id', ownerFilter);
  }
  const { data: visitRows, error: visitsError } = await visitsQuery;
  const browsingVisits: BrowsingVisitRow[] = visitsError
    ? []
    : ((visitRows ?? []) as Array<Record<string, unknown>>).map((row) => ({
        id: String(row.id),
        owner_user_id: String(row.owner_user_id),
        started_at: String(row.started_at),
        ended_at: String(row.ended_at),
        domain: teamScope ? '' : String(row.domain ?? ''),
        sanitized_url: teamScope ? '' : String(row.sanitized_url ?? ''),
        page_title: teamScope ? '' : String(row.page_title ?? ''),
      }));

  const projectName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const displayName = new Map(
    (profiles ?? []).map((p) => [p.user_id as string, (p.display_name as string) || 'Member']),
  );

  const payload = buildReport(
    (events ?? []) as EventRow[],
    (adjustments ?? []) as AdjRow[],
    year,
    projectId,
    source,
    projectName,
    displayName,
    from,
    to,
    (manualEntries ?? []) as ManualRow[],
    settings.reportTimeZone,
    {
      browsingVisits,
      browsingEnabled,
      includeVisitDetails: scope !== 'team',
    },
  );

  if (scope === 'team' && payload.browsingVisits) {
    delete payload.browsingVisits;
  }

  return { payload };
}