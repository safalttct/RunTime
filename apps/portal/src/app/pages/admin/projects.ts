import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import {
  ActivityAnalyticsService,
  ActivityEvent,
  activityLabel,
} from '../../core/analytics/activity-analytics.service';
import { AuthService } from '../../core/auth/auth.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { relativeTime } from '../../core/analytics/dashboard-math';
import type { RealtimeChannel } from '@supabase/supabase-js';

interface ProjectActivityRow {
  projectId: string;
  projectName: string;
  memberName: string;
  source: string;
  occurredAt: string;
  label: string;
}

@Component({
  selector: 'app-admin-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ButtonDirective, EmptyState, PageHeader, SectionCard],
  templateUrl: './projects.html',
})
export class AdminProjectsPage implements OnInit, OnDestroy {
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private readonly auth = inject(AuthService);

  private channel: RealtimeChannel | null = null;

  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly recent = signal<ProjectActivityRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(true);
  protected readonly live = signal(false);

  protected readonly relative = (iso: string): string => relativeTime(iso);

  async ngOnInit(): Promise<void> {
    await this.reload();
    this.subscribeLive();
  }

  ngOnDestroy(): void {
    void this.channel?.unsubscribe();
    this.channel = null;
  }

  protected async reload(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);

    const [projects, members, events] = await Promise.all([
      this.team.listProjects(),
      this.team.listMembers(),
      this.activity.recentEvents({ limit: 24 }),
    ]);

    this.projects.set(projects);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const memberNames = new Map(
      members.map((m) => [m.userId, m.displayName?.trim() || 'Unnamed member']),
    );

    this.recent.set(
      events.data
        .filter((event): event is ActivityEvent & { projectId: string } => Boolean(event.projectId))
        .map((event) => ({
          projectId: event.projectId,
          projectName: names.get(event.projectId) ?? 'Project',
          memberName: memberNames.get(event.ownerUserId) ?? 'Team member',
          source: event.source === 'meet' ? 'Meet' : (event.language ?? 'Editor'),
          occurredAt: event.occurredAt,
          label: activityLabel(event.type),
        })),
    );
    this.error.set(events.error);
    this.busy.set(false);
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
          void this.reload();
        },
      )
      .subscribe((status) => {
        this.live.set(status === 'SUBSCRIBED');
      });
  }
}
