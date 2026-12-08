import { randomPairingCode } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { DEFAULT_TEAM_SETTINGS, loadTeamSettings } from '../_shared/team-settings.ts';

const MAX_CODE_ATTEMPTS = 8;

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
    const admin = createServiceClient();
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData.user) {
      return jsonResponse(401, { error: 'Unauthorized' });
    }

    const userId = userData.user.id;

    const { data: membership } = await admin
      .from('team_memberships')
      .select('team_id')
      .eq('user_id', userId)
      .maybeSingle();

    const settings = membership?.team_id
      ? await loadTeamSettings(admin, membership.team_id as string)
      : DEFAULT_TEAM_SETTINGS;
    const pairingTtlMs = settings.pairingCodeTtlMinutes * 60 * 1000;
    const expiresAt = new Date(Date.now() + pairingTtlMs).toISOString();

    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const code = randomPairingCode();
      const { data, error } = await admin
        .from('device_pairing_codes')
        .insert({
          code,
          user_id: userId,
          expires_at: expiresAt,
        })
        .select('code, expires_at')
        .single();

      if (!error && data) {
        return jsonResponse(200, {
          code: data.code,
          expiresAt: data.expires_at,
        });
      }

      if (error?.code !== '23505') {
        console.error(error);
        return jsonResponse(500, { error: 'Could not create pairing code.' });
      }
    }

    return jsonResponse(500, { error: 'Could not create pairing code.' });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Pairing failed.' });
  }
});