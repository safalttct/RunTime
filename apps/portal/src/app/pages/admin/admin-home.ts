import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideFolderKanban, LucideLayers, LucideTimer, LucideUsersRound } from '@lucide/angular';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { formatDuration } from '@runtime/tracking-core';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  BROWSING_COLOR,
  BrowsingVisit,
  LanguageShare,
  MeetCallRow,
  activityLabel,
  clippedVisitSeconds,
  meetingProviderColor,
  meetingProviderLabel,
  secondsByMeetingProvider,
} from '../../core/analytics/activity-analytics.service';
import {
  formatPercent,
  formatYmd,
  hintForDuplicateLabels,
  mondayIndex,
  netCodingSeconds,
  projectTotals,
  relativeTime,
  share,
  shiftYmd,
  totalsByDate,
  ymdInReportZone,
  zonedDayEndMs,
  zonedDayStartMs,
} from '../../core/analytics/dashboard-math';
import { AuthService } from '../../core/auth/auth.service';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import { PagedList } from '../../core/pagination/paged-list';
import { ReportContributor, ReportPayload, ReportService } from '../../core/reports/report.service';
import {
  IstWeekendBounds,
  WeekendMemberRow,
  buildWeekendMemberRows,
  recentIstWeekends,
} from '../../core/reports/weekend-support';
import { ProjectRow, TeamDataService, TeamMemberRow } from '../../core/team/team-data.service';
import { ActivityFeed, FeedItem } from '../../shared/widgets/activity-feed';
import { BarChart, BarDatum } from '../../shared/widgets/bar-chart';
import { DonutChart, DonutSegment } from '../../shared/widgets/donut-chart';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';
import { Skeleton } from '../../shared/ui/skeleton';
import {
  SkeletonActivityFeed,
  SkeletonBarChart,
  SkeletonDonut,
  SkeletonShareList,
} from '../../shared/ui/skeleton-patterns';
import { ActivityOverviewHero, formatShortOrdinalDate } from '../../shared/ui/activity-overview-hero';
import { Avatar } from '../../shared/ui/avatar';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { DateRangePicker, DateRangeSelection, buildDateRangeSelection } from '../../shared/ui/date-range-picker';
import { EmptyState } from '../../shared/ui/empty-state';
import { LoadMore } from '../../shared/ui/load-more';
import { MetricCard, MetricStatus } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type RangeKey = 'today' | 'week';
type ChartMetric = 'coding' | 'meeting' | 'combined' | 'browsing';

interface MemberRow {
  userId: string;
  name: string;
  role: 'admin' | 'member';
  coding: number;
  meeting: number;
  combined: number;
  lastActivity: string | null;
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ZERO = { coding: 0, meeting: 0, combined: 0 };

@Component({
  selector: 'app-admin-home',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    ActivityOverviewHero,
    Avatar,
    ButtonDirective,
    DateRangePicker,
    EmptyState,
    LoadMore,
    LucideFolderKanban,
    LucideLayers,
    LucideTimer,
    LucideUsersRound,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
    ActivityFeed,
    BarChart,
    DonutChart,
    ShareList,
    Skeleton,
    SkeletonActivityFeed,
    SkeletonBarChart,
    SkeletonDonut,
    SkeletonShareList,
  ],
  templateUrl: './admin-home.html',
})
export class AdminHomePage implements OnInit, OnDestroy {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);
  private readonly settings = inject(TeamSettingsService);
  protected readonly reportZone = computed(() => this.settings.settings().reportTimeZone);

  private activityChannel: RealtimeChannel | null = null;
  private liveReloadTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly live = signal(false);

  protected readonly rangeOptions: readonly SegmentOption[] = [
    { value: 'today', label: 'Today' },
    { value: 'week', label: 'This week' },
  ];
  protected readonly metricOptions: readonly SegmentOption[] = [
    { value: 'coding', label: 'Coding' },
    { value: 'meeting', label: 'Meetings' },
    { value: 'browsing', label: 'Browsing' },
    { value: 'combined', label: 'Combined' },
  ];

  protected readonly dateSelection = signal<DateRangeSelection>(buildDateRangeSelection('last7'));

  protected readonly overviewStats = computed(() => [
    { label: 'Team coding', value: this.codingValue(), hint: 'Editor activity' },
    { label: 'Team meetings', value: this.meetingValue(), hint: 'Google Meet, Zoom, and Teams' },
    { label: 'Team browsing', value: this.browsingValue(), hint: 'Pages members visited' },
    { label: 'Active members', value: this.activeMembersValue(), hint: 'with tracked time' },
    { label: 'Active projects', value: this.activeProjectCount().toString(), hint: 'in this period' },
    { label: 'Average / member', value: this.averageValue(), hint: 'combined' },
  ]);

  protected readonly heroStats = computed(() => {
    const p = this.period();
    const w = this.week();
    const totalSeconds = p?.combinedSeconds ?? 0;
    const todayYmd = ymdInReportZone(new Date());
    const weekByDate = totalsByDate(w?.timeline ?? []);
    const todaySeconds = weekByDate.get(todayYmd)?.combined ?? 0;

    const periodByDate = totalsByDate(p?.timeline ?? []);
    let activeDays = 0;
    let bestYmd: string | null = null;
    let bestSeconds = 0;
    for (const [ymd, totals] of periodByDate) {
      if (totals.combined > 0) {
        activeDays += 1;
        if (totals.combined > bestSeconds) {
          bestSeconds = totals.combined;
          bestYmd = ymd;
        }
      }
    }
    const avgSeconds = activeDays > 0 ? Math.round(totalSeconds / activeDays) : 0;

    return {
      totalValue: formatDuration(totalSeconds),
      currentDayValue: formatDuration(todaySeconds),
      dailyAverageValue: formatDuration(avgSeconds),
      activeDaysHint: activeDays > 0 ? `over ${activeDays} ${activeDays === 1 ? 'day' : 'days'}` : 'no active days',
      mostActiveValue: bestYmd ? formatShortOrdinalDate(bestYmd) : '—',
    };
  });
  protected readonly metric = signal<ChartMetric>('combined');
  protected readonly periodBusy = signal(true);
  protected readonly supplementaryBusy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly period = signal<ReportPayload | null>(null);
  protected readonly week = signal<ReportPayload | null>(null);

  protected readonly weekendOptions = recentIstWeekends(ymdInReportZone(new Date()), 6);
  protected readonly selectedWeekend = signal<IstWeekendBounds>(this.weekendOptions[0]);
  protected readonly weekendBusy = signal(true);
  protected readonly weekendPayload = signal<ReportPayload | null>(null);
  protected readonly weekendError = signal<string | null>(null);

  protected readonly weekendRows = computed<WeekendMemberRow[]>(() =>
    buildWeekendMemberRows(this.weekendPayload(), this.selectedWeekend()),
  );
  protected readonly weekendTotalSeconds = computed(() =>
    this.weekendRows().reduce((sum, row) => sum + row.combinedSeconds, 0),
  );
  protected readonly weekendHasDaySplit = computed(
    () => (this.weekendPayload()?.contributorDays?.length ?? 0) > 0,
  );
  protected readonly weekByMember = signal<
    ReadonlyArray<{
      userId: string;
      name: string;
      byDate: Map<string, { coding: number; meeting: number; combined: number }>;
    }>
  >([]);
  /** Paged members table. Loaded rows only; `membersTotal` is the exact team size for KPIs. */
  protected readonly memberList = new PagedList<TeamMemberRow>((cursor) => this.team.listMembersPage(cursor));
  protected readonly membersTotal = signal<number | null>(null);
  protected readonly lastActivity = signal<Map<string, string>>(new Map());
  /** Names for activity-feed owners, which may not be on a loaded members page. */
  protected readonly memberNames = signal<Map<string, string>>(new Map());
  protected readonly events = signal<ActivityEvent[]>([]);
  private readonly periodCalls = signal<MeetCallRow[]>([]);
  private readonly weekCalls = signal<MeetCallRow[]>([]);
  private readonly periodVisits = signal<BrowsingVisit[]>([]);
  private readonly weekVisits = signal<BrowsingVisit[]>([]);
  private readonly recentVisits = signal<BrowsingVisit[]>([]);
  protected readonly languages = signal<LanguageShare[]>([]);
  protected readonly projectNames = signal<Map<string, string>>(new Map());

  protected readonly teamName = computed(() => this.auth.membership()?.teamName ?? 'your team');

  protected readonly periodDescription = computed(() => this.dateSelection().label);

  protected readonly summary = computed(() => {
    const payload = this.period();
    if (!payload) {
      return null;
    }
    return { coding: payload.codingSeconds, meeting: payload.meetingSeconds, combined: payload.combinedSeconds };
  });

  protected readonly kpiStatus = computed<MetricStatus>(() => {
    if (this.periodBusy()) {
      return 'loading';
    }
    return this.error() && !this.period() ? 'error' : 'ready';
  });

  protected readonly codingValue = computed(() => this.valueOf(this.summary()?.coding));
  protected readonly meetingValue = computed(() => this.valueOf(this.summary()?.meeting));
  protected readonly combinedValue = computed(() => this.valueOf(this.summary()?.combined));
  protected readonly browsingSeconds = computed(() => {
    const payload = this.period();
    if (!payload) {
      return 0;
    }
    return clippedVisitSeconds(this.periodVisits(), Date.parse(payload.from), Date.parse(payload.to));
  });
  protected readonly browsingValue = computed(() =>
    this.period() ? formatDuration(this.browsingSeconds()) : '—',
  );
  protected readonly format = (seconds: number): string => formatDuration(seconds);

  protected readonly activeMembers = computed(
    () => (this.period()?.contributors ?? []).filter((c) => c.combinedSeconds > 0).length,
  );

  protected readonly activeMembersValue = computed(() =>
    this.period() ? `${this.activeMembers()} / ${this.membersTotal() ?? '—'}` : '—',
  );

  protected readonly averageValue = computed(() => {
    const combined = this.summary()?.combined;
    const count = this.membersTotal() ?? 0;
    if (combined === undefined) {
      return '—';
    }
    return count > 0 ? formatDuration(combined / count) : '—';
  });

  protected readonly projectRows = computed(() => projectTotals(this.period()?.timeline ?? []));

  protected readonly activeProjectCount = computed(
    () => this.projectRows().filter((row) => row.key !== 'unassigned' && row.combined > 0).length,
  );

  protected readonly projects = signal<ProjectRow[]>([]);

  protected readonly projectShares = computed<ShareRow[]>(() => {
    const rows = this.projectRows();
    const total = rows.reduce((sum, row) => sum + row.combined, 0);
    const hints = hintForDuplicateLabels(
      rows.map((row) => ({ id: row.key, label: row.label })),
      new Map(this.projects().map((project) => [project.id, project.aliases])),
    );
    const slices = new Map((this.period()?.projects ?? []).map((project) => [project.projectId ?? 'unassigned', project]));
    const callsByProject = new Map<string, MeetCallRow[]>();
    for (const call of this.periodCalls()) {
      const key = call.projectId ?? 'unassigned';
      callsByProject.set(key, [...(callsByProject.get(key) ?? []), call]);
    }
    return rows.map((row) => {
      const slice = slices.get(row.key);
      const kinds = secondsByMeetingProvider(callsByProject.get(row.key) ?? []);
      const meetingOnly =
        !!slice && slice.codingSeconds <= 0 && (slice.manualSeconds ?? 0) <= 0 && slice.meetingSeconds > 0 && kinds.length === 1;
      return {
        id: row.key,
        label: row.label,
        hint: hints.get(row.key),
        share: share(row.combined, total),
        detail: `${formatDuration(row.combined)} · ${formatPercent(share(row.combined, total))}`,
        color: meetingOnly ? meetingProviderColor(kinds[0].provider) : undefined,
      };
    });
  });

  protected readonly topContributors = computed<ShareRow[]>(() => {
    const contributors = [...(this.period()?.contributors ?? [])]
      .filter((c) => c.combinedSeconds > 0)
      .sort((a, b) => b.combinedSeconds - a.combinedSeconds)
      .slice(0, 5);
    const total = contributors.reduce((sum, c) => sum + c.combinedSeconds, 0);
    return contributors.map((c: ReportContributor) => ({
      label: c.displayName,
      share: share(c.combinedSeconds, total),
      detail: formatDuration(c.combinedSeconds),
    }));
  });

  protected readonly memberRows = computed<MemberRow[]>(() => {
    const contributors = new Map((this.period()?.contributors ?? []).map((c) => [c.userId, c]));
    return this.memberList
      .items()
      .filter((member) => member.role !== 'admin')
      .map((member) => {
        const contributor = contributors.get(member.userId);
        return {
          userId: member.userId,
          name: member.displayName?.trim() || 'Unnamed member',
          role: member.role,
          coding: contributor?.codingSeconds ?? 0,
          meeting: contributor?.meetingSeconds ?? 0,
          combined: contributor?.combinedSeconds ?? 0,
          lastActivity: this.lastActivity().get(member.userId) ?? null,
        };
      })
      .sort((a, b) => b.combined - a.combined || a.name.localeCompare(b.name));
  });

  protected readonly distribution = computed<DonutSegment[]>(() => {
    const summary = this.summary();
    const providerRows = secondsByMeetingProvider(this.periodCalls());
    const meeting = providerRows.length > 0 ? providerRows.reduce((sum, row) => sum + row.seconds, 0) : (summary?.meeting ?? 0);
    const browsing = this.browsingSeconds();
    const net = netCodingSeconds({ ...ZERO, meeting, combined: summary?.combined ?? 0 });
    const total = net + meeting + browsing;
    const segments: DonutSegment[] = [
      {
        label: 'Coding (excluding meetings)',
        value: net,
        detail: `${formatDuration(net)} · ${formatPercent(share(net, total))}`,
        tone: 'primary',
      },
    ];
    if (providerRows.length === 0) {
      segments.push({
        label: 'Meetings',
        value: meeting,
        detail: `${formatDuration(meeting)} · ${formatPercent(share(meeting, total))}`,
        tone: 'secondary',
      });
    } else {
      for (const row of providerRows) {
        segments.push({
          label: meetingProviderLabel(row.provider),
          value: row.seconds,
          detail: `${formatDuration(row.seconds)} · ${formatPercent(share(row.seconds, total))}`,
          tone: 'secondary',
          color: meetingProviderColor(row.provider),
        });
      }
    }
    if (browsing > 0) {
      segments.push({
        label: 'Browsing',
        value: browsing,
        detail: `${formatDuration(browsing)} · ${formatPercent(share(browsing, total))}`,
        tone: 'secondary',
        color: BROWSING_COLOR,
      });
    }
    return segments;
  });

  protected readonly distributionCenter = computed(() =>
    formatDuration(this.distribution().reduce((sum, segment) => sum + Math.max(0, segment.value), 0)),
  );

  protected readonly metricLabel = computed(() => {
    const option = this.metricOptions.find((item) => item.value === this.metric());
    return (option?.label ?? 'Combined').toLowerCase();
  });

  protected readonly weekBars = computed<BarDatum[]>(() => {
    const todayYmd = ymdInReportZone(new Date());
    const monday = shiftYmd(todayYmd, -mondayIndex(todayYmd));
    const byDate = totalsByDate(this.week()?.timeline ?? []);
    const metric = this.metric();
    const members = this.weekByMember();

    return WEEKDAY_LABELS.map((label, index) => {
      const date = shiftYmd(monday, index);
      const dayStart = zonedDayStartMs(date);
      const dayEnd = zonedDayEndMs(date);
      const browsing = clippedVisitSeconds(this.weekVisits(), dayStart, dayEnd);
      const value = metric === 'browsing' ? browsing : (byDate.get(date) ?? ZERO)[metric];
      const dayCalls = this.weekCalls().filter((call) => ymdInReportZone(new Date(call.startedAt)) === date);
      const providerRows = metric === 'meeting' ? secondsByMeetingProvider(dayCalls) : [];
      const parts =
        metric === 'meeting'
          ? providerRows.map((row) => ({ value: row.seconds, color: meetingProviderColor(row.provider) }))
          : metric === 'browsing' && browsing > 0
            ? [{ value: browsing, color: BROWSING_COLOR }]
            : undefined;
      const names = this.memberNames();
      const browsingByMember = new Map<string, number>();
      if (metric === 'browsing') {
        for (const visit of this.weekVisits()) {
          const seconds = clippedVisitSeconds([visit], dayStart, dayEnd);
          if (seconds <= 0) {
            continue;
          }
          browsingByMember.set(visit.ownerUserId, (browsingByMember.get(visit.ownerUserId) ?? 0) + seconds);
        }
      }
      const breakdown =
        metric === 'browsing'
          ? [...browsingByMember.entries()]
              .filter(([, seconds]) => seconds > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([userId, seconds]) => ({
                label: names.get(userId) ?? 'Team member',
                detail: formatDuration(seconds),
              }))
          : members
              .map((member) => ({
                label: member.name,
                value: (member.byDate.get(date) ?? ZERO)[metric],
              }))
              .filter((entry) => entry.value > 0)
              .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
              .map((entry) => ({ label: entry.label, detail: formatDuration(entry.value) }));

      return { label, value, detail: formatDuration(value), highlight: date === todayYmd, breakdown, parts };
    });
  });

  protected readonly languageRows = computed<ShareRow[]>(() =>
    this.languages().map((item) => ({
      label: item.language,
      share: item.share,
      detail: formatPercent(item.share),
    })),
  );

  protected readonly feedItems = computed<FeedItem[]>(() => {
    const names = this.memberNames();
    const seen = new Set<string>();
    const items: FeedItem[] = [];

    for (const event of this.events()) {
      if (seen.has(event.ownerUserId)) {
        continue;
      }
      seen.add(event.ownerUserId);

      const memberName = names.get(event.ownerUserId) ?? 'Team member';
      const projectName = event.projectId ? (this.projectNames().get(event.projectId) ?? 'Project') : 'Unassigned';
      const provider = event.source === 'meet' ? (event.provider ?? 'google_meet') : null;
      const channel = provider ? meetingProviderLabel(provider) : (event.language ?? 'Editor');

      items.push({
        id: event.ownerUserId,
        title: `${memberName} · ${activityLabel(event.type)}`,
        meta: `${channel} · ${projectName}`,
        occurredAt: event.occurredAt,
        color: provider ? meetingProviderColor(provider) : undefined,
      });

      if (items.length >= 8) {
        break;
      }
    }

    const browsing = this.recentVisits().slice(0, 8).map((visit) => ({
      id: `browse:${visit.id}`,
      title: `${names.get(visit.ownerUserId) ?? 'Team member'} · ${visit.pageTitle || visit.domain}`,
      meta: `Browsing · ${visit.domain}`,
      occurredAt: visit.startedAt,
      color: BROWSING_COLOR,
    }));

    return [...items, ...browsing]
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
      .slice(0, 8);
  });

  protected readonly hasAnyActivity = computed(
    () => this.events().length > 0 || this.recentVisits().length > 0 || this.browsingSeconds() > 0 || (this.period()?.combinedSeconds ?? 0) > 0,
  );

  protected readonly loadingAny = computed(() => this.periodBusy() || this.supplementaryBusy());

  protected readonly relative = (iso: string | null): string => (iso ? relativeTime(iso) : 'No activity yet');

  async ngOnInit(): Promise<void> {
    await Promise.all([
      this.loadPeriod(),
      this.loadWeekendSupport(),
      this.loadSupplementary(),
      this.refreshMembers(),
    ]);
    this.subscribeLiveActivity();
  }

  protected async onWeekendChange(saturday: string): Promise<void> {
    const match = this.weekendOptions.find((wk) => wk.saturday === saturday);
    if (!match) {
      return;
    }
    this.selectedWeekend.set(match);
    await this.loadWeekendSupport();
  }

  private async loadWeekendSupport(): Promise<void> {
    this.weekendBusy.set(true);
    this.weekendError.set(null);
    const wk = this.selectedWeekend();
    const res = await this.reports.fetchReport({
      range: 'custom',
      year: wk.year,
      from: wk.fromIso,
      to: wk.toIso,
      source: 'all',
      scope: 'team',
    });
    this.weekendPayload.set(res.data ?? null);
    this.weekendError.set(res.error ?? null);
    this.weekendBusy.set(false);
  }

  protected async loadMoreMembers(): Promise<void> {
    await this.memberList.loadMore();
    await this.refreshLastActivity();
  }

  ngOnDestroy(): void {
    if (this.liveReloadTimer) {
      clearTimeout(this.liveReloadTimer);
      this.liveReloadTimer = null;
    }
    void this.activityChannel?.unsubscribe();
    this.activityChannel = null;
  }

  protected async onRangeChange(selection: DateRangeSelection): Promise<void> {
    this.dateSelection.set(selection);
    await this.loadPeriod();
  }

  protected setMetric(value: string): void {
    if (value === 'coding' || value === 'meeting' || value === 'browsing' || value === 'combined') {
      this.metric.set(value);
    }
  }

  private async loadPeriod(): Promise<void> {
    this.periodBusy.set(true);
    this.error.set(null);

    const todayYmd = ymdInReportZone(new Date());
    const currentYear = Number(todayYmd.slice(0, 4));
    const sel = this.dateSelection();

    const [periodResult, weekResult] = await Promise.all([
      this.reports.fetchReport({
        range: sel.range,
        year: sel.year,
        from: sel.from,
        to: sel.to,
        source: 'all',
        scope: 'team',
      }),
      sel.range === 'week'
        ? null
        : this.reports.fetchReport({ range: 'week', year: currentYear, source: 'all', scope: 'team' }),
    ]);

    const periodPayload = periodResult.data ?? null;
    const weekPayload = sel.range === 'week' ? periodPayload : (weekResult?.data ?? null);
    const [periodMeet, weekMeet, periodBrowse, weekBrowse] = await Promise.all([
      this.callsFor(periodPayload),
      weekPayload === periodPayload ? Promise.resolve(null) : this.callsFor(weekPayload),
      this.visitsFor(periodPayload),
      weekPayload === periodPayload ? Promise.resolve(null) : this.visitsFor(weekPayload),
    ]);
    this.period.set(periodPayload);
    this.week.set(weekPayload);
    this.periodCalls.set(periodMeet);
    this.weekCalls.set(weekPayload === periodPayload ? periodMeet : (weekMeet ?? []));
    this.periodVisits.set(periodBrowse);
    this.weekVisits.set(weekPayload === periodPayload ? periodBrowse : (weekBrowse ?? []));
    this.error.set(periodResult.error ?? weekResult?.error ?? null);
    this.periodBusy.set(false);
    void this.loadWeekByMember(weekPayload, currentYear);
  }

  /** Fetches per-user daily totals for the active contributors of the current week (capped at 12). */
  private async loadWeekByMember(weekPayload: ReportPayload | null, year: number): Promise<void> {
    const active = [...(weekPayload?.contributors ?? [])]
      .filter((c) => c.combinedSeconds > 0)
      .sort((a, b) => b.combinedSeconds - a.combinedSeconds)
      .slice(0, 12);

    if (active.length === 0) {
      this.weekByMember.set([]);
      return;
    }

    // When one person accounts for all of the week's time, the team timeline already is their
    // timeline, so the per-user report request is skipped.
    const lone = active[0];
    if (active.length === 1 && weekPayload && lone.combinedSeconds === weekPayload.combinedSeconds) {
      this.weekByMember.set([
        { userId: lone.userId, name: lone.displayName, byDate: totalsByDate(weekPayload.timeline) },
      ]);
      return;
    }

    const results = await Promise.all(
      active.map(async (contributor) => {
        const res = await this.reports.fetchReport({
          range: 'week',
          year,
          source: 'all',
          scope: 'team',
          memberUserId: contributor.userId,
        });
        return {
          userId: contributor.userId,
          name: contributor.displayName,
          byDate: totalsByDate(res.data?.timeline ?? []),
        };
      }),
    );

    this.weekByMember.set(results);
  }

  /** Resets the members table to its first page and refreshes the exact team size. */
  private async refreshMembers(): Promise<void> {
    const [, total] = await Promise.all([this.memberList.reset(), this.team.countMembers()]);
    this.membersTotal.set(total);
    if (this.memberList.error()) {
      this.error.set(this.memberList.error());
    }
    await this.refreshLastActivity();
  }

  /** Last-activity lookups run only for members currently on screen (one bounded query each). */
  private async refreshLastActivity(): Promise<void> {
    const ids = this.memberList.items().map((member) => member.userId);
    const lastActivity = await this.activity.lastActivityByOwner(ids);
    this.lastActivity.update((current) => new Map([...current, ...lastActivity]));
  }

  /** Live-safe refresh: feed, languages, and project names. Does not reset the members table. */
  private async loadSupplementary(): Promise<void> {
    this.supplementaryBusy.set(true);

    const sinceIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();
    const [recent, languages, projects, browsing] = await Promise.all([
      this.activity.recentEvents({ limit: 50 }),
      this.activity.languageShares({ sinceIso }),
      this.team.listProjects(),
      this.activity.browsingVisits({ fromIso: sinceIso, toIso: new Date().toISOString() }),
    ]);
    const projectIds = recent.data.map((event) => event.projectId).filter((id): id is string => Boolean(id));
    const [projectNames, ownerNames] = await Promise.all([
      this.team.projectNamesFor(projectIds),
      this.team.displayNamesFor(recent.data.map((event) => event.ownerUserId)),
    ]);

    this.events.set(recent.data);
    this.recentVisits.set(browsing.data);
    this.languages.set(languages.data);
    this.projects.set(projects);
    this.projectNames.set(projectNames);
    this.memberNames.update((current) => new Map([...current, ...ownerNames]));
    this.error.set(recent.error ?? languages.error ?? browsing.error ?? this.error());
    this.supplementaryBusy.set(false);
  }

  private subscribeLiveActivity(): void {
    const client = this.auth.getClient();
    const teamId = this.auth.membership()?.teamId;
    if (!client || !teamId) {
      return;
    }

    this.activityChannel = client
      .channel(`admin-home-activity-${teamId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'activity_events' },
        () => {
          this.live.set(true);
          if (this.liveReloadTimer) {
            clearTimeout(this.liveReloadTimer);
          }
          this.liveReloadTimer = setTimeout(() => {
            void this.loadSupplementary();
          }, 750);
        },
      )
      .subscribe((status) => {
        this.live.set(status === 'SUBSCRIBED');
      });
  }

  private async callsFor(payload: ReportPayload | null): Promise<MeetCallRow[]> {
    if (!payload) {
      return [];
    }
    const result = await this.activity.meetCalls({ sinceIso: payload.from, untilIso: payload.to });
    return result.data;
  }

  private async visitsFor(payload: ReportPayload | null): Promise<BrowsingVisit[]> {
    if (!payload) {
      return [];
    }
    const result = await this.activity.browsingVisits({ fromIso: payload.from, toIso: payload.to });
    return result.data;
  }

  private valueOf(seconds: number | undefined): string {
    return seconds === undefined ? '—' : formatDuration(seconds);
  }
}
