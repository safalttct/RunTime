import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideGitBranch,
  LucideGitCommit,
  LucideGlobe,
  LucideLayers,
  LucideTimer,
  LucideTriangleExclamationPoint,
  LucideVideo,
} from '@lucide/angular';
import {
  ActivityAnalyticsService,
  BROWSING_COLOR,
  MeetCallRow,
  summarizeVisitDomains,
  meetingProviderColor as providerColor,
  meetingProviderLabel as providerLabel,
  secondsByMeetingProvider,
} from '../../core/analytics/activity-analytics.service';
import { formatPercent, hintForDuplicateLabels, share, ymdInReportZone } from '../../core/analytics/dashboard-math';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import {
  type ProjectEffortWeek,
  buildProjectEffortTrend,
} from '../../core/reports/manual-overlap';
import {
  type GitMilestoneRow,
  groupGitByMember,
  groupGitByProject,
  parseGitMilestoneType,
  summarizeGitMilestones,
} from '../../core/reports/git-activity';
import { projectShareDetail, recentIstWeeks } from '../../core/reports/weekly-summary';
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
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';
import { Skeleton } from '../../shared/ui/skeleton';
import { SkeletonShareList } from '../../shared/ui/skeleton-patterns';
import { DailyTimelineCard } from '../../shared/widgets/daily-timeline-card';
import { EmptyState } from '../../shared/ui/empty-state';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';

type AdminReportsTab = 'overview' | 'git';

@Component({
  selector: 'app-admin-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    ButtonDirective,
    DateRangePicker,
    FieldDirective,
    LucideGitBranch,
    LucideGitCommit,
    LucideGlobe,
    LucideLayers,
    LucideTimer,
    LucideTriangleExclamationPoint,
    LucideVideo,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
    DailyTimelineCard,
    EmptyState,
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
  protected readonly callsExpanded = signal(false);
  protected readonly meetingProviderColor = providerColor;
  protected readonly meetingProviderLabel = providerLabel;
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly assigning = signal(false);
  protected readonly exporting = signal(false);

  protected readonly tabOptions: readonly SegmentOption[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'git', label: 'Git' },
  ];
  protected readonly activeTab = signal<AdminReportsTab>('overview');

  protected readonly gitMilestones = signal<GitMilestoneRow[]>([]);
  protected readonly gitBusy = signal(false);
  protected readonly gitError = signal<string | null>(null);
  private gitLoadSeq = 0;
  protected readonly gitTotals = computed(() => summarizeGitMilestones(this.gitMilestones()));
  protected readonly gitByProject = computed(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    return groupGitByProject(this.gitMilestones(), names);
  });
  protected readonly gitByMember = computed(() => {
    const names = new Map(
      this.members().map((member) => [member.userId, member.displayName?.trim() || 'Unnamed member']),
    );
    return groupGitByMember(this.gitMilestones(), names);
  });
  protected readonly gitFeed = computed(() => {
    const projectNames = new Map(this.projects().map((project) => [project.id, project.name]));
    const memberNames = new Map(
      this.members().map((member) => [member.userId, member.displayName?.trim() || 'Unnamed member']),
    );
    return this.gitMilestones().map((row) => ({
      ...row,
      projectName: row.projectId ? (projectNames.get(row.projectId) ?? 'Project') : 'Unassigned',
      memberName: memberNames.get(row.ownerUserId) ?? 'Team member',
      label: row.kind === 'push' ? 'Push' : 'Commit',
    }));
  });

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
    const callsByProject = new Map<string, MeetCallRow[]>();
    for (const call of this.meetCalls()) {
      const key = call.projectId ?? 'unassigned';
      callsByProject.set(key, [...(callsByProject.get(key) ?? []), call]);
    }
    return data.projects.map((row) => {
      const fraction = share(row.combinedSeconds, data.combinedSeconds);
      const id = row.projectId ?? 'unassigned';
      const kinds = secondsByMeetingProvider(callsByProject.get(id) ?? []);
      const meetingOnly =
        row.codingSeconds <= 0 && (row.manualSeconds ?? 0) <= 0 && row.meetingSeconds > 0 && kinds.length === 1;
      return {
        id,
        label: row.projectName,
        hint: hints.get(id),
        share: fraction,
        detail: projectShareDetail(row, formatPercent(fraction)),
        color: meetingOnly ? providerColor(kinds[0].provider) : undefined,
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

  protected readonly visibleMeetCalls = computed(() => {
    const rows = this.meetCallRows();
    return this.callsExpanded() ? rows : rows.slice(0, 4);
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

  /** Visits loaded in the browser when the report payload has no browsing block yet. */
  private readonly clientBrowsing = signal<{ domain: string; seconds: number }[] | null>(null);
  protected readonly activitySource = signal<ReportFilters['source']>('all');

  protected readonly showMeetings = computed(
    () => this.activitySource() === 'all' || this.activitySource() === 'meet',
  );
  protected readonly showBrowsing = computed(
    () => this.activitySource() === 'all' || this.activitySource() === 'browsing',
  );

  protected readonly browsingDomains = computed(() => {
    if (!this.showBrowsing()) {
      return [];
    }
    const fromReport = this.report()?.browsingDomains;
    if (fromReport) {
      return fromReport;
    }
    return this.clientBrowsing() ?? [];
  });

  protected readonly browsingRows = computed<ShareRow[]>(() => {
    const domains = this.browsingDomains();
    const total = domains.reduce((sum, row) => sum + row.seconds, 0);
    return domains.map((row) => ({
      label: row.domain,
      share: share(row.seconds, total),
      detail: formatDuration(row.seconds),
      color: BROWSING_COLOR,
    }));
  });

  protected readonly browsingSeconds = computed(() => {
    if (!this.showBrowsing()) {
      return 0;
    }
    const fromReport = this.report()?.browsingSeconds;
    if (this.report()?.browsingDomains) {
      return fromReport ?? 0;
    }
    return this.browsingDomains().reduce((sum, row) => sum + row.seconds, 0);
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

  protected setTab(value: string): void {
    if (value === 'overview' || value === 'git') {
      this.activeTab.set(value);
      if (value === 'git') {
        void this.loadGitMilestones();
      }
    }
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

  protected onSourceChange(source: ReportFilters['source']): void {
    this.filters.source = source;
    this.activitySource.set(source);
    void this.load();
  }

  protected async load(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.activitySource.set(this.filters.source);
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
      const fromIso = new Date(result.data.from).toISOString();
      const toIso = new Date(result.data.to).toISOString();
      const wantsMeetings = this.filters.source === 'all' || this.filters.source === 'meet';
      const wantsBrowsing = this.filters.source === 'all' || this.filters.source === 'browsing';
      const [meets, visits] = await Promise.all([
        wantsMeetings
          ? this.analytics.meetCalls({ ownerUserId: memberUserId, sinceIso: fromIso, untilIso: toIso })
          : Promise.resolve({ data: [] as MeetCallRow[], error: null }),
        wantsBrowsing && !result.data.browsingDomains
          ? this.analytics.browsingVisits({ fromIso, toIso, ownerUserId: memberUserId })
          : Promise.resolve({ data: [], error: null }),
      ]);
      this.meetCalls.set(meets.data);
      this.clientBrowsing.set(
        wantsBrowsing && !result.data.browsingDomains
          ? summarizeVisitDomains(visits.data, Date.parse(result.data.from), Date.parse(result.data.to))
          : null,
      );
      if ((meets.error || visits.error) && !this.error()) {
        this.error.set(meets.error ?? visits.error);
      }
    } else {
      this.meetCalls.set([]);
      this.clientBrowsing.set(null);
    }

    this.busy.set(false);
    if (this.activeTab() === 'git') {
      void this.loadGitMilestones();
    }
  }

  protected async loadGitMilestones(): Promise<void> {
    const seq = ++this.gitLoadSeq;
    this.gitBusy.set(true);
    this.gitError.set(null);
    const report = this.report();
    let fromIso = report ? new Date(report.from).toISOString() : undefined;
    let toIso = report ? new Date(report.to).toISOString() : undefined;
    if (!fromIso || !toIso) {
      const result = await this.reports.fetchReport({
        ...this.filters,
        scope: 'team',
        memberUserId: this.filters.memberUserId || undefined,
      });
      if (seq !== this.gitLoadSeq) return;
      if (result.error || !result.data) {
        this.gitBusy.set(false);
        const msg = result.error ?? 'Could not resolve date range for Git activity.';
        this.gitError.set(msg);
        this.error.set(msg);
        return;
      }
      fromIso = new Date(result.data.from).toISOString();
      toIso = new Date(result.data.to).toISOString();
      this.report.set(result.data);
    }
    const res = await this.analytics.gitMilestones({
      fromIso,
      toIso,
      ownerUserId: this.filters.memberUserId || undefined,
      projectId: this.filters.projectId,
    });
    if (seq !== this.gitLoadSeq) return;
    if (res.error) {
      this.gitError.set(res.error);
      this.error.set(res.error);
      this.gitMilestones.set([]);
    } else {
      this.gitError.set(null);
      const mapped: GitMilestoneRow[] = [];
      for (const event of res.data) {
        const kind = parseGitMilestoneType(event.type);
        if (!kind) continue;
        mapped.push({
          key: event.key,
          ownerUserId: event.ownerUserId,
          kind,
          occurredAt: event.occurredAt,
          projectId: event.projectId,
        });
      }
      this.gitMilestones.set(mapped);
    }
    this.gitBusy.set(false);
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
