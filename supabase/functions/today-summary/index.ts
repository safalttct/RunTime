import {
  buildReport,
  CODING_GAP_SECONDS,
  rangeBounds,
  ymdInZone,
  type AdjRow,
  type EventRow,
  type ManualRow,
} from '../_shared/report-engine.ts';
import { sha256Hex } from '../_shared/hash.ts';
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
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceError } = await admin
      .from('devices')
      .select('id, owner_user_id, team_id, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (deviceError) {
      console.error(deviceError);
      return jsonResponse(500, { error: 'Could not load today summary.' });
    }
    if (!device || device.revoked_at) {
      return jsonResponse(401, { error: 'Invalid or revoked device token.' });
    }

    const settings = await loadTeamSettings(admin, device.team_id);
    const { from, to, year } = rangeBounds({ range: 'today' }, settings.reportTimeZone);
    const date = ymdInZone(from.toISOString(), settings.reportTimeZone);

    const padMs = CODING_GAP_SECONDS * 1000;
    const fetchFrom = new Date(from.getTime() - padMs);
    const fetchTo = new Date(to.getTime() + padMs);

    const { data: adjustments } = await admin
      .from('time_adjustments')
      .select('owner_user_id, from_project_id, to_project_id, starts_at, ends_at')
      .eq('team_id', device.team_id)
      .eq('owner_user_id', device.owner_user_id);

    const { data: manualEntries } = await admin
      .from('manual_work_entries')
      .select('id, owner_user_id, project_id, starts_at, ends_at, note')
      .eq('team_id', device.team_id)
      .eq('owner_user_id', device.owner_user_id)
      .lt('starts_at', fetchTo.toISOString())
      .gt('ends_at', fetchFrom.toISOString());

    const adjRows = (adjustments ?? []) as AdjRow[];
    const manualRows = (manualEntries ?? []) as ManualRow[];

    const { data: events, error: eventsError } = await admin
      .from('activity_events')
      .select('id, owner_user_id, source, type, occurred_at, project_id, session_id, language')
      .eq('owner_user_id', device.owner_user_id)
      .eq('source', 'editor')
      .gte('occurred_at', fetchFrom.toISOString())
      .lte('occurred_at', fetchTo.toISOString())
      .order('occurred_at', { ascending: true });

    if (eventsError) {
      console.error(eventsError);
      return jsonResponse(500, { error: 'Could not load today summary.' });
    }

    const rows = (events ?? []) as EventRow[];
    // Pass adjustments so codingSeconds / projects[] match the portal combined report.
    const payload = buildReport(
      rows,
      adjRows,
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

    // Combined total matches the portal Today card: editor + meetings + manual, overlaps removed.
    const { data: allEvents, error: allEventsError } = await admin
      .from('activity_events')
      .select('id, owner_user_id, source, type, occurred_at, project_id, session_id, language')
      .eq('owner_user_id', device.owner_user_id)
      .gte('occurred_at', fetchFrom.toISOString())
      .lte('occurred_at', fetchTo.toISOString())
      .order('occurred_at', { ascending: true });

    if (allEventsError) {
      console.error(allEventsError);
      return jsonResponse(500, { error: 'Could not load today summary.' });
    }

    const combined = buildReport(
      (allEvents ?? []) as EventRow[],
      adjRows,
      year,
      undefined,
      'all',
      new Map(),
      new Map(),
      from,
      to,
      manualRows,
      settings.reportTimeZone,
    );

    // Track the latest counted event timestamp (overall & per project) so clients never drop live tail
    // between the last persisted heartbeat and wall-clock asOf.
    const inDayRows = rows.filter(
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
      codingSeconds: Math.max(0, Math.floor(payload.codingSeconds)),
      combinedSeconds: Math.max(0, Math.floor(combined.combinedSeconds)),
      // Browser popup total is meetings only. Browsing time is added on the device.
      meetingSeconds: Math.max(0, Math.floor(combined.meetingSeconds)),
      // Per-project totals so each IDE window can show its own project time (not the shared day total).
      projects: (payload.projects ?? []).map((row) => ({
        projectId: row.projectId ?? null,
        codingSeconds: Math.max(0, Math.floor(row.codingSeconds ?? 0)),
        humanCodingSeconds: Math.max(0, Math.floor(row.humanCodingSeconds ?? 0)),
        operationCodingSeconds: Math.max(0, Math.floor(row.operationCodingSeconds ?? 0)),
        lastEventAt: lastByProject.get(row.projectId ?? '') ?? null,
      })),
      timeZone: settings.reportTimeZone,
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load today summary.' });
  }
});
