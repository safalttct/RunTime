/**
 * Resets a hosted Supabase Auth user password via Admin API.
 * Usage: node scripts/reset-admin-password.mjs <payload.json> <result.json>
 * Payload: { email, password, supabaseUrl, serviceRoleKey? }
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const [, , payloadPath, resultPath] = process.argv;

function writeResult(result) {
  writeFileSync(resultPath, `${JSON.stringify(result)}\n`, 'utf8');
}

function readServiceRoleKey() {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SERVICE_ROLE_KEY ||
    ''
  ).trim();
}

async function listUsers(supabaseUrl, serviceRoleKey, page) {
  const url = `${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=200`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.msg || body.message || body.error_description || `List users failed (${res.status})`);
  }
  return body.users ?? body ?? [];
}

async function updatePassword(supabaseUrl, serviceRoleKey, userId, password) {
  const url = `${supabaseUrl}/auth/v1/admin/users/${userId}`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ password, email_confirm: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.msg || body.message || body.error_description || `Update failed (${res.status})`);
  }
  return body;
}

try {
  const payload = JSON.parse(readFileSync(payloadPath, 'utf8'));
  try {
    unlinkSync(payloadPath);
  } catch {
    // ignore
  }

  const email = String(payload.email ?? '').trim().toLowerCase();
  const password = String(payload.password ?? '');
  const supabaseUrl = String(payload.supabaseUrl ?? '').replace(/\/$/, '');
  const serviceRoleKey = String(payload.serviceRoleKey ?? '').trim() || readServiceRoleKey();

  if (!email || !password || !supabaseUrl) {
    writeResult({ ok: false, error: 'Missing email, password, or Supabase URL.' });
    process.exit(1);
  }
  if (!serviceRoleKey) {
    writeResult({
      ok: false,
      error: 'Service role key required. Paste it in the form or set SUPABASE_SERVICE_ROLE_KEY.',
    });
    process.exit(1);
  }
  if (password.length < 8) {
    writeResult({ ok: false, error: 'Password must be at least 8 characters.' });
    process.exit(1);
  }

  let userId = null;
  for (let page = 1; page <= 20; page += 1) {
    const users = await listUsers(supabaseUrl, serviceRoleKey, page);
    const match = users.find((u) => (u.email ?? '').toLowerCase() === email);
    if (match) {
      userId = match.id;
      break;
    }
    if (!users.length || users.length < 200) {
      break;
    }
  }

  if (!userId) {
    writeResult({ ok: false, error: `No Auth user found for ${email}.` });
    process.exit(1);
  }

  await updatePassword(supabaseUrl, serviceRoleKey, userId, password);
  writeResult({ ok: true, email, userId });
  process.exit(0);
} catch (err) {
  writeResult({
    ok: false,
    error: err instanceof Error ? err.message : 'Unexpected reset failure.',
  });
  process.exit(1);
}
