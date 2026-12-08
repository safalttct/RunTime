import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { PagedList } from '../../core/pagination/paged-list';
import { DeviceRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { LoadMore } from '../../shared/ui/load-more';
import { Skeleton } from '../../shared/ui/skeleton';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

@Component({
  selector: 'app-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, ButtonDirective, EmptyState, LoadMore, PageHeader, SectionCard, Skeleton],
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

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected async reload(): Promise<void> {
    await this.devicesList.reset();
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
}
