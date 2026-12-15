import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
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
  meetingProviderColor as providerColor,
  meetingProviderLabel as providerLabel,
  summarizeVisitDomains,
} from '../../core/analytics/activity-analytics.service';
import {
  formatPercent,
  hintForDuplicateLabels,
  share,
  ymdInReportZone,
  zonedDateTimeMs,
  zonedDayStartMs,
  zonedParts,
} from '../../core/analytics/dashboard-math';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import { AuthService } from '../../core/auth/auth.service';
import {
  type ProjectEffortWeek,
  type TimeSpan,
  buildProjectEffortTrend,
  previewManualOverlap,
} from '../../core/reports/manual-overlap';
import {
  type DuplicateProjectGroup,
  type UnassignedSessionItem,
  buildUnassignedInbox,
  findDuplicateProjectNames,
} from '../../core/reports/review-inbox';
import {
  type ManualWorkEntryRow,
  ReportFilters,
  ReportPayload,
  ReportService,
  formatDuration,
} from '../../core/reports/report.service';
import {
  type GitMilestoneRow,
  groupGitByProject,
  parseGitMilestoneType,
  summarizeGitMilestones,
} from '../../core/reports/git-activity';
import {
  type IstWeekBounds,
  formatWhatsAppSummary,
  projectShareDetail,
  recentIstWeeks,
} from '../../core/reports/weekly-summary';
import { PwaService } from '../../core/pwa/pwa.service';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { DateRangePicker, DateRangeSelection, buildDateRangeSelection } from '../../shared/ui/date-range-picker';
import { FieldDirective } from '../../shared/ui/field.directive';
import { MetricCard } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';
import { SkeletonShareList } from '../../shared/ui/skeleton-patterns';
import { DailyTimelineCard } from '../../shared/widgets/daily-timeline-card';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';

type ReportsTab = 'overview' | 'weekly' | 'inbox' | 'manual' | 'trends' | 'git';

@Component({
  selector: 'app-member-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    ButtonDirective,
    DateRangePicker,
    DailyTimelineCard,
    EmptyState,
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
    ShareList,
    SkeletonShareList,
  ],
  templateUrl: './member-reports.html',
})
export class MemberReportsPage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly auth = inject(AuthService);
  private readonly analytics = inject(ActivityAnalyticsService);
  private readonly route = inject(ActivatedRoute);
  private readonly settings = inject(TeamSettingsService);

  protected readonly reportZone = computed(() => this.settings.settings().reportTimeZone);

  protected readonly formatDuration = formatDuration;
  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly report = signal<ReportPayload | null>(null);
  protected readonly meetCalls = signal<MeetCallRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly statusMessage = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly assigning = signal(false);
  protected readonly exporting = signal(false);

  protected readonly tabOptions: readonly SegmentOption[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'git', label: 'Git' },
    { value: 'weekly', label: 'Weekly summary' },
    { value: 'inbox', label: 'Needs review' },
    { value: 'manual', label: 'Manual entries' },
    { value: 'trends', label: 'Project trends' },
  ];
  protected readonly activeTab = signal<ReportsTab>('overview');

  protected readonly gitMilestones = signal<GitMilestoneRow[]>([]);
  protected readonly gitBusy = signal(false);
  protected readonly gitError = signal<string | null>(null);
  private gitLoadSeq = 0;
  protected readonly gitTotals = computed(() => summarizeGitMilestones(this.gitMilestones()));
  protected readonly gitByProject = computed(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    return groupGitByProject(this.gitMilestones(), names);
  });
  protected readonly gitFeed = computed(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    return this.gitMilestones().map((row) => ({
      ...row,
      projectName: row.projectId ? (names.get(row.projectId) ?? 'Project') : 'Unassigned',
      label: row.kind === 'push' ? 'Push' : 'Commit',
    }));
  });

  // --- Feature 1: Friday Work Summary ---
  protected readonly todayYmd = ymdInReportZone(new Date());
  protected readonly weekChoices: readonly IstWeekBounds[] = recentIstWeeks(this.todayYmd, 12);
  protected readonly selectedWeekStart = signal<string>(this.weekChoices[0].weekStart);
  protected readonly selectedWeek = computed(
    () => this.weekChoices.find((w) => w.weekStart === this.selectedWeekStart()) ?? this.weekChoices[0],
  );
  protected readonly weeklyReport = signal<ReportPayload | null>(null);
  protected readonly weeklyBusy = signal(false);
  protected readonly weeklyNotes = signal<Record<string, string>>({});
  protected readonly savingNoteKey = signal<string | null>(null);
  protected readonly copiedWhatsApp = signal(false);

  protected readonly weeklyCommitTotal = computed(() =>
    (this.weeklyReport()?.projects ?? []).reduce((sum, row) => sum + (row.commitCount ?? 0), 0),
  );
  protected readonly weeklyPushTotal = computed(() =>
    (this.weeklyReport()?.projects ?? []).reduce((sum, row) => sum + (row.pushCount ?? 0), 0),
  );

  protected readonly whatsAppPreview = computed(() => {
    const data = this.weeklyReport();
    const wk = this.selectedWeek();
    const notesMap = new Map(Object.entries(this.weeklyNotes()));
    const metadata = this.auth.user()?.user_metadata as Record<string, unknown> | undefined;
    const memberName =
      typeof metadata?.['display_name'] === 'string' ? metadata['display_name'].trim() : undefined;
    return formatWhatsAppSummary({
      weekLabel: wk.label,
      memberName,
      rows: (data?.projects ?? []).map((p) => ({
        projectId: p.projectId,
        projectName: p.projectName,
        codingSeconds: p.codingSeconds,
        meetingSeconds: p.meetingSeconds,
        manualSeconds: p.manualSeconds ?? 0,
        combinedSeconds: p.combinedSeconds,
        commitCount: p.commitCount ?? 0,
        pushCount: p.pushCount ?? 0,
      })),
      notesByProjectKey: notesMap,
      totalCombinedSeconds: data?.combinedSeconds ?? 0,
    });
  });

  // --- Feature 2: Weekly Review Inbox ---
  protected readonly inboxItems = signal<UnassignedSessionItem[]>([]);
  protected readonly inboxBusy = signal(false);
  protected readonly selectedInboxIds = signal<ReadonlySet<string>>(new Set());
  protected bulkAssignProjectId = '';
  protected readonly rowAssignProject: Record<string, string> = {};
  protected readonly duplicateProjects = computed<DuplicateProjectGroup[]>(() =>
    findDuplicateProjectNames(this.projects().filter((p) => !p.archivedAt)),
  );

  // --- Feature 4: Manual Work Entries ---
  protected readonly manualEntries = signal<ManualWorkEntryRow[]>([]);
  protected readonly manualBusy = signal(false);
  protected readonly manualSaving = signal(false);
  protected readonly editingManualId = signal<string | null>(null);
  protected manualProjectId = '';
  protected manualDate = this.todayYmd;
  protected manualStartTime = '14:00';
  protected manualEndTime = '14:30';
  protected manualNote = '';
  protected readonly overlapReferenceSpans = signal<TimeSpan[]>([]);

  protected readonly manualOverlapPreview = computed(() => {
    const range = this.computeManualIsoRange();
    if (!range) return null;
    return previewManualOverlap(
      Date.parse(range.startsAt),
      Date.parse(range.endsAt),
      this.overlapReferenceSpans(),
    );
  });

  // --- Feature 5: Project Effort Trends ---
  protected trendProjectId = '';
  protected readonly trendBusy = signal(false);
  protected readonly trendWeeks = signal<ProjectEffortWeek[]>([]);
  protected readonly trendMaxSeconds = computed(() =>
    Math.max(1, ...this.trendWeeks().map((w) => w.combinedSeconds)),
  );

  // --- Existing Overview state ---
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
    if (this.report()?.browsingDomains) {
      return this.report()?.browsingSeconds ?? 0;
    }
    return this.browsingDomains().reduce((sum, row) => sum + row.seconds, 0);
  });

  protected readonly projectShares = computed<ShareRow[]>(() => {
    const data = this.report();
    if (!data) return [];
    const hints = this.projectHints();
    return data.projects.map((row) => {
      const fraction = share(row.combinedSeconds, data.combinedSeconds);
      const id = row.projectId ?? 'unassigned';
      return {
        id,
        label: row.projectName,
        hint: hints.get(id),
        share: fraction,
        detail: projectShareDetail(row, formatPercent(fraction)),
      };
    });
  });

  protected readonly projectHints = computed(() => {
    const data = this.report();
    const aliases = new Map(this.projects().map((project) => [project.id, project.aliases]));
    const rows = [
      ...(data?.projects ?? []).map((row) => ({ id: row.projectId ?? 'unassigned', label: row.projectName })),
      ...(data?.timeline ?? []).map((row) => ({ id: row.projectId ?? 'unassigned', label: row.projectName })),
      ...this.meetCallRows().map((call) => ({
        id: call.projectId ?? 'unassigned',
        label: call.projectName,
      })),
    ];
    return hintForDuplicateLabels(rows, aliases);
  });

  protected readonly meetCallRows = computed(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    return this.meetCalls().map((call) => ({
      ...call,
      projectName: call.projectId ? (names.get(call.projectId) ?? 'Project') : 'Unassigned',
    }));
  });

  protected meetingProviderLabel(provider: MeetCallRow['provider'] | null | undefined): string {
    return providerLabel(provider);
  }

  protected meetingProviderColor(provider: MeetCallRow['provider'] | null | undefined): string {
    return providerColor(provider);
  }

  protected readonly dateSelection = signal<DateRangeSelection>(buildDateRangeSelection('today'));

  protected filters: ReportFilters = {
    range: 'today',
    year: new Date().getFullYear(),
    source: 'all',
  };

  protected assignProjectId = '';
  protected assignFrom = '';
  protected assignTo = '';

  private readonly pwa = inject(PwaService);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      if (fragment === 'needs-review') {
        this.setTab('inbox');
      } else if (fragment === 'weekly-summary') {
        this.setTab('weekly');
      } else if (fragment === 'manual-entries') {
        this.setTab('manual');
      }
    });
    // Defer PWA refresh while a manual entry is being written or edited.
    this.pwa.setDirtyCheck(
      () =>
        this.activeTab() === 'manual' &&
        (this.editingManualId() !== null || this.manualNote.trim().length > 0 || this.manualSaving()),
    );
    this.destroyRef.onDestroy(() => this.pwa.setDirtyCheck(null));
  }

  async ngOnInit(): Promise<void> {
    const list = await this.team.listProjects();
    this.projects.set(list);
    const active = list.filter((p) => !p.archivedAt);
    if (active.length > 0) {
      this.manualProjectId = active[0].id;
      this.trendProjectId = active[0].id;
    }
    await Promise.all([this.load(), this.loadWeeklySummary(), this.loadInbox(), this.loadManualEntries()]);
    if (this.trendProjectId) {
      await this.loadProjectTrend();
    }
  }

  protected setTab(value: string): void {
    if (
      value === 'overview' ||
      value === 'git' ||
      value === 'weekly' ||
      value === 'inbox' ||
      value === 'manual' ||
      value === 'trends'
    ) {
      this.activeTab.set(value);
      this.statusMessage.set(null);
      if (value === 'manual') {
        void this.loadOverlapContext();
      }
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

  protected onSourceChange(source: ReportFilters['source']): void {
    this.filters.source = source;
    this.activitySource.set(source);
    void this.load();
  }

  protected async load(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.activitySource.set(this.filters.source);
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
      const fromIso = new Date(result.data.from).toISOString();
      const toIso = new Date(result.data.to).toISOString();
      const wantsMeetings = this.filters.source === 'all' || this.filters.source === 'meet';
      const wantsBrowsing = this.filters.source === 'all' || this.filters.source === 'browsing';
      const [meets, visits] = await Promise.all([
        wantsMeetings
          ? this.analytics.meetCalls({ ownerUserId: userId, sinceIso: fromIso, untilIso: toIso })
          : Promise.resolve({ data: [] as MeetCallRow[], error: null }),
        wantsBrowsing && !result.data.browsingDomains
          ? this.analytics.browsingVisits({ fromIso, toIso, ownerUserId: userId })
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
    const userId = this.auth.user()?.id;
    if (!userId) {
      this.gitMilestones.set([]);
      this.gitError.set(null);
      return;
    }
    const seq = ++this.gitLoadSeq;
    this.gitBusy.set(true);
    this.gitError.set(null);
    const report = this.report();
    let fromIso = report ? new Date(report.from).toISOString() : undefined;
    let toIso = report ? new Date(report.to).toISOString() : undefined;
    if (!fromIso || !toIso) {
      const result = await this.reports.fetchReport({ ...this.filters, scope: 'self' });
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
      ownerUserId: userId,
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
      { ...this.filters, scope: 'self' },
      format,
    );
    this.exporting.set(false);
    if (result.error) {
      this.error.set(result.error);
    }
  }

  // --- Feature 1: Friday Work Summary methods ---

  protected async selectWeek(weekStart: string): Promise<void> {
    this.selectedWeekStart.set(weekStart);
    await Promise.all([this.loadWeeklySummary(), this.loadInbox()]);
  }

  protected async loadWeeklySummary(): Promise<void> {
    const wk = this.selectedWeek();
    this.weeklyBusy.set(true);
    const [reportRes, notesRes] = await Promise.all([
      this.reports.fetchReport({
        range: 'custom',
        year: wk.year,
        from: wk.fromIso,
        to: wk.toIso,
        source: 'all',
        scope: 'self',
      }),
      this.reports.listWeeklyNotes(wk.weekStart),
    ]);

    if (reportRes.error) {
      this.error.set(reportRes.error);
    } else {
      this.weeklyReport.set(reportRes.data ?? null);
    }

    const noteMap: Record<string, string> = {};
    for (const row of notesRes.data) {
      noteMap[row.projectId ?? 'unassigned'] = row.note;
    }
    this.weeklyNotes.set(noteMap);
    this.weeklyBusy.set(false);
  }

  protected noteFor(projectId: string | null): string {
    return this.weeklyNotes()[projectId ?? 'unassigned'] ?? '';
  }

  protected setNoteDraft(projectId: string | null, value: string): void {
    const key = projectId ?? 'unassigned';
    this.weeklyNotes.update((current) => ({ ...current, [key]: value }));
  }

  protected async saveNote(projectId: string | null): Promise<void> {
    const key = projectId ?? 'unassigned';
    this.savingNoteKey.set(key);
    this.error.set(null);
    this.statusMessage.set(null);
    const result = await this.reports.saveWeeklyNote(
      this.selectedWeek().weekStart,
      projectId,
      this.noteFor(projectId),
    );
    this.savingNoteKey.set(null);
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    this.statusMessage.set('Weekly delivery note saved.');
  }

  protected async copyWhatsApp(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.whatsAppPreview());
      this.copiedWhatsApp.set(true);
      setTimeout(() => this.copiedWhatsApp.set(false), 2000);
    } catch {
      this.error.set('Could not access clipboard. Select and copy the preview text manually.');
    }
  }

  protected async exportWeekly(format: 'xlsx' | 'pdf'): Promise<void> {
    const wk = this.selectedWeek();
    this.exporting.set(true);
    this.error.set(null);
    const result = await this.reports.exportReport(
      {
        range: 'custom',
        year: wk.year,
        from: wk.fromIso,
        to: wk.toIso,
        source: 'all',
        scope: 'self',
      },
      format,
    );
    this.exporting.set(false);
    if (result.error) {
      this.error.set(result.error);
    }
  }

  // --- Feature 2: Weekly Review Inbox methods ---

  protected async loadInbox(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId) return;
    const wk = this.selectedWeek();
    this.inboxBusy.set(true);
    const [eventsRes, adjustments] = await Promise.all([
      this.analytics.rangeEvents({ fromIso: wk.fromIso, toIso: wk.toIso, ownerUserId: userId }),
      this.reports.listTimeAdjustments(userId),
    ]);
    if (eventsRes.error) {
      this.error.set(eventsRes.error);
    }
    this.inboxItems.set(buildUnassignedInbox(eventsRes.data, adjustments));
    this.selectedInboxIds.set(new Set());
    this.inboxBusy.set(false);
  }

  protected toggleInboxSelection(id: string): void {
    this.selectedInboxIds.update((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected async assignSingleInboxItem(item: UnassignedSessionItem): Promise<void> {
    const projectId = this.rowAssignProject[item.id];
    if (!projectId) {
      this.error.set('Choose a project for that session first.');
      return;
    }
    this.assigning.set(true);
    this.error.set(null);
    const res = await this.reports.assignUnassigned({
      toProjectId: projectId,
      startsAt: item.startIso,
      endsAt: item.endIso,
      reason: 'Weekly review inbox',
    });
    this.assigning.set(false);
    if (res.error) {
      this.error.set(res.error);
      return;
    }
    this.statusMessage.set('Session assigned. Inbox and weekly summary refreshed.');
    await Promise.all([this.loadInbox(), this.loadWeeklySummary(), this.load()]);
  }

  protected async assignBulkInboxItems(): Promise<void> {
    const selected = this.inboxItems().filter((i) => this.selectedInboxIds().has(i.id));
    if (selected.length === 0 || !this.bulkAssignProjectId) {
      this.error.set('Select at least one unassigned session and a target project.');
      return;
    }
    this.assigning.set(true);
    this.error.set(null);
    for (const item of selected) {
      const res = await this.reports.assignUnassigned({
        toProjectId: this.bulkAssignProjectId,
        startsAt: item.startIso,
        endsAt: item.endIso,
        reason: 'Weekly review inbox (bulk)',
      });
      if (res.error) {
        this.assigning.set(false);
        this.error.set(res.error);
        return;
      }
    }
    this.assigning.set(false);
    this.statusMessage.set(`Assigned ${selected.length} session(s). Totals refreshed.`);
    await Promise.all([this.loadInbox(), this.loadWeeklySummary(), this.load()]);
  }

  // --- Feature 4: Manual Work Entries methods ---

  protected async loadManualEntries(): Promise<void> {
    this.manualBusy.set(true);
    const res = await this.reports.listManualEntries();
    if (!res.error) {
      this.manualEntries.set(res.data);
    }
    this.manualBusy.set(false);
    await this.loadOverlapContext();
  }

  protected async loadOverlapContext(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId || !this.manualDate) return;
    const dayFrom = new Date(zonedDayStartMs(this.manualDate)).toISOString();
    const nextDay = new Date(zonedDayStartMs(this.manualDate) + 2 * 24 * 60 * 60 * 1000).toISOString();
    const [eventsRes, manualRes] = await Promise.all([
      this.analytics.rangeEvents({ fromIso: dayFrom, toIso: nextDay, ownerUserId: userId }),
      this.reports.listManualEntries({ fromIso: dayFrom, toIso: nextDay, ownerUserId: userId }),
    ]);

    const spans: TimeSpan[] = [];
    const bySession = new Map<string, typeof eventsRes.data>();
    for (const ev of eventsRes.data) {
      const key = `${ev.source}:${ev.sessionId ?? ev.key}`;
      const list = bySession.get(key) ?? [];
      list.push(ev);
      bySession.set(key, list);
    }
    for (const [, list] of bySession) {
      list.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      for (let i = 0; i < list.length - 1; i += 1) {
        const s = Date.parse(list[i].occurredAt);
        const e = Date.parse(list[i + 1].occurredAt);
        if (e > s && e - s <= 15 * 60_000) {
          spans.push({ startMs: s, endMs: e });
        }
      }
    }
    const editId = this.editingManualId();
    for (const entry of manualRes.data) {
      if (entry.id === editId) continue;
      spans.push({ startMs: Date.parse(entry.startsAt), endMs: Date.parse(entry.endsAt) });
    }
    this.overlapReferenceSpans.set(spans);
  }

  protected computeManualIsoRange(): { startsAt: string; endsAt: string } | null {
    if (!this.manualDate || !this.manualStartTime || !this.manualEndTime) return null;
    const startMs = zonedDateTimeMs(this.manualDate, this.manualStartTime);
    let endMs = zonedDateTimeMs(this.manualDate, this.manualEndTime);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
    // Handle entries crossing local midnight in Asia/Kolkata (e.g. 23:40 -> 00:30).
    if (endMs <= startMs) {
      endMs += 24 * 60 * 60 * 1000;
    }
    return { startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString() };
  }

  protected async saveManualEntry(): Promise<void> {
    const range = this.computeManualIsoRange();
    if (!this.manualProjectId || !range) {
      this.error.set('Choose a project, date, start time, and end time.');
      return;
    }
    this.manualSaving.set(true);
    this.error.set(null);
    this.statusMessage.set(null);

    const editId = this.editingManualId();
    const res = editId
      ? await this.reports.updateManualEntry(editId, {
          projectId: this.manualProjectId,
          startsAt: range.startsAt,
          endsAt: range.endsAt,
          note: this.manualNote,
        })
      : await this.reports.createManualEntry({
          projectId: this.manualProjectId,
          startsAt: range.startsAt,
          endsAt: range.endsAt,
          note: this.manualNote,
        });

    this.manualSaving.set(false);
    if (res.error) {
      this.error.set(res.error);
      return;
    }
    this.editingManualId.set(null);
    this.manualNote = '';
    this.statusMessage.set(editId ? 'Manual entry updated.' : 'Manual entry saved.');
    await Promise.all([this.loadManualEntries(), this.loadWeeklySummary(), this.load(), this.loadProjectTrend()]);
  }

  protected editManualEntry(entry: ManualWorkEntryRow): void {
    this.editingManualId.set(entry.id);
    this.manualProjectId = entry.projectId;
    const startLocal = zonedParts(Date.parse(entry.startsAt));
    const endLocal = zonedParts(Date.parse(entry.endsAt));
    this.manualDate = startLocal.ymd;
    this.manualStartTime = startLocal.hm;
    this.manualEndTime = endLocal.hm;
    this.manualNote = entry.note;
    void this.loadOverlapContext();
  }

  protected cancelManualEdit(): void {
    this.editingManualId.set(null);
    this.manualNote = '';
  }

  protected async deleteManualEntry(id: string): Promise<void> {
    this.error.set(null);
    const res = await this.reports.deleteManualEntry(id);
    if (res.error) {
      this.error.set(res.error);
      return;
    }
    this.statusMessage.set('Manual entry deleted.');
    await Promise.all([this.loadManualEntries(), this.loadWeeklySummary(), this.load(), this.loadProjectTrend()]);
  }

  protected projectNameById(id: string): string {
    return this.projects().find((p) => p.id === id)?.name ?? 'Project';
  }

  protected manualEntryDurationSeconds(entry: ManualWorkEntryRow): number {
    return Math.max(0, Math.round((Date.parse(entry.endsAt) - Date.parse(entry.startsAt)) / 1000));
  }

  // --- Feature 5: Project Effort Trends methods ---

  protected async loadProjectTrend(): Promise<void> {
    if (!this.trendProjectId) {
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
      projectId: this.trendProjectId,
      scope: 'self',
    });
    if (res.error) {
      this.error.set(res.error);
    } else {
      this.trendWeeks.set(buildProjectEffortTrend(res.data?.timeline ?? [], this.todayYmd, 12, 6));
    }
    this.trendBusy.set(false);
  }

  protected async resolveUnassigned(): Promise<void> {
    if (this.assigning()) return;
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
    await Promise.all([this.load(), this.loadInbox(), this.loadWeeklySummary()]);
  }
}
