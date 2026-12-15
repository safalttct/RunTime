import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ActivityAnalyticsService } from '../../core/analytics/activity-analytics.service';
import { relativeTime } from '../../core/analytics/dashboard-math';
import { PAGE_SIZE } from '../../core/pagination/cursor';
import { PagedList } from '../../core/pagination/paged-list';
import { TeamDataService } from '../../core/team/team-data.service';
import { Avatar } from '../../shared/ui/avatar';
import { Skeleton } from '../../shared/ui/skeleton';
import { EmptyState } from '../../shared/ui/empty-state';
import { FieldDirective } from '../../shared/ui/field.directive';
import { LoadMore } from '../../shared/ui/load-more';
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
  imports: [RouterLink, Avatar, EmptyState, FieldDirective, LoadMore, PageHeader, SectionCard, Skeleton],
  templateUrl: './members.html',
})
export class AdminMembersPage implements OnInit, OnDestroy {
  private readonly team = inject(TeamDataService);
  private readonly activity = inject(ActivityAnalyticsService);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly filter = signal('');
  protected readonly memberList = new PagedList<MemberListRow>(async (cursor) => {
    const page = await this.team.listMembersPage(cursor, PAGE_SIZE, {
      role: 'member',
      search: this.filter().trim(),
    });
    if (page.error) {
      return { items: [], nextCursor: null, error: page.error };
    }
    const lastActivity = await this.activity.lastActivityByOwner(page.items.map((member) => member.userId));
    return {
      error: null,
      nextCursor: page.nextCursor,
      items: page.items
        .map((row) => ({
          userId: row.userId,
          name: row.displayName?.trim() || 'Unnamed member',
          lastActivity: lastActivity.get(row.userId) ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });

  protected readonly listDescription = computed(() => {
    if (this.memberList.loading() && this.memberList.items().length === 0) {
      return 'Loading…';
    }
    const shown = this.memberList.items().length;
    return this.memberList.hasMore() ? `Showing ${shown}` : `${shown} members`;
  });

  async ngOnInit(): Promise<void> {
    await this.memberList.reset();
  }

  ngOnDestroy(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
  }

  protected setFilter(value: string): void {
    this.filter.set(value);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      void this.memberList.reset();
    }, 250);
  }

  protected relative(iso: string | null): string {
    return iso ? relativeTime(iso) : 'No activity yet';
  }
}
