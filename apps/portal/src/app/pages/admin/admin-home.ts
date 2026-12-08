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
  LanguageShare,
  activityLabel,
} from '../../core/analytics/activity-analytics.service';
import {
  formatPercent,
  formatYmd,
  mondayIndex,
  netCodingSeconds,
  projectTotals,
  relativeTime,
  share,
  shiftYmd,
  totalsByDate,
  ymdInReportZone,
} from '../../core/analytics/dashboard-math';
import { AuthService } from '../../core/auth/auth.service';
import { ReportContributor, ReportPayload, ReportService } from '../../core/reports/report.service';
import { TeamDataService, TeamMemberRow } from '../../core/team/team-data.service';
import { ActivityFeed, FeedItem } from '../../shared/widgets/activity-feed';
import { BarChart, BarDatum } from '../../shared/widgets/bar-chart';
import { DonutChart, DonutSegment } from '../../shared/widgets/donut-chart';
import { ShareList, ShareRow } from '../../shared/widgets/share-list';
import { Avatar } from '../../shared/ui/avatar';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { MetricCard, MetricStatus } from '../../shared/ui/metric-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';

type RangeKey = 'today' | 'week';
type ChartMetric = 'coding' | 'meeting' | 'combined';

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
    Avatar,
    ButtonDirective,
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
  ],
  templateUrl: './admin-home.html',
})
export class AdminHomePage implements OnInit, OnDestroy {
  private readonly reports = inject(ReportService);
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);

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
    { value: 'combined', label: 'Combined' },
  ];

  protected readonly range = signal<RangeKey>('week');
  protected readonly metric = signal<ChartMetric>('combined');
  protected readonly periodBusy = signal(true);
  protected readonly supplementaryBusy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly period = signal<ReportPayload | null>(null);
  protected readonly week = signal<ReportPayload | null>(null);
  protected readonly members = signal<TeamMemberRow[]>([]);
  protected readonly lastActivity = signal<Map<string, string>>(new Map());
  protected readonly events = signal<ActivityEvent[]>([]);
  protected readonly languages = signal<LanguageShare[]>([]);
  protected readonly projectNames = signal<Map<string, string>>(new Map());

  protected readonly teamName = computed(() => this.auth.membership()?.teamName ?? 'your team');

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
    return { coding: payload.codingSeconds, meeting: payload.meetingSeconds, combined: payload.combinedSeconds };
  });

  protected readonly kpiStatus = computed<MetricStatus>(() => {
    if (this.periodBusy()) {
      return 'loading';
    }
    return this.error() && !this.period() ? 'error' : 'ready';
  });

  protected readonly codingValue = computed(() => this.valueOf(this.summary()?.coding));
  protected readonly combinedValue = computed(() => this.valueOf(this.summary()?.combined));
  protected readonly format = (seconds: number): string => formatDuration(seconds);

  protected readonly activeMembers = computed(
    () => (this.period()?.contributors ?? []).filter((c) => c.combinedSeconds > 0).length,
  );

  protected readonly activeMembersValue = computed(() =>
    this.period() ? `${this.activeMembers()} / ${this.members().length}` : '—',
  );

  protected readonly averageValue = computed(() => {
    const combined = this.summary()?.combined;
    const count = this.members().length;
    if (combined === undefined) {
      return '—';
    }
    return count > 0 ? formatDuration(combined / count) : '—';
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
    return this.members()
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
    return (option?.label ?? 'Combined').toLowerCase();
  });

  protected readonly weekBars = computed<BarDatum[]>(() => {
    const todayYmd = ymdInReportZone(new Date());
    const monday = shiftYmd(todayYmd, -mondayIndex(todayYmd));
    const byDate = totalsByDate(this.week()?.timeline ?? []);
    const metric = this.metric();
    return WEEKDAY_LABELS.map((label, index) => {
      const date = shiftYmd(monday, index);
      const value = (byDate.get(date) ?? ZERO)[metric];
      return { label, value, detail: formatDuration(value), highlight: date === todayYmd };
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
    const names = new Map(this.members().map((m) => [m.userId, m.displayName?.trim() || 'Unnamed member']));
    return this.events().map((event) => {
      const memberName = names.get(event.ownerUserId) ?? 'Team member';
      const projectName = event.projectId ? (this.projectNames().get(event.projectId) ?? 'Project') : 'Unassigned';
      const channel =
        event.source === 'meet'
          ? event.sessionId
            ? `Meet ${event.sessionId}`
            : 'Google Meet'
          : (event.language ?? 'Editor');
      return {
        id: event.key,
        title: `${memberName} · ${activityLabel(event.type)}`,
        meta: `${channel} · ${projectName}`,
        occurredAt: event.occurredAt,
      };
    });
  });

  protected readonly hasAnyActivity = computed(
    () => this.events().length > 0 || (this.period()?.combinedSeconds ?? 0) > 0,
  );

  protected readonly loadingAny = computed(() => this.periodBusy() || this.supplementaryBusy());

  protected readonly relative = (iso: string | null): string => (iso ? relativeTime(iso) : 'No activity yet');

  async ngOnInit(): Promise<void> {
    await Promise.all([this.loadPeriod(), this.loadSupplementary()]);
    this.subscribeLiveActivity();
  }

  ngOnDestroy(): void {
    if (this.liveReloadTimer) {
      clearTimeout(this.liveReloadTimer);
      this.liveReloadTimer = null;
    }
    void this.activityChannel?.unsubscribe();
    this.activityChannel = null;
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
      this.reports.fetchReport({ range, year, source: 'all', scope: 'team' }),
      range === 'week' ? null : this.reports.fetchReport({ range: 'week', year, source: 'all', scope: 'team' }),
    ]);

    this.period.set(periodResult.data ?? null);
    this.week.set(range === 'week' ? (periodResult.data ?? null) : (weekResult?.data ?? null));
    this.error.set(periodResult.error ?? weekResult?.error ?? null);
    this.periodBusy.set(false);
  }

  private async loadSupplementary(): Promise<void> {
    this.supplementaryBusy.set(true);

    const members = await this.team.listMembers();
    this.members.set(members);

    const sinceIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();
    const [recent, languages, lastActivity, projects] = await Promise.all([
      this.activity.recentEvents({ limit: 8 }),
      this.activity.languageShares({ sinceIso }),
      this.activity.lastActivityByOwner(members.map((m) => m.userId)),
      this.team.listProjects(),
    ]);

    this.events.set(recent.data);
    this.languages.set(languages.data);
    this.lastActivity.set(lastActivity);
    this.projectNames.set(new Map(projects.map((project) => [project.id, project.name])));
    this.error.set(recent.error ?? languages.error ?? this.error());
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

  private valueOf(seconds: number | undefined): string {
    return seconds === undefined ? '—' : formatDuration(seconds);
  }
}
