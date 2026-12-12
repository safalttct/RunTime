import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideSave } from '@lucide/angular';
import {
  DEFAULT_TEAM_SETTINGS,
  REPORT_TIME_ZONES,
  TeamSettings,
  TeamSettingsService,
} from '../../core/settings/team-settings.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { FieldDirective } from '../../shared/ui/field.directive';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { Skeleton } from '../../shared/ui/skeleton';

@Component({
  selector: 'app-admin-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    ButtonDirective,
    FieldDirective,
    LucideSave,
    PageHeader,
    SectionCard,
    Skeleton,
  ],
  templateUrl: './settings.html',
})
export class AdminSettingsPage implements OnInit {
  private readonly teamSettings = inject(TeamSettingsService);

  protected readonly busy = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly savedMessage = signal<string | null>(null);

  protected readonly portalIdleTimeoutMinutes = signal(DEFAULT_TEAM_SETTINGS.portalIdleTimeoutMinutes);
  protected readonly deviceSessionTtlHours = signal(DEFAULT_TEAM_SETTINGS.deviceSessionTtlHours);
  protected readonly deviceInactiveHours = signal(DEFAULT_TEAM_SETTINGS.deviceInactiveHours);
  protected readonly workRetentionMonths = signal(DEFAULT_TEAM_SETTINGS.workRetentionMonths);
  protected readonly pairingCodeTtlMinutes = signal(DEFAULT_TEAM_SETTINGS.pairingCodeTtlMinutes);
  protected readonly reportTimeZone = signal(DEFAULT_TEAM_SETTINGS.reportTimeZone);
  protected readonly timeZones = REPORT_TIME_ZONES;
  protected readonly updatedAt = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const settings = await this.teamSettings.ensureLoaded(true);
      this.applyForm(settings);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load settings.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(): Promise<void> {
    this.saving.set(true);
    this.error.set(null);
    this.savedMessage.set(null);
    const result = await this.teamSettings.save({
      portalIdleTimeoutMinutes: this.portalIdleTimeoutMinutes(),
      deviceSessionTtlHours: this.deviceSessionTtlHours(),
      deviceInactiveHours: this.deviceInactiveHours(),
      workRetentionMonths: this.workRetentionMonths(),
      pairingCodeTtlMinutes: this.pairingCodeTtlMinutes(),
      reportTimeZone: this.reportTimeZone(),
    });
    this.saving.set(false);
    if (!result.ok) {
      this.error.set(result.error);
      return;
    }
    this.applyForm(this.teamSettings.settings());
    this.savedMessage.set('Settings saved. Portal idle timeout applies immediately; device session TTL applies on the next Sign in / pair.');
  }

  protected resetDefaults(): void {
    this.applyForm({ ...DEFAULT_TEAM_SETTINGS });
    this.savedMessage.set(null);
  }

  private applyForm(settings: TeamSettings): void {
    this.portalIdleTimeoutMinutes.set(settings.portalIdleTimeoutMinutes);
    this.deviceSessionTtlHours.set(settings.deviceSessionTtlHours);
    this.deviceInactiveHours.set(settings.deviceInactiveHours);
    this.workRetentionMonths.set(settings.workRetentionMonths);
    this.pairingCodeTtlMinutes.set(settings.pairingCodeTtlMinutes);
    this.reportTimeZone.set(settings.reportTimeZone);
    this.updatedAt.set(settings.updatedAt);
  }
}
