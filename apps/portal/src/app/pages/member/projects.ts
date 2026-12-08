import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ProjectRow, TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { EmptyState } from '../../shared/ui/empty-state';
import { FieldDirective } from '../../shared/ui/field.directive';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

@Component({
  selector: 'app-member-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, ButtonDirective, EmptyState, FieldDirective, PageHeader, SectionCard],
  templateUrl: './projects.html',
})
export class MemberProjectsPage implements OnInit {
  private readonly team = inject(TeamDataService);
  private readonly fb = inject(FormBuilder);

  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly createForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(1)]],
  });

  protected readonly aliasForm = this.fb.nonNullable.group({
    projectId: ['', Validators.required],
    alias: ['', Validators.required],
  });

  async ngOnInit(): Promise<void> {
    await this.reload();
  }

  protected async reload(): Promise<void> {
    this.projects.set(await this.team.listProjects());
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

  protected async archive(projectId: string): Promise<void> {
    this.error.set(null);
    const { error } = await this.team.archiveProject(projectId);
    if (error) {
      this.error.set(error);
      return;
    }
    await this.reload();
  }
}
