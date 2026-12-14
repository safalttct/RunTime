import {
  INGEST_BATCH_MAX,
  parseActivityEvent,
  type RawActivityEvent,
} from '../_shared/activity.ts';
import { authenticateDeviceToken } from '../_shared/device-auth.ts';
import {
  BROWSING_VISIT_BATCH_MAX,
  parseBrowsingVisit,
  type RawBrowsingVisit,
} from '../_shared/browsing.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const token = bearerToken(req);
  if (!token) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    const admin = createServiceClient();
    const auth = await authenticateDeviceToken(admin, token, { errorMessage: 'Ingest failed.' });
    if (!auth.ok) {
      return jsonResponse(auth.status, { error: auth.error });
    }
    const device = auth.device;

    const body = await req.json();
    const rawEvents = Array.isArray(body.events) ? body.events : [];
    const rawVisits = Array.isArray(body.browsingVisits) ? body.browsingVisits : [];
    const queue = parseQueueReport(body.queue);
    const browsingFlag = typeof body.browsingTrackingEnabled === 'boolean' ? body.browsingTrackingEnabled : null;
    if (rawEvents.length === 0 && rawVisits.length === 0 && !queue && browsingFlag === null) {
      return jsonResponse(400, { error: 'No events in batch.' });
    }
    if (browsingFlag !== null) {
      const patch: Record<string, unknown> = { browsing_tracking_enabled: browsingFlag };
      if (browsingFlag) {
        patch.browsing_enabled_at = new Date().toISOString();
      }
      const { error: flagError } = await admin.from('devices').update(patch).eq('id', device.id);
      if (flagError && !/browsing_tracking_enabled/i.test(flagError.message ?? '')) {
        console.error(flagError);
        return jsonResponse(500, { error: 'Ingest failed.' });
      }
    }
    if (rawVisits.length > 0) {
      if (rawVisits.length > BROWSING_VISIT_BATCH_MAX) {
        return jsonResponse(400, { error: `Browsing batch exceeds ${BROWSING_VISIT_BATCH_MAX} visits.` });
      }
      const parsedVisits = [];
      for (const raw of rawVisits as RawBrowsingVisit[]) {
        const visit = parseBrowsingVisit(raw);
        if (!visit) {
          return jsonResponse(400, { error: 'Invalid browsing visit in batch.' });
        }
        parsedVisits.push(visit);
      }
      const visitResult = await upsertBrowsingVisits(admin, device, parsedVisits);
      if (visitResult === 'error') {
        return jsonResponse(500, { error: 'Ingest failed.' });
      }
      if (visitResult === 'missing' && rawEvents.length === 0 && !queue) {
        return jsonResponse(503, { error: 'Browsing storage is not available yet.' });
      }
      if (visitResult === 'missing') {
        rawVisits.length = 0;
      }
    }
    if (queue) {
      const { error: queueError } = await admin
        .from('devices')
        .update({
          queue_depth: queue.depth,
          oldest_queued_at: queue.oldestOccurredAt,
          queue_auth_blocked: queue.authBlocked,
          queue_reported_at: new Date().toISOString(),
        })
        .eq('id', device.id);
      if (queueError) {
        console.error(queueError);
        return jsonResponse(500, { error: 'Ingest failed.' });
      }
    }
    if (rawEvents.length === 0) {
      return jsonResponse(200, { ackedIds: [], ackedVisitIds: rawVisits.length > 0 ? (rawVisits as RawBrowsingVisit[]).map((v) => v.id).filter((id) => typeof id === 'string') : [] });
    }
    if (rawEvents.length > INGEST_BATCH_MAX) {
      return jsonResponse(400, { error: `Batch exceeds ${INGEST_BATCH_MAX} events.` });
    }

    const parsed = [];
    for (const raw of rawEvents as RawActivityEvent[]) {
      const event = parseActivityEvent(raw);
      if (!event) {
        return jsonResponse(400, { error: 'Invalid event in batch.' });
      }
      if (event.source !== device.source) {
        return jsonResponse(400, { error: 'Event source does not match device.' });
      }
      parsed.push(event);
    }

    const rows = parsed.map((event) => ({
      id: event.id,
      device_id: device.id,
      owner_user_id: device.owner_user_id,
      team_id: device.team_id,
      source: event.source,
      client_app: device.client_app ?? null,
      type: event.type,
      occurred_at: event.occurredAt,
      project_id: event.projectId ?? null,
      language: event.language ?? null,
      session_id: event.sessionId ?? null,
      provider: event.source === 'meet' ? event.provider ?? 'google_meet' : null,
    }));

    let { error: insertError } = await admin
      .from('activity_events')
      .upsert(rows, { onConflict: 'owner_user_id,id', ignoreDuplicates: true });

    if (insertError && /provider/i.test(insertError.message ?? '')) {
      const withoutProvider = rows.map(({ provider: _provider, ...rest }) => rest);
      const retry = await admin
        .from('activity_events')
        .upsert(withoutProvider, { onConflict: 'owner_user_id,id', ignoreDuplicates: true });
      insertError = retry.error;
    }

    if (insertError) {
      console.error(insertError);
      return jsonResponse(500, { error: 'Ingest failed.' });
    }

    const eventIds = parsed.map((event) => event.id);
    const { data: stored, error: storedError } = await admin
      .from('activity_events')
      .select('id')
      .eq('owner_user_id', device.owner_user_id)
      .in('id', eventIds);

    if (storedError) {
      console.error(storedError);
      return jsonResponse(500, { error: 'Ingest failed.' });
    }

    const ackedIds = (stored ?? []).map((row) => row.id as string);
    const ackedVisitIds = rawVisits
      .map((row) => (row && typeof row === 'object' ? (row as RawBrowsingVisit).id : null))
      .filter((id): id is string => typeof id === 'string');
    return jsonResponse(200, { ackedIds, ackedVisitIds });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Ingest failed.' });
  }
});

async function upsertBrowsingVisits(
  admin: ReturnType<typeof createServiceClient>,
  device: { id: string; owner_user_id: string; team_id: string },
  visits: { id: string; startedAt: string; endedAt: string; domain: string; sanitizedUrl: string; pageTitle: string; ended: boolean }[],
): Promise<'ok' | 'missing' | 'error'> {
  for (const visit of visits) {
    const { data: existing, error: readError } = await admin
      .from('browsing_visits')
      .select('started_at, ended_at, ended, page_title')
      .eq('owner_user_id', device.owner_user_id)
      .eq('id', visit.id)
      .maybeSingle();
    if (readError) {
      if (/browsing_visits|schema cache/i.test(readError.message ?? '')) {
        return 'missing';
      }
      console.error(readError);
      return 'error';
    }

    const startedAt = existing?.started_at
      ? new Date(Math.min(Date.parse(existing.started_at as string), Date.parse(visit.startedAt))).toISOString()
      : visit.startedAt;
    const endedAt = existing?.ended_at
      ? new Date(Math.max(Date.parse(existing.ended_at as string), Date.parse(visit.endedAt))).toISOString()
      : visit.endedAt;
    const ended = Boolean(existing?.ended) || visit.ended;
    const pageTitle = visit.pageTitle || (typeof existing?.page_title === 'string' ? existing.page_title : '');

    const { error: writeError } = await admin.from('browsing_visits').upsert(
      {
        owner_user_id: device.owner_user_id,
        id: visit.id,
        device_id: device.id,
        team_id: device.team_id,
        started_at: startedAt,
        ended_at: endedAt,
        domain: visit.domain,
        sanitized_url: visit.sanitizedUrl,
        page_title: pageTitle,
        ended,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'owner_user_id,id' },
    );
    if (writeError) {
      if (/browsing_visits|schema cache/i.test(writeError.message ?? '')) {
        return 'missing';
      }
      console.error(writeError);
      return 'error';
    }
  }
  return 'ok';
}

function parseQueueReport(value: unknown): {
  depth: number;
  oldestOccurredAt: string | null;
  authBlocked: boolean;
} | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const depth = typeof row.depth === 'number' ? Math.floor(row.depth) : Number(row.depth);
  if (!Number.isFinite(depth) || depth < 0 || depth > 100_000) return null;
  const oldest = typeof row.oldestOccurredAt === 'string' ? row.oldestOccurredAt : null;
  if (oldest !== null && Number.isNaN(Date.parse(oldest))) return null;
  return {
    depth,
    oldestOccurredAt: depth === 0 ? null : oldest,
    authBlocked: row.authBlocked === true,
  };
}