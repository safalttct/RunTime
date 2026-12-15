import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideChartColumn, LucideLayers, LucideZap } from '@lucide/angular';
import { BrandLogo } from '../ui/brand-logo';
import { ThemeToggle } from '../ui/theme-toggle';
import { BackgroundEffects } from './background-effects';
import { RouteEnter } from '../ui/route-enter';

/**
 * Shared frame for /login and /signup: floating glass header, marketing hero, and a
 * projected authentication card. The card comes first on mobile so the form is
 * reachable without scrolling past the hero.
 */
@Component({
  selector: 'app-auth-layout',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, BackgroundEffects, BrandLogo, ThemeToggle, LucideChartColumn, LucideLayers, LucideZap, RouteEnter],
  template: `
    <app-background-effects variant="auth" />

    <div class="relative min-h-dvh overflow-x-clip">
      <div class="mx-auto flex min-h-dvh w-full max-w-[1400px] flex-col px-4 pb-10 sm:px-6 lg:px-10">
        <header
          class="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-glass-line bg-glass-strong px-3 py-2 shadow-glass backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-glass-strong sm:px-5 safe-pad-t"
        >
          <a
            routerLink="/login"
            aria-label="RunTime home"
            class="min-w-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          >
            <app-brand-logo size="header" />
          </a>
          <app-theme-toggle compact class="shrink-0" />
        </header>

        <main appRouteEnter class="grid flex-1 items-center gap-10 py-8 lg:grid-cols-2 lg:gap-16 lg:py-12">
          <section aria-labelledby="hero-heading" class="order-2 min-w-0 lg:order-1">
            <p
              class="inline-flex items-center gap-2 rounded-full border border-glass-line bg-glass px-3 py-1.5 text-sm text-muted shadow-glass backdrop-blur-md supports-[backdrop-filter:blur(1px)]:bg-glass"
            >
              <svg lucideZap [size]="15" class="text-accent"></svg>
              Developer productivity
            </p>

            <h1
              id="hero-heading"
              class="mt-5 font-heading text-[2rem] font-medium leading-[1.08] tracking-tight text-foreground sm:text-5xl lg:text-6xl"
            >
              Automatic time tracking for developers.
            </h1>
            <p class="mt-4 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
              Know how you code, where you spend time, and improve your focus, automatically.
            </p>

            <ul class="mt-8 grid max-w-lg grid-cols-3 gap-2 sm:gap-4">
              <li class="flex flex-col items-center gap-2 text-center">
                <span
                  class="flex size-12 items-center justify-center rounded-2xl border border-glass-line bg-glass-strong text-accent shadow-glass backdrop-blur-md supports-[backdrop-filter:blur(1px)]:bg-glass-strong"
                >
                  <svg lucideZap [size]="20"></svg>
                </span>
                <span class="text-xs leading-tight text-muted sm:text-sm">Automatic Tracking</span>
              </li>
              <li class="flex flex-col items-center gap-2 text-center">
                <span
                  class="flex size-12 items-center justify-center rounded-2xl border border-glass-line bg-glass-strong text-accent shadow-glass backdrop-blur-md supports-[backdrop-filter:blur(1px)]:bg-glass-strong"
                >
                  <svg lucideChartColumn [size]="20"></svg>
                </span>
                <span class="text-xs leading-tight text-muted sm:text-sm">Coding Insights</span>
              </li>
              <li class="flex flex-col items-center gap-2 text-center">
                <span
                  class="flex size-12 items-center justify-center rounded-2xl border border-glass-line bg-glass-strong text-accent shadow-glass backdrop-blur-md supports-[backdrop-filter:blur(1px)]:bg-glass-strong"
                >
                  <svg lucideLayers [size]="20"></svg>
                </span>
                <span class="text-xs leading-tight text-muted sm:text-sm">Open Source</span>
              </li>
            </ul>
          </section>

          <div class="order-1 min-w-0 lg:order-2">
            <ng-content />
          </div>
        </main>
      </div>
    </div>
  `,
})
export class AuthLayout {}
