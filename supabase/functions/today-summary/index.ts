import {
  buildReport,
  CODING_GAP_SECONDS,
  rangeBounds,
  ymdInZone,
  type AdjRow,
  type BrowsingVisitRow,
  type EventRow,
  type ManualRow,
} from '../_shared/report-engine.ts';
import { authenticateDeviceToken } from '../_shared/device-auth.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { loadTeamSettings } from '../_shared/team-settings.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'GET') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const token = bearerToken(req);
  if (!token) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    const admin = createServiceClient();
    const auth = await authenticateDeviceToken(admin, token, {
      errorMessage: 'Could not load today summary.',
    });
    if (!auth.ok) {
      return jsonResponse(auth.status, { error: auth.error });
    }
    const device = auth.device;

    const settings = await loadTeamSettings(admin, device.team_id);
    const { from, to, year } = rangeBounds({ range: 'today' }, settings.reportTimeZone);
    const date = ymdInZone(from.toISOString(), settings.reportTimeZone);

    const padMs = CODING_GAP_SECONDS * 1000;
    const fetchFrom = new Date(from.getTime() - padMs);
    const fetchTo = new Date(to.getTime() + padMs);

    // Fetch all activity events for the member so combinedSeconds matches the portal report
    // (editor + agent + Google Meet + Zoom, overlaps removed), while keeping editor-only
    // codingSeconds and per-project breakdowns intact for IDE extensions.
    const [eventsRes, adjustmentsRes, manualRes, visitsRes] = await Promise.all([
      admin
        .from('activity_events')
        .select('id, owner_user_id, source, type, occurred_at, project_id, session_id')
        .eq('team_id', device.team_id)
        .eq('owner_user_id', device.owner_user_id)
        .gte('occurred_at', fetchFrom.toISOString())
        .lte('occurred_at', fetchTo.toISOString())
        .order('occurred_at', { ascending: true }),
      admin
        .from('time_adjustments')
        .select('owner_user_id, from_project_id, to_project_id, starts_at, ends_at')
        .eq('team_id', device.team_id),
      admin
        .from('manual_work_entries')
        .select('id, owner_user_id, project_id, starts_at, ends_at, note')
        .eq('team_id', device.team_id)
        .eq('owner_user_id', device.owner_user_id)
        .lt('starts_at', fetchTo.toISOString())
        .gt('ends_at', fetchFrom.toISOString()),
      admin
        .from('browsing_visits')
        .select('id, owner_user_id, started_at, ended_at')
        .eq('team_id', device.team_id)
        .eq('owner_user_id', device.owner_user_id)
        .lt('started_at', fetchTo.toISOString())
        .gt('ended_at', fetchFrom.toISOString()),
    ]);

    if (eventsRes.error) {
      console.error(eventsRes.error);
      return jsonResponse(500, { error: 'Could not load today summary.' });
    }

    const allRows = (eventsRes.data ?? []) as EventRow[];
    const editorRows = allRows.filter((r) => r.source === 'editor');
    const adjustments = (adjustmentsRes.data ?? []) as AdjRow[];
    const manualEntries = (manualRes.data ?? []) as ManualRow[];
    const browsingVisits: BrowsingVisitRow[] = visitsRes.error
      ? []
      : ((visitsRes.data ?? []) as Array<Record<string, unknown>>).map((row) => ({
          id: String(row.id),
          owner_user_id: String(row.owner_user_id),
          started_at: String(row.started_at),
          ended_at: String(row.ended_at),
          domain: '',
          sanitized_url: '',
          page_title: '',
        }));

    const editorPayload = buildReport(
      editorRows,
      [],
      year,
      undefined,
      'editor',
      new Map(),
      new Map(),
      from,
      to,
      [],
      settings.reportTimeZone,
    );

    const combinedPayload = buildReport(
      allRows,
      adjustments,
      year,
      undefined,
      'all',
      new Map(),
      new Map(),
      from,
      to,
      manualEntries,
      settings.reportTimeZone,
      {
        browsingVisits,
        includeVisitDetails: false,
      },
    );

    // Track the latest counted editor event timestamp (overall & per project) so IDE clients
    // never drop live tail between the last persisted heartbeat and wall-clock asOf.
    const inDayRows = editorRows.filter(
      (r) => r.occurred_at >= from.toISOString() && r.occurred_at <= to.toISOString(),
    );
    const overallLastEventAt =
      inDayRows.length > 0 ? inDayRows[inDayRows.length - 1].occurred_at : null;
    const lastByProject = new Map<string, string>();
    for (const r of inDayRows) {
      const key = r.project_id ?? '';
      const prev = lastByProject.get(key);
      if (!prev || r.occurred_at > prev) lastByProject.set(key, r.occurred_at);
    }

    return jsonResponse(200, {
      date,
      ownerUserId: device.owner_user_id,
      teamId: device.team_id,
      asOf: new Date().toISOString(),
      lastEventAt: overallLastEventAt,
      codingSeconds: Math.max(0, Math.floor(editorPayload.codingSeconds)),
      combinedSeconds: Math.max(0, Math.floor(combinedPayload.combinedSeconds)),
      // Per-project totals so each IDE window can show its own project time (not the shared day total).
      projects: (editorPayload.projects ?? []).map((row) => ({
        projectId: row.projectId ?? null,
        codingSeconds: Math.max(0, Math.floor(row.codingSeconds ?? 0)),
        lastEventAt: lastByProject.get(row.projectId ?? '') ?? null,
      })),
      timeZone: settings.reportTimeZone,
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load today summary.' });
  }
});
