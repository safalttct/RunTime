import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideMonitorSmartphone, LucideTriangleExclamationPoint, LucideX } from '@lucide/angular';
import { relativeTime } from '../../core/analytics/dashboard-math';
import { formatQueueStatus } from '../../core/devices/connection-check';
import {
  TeamDataService,
  TeamDeviceRow,
  TeamDeviceStatus,
} from '../../core/team/team-data.service';
import { Avatar } from '../../shared/ui/avatar';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { FieldDirective } from '../../shared/ui/field.directive';
import { Skeleton } from '../../shared/ui/skeleton';
import { MetricCard } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type StatusFilter = 'all' | TeamDeviceStatus;

@Component({
  selector: 'app-admin-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    RouterLink,
    Avatar,
    ButtonDirective,
    EmptyState,
    FieldDirective,
    LucideMonitorSmartphone,
    Skeleton,
    LucideTriangleExclamationPoint,
    LucideX,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
  ],
  templateUrl: './devices.html',
})
export class AdminDevicesPage implements OnInit {
  private readonly team = inject(TeamDataService);

  protected readonly devices = signal<TeamDeviceRow[]>([]);
  protected readonly busy = signal(true);
  protected readonly actionBusy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal('');
  protected readonly statusFilter = signal<StatusFilter>('all');

  protected readonly statusOptions: readonly SegmentOption[] = [
    { value: 'all', label: 'All' },
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'revoked', label: 'Revoked' },
  ];

  protected readonly activeCount = computed(
    () => this.devices().filter((d) => d.status === 'active').length,
  );
  protected readonly inactiveCount = computed(
    () => this.devices().filter((d) => d.status === 'inactive').length,
  );
  protected readonly revokedCount = computed(
    () => this.devices().filter((d) => d.status === 'revoked').length,
  );

  protected readonly filtered = computed(() => {
    const q = this.filter().trim().toLowerCase();
    const status = this.statusFilter();
    return this.devices().filter((device) => {
      if (status !== 'all' && device.status !== status) {
        return false;
      }
      if (!q) {
        return true;
      }
      const haystack = [
        device.ownerName,
        device.label ?? '',
        device.source,
        device.status,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  });

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected setFilter(value: string): void {
    this.filter.set(value);
  }

  protected setStatusFilter(value: string): void {
    if (value === 'all' || value === 'active' || value === 'inactive' || value === 'revoked') {
      this.statusFilter.set(value);
    }
  }

  protected relative(iso: string | null): string {
    return iso ? relativeTime(iso) : 'Never';
  }

  protected queueLabel(device: TeamDeviceRow): string {
    return formatQueueStatus(device);
  }

  protected statusLabel(status: TeamDeviceStatus): string {
    if (status === 'active') {
      return 'Active';
    }
    if (status === 'inactive') {
      return 'Inactive';
    }
    return 'Revoked';
  }

  protected sourceLabel(source: 'editor' | 'meet'): string {
    return source === 'meet' ? 'Chrome · Meet' : 'Editor';
  }

  protected async reload(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    const result = await this.team.listTeamDevices();
    this.devices.set(result.devices);
    this.error.set(result.error);
    this.busy.set(false);
  }

  protected async revoke(device: TeamDeviceRow): Promise<void> {
    if (device.revokedAt || this.actionBusy()) {
      return;
    }
    this.actionBusy.set(true);
    this.error.set(null);
    const { error } = await this.team.revokeTeamDevice(device.id);
    this.actionBusy.set(false);
    if (error) {
      this.error.set(error);
      return;
    }
    await this.reload();
  }
}
