import { sha256Hex } from './hash.ts';

export interface AuthenticatedDevice {
  id: string;
  owner_user_id: string;
  team_id: string;
  source: string;
  client_app: string | null;
  revoked_at: string | null;
}

export type DeviceAuthResult =
  | { ok: true; device: AuthenticatedDevice }
  | { ok: false; status: 401 | 403 | 500; error: string };

type QueryBuilder = {
  select: (columns: string) => {
    eq: (
      col1: string,
      val1: string,
    ) => {
      maybeSingle: () => Promise<{
        data: Record<string, unknown> | null;
        error: { message?: string } | null;
      }>;
      eq: (
        col2: string,
        val2: string,
      ) => {
        maybeSingle: () => Promise<{
          data: Record<string, unknown> | null;
          error: { message?: string } | null;
        }>;
      };
    };
  };
};

export interface DeviceAuthAdminClient {
  from: (table: string) => QueryBuilder;
}

/**
 * Authenticates a durable plugin device token against `devices` and `team_memberships`.
 *
 * - Device tokens have no fixed time-based TTL; paired plugins stay connected across
 *   days, restarts, updates, and portal idle sign-outs.
 * - Revoked devices (`revoked_at IS NOT NULL`) are rejected with 401.
 * - Devices whose owner no longer belongs to the device's team are rejected with 403.
 */
export async function authenticateDeviceToken(
  admin: DeviceAuthAdminClient,
  token: string,
  opts?: { errorMessage?: string; hashToken?: (raw: string) => Promise<string> },
): Promise<DeviceAuthResult> {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  const hashFn = opts?.hashToken ?? sha256Hex;
  const tokenHash = await hashFn(trimmed);

  const { data: deviceRow, error: deviceError } = await admin
    .from('devices')
    .select('id, owner_user_id, team_id, source, client_app, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (deviceError) {
    console.error(deviceError);
    return { ok: false, status: 500, error: opts?.errorMessage ?? 'Authentication failed.' };
  }
  if (!deviceRow || deviceRow.revoked_at) {
    return { ok: false, status: 401, error: 'Invalid or revoked device token.' };
  }

  const device: AuthenticatedDevice = {
    id: String(deviceRow.id),
    owner_user_id: String(deviceRow.owner_user_id),
    team_id: String(deviceRow.team_id),
    source: String(deviceRow.source ?? ''),
    client_app: typeof deviceRow.client_app === 'string' ? deviceRow.client_app : null,
    revoked_at: null,
  };

  const { data: membership, error: membershipError } = await admin
    .from('team_memberships')
    .select('team_id')
    .eq('user_id', device.owner_user_id)
    .eq('team_id', device.team_id)
    .maybeSingle();

  if (membershipError) {
    console.error(membershipError);
    return { ok: false, status: 500, error: opts?.errorMessage ?? 'Authentication failed.' };
  }
  if (!membership) {
    return { ok: false, status: 403, error: 'Team membership revoked.' };
  }

  return { ok: true, device };
}
