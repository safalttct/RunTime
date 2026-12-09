import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideLayers, LucideTimer, LucideTriangleExclamationPoint, LucideVideo } from '@lucide/angular';
import {
  ActivityAnalyticsService,
  MeetCallRow,
} from '../../core/analytics/activity-analytics.service';
import { formatPercent, share } from '../../core/analytics/dashboard-math';
import {
  ProjectRow,
  TeamDataService,
  TeamMemberRow,
} from '../../core/team/team-data.service';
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
  selector: 'app-admin-reports',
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
  templateUrl: './admin-reports.html',
})
export class AdminReportsPage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly analytics = inject(ActivityAnalyticsService);

  protected readonly formatDuration = formatDuration;
  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly members = signal<TeamMemberRow[]>([]);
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

  protected readonly contributorShares = computed<ShareRow[]>(() => {
    const data = this.report();
    if (!data) {
      return [];
    }
    return (data.contributors ?? []).map((row) => {
      const fraction = share(row.combinedSeconds, data.combinedSeconds);
      return {
        label: row.displayName,
        share: fraction,
        detail: `${formatDuration(row.combinedSeconds)} · ${formatPercent(fraction)}`,
      };
    });
  });

  protected readonly meetCallRows = computed(() => {
    const projectNames = new Map(this.projects().map((project) => [project.id, project.name]));
    const memberNames = new Map(
      this.members().map((member) => [member.userId, member.displayName?.trim() || 'Unnamed member']),
    );
    return this.meetCalls().map((call) => ({
      ...call,
      projectName: call.projectId ? (projectNames.get(call.projectId) ?? 'Project') : 'Unassigned',
      memberName: memberNames.get(call.ownerUserId) ?? 'Team member',
    }));
  });

  protected readonly dateSelection = signal<DateRangeSelection>(buildDateRangeSelection('today'));
  protected readonly assignSuccess = signal<string | null>(null);

  protected filters: ReportFilters = {
    range: 'today',
    year: new Date().getFullYear(),
    source: 'all',
    memberUserId: '',
  };

  protected assignMemberId = '';
  protected assignProjectId = '';
  protected assignFrom = '';
  protected assignTo = '';

  protected async onRangeChange(selection: DateRangeSelection): Promise<void> {
    this.dateSelection.set(selection);
    this.filters.range = selection.range;
    this.filters.year = selection.year;
    this.filters.from = selection.from;
    this.filters.to = selection.to;
    await this.load();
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
    this.assignSuccess.set(null);
    if (!this.assignMemberId || !this.assignProjectId || !this.assignFrom || !this.assignTo) {
      this.error.set('Choose a member, project, and time range to assign.');
      return;
    }
    const result = await this.reports.assignUnassigned({
      ownerUserId: this.assignMemberId,
      toProjectId: this.assignProjectId,
      startsAt: new Date(this.assignFrom).toISOString(),
      endsAt: new Date(this.assignTo).toISOString(),
      reason: 'Admin unassigned triage',
    });
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    this.assignSuccess.set('Unassigned time assigned. Totals refreshed.');
    await this.load();
  }

  async ngOnInit(): Promise<void> {
    this.projects.set(await this.team.listProjects());
    this.members.set(await this.team.listMembers());
    await this.load();
  }

  protected async load(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    const memberUserId = this.filters.memberUserId || undefined;
    const result = await this.reports.fetchReport({
      ...this.filters,
      scope: 'team',
      memberUserId,
    });
    if (result.error) {
      this.busy.set(false);
      this.error.set(result.error);
      return;
    }
    this.report.set(result.data ?? null);

    if (result.data) {
      const meets = await this.analytics.meetCalls({
        ownerUserId: memberUserId,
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
      {
        ...this.filters,
        scope: 'team',
        memberUserId: this.filters.memberUserId || undefined,
      },
      format,
    );
    this.exporting.set(false);
    if (result.error) {
      this.error.set(result.error);
    }
  }
}
