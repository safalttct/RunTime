import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideLayers, LucideTimer, LucideTriangleExclamationPoint, LucideVideo } from '@lucide/angular';
import {
  ActivityAnalyticsService,
  MeetCallRow,
} from '../../core/analytics/activity-analytics.service';
import { formatPercent, hintForDuplicateLabels, share, ymdInReportZone } from '../../core/analytics/dashboard-math';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import {
  type ProjectEffortWeek,
  buildProjectEffortTrend,
} from '../../core/reports/manual-overlap';
import { recentIstWeeks } from '../../core/reports/weekly-summary';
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
import { BrowsingActivitiesCard } from '../../shared/widgets/browsing-activities-card';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';

@Component({
  selector: 'app-admin-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    ButtonDirective,
    DateRangePicker,
    FieldDirective,
    LucideLayers,
    LucideTimer,
    LucideTriangleExclamationPoint,
    LucideVideo,
    MetricCard,
    PageHeader,
    SectionCard,
    BrowsingActivitiesCard,
    ShareList,
    Skeleton,
    SkeletonShareList,
  ],
  templateUrl: './admin-reports.html',
})
export class AdminReportsPage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly settings = inject(TeamSettingsService);
  protected readonly reportZone = computed(() => this.settings.settings().reportTimeZone);
  private readonly analytics = inject(ActivityAnalyticsService);

  protected readonly formatDuration = formatDuration;
  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly members = signal<TeamMemberRow[]>([]);
  protected readonly report = signal<ReportPayload | null>(null);
  protected readonly meetCalls = signal<MeetCallRow[]>([]);
  protected readonly meetingProvider = signal<'all' | 'google_meet' | 'zoom'>('all');
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly assigning = signal(false);
  protected readonly exporting = signal(false);

  protected readonly projectShares = computed<ShareRow[]>(() => {
    const data = this.report();
    if (!data) {
      return [];
    }
    const aliases = new Map(this.projects().map((project) => [project.id, project.aliases]));
    const hints = hintForDuplicateLabels(
      data.projects.map((row) => ({ id: row.projectId ?? 'unassigned', label: row.projectName })),
      aliases,
    );
    return data.projects.map((row) => {
      const fraction = share(row.combinedSeconds, data.combinedSeconds);
      const id = row.projectId ?? 'unassigned';
      return {
        id,
        label: row.projectName,
        hint: hints.get(id),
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
        id: row.userId,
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
    const provider = this.meetingProvider();
    return this.meetCalls()
      .filter((call) => provider === 'all' || call.provider === provider)
      .map((call) => ({
        ...call,
        projectName: call.projectId ? (projectNames.get(call.projectId) ?? 'Project') : 'Unassigned',
        memberName: memberNames.get(call.ownerUserId) ?? 'Team member',
        providerLabel: call.provider === 'zoom' ? 'Zoom' : 'Google Meet',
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

  // Feature 5: Admin Project Effort Trends (owner-scoped by member + project ID, never merged by name)
  protected readonly todayYmd = ymdInReportZone(new Date());
  protected trendMemberId = signal('');
  protected trendProjectId = '';
  protected readonly trendBusy = signal(false);
  protected readonly trendWeeks = signal<ProjectEffortWeek[]>([]);
  protected readonly trendMemberProjects = computed(() => {
    const memberId = this.trendMemberId();
    if (!memberId) return [];
    return this.projects().filter((p) => p.ownerUserId === memberId);
  });
  protected readonly trendMaxSeconds = computed(() =>
    Math.max(1, ...this.trendWeeks().map((w) => w.combinedSeconds)),
  );

  protected onTrendMemberChange(memberId: string): void {
    this.trendMemberId.set(memberId);
    this.trendProjectId = '';
    this.trendWeeks.set([]);
  }

  protected async loadAdminProjectTrend(): Promise<void> {
    const memberId = this.trendMemberId();
    if (!memberId || !this.trendProjectId) {
      this.trendWeeks.set([]);
      return;
    }
    this.trendBusy.set(true);
    const weeks = recentIstWeeks(this.todayYmd, 12);
    const oldest = weeks[weeks.length - 1];
    const newest = weeks[0];
    const res = await this.reports.fetchReport({
      range: 'custom',
      year: newest.year,
      from: oldest.fromIso,
      to: newest.toIso,
      source: 'all',
      scope: 'team',
      memberUserId: memberId,
      projectId: this.trendProjectId,
    });
    if (res.error) {
      this.error.set(res.error);
    } else {
      this.trendWeeks.set(buildProjectEffortTrend(res.data?.timeline ?? [], this.todayYmd, 12, 6));
    }
    this.trendBusy.set(false);
  }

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
