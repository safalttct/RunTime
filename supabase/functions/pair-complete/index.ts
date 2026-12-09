import { randomToken, sha256Hex } from '../_shared/hash.ts';
import { handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { loadTeamSettings, sessionExpiryIso } from '../_shared/team-settings.ts';

const SOURCES = new Set(['editor', 'meet']);
const CLIENT_APPS = new Set(['vscode', 'cursor', 'visual_studio', 'android_studio', 'chrome_meet']);

function parseClientApp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return CLIENT_APPS.has(trimmed) ? trimmed : null;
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

  try {
    const body = await req.json();
    const code = String(body.code ?? '').trim().toUpperCase();
    const source = String(body.source ?? '');
    const label = String(body.label ?? '').trim();
    const clientApp = parseClientApp(body.clientApp);
    const clientVersion = parseClientVersion(body.clientVersion);

    if (!/^[A-Z0-9]{6}$/.test(code)) {
      return jsonResponse(400, { error: 'Invalid pairing code.' });
    }
    if (!SOURCES.has(source)) {
      return jsonResponse(400, { error: 'Invalid device source.' });
    }
    if (label.length < 1 || label.length > 120) {
      return jsonResponse(400, { error: 'Invalid device label.' });
    }

    const admin = createServiceClient();
    const nowIso = new Date().toISOString();

    const { data: pairing, error: pairingError } = await admin
      .from('device_pairing_codes')
      .update({ used_at: nowIso })
      .eq('code', code)
      .is('used_at', null)
      .gt('expires_at', nowIso)
      .select('id, user_id')
      .maybeSingle();

    if (pairingError) {
      console.error(pairingError);
      return jsonResponse(500, { error: 'Pairing failed.' });
    }
    if (!pairing) {
      return jsonResponse(400, { error: 'Pairing code is invalid, expired, or already used.' });
    }

    const { data: membership, error: membershipError } = await admin
      .from('team_memberships')
      .select('team_id')
      .eq('user_id', pairing.user_id)
      .maybeSingle();

    if (membershipError) {
      console.error(membershipError);
      return jsonResponse(500, { error: 'Pairing failed.' });
    }
    if (!membership?.team_id) {
      return jsonResponse(400, { error: 'User is not assigned to a team.' });
    }

    const token = randomToken(32);
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceError } = await admin
      .from('devices')
      .insert({
        owner_user_id: pairing.user_id,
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
      await admin
        .from('device_pairing_codes')
        .update({ used_at: null })
        .eq('id', pairing.id);
      return jsonResponse(500, { error: 'Could not enroll device.' });
    }

    const settings = await loadTeamSettings(admin, device.team_id);
    const sessionExpiresAt = sessionExpiryIso(settings.deviceSessionTtlHours);

    return jsonResponse(200, {
      deviceId: device.id,
      token,
      teamId: device.team_id,
      ownerUserId: device.owner_user_id,
      sessionTtlHours: settings.deviceSessionTtlHours,
      sessionExpiresAt,
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Pairing failed.' });
  }
});