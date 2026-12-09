import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideLayers, LucideTimer, LucideTriangleExclamationPoint, LucideVideo } from '@lucide/angular';
import {
  ActivityAnalyticsService,
  MeetCallRow,
} from '../../core/analytics/activity-analytics.service';
import { formatPercent, share } from '../../core/analytics/dashboard-math';
import { AuthService } from '../../core/auth/auth.service';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import {
  ReportFilters,
  ReportPayload,
  ReportService,
  formatDuration,
} from '../../core/reports/report.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { DateRangePicker, DateRangeSelection, buildDateRangeSelection } from '../../shared/ui/date-range-picker';
import { FieldDirective } from '../../shared/ui/field.directive';
import { MetricCard } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { Skeleton } from '../../shared/ui/skeleton';
import { SkeletonShareList } from '../../shared/ui/skeleton-patterns';
import { DailyTimelineCard } from '../../shared/widgets/daily-timeline-card';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';

@Component({
  selector: 'app-member-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    ButtonDirective,
    DateRangePicker,
    DailyTimelineCard,
    FieldDirective,
    LucideLayers,
    LucideTimer,
    LucideTriangleExclamationPoint,
    LucideVideo,
    MetricCard,
    PageHeader,
    SectionCard,
    ShareList,
    Skeleton,
    SkeletonShareList,
  ],
  templateUrl: './member-reports.html',
})
export class MemberReportsPage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly auth = inject(AuthService);
  private readonly analytics = inject(ActivityAnalyticsService);

  protected readonly formatDuration = formatDuration;
  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly report = signal<ReportPayload | null>(null);
  protected readonly meetCalls = signal<MeetCallRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly assigning = signal(false);
  protected readonly exporting = signal(false);

  protected readonly projectShares = computed<ShareRow[]>(() => {
    const data = this.report();
    if (!data) {
      return [];
    }
    return data.projects.map((row) => {
      const fraction = share(row.combinedSeconds, data.combinedSeconds);
      return {
        label: row.projectName,
        share: fraction,
        detail: `${formatDuration(row.combinedSeconds)} · ${formatPercent(fraction)}`,
      };
    });
  });

  protected readonly meetCallRows = computed(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    return this.meetCalls().map((call) => ({
      ...call,
      projectName: call.projectId ? (names.get(call.projectId) ?? 'Project') : 'Unassigned',
    }));
  });

  protected readonly dateSelection = signal<DateRangeSelection>(buildDateRangeSelection('today'));

  protected filters: ReportFilters = {
    range: 'today',
    year: new Date().getFullYear(),
    source: 'all',
  };

  protected async onRangeChange(selection: DateRangeSelection): Promise<void> {
    this.dateSelection.set(selection);
    this.filters.range = selection.range;
    this.filters.year = selection.year;
    this.filters.from = selection.from;
    this.filters.to = selection.to;
    await this.load();
  }

  protected assignProjectId = '';
  protected assignFrom = '';
  protected assignTo = '';


  async ngOnInit(): Promise<void> {
    this.projects.set(await this.team.listProjects());
    await this.load();
  }

  protected async load(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    const result = await this.reports.fetchReport({
      ...this.filters,
      scope: 'self',
    });
    if (result.error) {
      this.busy.set(false);
      this.error.set(result.error);
      return;
    }
    this.report.set(result.data ?? null);

    const userId = this.auth.user()?.id;
    if (result.data && userId) {
      const meets = await this.analytics.meetCalls({
        ownerUserId: userId,
        sinceIso: new Date(result.data.from).toISOString(),
        untilIso: new Date(result.data.to).toISOString(),
      });
      this.meetCalls.set(meets.data);
      if (meets.error && !this.error()) {
        this.error.set(meets.error);
      }
    } else {
      this.meetCalls.set([]);
    }

    this.busy.set(false);
  }

  protected async export(format: 'xlsx' | 'pdf'): Promise<void> {
    this.exporting.set(true);
    this.error.set(null);
    const result = await this.reports.exportReport(
      { ...this.filters, scope: 'self' },
      format,
    );
    this.exporting.set(false);
    if (result.error) {
      this.error.set(result.error);
    }
  }

  protected async resolveUnassigned(): Promise<void> {
    if (this.assigning()) {
      return;
    }
    this.assigning.set(true);
    try {
      await this.assignTime();
    } finally {
      this.assigning.set(false);
    }
  }

  private async assignTime(): Promise<void> {
    this.error.set(null);
    if (!this.assignProjectId || !this.assignFrom || !this.assignTo) {
      this.error.set('Choose a project and time range to assign.');
      return;
    }
    const result = await this.reports.assignUnassigned({
      toProjectId: this.assignProjectId,
      startsAt: new Date(this.assignFrom).toISOString(),
      endsAt: new Date(this.assignTo).toISOString(),
    });
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    await this.load();
  }
}

