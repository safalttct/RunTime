import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideMonitorSmartphone, LucideTriangleExclamationPoint, LucideX } from '@lucide/angular';
import { relativeTime } from '../../core/analytics/dashboard-math';
import { PagedList } from '../../core/pagination/paged-list';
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
import { LoadMore } from '../../shared/ui/load-more';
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
    LoadMore,
    LucideTriangleExclamationPoint,
    LucideX,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
  ],
  templateUrl: './devices.html',
})
export class AdminDevicesPage implements OnInit, OnDestroy {
  private readonly team = inject(TeamDataService);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly deviceList = new PagedList<TeamDeviceRow>((cursor) =>
    this.team.listTeamDevicesPage(cursor, {
      status: this.statusFilter(),
      search: this.filter().trim(),
    }),
  );
  protected readonly actionBusy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal('');
  protected readonly statusFilter = signal<StatusFilter>('all');
  protected readonly countsReady = signal(false);
  protected readonly statusCounts = signal({ active: 0, inactive: 0, revoked: 0 });

  protected readonly statusOptions: readonly SegmentOption[] = [
    { value: 'all', label: 'All' },
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'revoked', label: 'Revoked' },
  ];

  protected readonly alertMessage = computed(() => this.error() ?? this.deviceList.error());
  protected readonly activeCount = computed(() => this.statusCounts().active);
  protected readonly inactiveCount = computed(() => this.statusCounts().inactive);
  protected readonly revokedCount = computed(() => this.statusCounts().revoked);
  protected readonly listDescription = computed(() => {
    if (this.deviceList.loading() && this.deviceList.items().length === 0) {
      return 'Loading…';
    }
    const shown = this.deviceList.items().length;
    return this.deviceList.hasMore() ? `Showing ${shown}` : `${shown} devices`;
  });

  async ngOnInit(): Promise<void> {
    void this.loadCounts();
    await this.deviceList.reset();
  }

  ngOnDestroy(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
  }

  protected setFilter(value: string): void {
    this.filter.set(value);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      void this.deviceList.reset();
    }, 250);
  }

  protected setStatusFilter(value: string): void {
    if (value === 'all' || value === 'active' || value === 'inactive' || value === 'revoked') {
      this.statusFilter.set(value);
      void this.deviceList.reset();
    }
  }

  protected relative(iso: string | null): string {
    return iso ? relativeTime(iso) : 'Never';
  }

  protected queueLabel(device: TeamDeviceRow): string {
    return formatQueueStatus(device);
  }

  protected sourceLabel(source: 'editor' | 'meet'): string {
    return source === 'meet' ? 'Chrome · Meet' : 'Editor';
  }

  protected async reload(): Promise<void> {
    void this.loadCounts();
    await this.deviceList.reset();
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

  private async loadCounts(): Promise<void> {
    const counts = await this.team.countTeamDeviceStatuses();
    if (!counts.error) {
      this.statusCounts.set({ active: counts.active, inactive: counts.inactive, revoked: counts.revoked });
    }
    this.countsReady.set(true);
  }
}
