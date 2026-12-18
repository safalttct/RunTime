import { randomToken, sha256Hex } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';

const SOURCES = new Set(['editor', 'meet']);
/** Canonical apps plus any future safe slug matching the DB regex. */
const CANONICAL_CLIENT_APPS = new Set([
  'vscode',
  'cursor',
  'antigravity',
  'vscode_compatible',
  'visual_studio',
  'android_studio',
  'chrome_meet',
]);

function parseClientApp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (CANONICAL_CLIENT_APPS.has(trimmed)) return trimmed;
  // Accept future safe slugs so a rebranded host does not need a function redeploy.
  return /^[a-z0-9_]{1,32}$/.test(trimmed) ? trimmed : null;
}

function parseClientVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 32 ? trimmed : null;
}

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const jwt = bearerToken(req);
  if (!jwt) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const source = String(body.source ?? '');
    const label = String(body.label ?? '').trim() || (source === 'meet' ? 'Chrome Meet' : 'Editor');
    const clientApp = parseClientApp(body.clientApp);
    const clientVersion = parseClientVersion(body.clientVersion);

    if (!SOURCES.has(source)) {
      return jsonResponse(400, { error: 'Invalid device source.' });
    }
    if (label.length < 1 || label.length > 120) {
      return jsonResponse(400, { error: 'Invalid device label.' });
    }

    const admin = createServiceClient();
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData.user) {
      return jsonResponse(401, { error: 'Unauthorized' });
    }

    const userId = userData.user.id;
    const { data: membership, error: membershipError } = await admin
      .from('team_memberships')
      .select('team_id')
      .eq('user_id', userId)
      .maybeSingle();

    if (membershipError) {
      console.error(membershipError);
      return jsonResponse(500, { error: 'Could not enroll device.' });
    }
    if (!membership?.team_id) {
      return jsonResponse(403, { error: 'No team membership.' });
    }

    const token = randomToken(32);
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceError } = await admin
      .from('devices')
      .insert({
        owner_user_id: userId,
        team_id: membership.team_id,
        source,
        label,
        token_hash: tokenHash,
        client_app: clientApp,
        client_version: clientVersion,
      })
      .select('id, team_id, owner_user_id')
      .single();

    if (deviceError || !device) {
      console.error(deviceError);
      return jsonResponse(500, { error: 'Could not enroll device.' });
    }

    const { data: projects } = await admin
      .from('projects')
      .select('id, name')
      .eq('team_id', membership.team_id)
      .eq('owner_user_id', userId)
      .is('archived_at', null)
      .order('name');

    return jsonResponse(200, {
      deviceId: device.id,
      token,
      teamId: device.team_id,
      ownerUserId: device.owner_user_id,
      projects: projects ?? [],
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not enroll device.' });
  }
});
