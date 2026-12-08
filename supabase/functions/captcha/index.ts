import { issueCaptchaChallenge, captchaSecret } from '../_shared/captcha.ts';
import { handleCorsPreflight, jsonResponse } from '../_shared/http.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const secret = captchaSecret();
  if (!secret) {
    return jsonResponse(500, { error: 'Captcha is not configured.' });
  }

  try {
    if (req.method === 'GET') {
      const challenge = await issueCaptchaChallenge(secret);
      return jsonResponse(200, challenge);
    }

    // POST verify is intentionally omitted for email signup.
    // Captcha is consumed only inside the signup Edge Function so Auth cannot be bypassed.
    return jsonResponse(405, {
      error: 'Use POST /functions/v1/signup with captchaToken and captchaAnswer.',
    });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Captcha failed.' });
  }
});
