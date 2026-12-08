import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { DeviceRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

@Component({
  selector: 'app-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, ButtonDirective, EmptyState, PageHeader, SectionCard],
  templateUrl: './devices.html',
})
export class DevicesPage implements OnInit {
  private readonly team = inject(TeamDataService);

  protected readonly devices = signal<DeviceRow[]>([]);
  protected readonly pairingCode = signal<string | null>(null);
  protected readonly pairingExpires = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected async reload(): Promise<void> {
    this.devices.set(await this.team.listDevices());
  }

  protected async createCode(): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    const result = await this.team.startPairing();
    this.busy.set(false);
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    this.pairingCode.set(result.code ?? null);
    this.pairingExpires.set(result.expiresAt ?? null);
    await this.reload();
  }

  protected async revoke(deviceId: string): Promise<void> {
    this.error.set(null);
    const { error } = await this.team.revokeDevice(deviceId);
    if (error) {
      this.error.set(error);
      return;
    }
    await this.reload();
  }
}
