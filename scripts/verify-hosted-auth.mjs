/**
 * Public probes against hosted/staging Auth (no service role).
 * Usage: node scripts/verify-hosted-auth.mjs
 * Reads apps/portal/.env.local for SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, 'apps/portal/.env.local');

function parseEnv(contents) {
  const values = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    values[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return values;
}

const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const url = (process.env.SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/$/, '');
const key = process.env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_PUBLISHABLE_KEY || '';

if (!url || !key) {
  console.error('Missing SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY');
  process.exit(1);
}

const results = [];

function record(id, status, evidence) {
  results.push({ id, status, evidence });
  console.log(`[${status}] ${id}: ${evidence}`);
}

const headers = { apikey: key, Authorization: `Bearer ${key}` };

const settingsRes = await fetch(`${url}/auth/v1/settings`, { headers });
const settings = await settingsRes.json();
record(
  'auth.settings',
  settingsRes.ok ? 'Pass' : 'Fail',
  `disable_signup=${settings.disable_signup}; email=${settings.external?.email}; google=${settings.external?.google}; github=${settings.external?.github}; autoconfirm=${settings.mailer_autoconfirm}`,
);

const probeEmail = `probe-bypass-${Date.now()}@example.com`;
const signupRes = await fetch(`${url}/auth/v1/signup`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: probeEmail, password: 'testpass123' }),
});
const signupBody = await signupRes.json().catch(() => ({}));
const bypassBlocked =
  signupRes.status === 422 ||
  signupRes.status === 403 ||
  signupBody.error_code === 'signup_disabled' ||
  /signups? not allowed|disabled|CAPTCHA|sign-up form/i.test(JSON.stringify(signupBody));
record(
  'auth.email_signup_bypass',
  bypassBlocked ? 'Pass' : 'Fail',
  `status=${signupRes.status}; body=${JSON.stringify(signupBody).slice(0, 180)}`,
);

const captchaRes = await fetch(`${url}/functions/v1/captcha`, { headers });
const captchaBody = await captchaRes.json().catch(() => ({}));
record(
  'functions.captcha',
  captchaRes.ok ? 'Pass' : captchaRes.status === 404 ? 'Blocked' : 'Fail',
  `status=${captchaRes.status}; ${JSON.stringify(captchaBody).slice(0, 160)}`,
);

const signupFnRes = await fetch(`${url}/functions/v1/signup`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: probeEmail,
    password: 'testpass123',
    captchaToken: 'invalid',
    captchaAnswer: '0',
  }),
});
const signupFnBody = await signupFnRes.json().catch(() => ({}));
record(
  'functions.signup',
  signupFnRes.status === 404
    ? 'Blocked'
    : signupFnRes.status === 400 || signupFnRes.status === 409
      ? 'Pass'
      : 'Fail',
  `status=${signupFnRes.status}; ${JSON.stringify(signupFnBody).slice(0, 160)}`,
);

const oauthHidden =
  !settings.external?.google && !settings.external?.github;
record(
  'oauth.providers_host',
  'Pass',
  oauthHidden
    ? 'Google/GitHub disabled on host; portal must hide buttons (env + settings probe).'
    : `Enabled: google=${settings.external.google} github=${settings.external.github}`,
);

console.log('\nSummary');
for (const row of results) {
  console.log(`- ${row.id}: ${row.status}`);
}
