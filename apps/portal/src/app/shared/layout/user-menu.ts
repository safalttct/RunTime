import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LucideChevronDown, LucideDownload, LucideLogOut, LucideUser } from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { readAppConfig } from '../../core/config/app-config';
import { PwaService } from '../../core/pwa/pwa.service';
import { Avatar } from '../ui/avatar';
import { ButtonDirective } from '../ui/button.directive';
import { ThemeToggle } from '../ui/theme-toggle';

let nextId = 0;

@Component({
  selector: 'app-user-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Avatar,
    ButtonDirective,
    LucideChevronDown,
    LucideDownload,
    LucideLogOut,
    LucideUser,
    RouterLink,
    ThemeToggle,
  ],
  host: {
    class: 'relative inline-flex',
    '(document:keydown.escape)': 'close()',
    '(document:click)': 'onDocumentClick($event)',
  },
  template: `
    <button
      type="button"
      appButton
      variant="secondary"
      class="size-11 gap-2 px-0 sm:h-11 sm:w-auto sm:gap-2 sm:ps-1.5 sm:pe-2.5"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="menuId"
      (click)="toggle()"
    >
      <app-avatar [name]="displayName()" size="sm" />
      <span class="hidden max-w-32 truncate text-sm sm:inline">{{ displayName() }}</span>
      <svg lucideChevronDown [size]="16" class="hidden shrink-0 sm:block"></svg>
      <span class="sr-only">Account menu</span>
    </button>

    @if (open()) {
      <div
        [id]="menuId"
        class="absolute end-0 top-full z-40 mt-2 w-64 rounded-2xl border border-glass-line bg-glass-strong p-2 shadow-glass backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-glass-strong"
      >
        <div class="px-3 py-2">
          <p class="truncate text-sm font-medium text-foreground">{{ displayName() }}</p>
          <p class="truncate text-xs text-muted">{{ email() }}</p>
          <p class="mt-1 text-xs text-accent-text">{{ roleLabel() }}</p>
          <p class="mt-1 text-[11px] text-muted">v{{ appVersion }}</p>
        </div>
        <div class="my-1 h-px bg-glass-line" role="separator"></div>
        <div class="px-2 py-2 lg:hidden">
          <p class="mb-2 px-1 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Appearance</p>
          <app-theme-toggle compact block />
        </div>
        <div class="my-1 h-px bg-glass-line lg:hidden" role="separator"></div>
        <a appButton variant="ghost" block class="justify-start" [routerLink]="profilePath()" (click)="close()">
          <svg lucideUser [size]="16"></svg>
          Profile
        </a>
        @if (pwa.canInstall()) {
          <button
            type="button"
            appButton
            variant="ghost"
            block
            class="justify-start"
            (click)="installApp()"
          >
            <svg lucideDownload [size]="16"></svg>
            Install app
          </button>
        } @else if (pwa.showIosHint()) {
          <p class="px-3 py-2 text-xs leading-relaxed text-muted">
            To install: tap Share, then Add to Home Screen.
          </p>
        }
        <button
          type="button"
          appButton
          variant="ghost"
          block
          class="justify-start"
          [disabled]="signingOut()"
          (click)="signOut()"
        >
          <svg lucideLogOut [size]="16"></svg>
          {{ signingOut() ? 'Signing out…' : 'Sign out' }}
        </button>
      </div>
    }
  `,
})
export class UserMenu {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly pwa = inject(PwaService);

  protected readonly menuId = `user-menu-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly signingOut = signal(false);
  protected readonly appVersion = readAppConfig().version;

  protected readonly email = computed(() => this.auth.user()?.email ?? '');

  protected readonly displayName = computed(() => {
    const metadata = this.auth.user()?.user_metadata as Record<string, unknown> | undefined;
    const name = typeof metadata?.['display_name'] === 'string' ? (metadata['display_name'] as string) : '';
    if (name.trim()) {
      return name.trim();
    }
    return this.email().split('@')[0] || 'Account';
  });

  protected readonly roleLabel = computed(() =>
    this.auth.membership()?.role === 'admin' ? 'Team admin' : 'Team member',
  );

  protected readonly profilePath = computed(() =>
    this.auth.membership()?.role === 'admin' ? '/admin/profile' : '/app/profile',
  );

  protected toggle(): void {
    this.open.update((value) => !value);
  }

  protected close(): void {
    this.open.set(false);
  }

  protected onDocumentClick(event: Event): void {
    if (this.open() && !this.host.nativeElement.contains(event.target as Node)) {
      this.close();
    }
  }

  protected async installApp(): Promise<void> {
    await this.pwa.promptInstall();
    this.close();
  }

  protected async signOut(): Promise<void> {
    if (this.signingOut()) {
      return;
    }
    this.signingOut.set(true);
    await this.auth.signOut();
    this.signingOut.set(false);
    this.close();
    await this.router.navigateByUrl('/login');
  }
}
