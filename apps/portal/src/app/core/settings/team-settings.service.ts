import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';

export interface TeamSettings {
  portalIdleTimeoutMinutes: number;
  deviceSessionTtlHours: number;
  deviceInactiveHours: number;
  workRetentionMonths: number;
  pairingCodeTtlMinutes: number;
  updatedAt: string | null;
}

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  portalIdleTimeoutMinutes: 30,
  deviceSessionTtlHours: 12,
  deviceInactiveHours: 48,
  workRetentionMonths: 6,
  pairingCodeTtlMinutes: 10,
  updatedAt: null,
};

interface TeamSettingsRow {
  portal_idle_timeout_minutes: number;
  device_session_ttl_hours: number;
  device_inactive_hours: number;
  work_retention_months: number;
  pairing_code_ttl_minutes: number;
  updated_at: string | null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function mapRow(row: TeamSettingsRow): TeamSettings {
  return {
    portalIdleTimeoutMinutes: clamp(row.portal_idle_timeout_minutes, 5, 480),
    deviceSessionTtlHours: clamp(row.device_session_ttl_hours, 1, 168),
    deviceInactiveHours: clamp(row.device_inactive_hours, 1, 720),
    workRetentionMonths: clamp(row.work_retention_months, 1, 24),
    pairingCodeTtlMinutes: clamp(row.pairing_code_ttl_minutes, 1, 60),
    updatedAt: row.updated_at,
  };
}

@Injectable({ providedIn: 'root' })
export class TeamSettingsService {
  private readonly auth = inject(AuthService);
  private loadPromise: Promise<TeamSettings> | null = null;

  readonly settings = signal<TeamSettings>({ ...DEFAULT_TEAM_SETTINGS });
  readonly loaded = signal(false);

  /** Loads (or returns cached) team settings and applies portal idle timeout. */
  async ensureLoaded(force = false): Promise<TeamSettings> {
    if (!force && this.loaded() && this.loadPromise === null) {
      return this.settings();
    }
    if (!force && this.loadPromise) {
      return this.loadPromise;
    }

    this.loadPromise = this.fetchSettings();
    try {
      return await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
  }

  async save(next: Omit<TeamSettings, 'updatedAt'>): Promise<{ ok: true } | { ok: false; error: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { ok: false, error: 'Sign in required.' };
    }
    if (membership.role !== 'admin') {
      return { ok: false, error: 'Only team admins can change settings.' };
    }

    const payload = {
      portal_idle_timeout_minutes: clamp(next.portalIdleTimeoutMinutes, 5, 480),
      device_session_ttl_hours: clamp(next.deviceSessionTtlHours, 1, 168),
      device_inactive_hours: clamp(next.deviceInactiveHours, 1, 720),
      work_retention_months: clamp(next.workRetentionMonths, 1, 24),
      pairing_code_ttl_minutes: clamp(next.pairingCodeTtlMinutes, 1, 60),
      updated_by: this.auth.user()?.id ?? null,
    };

    const { data, error } = await client
      .from('team_settings')
      .update(payload)
      .eq('team_id', membership.teamId)
      .select(
        'portal_idle_timeout_minutes, device_session_ttl_hours, device_inactive_hours, work_retention_months, pairing_code_ttl_minutes, updated_at',
      )
      .maybeSingle();

    if (error || !data) {
      return { ok: false, error: error?.message ?? 'Could not save settings.' };
    }

    const mapped = mapRow(data as TeamSettingsRow);
    this.settings.set(mapped);
    this.loaded.set(true);
    this.auth.setPortalIdleTimeoutMinutes(mapped.portalIdleTimeoutMinutes);
    return { ok: true };
  }

  private async fetchSettings(): Promise<TeamSettings> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      const fallback = { ...DEFAULT_TEAM_SETTINGS };
      this.settings.set(fallback);
      this.auth.setPortalIdleTimeoutMinutes(fallback.portalIdleTimeoutMinutes);
      this.loaded.set(false);
      return fallback;
    }

    const { data, error } = await client
      .from('team_settings')
      .select(
        'portal_idle_timeout_minutes, device_session_ttl_hours, device_inactive_hours, work_retention_months, pairing_code_ttl_minutes, updated_at',
      )
      .eq('team_id', membership.teamId)
      .maybeSingle();

    if (error || !data) {
      if (error) {
        console.error('team_settings load failed', error);
      }
      const fallback = { ...DEFAULT_TEAM_SETTINGS };
      this.settings.set(fallback);
      this.auth.setPortalIdleTimeoutMinutes(fallback.portalIdleTimeoutMinutes);
      this.loaded.set(true);
      return fallback;
    }

    const mapped = mapRow(data as TeamSettingsRow);
    this.settings.set(mapped);
    this.auth.setPortalIdleTimeoutMinutes(mapped.portalIdleTimeoutMinutes);
    this.loaded.set(true);
    return mapped;
  }
}
