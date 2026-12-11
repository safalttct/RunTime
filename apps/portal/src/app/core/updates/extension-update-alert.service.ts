import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { type DeviceRow, TeamDataService } from '../team/team-data.service';
import { PUBLISHED_EXTENSIONS } from './extension-catalog';
import {
  type DeviceForUpdate,
  type DeviceUpdateStatus,
  type UpdateNotice,
  buildUpdateNotices,
  classifyDevices,
  visibleNotices,
} from './extension-update-policy';

const DISMISSED_PREFIX = 'runtime:ext-update-dismissed:';

/** Maps a devices row to the policy input. Shared by the dashboard and the Devices page. */
export function toUpdateInput(device: DeviceRow): DeviceForUpdate {
  return {
    id: device.id,
    label: device.label,
    source: device.source,
    clientApp: device.clientApp,
    clientVersion: device.clientVersion,
    revokedAt: device.revokedAt,
  };
}

function readDismissed(userId: string): Set<string> {
  try {
    const raw = localStorage.getItem(`${DISMISSED_PREFIX}${userId}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeDismissed(userId: string, keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(`${DISMISSED_PREFIX}${userId}`, JSON.stringify([...keys]));
  } catch {
    // Storage can be unavailable (private mode or quota). The notice then simply shows again.
  }
}

/**
 * Member-only update notices for installed RunTime extensions.
 *
 * Notices come only from each device's reported client version compared with the latest
 * published version of the same plugin. Portal releases never create notices. Dismissals are
 * stored per member, per plugin, and per published version.
 */
@Injectable({ providedIn: 'root' })
export class ExtensionUpdateAlertService {
  private readonly auth = inject(AuthService);
  private readonly team = inject(TeamDataService);

  private readonly devices = signal<readonly DeviceRow[]>([]);
  private readonly dismissedKeys = signal<ReadonlySet<string>>(new Set());

  /** Statuses for every device, including revoked and unknown. */
  readonly statuses = computed<readonly DeviceUpdateStatus[]>(() =>
    classifyDevices(this.devices().map(toUpdateInput), PUBLISHED_EXTENSIONS),
  );

  /** Every outdated plugin, before dismissal. */
  readonly allNotices = computed<readonly UpdateNotice[]>(() => {
    if (!this.isMember()) {
      return [];
    }
    return buildUpdateNotices(this.statuses(), PUBLISHED_EXTENSIONS);
  });

  /** Notices the member has not dismissed. Shown in the single compact dashboard card. */
  readonly updates = computed<readonly UpdateNotice[]>(() =>
    visibleNotices(this.allNotices(), this.dismissedKeys()),
  );

  readonly hasUpdates = computed(() => this.updates().length > 0);

  /** Loads the member's devices and restores this user's dismissals. Safe to call repeatedly. */
  async refresh(): Promise<void> {
    const user = this.auth.user();
    if (!user || !this.isMember()) {
      this.devices.set([]);
      return;
    }
    this.dismissedKeys.set(readDismissed(user.id));
    const { devices } = await this.team.listOwnDevicesForUpdates();
    this.devices.set(devices);
  }

  /** Hides one plugin's notice for its current published version. Other plugins are unaffected. */
  dismiss(notice: UpdateNotice): void {
    const user = this.auth.user();
    if (!user) {
      return;
    }
    const next = new Set(this.dismissedKeys());
    next.add(notice.key);
    writeDismissed(user.id, next);
    this.dismissedKeys.set(next);
  }

  private isMember(): boolean {
    return this.auth.membership()?.role === 'member';
  }
}
