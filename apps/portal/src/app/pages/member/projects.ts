import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { AuthService } from '../../core/auth/auth.service';
import { GithubRepo, GithubReposService } from '../../core/github/github-repos.service';
import { type Page, PAGE_SIZE, decodeCursor, encodeCursor, pageFromRows } from '../../core/pagination/cursor';
import { PagedList } from '../../core/pagination/paged-list';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { FieldDirective } from '../../shared/ui/field.directive';
import { LoadMore } from '../../shared/ui/load-more';
import { PageHeader } from '../../shared/ui/page-header';
import { Skeleton } from '../../shared/ui/skeleton';
import { SectionCard } from '../../shared/ui/section-card';

@Component({
  selector: 'app-member-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    ButtonDirective,
    EmptyState,
    FieldDirective,
    LoadMore,
    PageHeader,
    SectionCard,
    Skeleton,
  ],
  templateUrl: './projects.html',
})
export class MemberProjectsPage implements OnInit {
  private readonly team = inject(TeamDataService);
  private readonly auth = inject(AuthService);
  private readonly github = inject(GithubReposService);
  private readonly fb = inject(FormBuilder);

  protected readonly projects = signal<ProjectRow[]>([]);
  // Pages are cut from `projects`, which is already loaded, so the list view adds no request.
  protected readonly projectList = new PagedList<ProjectRow>(async (cursor) => this.pageOfProjects(cursor));
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly archivingId = signal<string | null>(null);
  protected readonly showArchived = signal(false);
  protected readonly mergingId = signal<string | null>(null);
  protected readonly mergeTargetId = signal('');
  protected readonly mergeBusy = signal(false);

  protected readonly githubRepos = signal<GithubRepo[]>([]);
  protected readonly githubBusy = signal(false);
  protected readonly githubMessage = signal<string | null>(null);
  protected readonly githubNeedsReconnect = signal(false);
  protected readonly selectedRepoIds = signal<Set<number>>(new Set());
  protected readonly githubFilter = signal('');

  protected readonly hasGithubToken = computed(() => Boolean(this.auth.providerToken()));
  protected readonly filteredGithubRepos = computed(() => {
    const q = this.githubFilter().trim().toLowerCase();
    const repos = this.githubRepos();
    if (!q) {
      return repos;
    }
    return repos.filter(
      (repo) =>
        repo.fullName.toLowerCase().includes(q) ||
        (repo.description?.toLowerCase().includes(q) ?? false),
    );
  });
  protected readonly selectedCount = computed(() => this.selectedRepoIds().size);
  protected readonly activeProjects = computed(() =>
    this.projects().filter((project) => !project.archivedAt),
  );
  protected readonly mergeTargets = computed(() =>
    this.activeProjects().filter((project) => project.id !== this.mergingId()),
  );
  protected readonly activeProjectCount = computed(() => this.activeProjects().length);
  protected readonly archivedCount = computed(
    () => this.projects().filter((project) => project.archivedAt).length,
  );

  protected readonly createForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(1)]],
  });

  protected readonly aliasForm = this.fb.nonNullable.group({
    projectId: ['', Validators.required],
    alias: ['', Validators.required],
  });

  async ngOnInit(): Promise<void> {
    await this.reload();
    if (this.hasGithubToken()) {
      await this.loadGithubRepos();
    }
  }

  /**
   * One request: `projects` is the full list. It backs the paged view, the alias dropdown and
   * GitHub duplicate detection, so nothing fetches the same rows a second time.
   */
  protected async reload(): Promise<void> {
    this.projects.set(await this.team.listProjects());
    await this.projectList.reset();
  }

  /** Keyset page over the loaded list: the cursor encodes the last project id shown. */
  private pageOfProjects(cursor: string | null): Page<ProjectRow> {
    const all = this.showArchived() ? this.projects() : this.activeProjects();
    const afterId = cursor === null ? null : decodeCursor(cursor);
    if (cursor !== null && afterId === null) {
      return { items: [], nextCursor: null, error: 'Invalid cursor.' };
    }
    const start = afterId === null ? 0 : all.findIndex((project) => project.id === afterId) + 1;
    if (start === 0 && afterId !== null) {
      // The cursor project is gone (list reloaded); there is nothing after it to show.
      return { items: [], nextCursor: null, error: null };
    }
    return { error: null, ...pageFromRows(all.slice(start), PAGE_SIZE, (project) => project.id) };
  }

  protected async createProject(): Promise<void> {
    this.error.set(null);
    if (this.createForm.invalid) {
      this.createForm.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    const { error } = await this.team.createProject(this.createForm.controls.name.value);
    this.busy.set(false);
    if (error) {
      this.error.set(error);
      return;
    }
    this.createForm.reset();
    await this.reload();
  }

  protected async addAlias(): Promise<void> {
    this.error.set(null);
    if (this.aliasForm.invalid) {
      this.aliasForm.markAllAsTouched();
      return;
    }
    const { projectId, alias } = this.aliasForm.getRawValue();
    this.busy.set(true);
    const { error } = await this.team.addAlias(projectId, alias);
    this.busy.set(false);
    if (error) {
      this.error.set(error);
      return;
    }
    this.aliasForm.controls.alias.reset('');
    await this.reload();
  }

  protected async setShowArchived(show: boolean): Promise<void> {
    this.showArchived.set(show);
    this.cancelMerge();
    await this.projectList.reset();
  }

  protected startMerge(projectId: string): void {
    this.mergingId.set(projectId);
    const first = this.projects().find((project) => !project.archivedAt && project.id !== projectId);
    this.mergeTargetId.set(first?.id ?? '');
    this.error.set(null);
  }

  protected cancelMerge(): void {
    this.mergingId.set(null);
    this.mergeTargetId.set('');
  }

  protected async confirmMerge(sourceId: string): Promise<void> {
    const targetId = this.mergeTargetId();
    if (!targetId || targetId === sourceId || this.mergeBusy()) {
      return;
    }
    this.error.set(null);
    this.mergeBusy.set(true);
    try {
      const { error } = await this.team.mergeProjects(sourceId, targetId);
      if (error) {
        this.error.set(error);
        return;
      }
      this.cancelMerge();
      await this.reload();
    } finally {
      this.mergeBusy.set(false);
    }
  }

  protected async restore(projectId: string): Promise<void> {
    if (this.archivingId() !== null) {
      return;
    }
    this.error.set(null);
    this.archivingId.set(projectId);
    try {
      const { error } = await this.team.restoreProject(projectId);
      if (error) {
        this.error.set(error);
        return;
      }
      await this.reload();
    } finally {
      this.archivingId.set(null);
    }
  }

  protected async archive(projectId: string): Promise<void> {
    if (this.archivingId() !== null) {
      return;
    }
    this.error.set(null);
    this.archivingId.set(projectId);
    try {
      const { error } = await this.team.archiveProject(projectId);
      if (error) {
        this.error.set(error);
        return;
      }
      await this.reload();
    } finally {
      this.archivingId.set(null);
    }
  }

  protected async connectGithub(): Promise<void> {
    this.githubMessage.set(null);
    const { error } = await this.auth.connectGitHubRepos('/app/projects');
    if (error) {
      this.githubMessage.set(error.message);
    }
  }

  protected async loadGithubRepos(): Promise<void> {
    this.githubBusy.set(true);
    this.githubMessage.set(null);
    const result = await this.github.listRepos();
    this.githubBusy.set(false);
    this.githubNeedsReconnect.set(result.needsReconnect);
    this.githubRepos.set(result.repos);
    this.selectedRepoIds.set(new Set());
    if (result.error) {
      this.githubMessage.set(result.error);
    }
  }

  protected setGithubFilter(value: string): void {
    this.githubFilter.set(value);
  }

  protected toggleRepo(repoId: number, checked: boolean): void {
    const next = new Set(this.selectedRepoIds());
    if (checked) {
      next.add(repoId);
    } else {
      next.delete(repoId);
    }
    this.selectedRepoIds.set(next);
  }

  protected isRepoSelected(repoId: number): boolean {
    return this.selectedRepoIds().has(repoId);
  }

  protected isRepoAlreadyImported(repo: GithubRepo): boolean {
    const keys = new Set(
      this.projects().flatMap((project) => [
        project.name.trim().toLowerCase(),
        ...project.aliases.map((alias) => alias.trim().toLowerCase()),
      ]),
    );
    return keys.has(repo.name.toLowerCase()) || keys.has(repo.fullName.toLowerCase());
  }

  protected selectVisibleRepos(): void {
    const next = new Set(this.selectedRepoIds());
    for (const repo of this.filteredGithubRepos()) {
      if (!this.isRepoAlreadyImported(repo)) {
        next.add(repo.id);
      }
    }
    this.selectedRepoIds.set(next);
  }

  protected clearRepoSelection(): void {
    this.selectedRepoIds.set(new Set());
  }

  protected async importSelectedRepos(): Promise<void> {
    const selectedIds = this.selectedRepoIds();
    const selected = this.githubRepos().filter((repo) => selectedIds.has(repo.id));
    if (selected.length === 0) {
      this.githubMessage.set('Select at least one repository to import.');
      return;
    }

    this.githubBusy.set(true);
    this.githubMessage.set(null);
    const result = await this.github.importRepos(selected, this.projects());
    await this.reload();
    this.githubBusy.set(false);

    const parts: string[] = [];
    if (result.imported.length) {
      parts.push(`Imported ${result.imported.length}.`);
    }
    if (result.skipped.length) {
      parts.push(`Skipped ${result.skipped.length} already present.`);
    }
    if (result.errors.length) {
      parts.push(result.errors.slice(0, 3).join(' '));
    }
    this.githubMessage.set(parts.join(' ') || 'Nothing to import.');
    this.selectedRepoIds.set(new Set());
  }
}
