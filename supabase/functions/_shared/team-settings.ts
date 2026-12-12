export interface TeamSettingsRow {
  portalIdleTimeoutMinutes: number;
  deviceSessionTtlHours: number;
  deviceInactiveHours: number;
  workRetentionMonths: number;
  pairingCodeTtlMinutes: number;
  reportTimeZone: string;
}

export const DEFAULT_TEAM_SETTINGS: TeamSettingsRow = {
  portalIdleTimeoutMinutes: 30,
  deviceSessionTtlHours: 12,
  deviceInactiveHours: 48,
  workRetentionMonths: 6,
  pairingCodeTtlMinutes: 10,
  reportTimeZone: 'Asia/Kolkata',
};

const TIME_ZONE_PATTERN = /^[A-Za-z0-9_+/-]{1,64}$/;

export function normalizeReportTimeZone(value: unknown): string {
  const zone = typeof value === 'string' ? value.trim() : '';
  if (!TIME_ZONE_PATTERN.test(zone)) {
    return DEFAULT_TEAM_SETTINGS.reportTimeZone;
  }
  try {
    Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_TEAM_SETTINGS.reportTimeZone;
  }
}

type AdminClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: string,
      ) => {
        maybeSingle: () => Promise<{
          data: Record<string, unknown> | null;
          error: { message?: string } | null;
        }>;
      };
    };
  };
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(n)));
}

const SETTINGS_COLUMNS =
  'portal_idle_timeout_minutes, device_session_ttl_hours, device_inactive_hours, work_retention_months, pairing_code_ttl_minutes, report_time_zone';
const SETTINGS_COLUMNS_WITHOUT_ZONE =
  'portal_idle_timeout_minutes, device_session_ttl_hours, device_inactive_hours, work_retention_months, pairing_code_ttl_minutes';

export async function loadTeamSettings(
  admin: AdminClient,
  teamId: string,
): Promise<TeamSettingsRow> {
  let { data, error } = await admin
    .from('team_settings')
    .select(SETTINGS_COLUMNS)
    .eq('team_id', teamId)
    .maybeSingle();

  if (error && /report_time_zone/i.test(error.message ?? '')) {
    const fallback = await admin
      .from('team_settings')
      .select(SETTINGS_COLUMNS_WITHOUT_ZONE)
      .eq('team_id', teamId)
      .maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }

  if (error || !data) {
    return { ...DEFAULT_TEAM_SETTINGS };
  }

  return {
    portalIdleTimeoutMinutes: clampInt(
      data.portal_idle_timeout_minutes,
      5,
      480,
      DEFAULT_TEAM_SETTINGS.portalIdleTimeoutMinutes,
    ),
    deviceSessionTtlHours: clampInt(
      data.device_session_ttl_hours,
      1,
      168,
      DEFAULT_TEAM_SETTINGS.deviceSessionTtlHours,
    ),
    deviceInactiveHours: clampInt(
      data.device_inactive_hours,
      1,
      720,
      DEFAULT_TEAM_SETTINGS.deviceInactiveHours,
    ),
    workRetentionMonths: clampInt(
      data.work_retention_months,
      1,
      24,
      DEFAULT_TEAM_SETTINGS.workRetentionMonths,
    ),
    pairingCodeTtlMinutes: clampInt(
      data.pairing_code_ttl_minutes,
      1,
      60,
      DEFAULT_TEAM_SETTINGS.pairingCodeTtlMinutes,
    ),
    reportTimeZone: normalizeReportTimeZone(data.report_time_zone),
  };
}

export function sessionExpiryIso(ttlHours: number, now = Date.now()): string {
  const hours = clampInt(ttlHours, 1, 168, DEFAULT_TEAM_SETTINGS.deviceSessionTtlHours);
  return new Date(now + hours * 60 * 60 * 1000).toISOString();
}
