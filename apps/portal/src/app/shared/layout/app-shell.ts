import { ChangeDetectionStrategy, Component, OnInit, inject, signal, viewChild } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink, RouterOutlet } from '@angular/router';
import { LucideMenu } from '@lucide/angular';
import { BrandLogo } from '../ui/brand-logo';
import { ButtonDirective } from '../ui/button.directive';
import { ThemeToggle } from '../ui/theme-toggle';
import { AppSidebar, NavItem } from './app-sidebar';
import { BackgroundEffects } from './background-effects';
import { MobileNavigation } from './mobile-navigation';
import { UserMenu } from './user-menu';
import { RouteEnter } from '../ui/route-enter';

/** Authenticated application frame: floating glass sidebar on large screens, glass top bar and drawer below. */
@Component({
  selector: 'app-shell',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    RouterOutlet,
    AppSidebar,
    MobileNavigation,
    BackgroundEffects,
    BrandLogo,
    ButtonDirective,
    ThemeToggle,
    UserMenu,
    LucideMenu,
    RouteEnter,
  ],
  template: `
    <app-background-effects />

    <a
      href="#main-content"
      class="sr-only z-50 rounded-xl bg-accent-strong px-4 py-2 text-sm font-medium text-white focus:not-sr-only focus:fixed focus:start-4 focus:top-4"
      >Skip to content</a
    >

    <div class="relative min-h-dvh overflow-x-clip">
      <div
        class="mx-auto flex min-h-dvh w-full max-w-[1600px] gap-6 px-3 pb-10 pt-3 sm:px-5 lg:px-6 lg:pt-6 2xl:px-8"
      >
        <aside class="sidebar-enter sticky top-6 hidden h-[calc(100dvh-3rem)] w-64 shrink-0 self-start lg:block xl:w-72">
          <app-sidebar [items]="nav()" />
        </aside>

        <div class="flex min-w-0 flex-1 flex-col gap-6">
          <header
            class="sticky top-3 z-30 flex items-center justify-between gap-3 rounded-2xl border border-glass-line bg-glass-strong px-3 py-2 shadow-glass backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-glass-strong lg:static lg:border-0 lg:bg-transparent lg:px-0 lg:py-0 lg:shadow-none lg:backdrop-blur-none"
          >
            <div class="flex min-w-0 items-center gap-3 lg:hidden">
              <button
                type="button"
                appButton
                variant="secondary"
                class="w-11 shrink-0 px-0"
                aria-label="Open navigation"
                (click)="mobileNav().open()"
              >
                <svg lucideMenu [size]="18"></svg>
              </button>
              <a routerLink="/" aria-label="RunTime home" class="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
                <app-brand-logo size="sm" />
              </a>
            </div>

            <div class="ms-auto flex items-center gap-2 sm:gap-3">
              <app-theme-toggle class="hidden lg:inline-flex" />
              <app-user-menu />
            </div>
          </header>

          <main id="main-content" tabindex="-1" appRouteEnter class="min-w-0 flex-1 outline-none">
            <router-outlet />
          </main>
        </div>
      </div>

      <app-mobile-navigation [items]="nav()" />
    </div>
  `,
})
export class AppShell implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly title = inject(Title);

  protected readonly nav = signal<NavItem[]>([]);
  protected readonly mobileNav = viewChild.required(MobileNavigation);

  ngOnInit(): void {
    const data = this.route.snapshot.data;
    const pageTitle = (data['title'] as string | undefined) ?? 'RunTime';
    this.title.setTitle(`${pageTitle} · RunTime`);
    this.nav.set((data['nav'] as NavItem[] | undefined) ?? []);
  }
}
