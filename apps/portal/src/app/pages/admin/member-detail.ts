import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  LucideFolderKanban,
  LucideGlobe,
  LucideLayers,
  LucideTimer,
  LucideVideo,
} from '@lucide/angular';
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
import { ReportPayload, ReportService } from '../../core/reports/report.service';
import { istWeekendBounds } from '../../core/reports/weekend-support';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ActivityFeed, FeedItem } from '../../shared/widgets/activity-feed';
import { DailyTimelineCard } from '../../shared/widgets/daily-timeline-card';
import { BarChart, BarDatum } from '../../shared/widgets/bar-chart';
import { DonutChart, DonutSegment } from '../../shared/widgets/donut-chart';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';
import {
  SkeletonActivityFeed,
  SkeletonBarChart,
  SkeletonDonut,
  SkeletonShareList,
} from '../../shared/ui/skeleton-patterns';
import { Avatar } from '../../shared/ui/avatar';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { DateRangePicker, DateRangeSelection, buildDateRangeSelection } from '../../shared/ui/date-range-picker';
import { EmptyState } from '../../shared/ui/empty-state';
import { MetricCard, MetricStatus } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type ChartMetric = 'coding' | 'meeting' | 'combined' | 'browsing';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ZERO = { coding: 0, meeting: 0, combined: 0 };

@Component({
  selector: 'app-admin-member-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    Avatar,
    ButtonDirective,
    DateRangePicker,
    EmptyState,
    LucideFolderKanban,
    LucideGlobe,
    LucideLayers,
    LucideTimer,
    LucideVideo,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
    ActivityFeed,
    DailyTimelineCard,
    BarChart,
    DonutChart,
    ShareList,
    SkeletonActivityFeed,
    SkeletonBarChart,
    SkeletonDonut,
    SkeletonShareList,
  ],
  templateUrl: './member-detail.html',
})
export class AdminMemberDetailPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);

  protected readonly userId = signal<string>('');
  protected readonly memberName = signal('Member');
  protected readonly dateSelection = signal<DateRangeSelection>(buildDateRangeSelection('week'));
  protected readonly weekendLabel = signal<string | null>(null);
  protected readonly metric = signal<ChartMetric>('combined');
  protected readonly periodBusy = signal(true);
  protected readonly supplementaryBusy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly period = signal<ReportPayload | null>(null);
  protected readonly week = signal<ReportPayload | null>(null);
  protected readonly events = signal<ActivityEvent[]>([]);
  private readonly periodCalls = signal<MeetCallRow[]>([]);
  private readonly weekCalls = signal<MeetCallRow[]>([]);
  private readonly periodVisits = signal<BrowsingVisit[]>([]);
  private readonly weekVisits = signal<BrowsingVisit[]>([]);
  private readonly recentVisits = signal<BrowsingVisit[]>([]);
  protected readonly languages = signal<LanguageShare[]>([]);
  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly lastActivity = signal<string | null>(null);

  protected readonly metricOptions: readonly SegmentOption[] = [
    { value: 'coding', label: 'Coding' },
    { value: 'meeting', label: 'Meetings' },
    { value: 'browsing', label: 'Browsing' },
    { value: 'combined', label: 'Combined' },
  ];

  protected readonly periodDescription = computed(() => this.dateSelection().label);

  protected readonly summary = computed(() => {
    const data = this.period();
    if (!data) {
      return null;
    }
    return {
      coding: data.codingSeconds,
      meeting: data.meetingSeconds,
      combined: data.combinedSeconds,
      unassigned: data.unassignedSeconds,
    };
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

  protected readonly unassignedHint = computed(() => {
    const seconds = this.summary()?.unassigned ?? 0;
    return seconds > 0 ? `${formatDuration(seconds)} unassigned` : 'No unassigned time';
  });

  protected readonly projectRows = computed(() => projectTotals(this.period()?.timeline ?? []));

  protected readonly activeProjectCount = computed(
    () => this.projectRows().filter((row) => row.key !== 'unassigned' && row.combined > 0).length,
  );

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
    return WEEKDAY_LABELS.map((label, index) => {
      const date = shiftYmd(monday, index);
      const totals = byDate.get(date) ?? ZERO;
      const dayStart = zonedDayStartMs(date);
      const dayEnd = zonedDayEndMs(date);
      const browsing = clippedVisitSeconds(this.weekVisits(), dayStart, dayEnd);
      const value = metric === 'browsing' ? browsing : totals[metric];
      const dayCalls = this.weekCalls().filter((call) => ymdInReportZone(new Date(call.startedAt)) === date);
      const providerRows = metric === 'meeting' ? secondsByMeetingProvider(dayCalls) : [];
      const parts =
        metric === 'meeting'
          ? providerRows.map((row) => ({ value: row.seconds, color: meetingProviderColor(row.provider) }))
          : metric === 'browsing' && browsing > 0
            ? [{ value: browsing, color: BROWSING_COLOR }]
            : undefined;
      return { label, value, detail: formatDuration(value), highlight: date === todayYmd, parts };
    });
  });

  protected readonly languageRows = computed<ShareRow[]>(() =>
    this.languages().map((row) => ({
      label: row.language,
      share: row.share,
      detail: `${row.events} events`,
    })),
  );

  protected readonly feedItems = computed<FeedItem[]>(() => {
    const names = new Map(this.projects().map((project) => [project.id, project.name]));
    const groups = new Map<
      string,
      { id: string; title: string; project: string; channels: Set<string>; occurredAt: string; color?: string }
    >();

    for (const event of this.events()) {
      const project = event.projectId ? (names.get(event.projectId) ?? 'Project') : 'Unassigned';
      const provider = event.source === 'meet' ? (event.provider ?? 'google_meet') : null;
      const channel = provider ? meetingProviderLabel(provider) : (event.language ?? 'Editor');
      const key = `${event.projectId ?? 'unassigned'}::${event.source}::${event.type}::${provider ?? ''}`;

      const existing = groups.get(key);
      if (!existing) {
        groups.set(key, {
          id: key,
          title: activityLabel(event.type),
          project,
          channels: new Set([channel]),
          occurredAt: event.occurredAt,
          color: provider ? meetingProviderColor(provider) : undefined,
        });
      } else {
        existing.channels.add(channel);
      }

      if (groups.size >= 8) {
        break;
      }
    }

    const activity = [...groups.values()].map((group) => ({
      id: group.id,
      title: group.title,
      meta: `${[...group.channels].slice(0, 3).join(', ')} · ${group.project}`,
      occurredAt: group.occurredAt,
      color: group.color,
    }));

    const browsing = this.recentVisits().slice(0, 8).map((visit) => ({
      id: `browse:${visit.id}`,
      title: visit.pageTitle || visit.domain,
      meta: `Browsing · ${visit.domain}`,
      occurredAt: visit.startedAt,
      color: BROWSING_COLOR,
    }));

    return [...activity, ...browsing]
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
      .slice(0, 8);
  });

  protected readonly hasAnyActivity = computed(
    () => (this.summary()?.combined ?? 0) > 0 || this.events().length > 0 || this.recentVisits().length > 0 || this.browsingSeconds() > 0,
  );

  protected readonly loadingAny = computed(() => this.periodBusy() || this.supplementaryBusy());

  async ngOnInit(): Promise<void> {
    const userId = this.route.snapshot.paramMap.get('userId')?.trim() ?? '';
    if (!userId) {
      await this.router.navigateByUrl('/admin/members');
      return;
    }
    this.userId.set(userId);

    const weekendParam = this.route.snapshot.queryParamMap.get('weekend')?.trim() ?? '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(weekendParam)) {
      const bounds = istWeekendBounds(weekendParam, ymdInReportZone(new Date()));
      this.weekendLabel.set(bounds.label);
      this.dateSelection.set({
        preset: 'custom',
        range: 'custom',
        year: bounds.year,
        from: bounds.fromIso,
        to: bounds.toIso,
        label: `Weekend support · ${bounds.label}`,
        shortLabel: `Weekend · ${bounds.label}`,
      });
    }

    const members = await this.team.listMembers();
    const target = members.find((m) => m.userId === userId);
    if (!target || target.role === 'admin') {
      this.error.set('That member was not found (admins are not listed here).');
      this.periodBusy.set(false);
      this.supplementaryBusy.set(false);
      return;
    }

    this.memberName.set(target.displayName?.trim() || 'Unnamed member');
    await Promise.all([this.loadPeriod(), this.loadSupplementary()]);
  }

  protected async onRangeChange(selection: DateRangeSelection): Promise<void> {
    this.weekendLabel.set(null);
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
    const memberUserId = this.userId();

    const [periodResult, weekResult] = await Promise.all([
      this.reports.fetchReport({
        range: sel.range,
        year: sel.year,
        from: sel.from,
        to: sel.to,
        source: 'all',
        scope: 'team',
        memberUserId,
      }),
      sel.range === 'week'
        ? null
        : this.reports.fetchReport({
            range: 'week',
            year: currentYear,
            source: 'all',
            scope: 'team',
            memberUserId,
          }),
    ]);

    const periodPayload = periodResult.data ?? null;
    const weekPayload = sel.range === 'week' ? periodPayload : (weekResult?.data ?? null);
    const [periodMeet, weekMeet, periodBrowse, weekBrowse] = await Promise.all([
      this.callsFor(periodPayload, memberUserId),
      weekPayload === periodPayload ? Promise.resolve(null) : this.callsFor(weekPayload, memberUserId),
      this.visitsFor(periodPayload, memberUserId),
      weekPayload === periodPayload ? Promise.resolve(null) : this.visitsFor(weekPayload, memberUserId),
    ]);
    this.period.set(periodPayload);
    this.week.set(weekPayload);
    this.periodCalls.set(periodMeet);
    this.weekCalls.set(weekPayload === periodPayload ? periodMeet : (weekMeet ?? []));
    this.periodVisits.set(periodBrowse);
    this.weekVisits.set(weekPayload === periodPayload ? periodBrowse : (weekBrowse ?? []));
    this.error.set(periodResult.error ?? weekResult?.error ?? null);
    this.periodBusy.set(false);
  }

  private async loadSupplementary(): Promise<void> {
    this.supplementaryBusy.set(true);
    const ownerUserId = this.userId();
    const sinceIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();

    const [recent, languages, projects, lastMap, browsing] = await Promise.all([
      this.activity.recentEvents({ ownerUserId, limit: 50 }),
      this.activity.languageShares({ ownerUserId, sinceIso }),
      this.team.listProjects(),
      this.activity.lastActivityByOwner([ownerUserId]),
      this.activity.browsingVisits({
        ownerUserId,
        fromIso: sinceIso,
        toIso: new Date().toISOString(),
      }),
    ]);

    this.events.set(recent.data);
    this.recentVisits.set(browsing.data);
    this.languages.set(languages.data);
    this.projects.set(projects);
    this.lastActivity.set(lastMap.get(ownerUserId) ?? null);
    this.error.set(recent.error ?? languages.error ?? browsing.error ?? this.error());
    this.supplementaryBusy.set(false);
  }

  private async callsFor(payload: ReportPayload | null, ownerUserId: string): Promise<MeetCallRow[]> {
    if (!payload || !ownerUserId) {
      return [];
    }
    const result = await this.activity.meetCalls({
      ownerUserId,
      sinceIso: payload.from,
      untilIso: payload.to,
    });
    return result.data;
  }

  private async visitsFor(payload: ReportPayload | null, ownerUserId: string): Promise<BrowsingVisit[]> {
    if (!payload || !ownerUserId) {
      return [];
    }
    const result = await this.activity.browsingVisits({
      ownerUserId,
      fromIso: payload.from,
      toIso: payload.to,
    });
    return result.data;
  }

  private valueOf(seconds: number | undefined): string {
    return seconds === undefined ? '—' : formatDuration(seconds);
  }

  protected relative(iso: string | null): string {
    return iso ? relativeTime(iso) : 'No activity yet';
  }
}
