function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlEncodeText(text: string): string {
  return b64url(new TextEncoder().encode(text));
}

function b64urlDecodeText(part: string): string {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function hmacSign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return b64url(new Uint8Array(sig));
}

export function captchaSecret(): string {
  return (
    Deno.env.get('CAPTCHA_SECRET') ??
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
    ''
  );
}

export async function issueCaptchaChallenge(secret: string): Promise<{
  token: string;
  prompt: string;
  expiresAt: string;
}> {
  const a = 2 + Math.floor(Math.random() * 8);
  const b = 1 + Math.floor(Math.random() * 9);
  const answer = String(a + b);
  const exp = Date.now() + 5 * 60 * 1000;
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const answerPart = b64urlEncodeText(answer);
  const payload = `${nonce}.${exp}.${answerPart}`;
  const sig = await hmacSign(secret, payload);
  return {
    token: `${payload}.${sig}`,
    prompt: `What is ${a} + ${b}?`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export type CaptchaVerifyResult =
  | { ok: true; nonce: string; exp: number }
  | { ok: false; error: string };

/** Cryptographic check only — caller must enforce one-time nonce use. */
export async function verifyCaptchaToken(
  secret: string,
  token: string,
  answer: string,
): Promise<CaptchaVerifyResult> {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 4) {
    return { ok: false, error: 'Invalid captcha token.' };
  }
  const [nonce, expStr, answerPart, sig] = parts;
  const exp = Number(expStr);
  if (!nonce || !sig || !Number.isFinite(exp) || Date.now() > exp) {
    return { ok: false, error: 'Captcha expired. Refresh and try again.' };
  }
  const payload = `${nonce}.${exp}.${answerPart}`;
  const expect = await hmacSign(secret, payload);
  if (expect !== sig) {
    return { ok: false, error: 'Invalid captcha token.' };
  }
  let expected = '';
  try {
    expected = b64urlDecodeText(answerPart);
  } catch {
    return { ok: false, error: 'Invalid captcha token.' };
  }
  if (expected !== String(answer ?? '').trim()) {
    return { ok: false, error: 'Incorrect captcha answer.' };
  }
  return { ok: true, nonce, exp };
}
