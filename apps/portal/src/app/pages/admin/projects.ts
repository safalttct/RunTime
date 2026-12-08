import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  activityLabel,
} from '../../core/analytics/activity-analytics.service';
import { AuthService } from '../../core/auth/auth.service';
import { PagedList } from '../../core/pagination/paged-list';
import { Avatar } from '../../shared/ui/avatar';
import { Skeleton } from '../../shared/ui/skeleton';
import { EmptyState } from '../../shared/ui/empty-state';
import { LoadMore } from '../../shared/ui/load-more';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { relativeTime } from '../../core/analytics/dashboard-math';
import type { RealtimeChannel } from '@supabase/supabase-js';

interface RecentProjectRow {
  projectId: string;
  projectName: string;
  lastAt: string;
  lastMemberName: string;
  memberCount: number;
  lastLabel: string;
}

interface MemberActivityRow {
  userId: string;
  memberName: string;
  projectId: string;
  projectName: string;
  otherProjects: string[];
  source: string;
  occurredAt: string;
  label: string;
}

@Component({
  selector: 'app-admin-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, EmptyState, LoadMore, PageHeader, SectionCard, Skeleton],
  templateUrl: './projects.html',
})
export class AdminProjectsPage implements OnInit, OnDestroy {
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);

  private channel: RealtimeChannel | null = null;
  private liveReloadTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly projectList = new PagedList<ProjectRow>((cursor) => this.team.listProjectsPage(cursor));
  protected readonly recent = signal<MemberActivityRow[]>([]);
  protected readonly recentProjects = signal<RecentProjectRow[]>([]);
  protected readonly recentError = signal<string | null>(null);
  protected readonly recentBusy = signal(true);
  protected readonly error = computed(() => this.recentError() ?? this.projectList.error());
  protected readonly live = signal(false);

  protected readonly relative = (iso: string): string => relativeTime(iso);

  async ngOnInit(): Promise<void> {
    await Promise.all([this.projectList.reset(), this.loadRecent()]);
    this.subscribeLive();
  }

  ngOnDestroy(): void {
    if (this.liveReloadTimer) {
      clearTimeout(this.liveReloadTimer);
    }
    this.liveReloadTimer = null;
    void this.channel?.unsubscribe();
    this.channel = null;
  }

  /** Refreshes the activity panel only, grouped to one latest row per member. */
  protected async loadRecent(): Promise<void> {
    this.recentBusy.set(true);
    this.recentError.set(null);

    const events = await this.activity.recentEvents({ limit: 100 });
    const withProject = events.data.filter(
      (event): event is ActivityEvent & { projectId: string } => Boolean(event.projectId),
    );
    const [projectNames, memberNames] = await Promise.all([
      this.team.projectNamesFor(withProject.map((event) => event.projectId)),
      this.team.displayNamesFor(withProject.map((event) => event.ownerUserId)),
    ]);

    const byUser = new Map<string, MemberActivityRow>();
    const seenProjectsByUser = new Map<string, Set<string>>();
    const byProject = new Map<
      string,
      { projectName: string; lastAt: string; lastMember: string; lastLabel: string; members: Set<string> }
    >();

    for (const event of withProject) {
      const projectName = projectNames.get(event.projectId) ?? 'Project';
      const memberName = memberNames.get(event.ownerUserId) ?? 'Team member';
      const label = activityLabel(event.type);

      const project = byProject.get(event.projectId);
      if (!project) {
        byProject.set(event.projectId, {
          projectName,
          lastAt: event.occurredAt,
          lastMember: memberName,
          lastLabel: label,
          members: new Set([event.ownerUserId]),
        });
      } else {
        project.members.add(event.ownerUserId);
        if (Date.parse(event.occurredAt) > Date.parse(project.lastAt)) {
          project.lastAt = event.occurredAt;
          project.lastMember = memberName;
          project.lastLabel = label;
        }
      }

      const existing = byUser.get(event.ownerUserId);

      if (!existing) {
        byUser.set(event.ownerUserId, {
          userId: event.ownerUserId,
          memberName: memberNames.get(event.ownerUserId) ?? 'Team member',
          projectId: event.projectId,
          projectName,
          otherProjects: [],
          source: event.source === 'meet' ? 'Meet' : (event.language ?? 'Editor'),
          occurredAt: event.occurredAt,
          label: activityLabel(event.type),
        });
        seenProjectsByUser.set(event.ownerUserId, new Set([event.projectId]));
      } else {
        const seen = seenProjectsByUser.get(event.ownerUserId)!;
        if (!seen.has(event.projectId)) {
          seen.add(event.projectId);
          existing.otherProjects.push(projectName);
        }
      }
    }

    this.recent.set([...byUser.values()]);
    this.recentProjects.set(
      [...byProject.entries()]
        .map(([projectId, p]) => ({
          projectId,
          projectName: p.projectName,
          lastAt: p.lastAt,
          lastMemberName: p.lastMember,
          memberCount: p.members.size,
          lastLabel: p.lastLabel,
        }))
        .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt)),
    );
    this.recentError.set(events.error);
    this.recentBusy.set(false);
  }

  private subscribeLive(): void {
    const client = this.auth.getClient();
    const teamId = this.auth.membership()?.teamId;
    if (!client || !teamId) {
      return;
    }

    this.channel = client
      .channel(`admin-projects-${teamId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'activity_events' },
        () => {
          this.live.set(true);
          // A burst of new events (e.g. a heartbeat flood) triggers one reload, not one per event.
          if (this.liveReloadTimer) {
            clearTimeout(this.liveReloadTimer);
          }
          this.liveReloadTimer = setTimeout(() => {
            void this.loadRecent();
          }, 750);
        },
      )
      .subscribe((status) => {
        this.live.set(status === 'SUBSCRIBED');
      });
  }
}
