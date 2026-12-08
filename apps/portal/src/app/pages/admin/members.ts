import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ActivityAnalyticsService } from '../../core/analytics/activity-analytics.service';
import { relativeTime } from '../../core/analytics/dashboard-math';
import { TeamDataService, TeamMemberRow } from '../../core/team/team-data.service';
import { Avatar } from '../../shared/ui/avatar';
import { Skeleton } from '../../shared/ui/skeleton';
import { EmptyState } from '../../shared/ui/empty-state';
import { FieldDirective } from '../../shared/ui/field.directive';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

interface MemberListRow {
  userId: string;
  name: string;
  lastActivity: string | null;
}

@Component({
  selector: 'app-admin-members',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Avatar, EmptyState, FieldDirective, PageHeader, SectionCard, Skeleton],
  templateUrl: './members.html',
})
export class AdminMembersPage implements OnInit {
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);

  protected readonly busy = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly members = signal<MemberListRow[]>([]);
  protected readonly filter = signal('');

  protected readonly filtered = computed(() => {
    const q = this.filter().trim().toLowerCase();
    const rows = this.members();
    if (!q) {
      return rows;
    }
    return rows.filter((row) => row.name.toLowerCase().includes(q));
  });

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected setFilter(value: string): void {
    this.filter.set(value);
  }

  protected relative(iso: string | null): string {
    return iso ? relativeTime(iso) : 'No activity yet';
  }

  private async reload(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);

    const all = await this.team.listMembers();
    const membersOnly = all.filter((row: TeamMemberRow) => row.role === 'member');
    const lastActivity = await this.activity.lastActivityByOwner(membersOnly.map((m) => m.userId));

    this.members.set(
      membersOnly
        .map((row) => ({
          userId: row.userId,
          name: row.displayName?.trim() || 'Unnamed member',
          lastActivity: lastActivity.get(row.userId) ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );

    this.busy.set(false);
  }
}
