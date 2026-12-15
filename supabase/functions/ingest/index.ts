import {
  INGEST_BATCH_MAX,
  parseActivityEvent,
  type RawActivityEvent,
} from '../_shared/activity.ts';
import { sha256Hex } from '../_shared/hash.ts';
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
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceError } = await admin
      .from('devices')
      .select('id, owner_user_id, team_id, source, client_app, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (deviceError) {
      console.error(deviceError);
      return jsonResponse(500, { error: 'Ingest failed.' });
    }
    if (!device || device.revoked_at) {
      return jsonResponse(401, { error: 'Invalid or revoked device token.' });
    }

    const body = await req.json();
    const rawEvents = Array.isArray(body.events) ? body.events : [];
    const queue = parseQueueReport(body.queue);
    if (rawEvents.length === 0 && !queue) {
      return jsonResponse(400, { error: 'No events in batch.' });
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
      return jsonResponse(200, { ackedIds: [] });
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
      provider: event.provider ?? null,
    }));

    const { error: insertError } = await admin
      .from('activity_events')
      .upsert(rows, { onConflict: 'owner_user_id,id', ignoreDuplicates: true });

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
    return jsonResponse(200, { ackedIds });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Ingest failed.' });
  }
});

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