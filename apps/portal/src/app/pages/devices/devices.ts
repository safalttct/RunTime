import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { relativeTime } from '../../core/analytics/dashboard-math';
import {
  type ConnectionTarget,
  type DeviceConnectionCheck,
  evaluateDeviceConnection,
  formatQueueStatus,
} from '../../core/devices/connection-check';
import { PagedList } from '../../core/pagination/paged-list';
import { PUBLISHED_EXTENSIONS, SETUP_GUIDE_ANCHORS } from '../../core/updates/extension-catalog';
import {
  type DeviceUpdateStatus,
  type ExtensionTarget,
  classifyDevices,
} from '../../core/updates/extension-update-policy';
import { toUpdateInput } from '../../core/updates/extension-update-alert.service';
import { DeviceRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { LoadMore } from '../../shared/ui/load-more';
import { Skeleton } from '../../shared/ui/skeleton';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

const TARGET_LABELS: Record<ExtensionTarget, string> = {
  visual_studio: 'Visual Studio',
  android_studio: 'Android Studio',
  editor: 'VS Code / Cursor / Antigravity',
  chrome: 'Meet (Chrome, Edge, Brave, Opera, Yandex)',
};

export interface DeviceView {
  device: DeviceRow;
  status: DeviceUpdateStatus;
  targetLabel: string;
  guideAnchor: string;
}

@Component({
  selector: 'app-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, ButtonDirective, EmptyState, LoadMore, PageHeader, SectionCard, Skeleton],
  templateUrl: './devices.html',
})
export class DevicesPage implements OnInit {
  private readonly team = inject(TeamDataService);

  protected readonly devicesList = new PagedList<DeviceRow>((cursor) => this.team.listDevicesPage(cursor));
  protected readonly pairingCode = signal<string | null>(null);
  protected readonly pairingExpires = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly error = computed(() => this.actionError() ?? this.devicesList.error());
  protected readonly busy = signal(false);
  protected readonly revokingId = signal<string | null>(null);
  protected readonly showSetupCheck = signal(false);
  protected readonly checkingSetup = signal(false);
  protected readonly checkedAt = signal<string | null>(null);

  private readonly latestVersionMap = new Map<ConnectionTarget, string>(
    PUBLISHED_EXTENSIONS.map((item) => [item.target, item.version] as const),
  );

  protected queueLabel(device: DeviceRow): string {
    return formatQueueStatus(device);
  }

  protected readonly connectionChecks = computed<DeviceConnectionCheck[]>(() => {
    const now = Date.now();
    return this.devicesList
      .items()
      .filter((d) => !d.revokedAt)
      .map((d) =>
        evaluateDeviceConnection(
          {
            id: d.id,
            label: d.label,
            source: d.source,
            clientApp: d.clientApp,
            clientVersion: d.clientVersion,
            createdAt: d.createdAt,
            revokedAt: d.revokedAt,
            lastActivityAt: d.lastActivityAt,
            lastProjectId: d.lastProjectId,
            lastProjectName: d.lastProjectName,
            queueDepth: d.queueDepth,
            oldestQueuedAt: d.oldestQueuedAt,
            queueAuthBlocked: d.queueAuthBlocked,
            queueReportedAt: d.queueReportedAt,
          },
          this.latestVersionMap,
          now,
        ),
      );
  });

  /** Current devices first; revoked devices are listed separately and collapsed. */
  private readonly views = computed<DeviceView[]>(() => {
    const devices = this.devicesList.items();
    const statuses = new Map(
      classifyDevices(devices.map(toUpdateInput), PUBLISHED_EXTENSIONS).map((s) => [s.deviceId, s] as const),
    );
    return devices.flatMap((device) => {
      const status = statuses.get(device.id);
      if (!status) {
        return [];
      }
      return [
        {
          device,
          status,
          targetLabel: TARGET_LABELS[status.target],
          guideAnchor: SETUP_GUIDE_ANCHORS[status.target],
        },
      ];
    });
  });

  protected readonly activeViews = computed(() => this.views().filter((v) => !v.device.revokedAt));
  protected readonly revokedViews = computed(() => this.views().filter((v) => v.device.revokedAt));

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected async reload(): Promise<void> {
    await this.devicesList.reset();
  }

  protected async runSetupCheck(): Promise<void> {
    this.showSetupCheck.set(true);
    this.checkingSetup.set(true);
    try {
      await this.reload();
      this.checkedAt.set(new Date().toISOString());
    } finally {
      this.checkingSetup.set(false);
    }
  }

  protected async createCode(): Promise<void> {
    this.actionError.set(null);
    this.busy.set(true);
    const result = await this.team.startPairing();
    this.busy.set(false);
    if (result.error) {
      this.actionError.set(result.error);
      return;
    }
    this.pairingCode.set(result.code ?? null);
    this.pairingExpires.set(result.expiresAt ?? null);
    await this.reload();
  }

  protected async revoke(deviceId: string): Promise<void> {
    if (this.revokingId() !== null) {
      return;
    }
    this.actionError.set(null);
    this.revokingId.set(deviceId);
    try {
      const { error } = await this.team.revokeDevice(deviceId);
      if (error) {
        this.actionError.set(error);
        return;
      }
      await this.reload();
    } finally {
      this.revokingId.set(null);
    }
  }

  protected lastSynced(iso: string | null): string {
    return iso ? relativeTime(iso) : 'Waiting for first activity';
  }

  protected statusText(status: DeviceUpdateStatus): string {
    switch (status.state) {
      case 'current':
        return `Up to date (${status.installedVersion})`;
      case 'update-available':
        return `Update available: ${status.latestVersion}`;
      case 'unknown':
        return `Installed version unknown. Latest available: ${status.latestVersion}`;
      case 'revoked':
        return 'Revoked';
    }
  }

  protected installedText(status: DeviceUpdateStatus): string {
    return status.installedVersion ? `Version ${status.installedVersion} reported at pairing` : 'Version not reported';
  }
}
