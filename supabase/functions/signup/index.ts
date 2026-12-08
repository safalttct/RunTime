import { captchaSecret, verifyCaptchaToken } from '../_shared/captcha.ts';
import { handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const secret = captchaSecret();
  if (!secret) {
    return jsonResponse(500, { error: 'Captcha is not configured.' });
  }

  try {
    const body = await req.json();
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = String(body.password ?? '');
    const displayName = String(body.displayName ?? '').trim();
    const captchaToken = String(body.captchaToken ?? '');
    const captchaAnswer = String(body.captchaAnswer ?? '').trim();

    if (!EMAIL_RE.test(email)) {
      return jsonResponse(400, { error: 'Enter a valid email address.' });
    }
    if (password.length < 6) {
      return jsonResponse(400, { error: 'Password must be at least 6 characters.' });
    }

    const captcha = await verifyCaptchaToken(secret, captchaToken, captchaAnswer);
    if (!captcha.ok) {
      return jsonResponse(400, { error: captcha.error });
    }

    const admin = createServiceClient();

    // One-time captcha nonce (prevents replay after a successful or racing signup).
    const { error: nonceError } = await admin.from('captcha_nonces').insert({
      nonce: captcha.nonce,
      expires_at: new Date(captcha.exp).toISOString(),
      used_at: new Date().toISOString(),
    });
    if (nonceError) {
      if (nonceError.code === '23505') {
        return jsonResponse(400, { error: 'Captcha already used. Refresh and try again.' });
      }
      console.error(nonceError);
      return jsonResponse(500, { error: 'Could not validate captcha.' });
    }

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: displayName ? { display_name: displayName } : undefined,
    });

    if (error || !data.user) {
      const message = error?.message ?? 'Sign-up failed.';
      // Undo nonce only for non-user-facing infra failures; keep used on duplicate email.
      if (!/already|registered|exists/i.test(message)) {
        await admin.from('captcha_nonces').delete().eq('nonce', captcha.nonce);
      }
      const status = /already|registered|exists/i.test(message) ? 409 : 400;
      return jsonResponse(status, { error: message });
    }

    // Membership is assigned by handle_new_user (Member on default team, never escalates).
    const { data: membership } = await admin
      .from('team_memberships')
      .select('role, team_id')
      .eq('user_id', data.user.id)
      .maybeSingle();

    return jsonResponse(200, {
      ok: true,
      userId: data.user.id,
      role: membership?.role ?? 'member',
      teamId: membership?.team_id ?? null,
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Sign-up failed.' });
  }
});
