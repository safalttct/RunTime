import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  authenticateDeviceToken,
  type DeviceAuthAdminClient,
} from '../../../supabase/functions/_shared/device-auth.ts';
import { randomToken, sha256Hex } from '../../../supabase/functions/_shared/hash.ts';
import { loadTeamSettings } from '../../../supabase/functions/_shared/team-settings.ts';
import {
  clampPortalIdleTimeoutMinutes,
  isPortalIdleExpired,
  portalIdleTimeoutMs,
} from '../src/app/core/auth/portal-idle.ts';

interface FakeDeviceRow {
  id: string;
  owner_user_id: string;
  team_id: string;
  source: 'editor' | 'meet';
  client_app: string | null;
  token_hash: string;
  revoked_at: string | null;
  created_at: string;
}

interface FakeMembershipRow {
  user_id: string;
  team_id: string;
}

interface FakePairingCodeRow {
  code: string;
  user_id: string;
  expires_at: string;
  used_at: string | null;
}

class InMemoryBackend {
  devices: FakeDeviceRow[] = [];
  memberships: FakeMembershipRow[] = [];
  pairingCodes: FakePairingCodeRow[] = [];
  settingsByTeam = new Map<string, Record<string, unknown>>();
  nowMs: number;

  constructor(startIso = '2026-12-01T09:00:00.000Z') {
    this.nowMs = Date.parse(startIso);
  }

  advanceHours(hours: number): void {
    this.nowMs += hours * 60 * 60 * 1000;
  }

  advanceMinutes(minutes: number): void {
    this.nowMs += minutes * 60 * 1000;
  }

  adminClient(): DeviceAuthAdminClient {
    return {
      from: (table: string) => ({
        select: (_columns: string) => ({
          eq: (col1: string, val1: string) => {
            const filter1 = (): Record<string, unknown>[] => {
              if (table === 'devices') {
                return this.devices.filter((d) => String((d as unknown as Record<string, unknown>)[col1]) === val1) as unknown as Record<string, unknown>[];
              }
              if (table === 'team_memberships') {
                return this.memberships.filter((m) => String((m as unknown as Record<string, unknown>)[col1]) === val1) as unknown as Record<string, unknown>[];
              }
              if (table === 'team_settings') {
                const row = this.settingsByTeam.get(val1);
                return row ? [row] : [];
              }
              return [];
            };
            return {
              maybeSingle: async () => ({
                data: filter1()[0] ?? null,
                error: null,
              }),
              eq: (col2: string, val2: string) => ({
                maybeSingle: async () => ({
                  data: filter1().find((r) => String(r[col2]) === val2) ?? null,
                  error: null,
                }),
              }),
            };
          },
        }),
      }),
    };
  }

  async createPairingCode(userId: string, ttlMinutes: number): Promise<FakePairingCodeRow> {
    const row: FakePairingCodeRow = {
      code: 'ABC123',
      user_id: userId,
      expires_at: new Date(this.nowMs + ttlMinutes * 60 * 1000).toISOString(),
      used_at: null,
    };
    this.pairingCodes.push(row);
    return row;
  }

  async completePairing(
    code: string,
    teamId: string,
    source: 'editor' | 'meet' = 'editor',
  ): Promise<{ ok: true; token: string; device: FakeDeviceRow } | { ok: false; error: string }> {
    const nowIso = new Date(this.nowMs).toISOString();
    const row = this.pairingCodes.find(
      (c) => c.code === code && c.used_at === null && c.expires_at > nowIso,
    );
    if (!row) {
      return { ok: false, error: 'Pairing code is invalid, expired, or already used.' };
    }
    row.used_at = nowIso;
    const token = randomToken(32);
    const device: FakeDeviceRow = {
      id: `dev-${this.devices.length + 1}`,
      owner_user_id: row.user_id,
      team_id: teamId,
      source,
      client_app: source === 'meet' ? 'chrome_meet' : 'cursor',
      token_hash: await sha256Hex(token),
      revoked_at: null,
      created_at: nowIso,
    };
    this.devices.push(device);
    return { ok: true, token, device };
  }
}

test('AT-1: existing and newly paired devices stay authorized past 168 hours', async () => {
  const backend = new InMemoryBackend('2026-12-01T09:00:00.000Z');
  backend.memberships.push({ user_id: 'user-1', team_id: 'team-1' });

  // Existing device paired 10 days earlier under the old 12h / 168h rule.
  const legacyToken = randomToken(32);
  backend.devices.push({
    id: 'dev-legacy',
    owner_user_id: 'user-1',
    team_id: 'team-1',
    source: 'editor',
    client_app: 'vscode',
    token_hash: await sha256Hex(legacyToken),
    revoked_at: null,
    created_at: '2026-11-20T09:00:00.000Z',
  });

  // Newly paired device.
  await backend.createPairingCode('user-1', 10);
  const paired = await backend.completePairing('ABC123', 'team-1', 'editor');
  assert.equal(paired.ok, true);
  if (!paired.ok) return;

  // Advance clock beyond 168 hours (e.g. 240 hours = 10 days).
  backend.advanceHours(240);

  const legacyAuth = await authenticateDeviceToken(backend.adminClient(), legacyToken);
  assert.equal(legacyAuth.ok, true);
  if (legacyAuth.ok) {
    assert.equal(legacyAuth.device.id, 'dev-legacy');
  }

  const newAuth = await authenticateDeviceToken(backend.adminClient(), paired.token);
  assert.equal(newAuth.ok, true);
  if (newAuth.ok) {
    assert.equal(newAuth.device.id, paired.device.id);
  }
});

test('AT-2: portal idle timeout signs out only the website while paired plugins keep syncing', async () => {
  const backend = new InMemoryBackend('2026-12-10T09:00:00.000Z');
  backend.memberships.push({ user_id: 'user-1', team_id: 'team-1' });
  // Existing DB row still contains legacy device_session_ttl_hours column — must read cleanly.
  backend.settingsByTeam.set('team-1', {
    portal_idle_timeout_minutes: 30,
    device_session_ttl_hours: 12,
    device_inactive_hours: 48,
    work_retention_months: 6,
    pairing_code_ttl_minutes: 10,
    report_time_zone: 'Asia/Kolkata',
  });

  const settings = await loadTeamSettings(backend.adminClient(), 'team-1');
  assert.equal(settings.portalIdleTimeoutMinutes, 30);
  assert.equal('deviceSessionTtlHours' in settings, false);

  const pluginToken = randomToken(32);
  backend.devices.push({
    id: 'dev-1',
    owner_user_id: 'user-1',
    team_id: 'team-1',
    source: 'editor',
    client_app: 'cursor',
    token_hash: await sha256Hex(pluginToken),
    revoked_at: null,
    created_at: new Date(backend.nowMs).toISOString(),
  });

  const lastPortalActivityMs = backend.nowMs;
  const timeoutMs = portalIdleTimeoutMs(settings.portalIdleTimeoutMinutes);

  // 29 minutes: portal still active.
  backend.advanceMinutes(29);
  assert.equal(isPortalIdleExpired(lastPortalActivityMs, backend.nowMs, timeoutMs), false);

  // 31 minutes: portal idle timeout expires (signs out website & redirects to /login).
  backend.advanceMinutes(2);
  assert.equal(isPortalIdleExpired(lastPortalActivityMs, backend.nowMs, timeoutMs), true);
  assert.equal(clampPortalIdleTimeoutMinutes(2), 5);
  assert.equal(clampPortalIdleTimeoutMinutes(999), 480);

  // Paired plugin continues syncing with accepted events even after portal sign-out.
  const pluginAuth = await authenticateDeviceToken(backend.adminClient(), pluginToken);
  assert.equal(pluginAuth.ok, true);
});

test('AT-3: unused pairing code expires on schedule; device paired before expiry keeps working', async () => {
  const backend = new InMemoryBackend('2026-12-10T09:00:00.000Z');
  backend.memberships.push({ user_id: 'user-1', team_id: 'team-1' });

  // Code 1: unused, expires after 10 minutes.
  await backend.createPairingCode('user-1', 10);
  backend.advanceMinutes(11);
  const expiredAttempt = await backend.completePairing('ABC123', 'team-1', 'editor');
  assert.equal(expiredAttempt.ok, false);

  // Code 2: paired at minute 5 (before 10-minute expiry).
  const code2: FakePairingCodeRow = {
    code: 'XYZ789',
    user_id: 'user-1',
    expires_at: new Date(backend.nowMs + 10 * 60 * 1000).toISOString(),
    used_at: null,
  };
  backend.pairingCodes.push(code2);
  backend.advanceMinutes(5);
  const paired = await backend.completePairing('XYZ789', 'team-1', 'meet');
  assert.equal(paired.ok, true);
  if (!paired.ok) return;

  // Code 2 cannot be reused.
  const replay = await backend.completePairing('XYZ789', 'team-1', 'meet');
  assert.equal(replay.ok, false);

  // Advance well past pairing code expiry AND past 168 hours: device stays authorized.
  backend.advanceHours(200);
  const auth = await authenticateDeviceToken(backend.adminClient(), paired.token);
  assert.equal(auth.ok, true);
});

test('AT-4: device revocation (401) and team membership removal (403) reject the next request', async () => {
  const backend = new InMemoryBackend('2026-12-10T09:00:00.000Z');
  backend.memberships.push({ user_id: 'user-1', team_id: 'team-1' });
  backend.memberships.push({ user_id: 'user-2', team_id: 'team-1' });

  const token1 = randomToken(32);
  const token2 = randomToken(32);
  backend.devices.push(
    {
      id: 'dev-1',
      owner_user_id: 'user-1',
      team_id: 'team-1',
      source: 'editor',
      client_app: 'cursor',
      token_hash: await sha256Hex(token1),
      revoked_at: null,
      created_at: new Date(backend.nowMs).toISOString(),
    },
    {
      id: 'dev-2',
      owner_user_id: 'user-2',
      team_id: 'team-1',
      source: 'meet',
      client_app: 'chrome_meet',
      token_hash: await sha256Hex(token2),
      revoked_at: null,
      created_at: new Date(backend.nowMs).toISOString(),
    },
  );

  // Both authorized initially.
  assert.equal((await authenticateDeviceToken(backend.adminClient(), token1)).ok, true);
  assert.equal((await authenticateDeviceToken(backend.adminClient(), token2)).ok, true);

  // Revoke device 1 -> next request rejected with 401.
  backend.devices[0].revoked_at = new Date(backend.nowMs).toISOString();
  const revokedRes = await authenticateDeviceToken(backend.adminClient(), token1);
  assert.equal(revokedRes.ok, false);
  if (!revokedRes.ok) {
    assert.equal(revokedRes.status, 401);
  }

  // Remove user-2 from team -> next request rejected with 403 even though device is not revoked.
  backend.memberships = backend.memberships.filter((m) => m.user_id !== 'user-2');
  const removedRes = await authenticateDeviceToken(backend.adminClient(), token2);
  assert.equal(removedRes.ok, false);
  if (!removedRes.ok) {
    assert.equal(removedRes.status, 403);
  }
});

test('AT-5: portal Admin Settings UI and Chrome/Editor sources have no fixed device TTL', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const settingsHtml = fs.readFileSync(
    path.resolve(here, '../src/app/pages/admin/settings.html'),
    'utf8',
  );
  assert.equal(settingsHtml.includes('Device session TTL'), false);
  assert.equal(settingsHtml.includes('Portal idle timeout (minutes)'), true);
  assert.equal(settingsHtml.includes('Plugin pairing'), true);
  assert.equal(
    settingsHtml.includes(
      'How long a one-time pairing code is valid. Paired plugins stay connected until you sign out or revoke the device.',
    ),
    true,
  );

  const authService = fs.readFileSync(
    path.resolve(here, '../src/app/core/auth/auth.service.ts'),
    'utf8',
  );
  assert.match(authService, /checkIdleTimeout[\s\S]*navigateByUrl\('\/login'\)/);
});
