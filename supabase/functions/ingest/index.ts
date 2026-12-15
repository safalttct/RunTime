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
    const rawVisits = Array.isArray(body.browsingVisits) ? body.browsingVisits : [];
    const queue = parseQueueReport(body.queue);
    if (rawEvents.length === 0 && rawVisits.length === 0 && !queue) {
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
      const visitIds = await storeBrowsingVisits(admin, device, rawVisits);
      return jsonResponse(200, { ackedIds: [], visitIds });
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
    const visitIds = await storeBrowsingVisits(admin, device, rawVisits);
    return jsonResponse(200, { ackedIds, visitIds });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Ingest failed.' });
  }
});

function storeBrowsingVisits(
  admin: ReturnType<typeof createServiceClient>,
  device: { id: string; owner_user_id: string; team_id: string },
  rawVisits: unknown[],
): Promise<string[]> {
  const rows = [];
  for (const raw of rawVisits.slice(0, 40)) {
    const row = parseBrowsingVisit(raw, device);
    if (row) rows.push(row);
  }
  if (rows.length === 0) {
    return Promise.resolve([]);
  }
  return admin
    .from('browsing_visits')
    .upsert(rows, { onConflict: 'owner_user_id,id' })
    .then(({ error }) => {
      if (error) {
        console.error(error);
        return [];
      }
      return rows.map((row) => row.id);
    });
}

function parseBrowsingVisit(
  raw: unknown,
  device: { id: string; owner_user_id: string; team_id: string },
): {
  id: string;
  owner_user_id: string;
  device_id: string;
  team_id: string;
  started_at: string;
  ended_at: string;
  domain: string;
  sanitized_url: string;
  page_title: string;
  ended: boolean;
  updated_at: string;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const visit = raw as Record<string, unknown>;
  const id = typeof visit.id === 'string' ? visit.id : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const startedMs = typeof visit.startedAt === 'string' ? Date.parse(visit.startedAt) : NaN;
  const endedMs = typeof visit.endedAt === 'string' ? Date.parse(visit.endedAt) : NaN;
  if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs) || endedMs < startedMs) return null;
  if (endedMs - startedMs > 18 * 60 * 60 * 1000) return null;
  let url: URL;
  try {
    url = new URL(typeof visit.sanitizedUrl === 'string' ? visit.sanitizedUrl : '');
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const hostname = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  const domain = url.port ? (hostname.includes(':') ? `[${hostname}]:${url.port}` : `${hostname}:${url.port}`) : hostname;
  const localHost = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '::1';
  if (!domain || domain.length > 253 || (!localHost && !domain.includes('.'))) return null;
  const title = typeof visit.pageTitle === 'string' ? visit.pageTitle.slice(0, 300) : '';
  const path = `${url.origin}${url.pathname}`.slice(0, 2048);
  return {
    id,
    owner_user_id: device.owner_user_id,
    device_id: device.id,
    team_id: device.team_id,
    started_at: new Date(startedMs).toISOString(),
    ended_at: new Date(endedMs).toISOString(),
    domain,
    sanitized_url: path,
    page_title: title,
    ended: visit.ended === true,
    updated_at: new Date().toISOString(),
  };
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