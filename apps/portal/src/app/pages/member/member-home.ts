import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideFolderKanban, LucideLayers, LucideMonitorSmartphone, LucideTimer, LucideVideo } from '@lucide/angular';
import { formatDuration } from '@runtime/tracking-core';
import { ActivityAnalyticsService, ActivityEvent, LanguageShare, activityLabel } from '../../core/analytics/activity-analytics.service';
import {
  formatPercent,
  formatYmd,
  greetingFor,
  heatmapWindowStart,
  mondayIndex,
  netCodingSeconds,
  projectTotals,
  share,
  shiftYmd,
  totalsByDate,
  ymdInReportZone,
} from '../../core/analytics/dashboard-math';
import { AuthService } from '../../core/auth/auth.service';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ReportPayload, ReportService } from '../../core/reports/report.service';
import { ActivityFeed, FeedItem } from '../../shared/widgets/activity-feed';
import { ActivityHeatmap, HeatDay } from '../../shared/widgets/activity-heatmap';
import { BarChart, BarDatum } from '../../shared/widgets/bar-chart';
import { DonutChart, DonutSegment } from '../../shared/widgets/donut-chart';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { GlassCard } from '../../shared/ui/glass-card';
import { MetricCard, MetricStatus } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type RangeKey = 'today' | 'week';
type ChartMetric = 'coding' | 'meeting' | 'combined';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ZERO = { coding: 0, meeting: 0, combined: 0 };

@Component({
  selector: 'app-member-home',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ButtonDirective,
    EmptyState,
    GlassCard,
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
  ],
  templateUrl: './member-home.html',
})
export class MemberHomePage implements OnInit {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);

  protected readonly rangeOptions: readonly SegmentOption[] = [
    { value: 'today', label: 'Today' },
    { value: 'week', label: 'This week' },
  ];
  protected readonly metricOptions: readonly SegmentOption[] = [
    { value: 'coding', label: 'Coding' },
    { value: 'meeting', label: 'Meetings' },
    { value: 'combined', label: 'Combined' },
  ];

  protected readonly range = signal<RangeKey>('today');
  protected readonly metric = signal<ChartMetric>('coding');
  protected readonly periodBusy = signal(true);
  protected readonly supplementaryBusy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly greetingPrefix = signal('Welcome back');

  protected readonly period = signal<ReportPayload | null>(null);
  protected readonly week = signal<ReportPayload | null>(null);
  protected readonly heatmap = signal<ReportPayload | null>(null);
  protected readonly events = signal<ActivityEvent[]>([]);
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

  protected readonly periodDescription = computed(() => {
    const today = ymdInReportZone(new Date());
    if (this.range() === 'today') {
      return `Today, ${formatYmd(today)}.`;
    }
    const monday = shiftYmd(today, -mondayIndex(today));
    return `This week, ${formatYmd(monday)} to ${formatYmd(shiftYmd(monday, 6))}.`;
  });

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
  protected readonly combinedValue = computed(() => this.valueOf(this.summary()?.combined));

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
    return rows.map((row) => ({
      label: row.label,
      share: share(row.combined, total),
      detail: `${formatDuration(row.combined)} · ${formatPercent(share(row.combined, total))}`,
    }));
  });

  protected readonly distribution = computed<DonutSegment[]>(() => {
    const summary = this.summary();
    const meeting = summary?.meeting ?? 0;
    const net = netCodingSeconds({ ...ZERO, meeting, combined: summary?.combined ?? 0 });
    const total = net + meeting;
    return [
      {
        label: 'Coding (excluding meetings)',
        value: net,
        detail: `${formatDuration(net)} · ${formatPercent(share(net, total))}`,
        tone: 'primary',
      },
      {
        label: 'Meetings',
        value: meeting,
        detail: `${formatDuration(meeting)} · ${formatPercent(share(meeting, total))}`,
        tone: 'secondary',
      },
    ];
  });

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
      const value = totals[metric];
      return { label, value, detail: formatDuration(value), highlight: date === todayYmd };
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
    return this.events().map((event) => {
      const project = event.projectId ? (names.get(event.projectId) ?? 'Project') : 'Unassigned';
      const channel =
        event.source === 'meet'
          ? event.sessionId
            ? `Meet ${event.sessionId}`
            : 'Google Meet'
          : (event.language ?? 'Unknown language');
      return {
        id: event.key,
        title: activityLabel(event.type),
        meta: `${channel} · ${project}`,
        occurredAt: event.occurredAt,
      };
    });
  });

  /** True once any real activity exists. Drives the setup guidance instead of placeholder numbers. */
  protected readonly hasAnyActivity = computed(
    () =>
      this.events().length > 0 ||
      (this.period()?.combinedSeconds ?? 0) > 0 ||
      (this.heatmap()?.combinedSeconds ?? 0) > 0,
  );

  protected readonly loadingAny = computed(() => this.periodBusy() || this.supplementaryBusy());

  async ngOnInit(): Promise<void> {
    this.greetingPrefix.set(greetingFor(new Date()));
    await Promise.all([this.loadPeriod(), this.loadSupplementary()]);
  }

  protected async setRange(value: string): Promise<void> {
    if (value !== 'today' && value !== 'week') {
      return;
    }
    if (value === this.range()) {
      return;
    }
    this.range.set(value);
    await this.loadPeriod();
  }

  protected setMetric(value: string): void {
    if (value === 'coding' || value === 'meeting' || value === 'combined') {
      this.metric.set(value);
    }
  }

  private async loadPeriod(): Promise<void> {
    this.periodBusy.set(true);
    this.error.set(null);

    const todayYmd = ymdInReportZone(new Date());
    const year = Number(todayYmd.slice(0, 4));
    const range = this.range();

    const [periodResult, weekResult] = await Promise.all([
      this.reports.fetchReport({ range, year, source: 'all', scope: 'self' }),
      range === 'week' ? null : this.reports.fetchReport({ range: 'week', year, source: 'all', scope: 'self' }),
    ]);

    this.period.set(periodResult.data ?? null);
    this.week.set(range === 'week' ? (periodResult.data ?? null) : (weekResult?.data ?? null));
    this.error.set(periodResult.error ?? weekResult?.error ?? null);
    this.periodBusy.set(false);
  }

  private async loadSupplementary(): Promise<void> {
    this.supplementaryBusy.set(true);
    const todayYmd = ymdInReportZone(new Date());
    const year = Number(todayYmd.slice(0, 4));
    const ownerUserId = this.auth.user()?.id;
    const sinceIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();

    const [heat, recent, languages, projects] = await Promise.all([
      this.reports.fetchReport({
        range: 'custom',
        from: `${heatmapWindowStart(todayYmd)}T00:00:00+05:30`,
        to: new Date().toISOString(),
        year,
        source: 'all',
        scope: 'self',
      }),
      this.activity.recentEvents({ ownerUserId, limit: 8 }),
      this.activity.languageShares({ ownerUserId, sinceIso }),
      this.team.listProjects(),
    ]);

    this.heatmap.set(heat.data ?? null);
    this.events.set(recent.data);
    this.languages.set(languages.data);
    this.projects.set(projects);
    this.error.set(heat.error ?? recent.error ?? languages.error ?? this.error());
    this.supplementaryBusy.set(false);
  }

  private valueOf(seconds: number | undefined): string {
    return seconds === undefined ? '—' : formatDuration(seconds);
  }
}
