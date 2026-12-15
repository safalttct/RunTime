import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideCheck, LucideDownload, LucideFolderKanban, LucideLayers, LucideMonitorSmartphone, LucideTimer, LucideVideo } from '@lucide/angular';
import { formatDuration } from '@runtime/tracking-core';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  BROWSING_COLOR,
  BrowsingVisit,
  LanguageShare,
  MeetCallRow,
  activityLabel,
  meetingProviderColor,
  meetingProviderLabel,
  secondsByMeetingProvider,
} from '../../core/analytics/activity-analytics.service';
import {
  formatPercent,
  formatYmd,
  greetingFor,
  heatmapWindowStart,
  hintForDuplicateLabels,
  mondayIndex,
  netCodingSeconds,
  projectTotals,
  share,
  shiftYmd,
  totalsByDate,
  ymdInReportZone,
  zonedDayEndMs,
  zonedDayStartMs,
} from '../../core/analytics/dashboard-math';
import { AuthService } from '../../core/auth/auth.service';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ReportPayload, ReportService } from '../../core/reports/report.service';
import { SETUP_GUIDE_ANCHORS } from '../../core/updates/extension-catalog';
import { ExtensionUpdateAlertService } from '../../core/updates/extension-update-alert.service';
import type { UpdateNotice } from '../../core/updates/extension-update-policy';
import { ActivityFeed, FeedItem } from '../../shared/widgets/activity-feed';
import { ActivityHeatmap, HeatDay } from '../../shared/widgets/activity-heatmap';
import { BarChart, BarDatum } from '../../shared/widgets/bar-chart';
import { DonutChart, DonutSegment } from '../../shared/widgets/donut-chart';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';
import {
  SkeletonActivityFeed,
  SkeletonBarChart,
  SkeletonDonut,
  SkeletonHeatmap,
  SkeletonShareList,
} from '../../shared/ui/skeleton-patterns';
import { ActivityOverviewHero, formatShortOrdinalDate } from '../../shared/ui/activity-overview-hero';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { DateRangePicker, DateRangeSelection, buildDateRangeSelection } from '../../shared/ui/date-range-picker';
import { EmptyState } from '../../shared/ui/empty-state';
import { GlassCard } from '../../shared/ui/glass-card';
import { MetricCard, MetricStatus } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { TeamSettingsService } from '../../core/settings/team-settings.service';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type RangeKey = 'today' | 'week';
type ChartMetric = 'coding' | 'meeting' | 'combined' | 'browsing';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ZERO = { coding: 0, meeting: 0, combined: 0 };

@Component({
  selector: 'app-member-home',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ActivityOverviewHero,
    ButtonDirective,
    DateRangePicker,
    EmptyState,
    GlassCard,
    LucideCheck,
    LucideDownload,
    LucideFolderKanban,
    LucideLayers,
    LucideMonitorSmartphone,
    LucideTimer,
    LucideVideo,
    MetricCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
    ActivityFeed,
    ActivityHeatmap,
    BarChart,
    DonutChart,
    ShareList,
    SkeletonActivityFeed,
    SkeletonBarChart,
    SkeletonDonut,
    SkeletonHeatmap,
    SkeletonShareList,
  ],
  templateUrl: './member-home.html',
})
export class MemberHomePage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);
  private readonly settings = inject(TeamSettingsService);
  protected readonly extensionUpdates = inject(ExtensionUpdateAlertService);

  protected readonly projectsPath = '/app/projects';
  protected readonly devicesPath = '/app/devices';
  protected readonly setupPath = '/app/setup';
  protected readonly reportsPath = '/app/reports';
  protected readonly reportZone = computed(() => this.settings.settings().reportTimeZone);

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
    { label: 'Coding time', value: this.codingValue(), hint: 'Editor activity' },
    { label: 'Meeting time', value: this.meetingValue(), hint: 'Google Meet, Zoom, and Teams' },
    { label: 'Browsing time', value: this.browsingValue(), hint: 'Pages you visited' },
    {
      label: 'Active projects',
      value: this.activeProjectCount().toString(),
      hint: this.unassignedHint(),
    },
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
  protected readonly metric = signal<ChartMetric>('coding');
  protected readonly periodBusy = signal(true);
  protected readonly supplementaryBusy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly greetingPrefix = signal('Welcome back');

  protected readonly period = signal<ReportPayload | null>(null);
  protected readonly week = signal<ReportPayload | null>(null);
  protected readonly heatmap = signal<ReportPayload | null>(null);
  protected readonly events = signal<ActivityEvent[]>([]);
  protected readonly periodCalls = signal<MeetCallRow[]>([]);
  protected readonly weekCalls = signal<MeetCallRow[]>([]);
  private readonly periodVisits = signal<BrowsingVisit[]>([]);
  private readonly weekVisits = signal<BrowsingVisit[]>([]);
  private readonly recentVisits = signal<BrowsingVisit[]>([]);
  protected readonly languages = signal<LanguageShare[]>([]);
  protected readonly projects = signal<ProjectRow[]>([]);

  protected readonly firstName = computed(() => {
    const metadata = this.auth.user()?.user_metadata as Record<string, unknown> | undefined;
    const name = typeof metadata?.['display_name'] === 'string' ? (metadata['display_name'] as string).trim() : '';
    if (name) {
      return name.split(/\s+/)[0];
    }
    const local = (this.auth.user()?.email ?? '').split('@')[0];
    return local || 'there';
  });

  protected readonly greeting = computed(() => `${this.greetingPrefix()}, ${this.firstName()}`);

  protected readonly periodDescription = computed(() => this.dateSelection().label);

  protected readonly summary = computed(() => {
    const payload = this.period();
    if (!payload) {
      return null;
    }
    return {
      coding: payload.codingSeconds,
      meeting: payload.meetingSeconds,
      combined: payload.combinedSeconds,
      unassigned: payload.unassignedSeconds,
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
  protected readonly browsingSeconds = computed(() => {
    const payload = this.period();
    if (!payload) {
      return 0;
    }
    return clippedVisitSeconds(this.periodVisits(), Date.parse(payload.from), Date.parse(payload.to));
  });
  protected readonly browsingValue = computed(() => formatDuration(this.browsingSeconds()));

  protected readonly unassignedSeconds = computed(() => this.summary()?.unassigned ?? 0);
  protected readonly unassignedValue = computed(() => formatDuration(this.unassignedSeconds()));

  protected readonly unassignedHint = computed(() => {
    const unassigned = this.summary()?.unassigned;
    return unassigned === undefined ? 'Unassigned time: —' : `Unassigned time: ${formatDuration(unassigned)}`;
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
    return (option?.label ?? 'Coding').toLowerCase();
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
      return {
        label,
        value,
        detail: formatDuration(value),
        highlight: date === todayYmd,
        parts,
      };
    });
  });

  protected readonly heatDays = computed<HeatDay[]>(() => {
    const payload = this.heatmap();
    const todayYmd = ymdInReportZone(new Date());
    const start = heatmapWindowStart(todayYmd);
    const byDate = totalsByDate(payload?.timeline ?? []);
    const days: HeatDay[] = [];
    for (let date = start; date <= todayYmd; date = shiftYmd(date, 1)) {
      const totals = byDate.get(date) ?? ZERO;
      days.push({ date, seconds: netCodingSeconds(totals) });
    }
    return days;
  });

  protected readonly heatHasData = computed(() => this.heatDays().some((day) => day.seconds > 0));

  protected readonly languageRows = computed<ShareRow[]>(() =>
    this.languages().map((item) => ({
      label: item.language,
      share: item.share,
      detail: formatPercent(item.share),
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

  /** True once any real activity exists. Drives the setup guidance instead of placeholder numbers. */
  protected readonly hasAnyActivity = computed(
    () =>
      this.events().length > 0 ||
      this.recentVisits().length > 0 ||
      this.browsingSeconds() > 0 ||
      (this.period()?.combinedSeconds ?? 0) > 0 ||
      (this.heatmap()?.combinedSeconds ?? 0) > 0,
  );

  protected readonly loadingAny = computed(() => this.periodBusy() || this.supplementaryBusy());

  async ngOnInit(): Promise<void> {
    this.greetingPrefix.set(greetingFor(new Date()));
    await Promise.all([this.loadPeriod(), this.loadSupplementary()]);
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
        scope: 'self',
      }),
      sel.range === 'week'
        ? null
        : this.reports.fetchReport({ range: 'week', year: currentYear, source: 'all', scope: 'self' }),
    ]);

    const periodPayload = periodResult.data ?? null;
    const weekPayload = sel.range === 'week' ? periodPayload : (weekResult?.data ?? null);
    const ownerUserId = this.auth.user()?.id;
    const [periodMeet, weekMeet, periodBrowse, weekBrowse] = await Promise.all([
      this.callsFor(periodPayload, ownerUserId),
      weekPayload === periodPayload ? Promise.resolve(null) : this.callsFor(weekPayload, ownerUserId),
      this.visitsFor(periodPayload, ownerUserId),
      weekPayload === periodPayload ? Promise.resolve(null) : this.visitsFor(weekPayload, ownerUserId),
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
    const todayYmd = ymdInReportZone(new Date());
    const year = Number(todayYmd.slice(0, 4));
    const ownerUserId = this.auth.user()?.id;
    const sinceIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();

    const [heat, recent, languages, projects, browsing] = await Promise.all([
      this.reports.fetchReport({
        range: 'custom',
        from: `${heatmapWindowStart(todayYmd)}T00:00:00+05:30`,
        to: new Date().toISOString(),
        year,
        source: 'all',
        scope: 'self',
      }),
      this.activity.recentEvents({ ownerUserId, limit: 50 }),
      this.activity.languageShares({ ownerUserId, sinceIso }),
      this.team.listProjects(),
      this.activity.browsingVisits({
        fromIso: sinceIso,
        toIso: new Date().toISOString(),
        ownerUserId,
      }),
    ]);

    this.heatmap.set(heat.data ?? null);
    this.events.set(recent.data);
    this.recentVisits.set(browsing.data);
    this.languages.set(languages.data);
    this.projects.set(projects);
    this.error.set(heat.error ?? recent.error ?? languages.error ?? browsing.error ?? this.error());
    this.supplementaryBusy.set(false);
    void this.extensionUpdates.refresh();
  }

  protected guideAnchor(notice: UpdateNotice): string {
    return SETUP_GUIDE_ANCHORS[notice.target];
  }

  private async callsFor(payload: ReportPayload | null, ownerUserId: string | undefined): Promise<MeetCallRow[]> {
    if (!payload) {
      return [];
    }
    const result = await this.activity.meetCalls({ ownerUserId, sinceIso: payload.from, untilIso: payload.to });
    return result.data;
  }

  private async visitsFor(payload: ReportPayload | null, ownerUserId: string | undefined): Promise<BrowsingVisit[]> {
    if (!payload) {
      return [];
    }
    const result = await this.activity.browsingVisits({
      fromIso: payload.from,
      toIso: payload.to,
      ownerUserId,
    });
    return result.data;
  }

  private valueOf(seconds: number | undefined): string {
    return seconds === undefined ? '—' : formatDuration(seconds);
  }
}

function clippedVisitSeconds(visits: readonly BrowsingVisit[], fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return 0;
  }
  return visits.reduce((sum, visit) => {
    const start = Math.max(Date.parse(visit.startedAt), fromMs);
    const end = Math.min(Date.parse(visit.endedAt), toMs);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return sum;
    }
    return sum + Math.max(0, Math.round((end - start) / 1000));
  }, 0);
}
