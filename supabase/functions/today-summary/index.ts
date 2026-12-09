import {
  buildReport,
  rangeBounds,
  ymdInZone,
  type EventRow,
} from '../_shared/report-engine.ts';
import { sha256Hex } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';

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

    const { from, to, year } = rangeBounds({ range: 'today' });
    const date = ymdInZone(from.toISOString());

    const { data: events, error: eventsError } = await admin
      .from('activity_events')
      .select('id, owner_user_id, source, type, occurred_at, project_id, session_id')
      .eq('owner_user_id', device.owner_user_id)
      .eq('source', 'editor')
      .gte('occurred_at', from.toISOString())
      .lte('occurred_at', to.toISOString())
      .order('occurred_at', { ascending: true });

    if (eventsError) {
      console.error(eventsError);
      return jsonResponse(500, { error: 'Could not load today summary.' });
    }

    const rows = (events ?? []) as EventRow[];
    const payload = buildReport(
      rows,
      [],
      year,
      undefined,
      'editor',
      new Map(),
      new Map(),
      from,
      to,
    );

    return jsonResponse(200, {
      date,
      ownerUserId: device.owner_user_id,
      teamId: device.team_id,
      asOf: new Date().toISOString(),
      codingSeconds: Math.max(0, Math.floor(payload.codingSeconds)),
      // Per-project totals so each IDE window can show its own project time (not the shared day total).
      projects: (payload.projects ?? []).map((row) => ({
        projectId: row.projectId ?? null,
        codingSeconds: Math.max(0, Math.floor(row.codingSeconds ?? 0)),
      })),
      timeZone: 'Asia/Kolkata',
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load today summary.' });
  }
});
