import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import {
  LucideArrowRight,
  LucideChartColumn,
  LucideDownload,
  LucideFolderKanban,
  LucideHouse,
  LucideInfo,
  LucideMonitorSmartphone,
  LucideSettings,
  LucideUserRound,
  LucideUsersRound,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { ThemeToggle } from '../ui/theme-toggle';
import { BrandLogo } from '../ui/brand-logo';

export type NavIcon =
  | 'home'
  | 'reports'
  | 'devices'
  | 'download'
  | 'team'
  | 'projects'
  | 'user'
  | 'settings'
  | 'info';

export interface NavItem {
  label: string;
  path: string;
  icon: NavIcon;
  group: string;
  exact?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const ACTIVE_LINK =
  'bg-accent-strong text-white shadow-glass-accent hover:bg-accent-pressed hover:text-white';
const IDLE_LINK = 'text-muted hover:bg-foreground/[0.06] hover:text-foreground';

/** Floating glass navigation. Used both as the desktop sidebar and inside the mobile drawer. */
@Component({
  selector: 'app-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    RouterLinkActive,
    BrandLogo,
    ThemeToggle,
    LucideArrowRight,
    LucideChartColumn,
    LucideDownload,
    LucideFolderKanban,
    LucideHouse,
    LucideInfo,
    LucideMonitorSmartphone,
    LucideSettings,
    LucideUserRound,
    LucideUsersRound,
  ],
  host: { class: 'block h-full' },
  template: `
    <nav
      aria-label="Primary"
      class="flex h-full flex-col gap-6 overflow-y-auto rounded-3xl border border-glass-line bg-glass-strong p-4 shadow-glass backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-glass-strong"
    >
      <div class="flex items-center justify-between gap-3 px-2 pt-2">
        <a
          routerLink="/"
          aria-label="RunTime home"
          class="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          (click)="navigate.emit()"
        >
          <app-brand-logo size="md" />
        </a>
      </div>

      @for (group of groups(); track group.label) {
        <div class="flex flex-col gap-2">
          <p class="px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">{{ group.label }}</p>
          <ul class="flex flex-col gap-1">
            @for (item of group.items; track item.path) {
              <li>
                <a
                  [routerLink]="item.path"
                  routerLinkActive
                  #rla="routerLinkActive"
                  [routerLinkActiveOptions]="{ exact: !!item.exact }"
                  (click)="navigate.emit()"
                  [attr.aria-current]="rla.isActive ? 'page' : null"
                  [class]="(rla.isActive ? active : idle) + ' flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none'"
                >
                  @switch (item.icon) {
                    @case ('home') {
                      <svg lucideHouse [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('reports') {
                      <svg lucideChartColumn [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('devices') {
                      <svg lucideMonitorSmartphone [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('download') {
                      <svg lucideDownload [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('team') {
                      <svg lucideUsersRound [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('projects') {
                      <svg lucideFolderKanban [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('user') {
                      <svg lucideUserRound [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('settings') {
                      <svg lucideSettings [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                    @case ('info') {
                      <svg lucideInfo [size]="18" [strokeWidth]="1.75" class="shrink-0"></svg>
                    }
                  }
                  <span class="truncate">{{ item.label }}</span>
                </a>
              </li>
            }
          </ul>
        </div>
      }

      <div class="mt-auto flex flex-col gap-4">
        <div class="rounded-2xl border border-glass-line bg-foreground/[0.03] p-4">
          <p class="text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Workspace</p>
          <p class="mt-1 truncate font-heading text-base font-medium text-foreground">
            {{ auth.membership()?.teamName ?? 'Your team' }}
          </p>
          <p class="text-xs text-muted">{{ roleLabel() }}</p>
          <p class="mt-3 text-xs leading-relaxed text-muted">
            Install the editor or Chrome extension, then pair it to start tracking automatically.
          </p>
          <a
            [routerLink]="devicesPath()"
            (click)="navigate.emit()"
            class="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Set up tracking
            <svg lucideArrowRight [size]="16" class="shrink-0"></svg>
          </a>
        </div>
        <div class="lg:hidden">
          <p class="mb-2 px-1 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Appearance</p>
          <app-theme-toggle block />
        </div>
      </div>
    </nav>
  `,
})
export class AppSidebar {
  protected readonly auth = inject(AuthService);

  readonly items = input.required<readonly NavItem[]>();
  readonly navigate = output<void>();

  protected readonly active = ACTIVE_LINK;
  protected readonly idle = IDLE_LINK;

  protected readonly groups = computed<NavGroup[]>(() => {
    const groups: NavGroup[] = [];
    for (const item of this.items()) {
      const existing = groups.find((group) => group.label === item.group);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.push({ label: item.group, items: [item] });
      }
    }
    return groups;
  });

  protected readonly roleLabel = computed(() =>
    this.auth.membership()?.role === 'admin' ? 'Admin' : 'Member',
  );

  protected readonly devicesPath = computed(() =>
    this.auth.membership()?.role === 'admin' ? '/admin/setup' : '/app/setup',
  );
}
