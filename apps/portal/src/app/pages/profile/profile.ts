import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../core/auth/auth.service';
import { TeamDataService } from '../../core/team/team-data.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { FieldDirective } from '../../shared/ui/field.directive';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';

@Component({
  selector: 'app-profile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ButtonDirective, FieldDirective, PageHeader, SectionCard],
  templateUrl: './profile.html',
})
export class ProfilePage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly team = inject(TeamDataService);

  protected readonly email = computed(() => this.auth.user()?.email ?? '');
  protected readonly roleLabel = computed(() =>
    this.auth.membership()?.role === 'admin' ? 'Team admin' : 'Team member',
  );
  protected readonly github = computed(() => this.auth.githubAccount());
  protected readonly githubEnabled = computed(() => this.auth.oauth().github);
  protected readonly hasPassword = computed(() => this.auth.needsCurrentPassword());
  protected readonly profilePath = computed(() =>
    this.auth.membership()?.role === 'admin' ? '/admin/profile' : '/app/profile',
  );

  protected readonly displayName = signal('');
  protected readonly currentPassword = signal('');
  protected readonly nextPassword = signal('');
  protected readonly confirmPassword = signal('');
  protected readonly nameBusy = signal(false);
  protected readonly passwordBusy = signal(false);
  protected readonly githubBusy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const user = this.auth.user();
    const client = this.auth.getClient();
    if (user && client) {
      const { data } = await client.from('profiles').select('display_name').eq('user_id', user.id).maybeSingle();
      const stored = (data?.display_name as string | null)?.trim();
      this.displayName.set(stored || this.auth.profileDisplayName());
      return;
    }
    this.displayName.set(this.auth.profileDisplayName());
  }

  protected async saveName(): Promise<void> {
    this.error.set(null);
    this.notice.set(null);
    this.nameBusy.set(true);
    const result = await this.auth.updateDisplayName(this.displayName());
    this.nameBusy.set(false);
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    const userId = this.auth.user()?.id;
    if (userId) {
      this.team.forgetDisplayName(userId);
    }
    this.displayName.set(this.auth.profileDisplayName());
    this.notice.set('Name saved.');
  }

  protected async savePassword(): Promise<void> {
    this.error.set(null);
    this.notice.set(null);
    if (this.nextPassword() !== this.confirmPassword()) {
      this.error.set('New password and confirmation do not match.');
      return;
    }
    const adding = !this.hasPassword();
    this.passwordBusy.set(true);
    const result = await this.auth.updatePassword(
      this.nextPassword(),
      adding ? null : this.currentPassword(),
    );
    this.passwordBusy.set(false);
    if (result.error) {
      this.error.set(result.error);
      return;
    }
    this.currentPassword.set('');
    this.nextPassword.set('');
    this.confirmPassword.set('');
    this.notice.set(adding ? 'Password added. You can also sign in with email.' : 'Password updated.');
  }

  protected async connectGitHub(): Promise<void> {
    this.error.set(null);
    this.notice.set(null);
    this.githubBusy.set(true);
    const result = await this.auth.linkGitHub(this.profilePath());
    this.githubBusy.set(false);
    if (result.error) {
      this.error.set(result.error.message);
    }
  }
}
