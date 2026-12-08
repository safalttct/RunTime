import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  LucideArrowRight,
  LucideChartColumn,
  LucideCode,
  LucideExternalLink,
  LucideHeartHandshake,
  LucideShieldCheck,
  LucideSparkles,
  LucideTimer,
  LucideUsersRound,
  LucideVideo,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { BrandLogo } from '../../shared/ui/brand-logo';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { GlassCard } from '../../shared/ui/glass-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { ThemeToggle } from '../../shared/ui/theme-toggle';

@Component({
  selector: 'app-about-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    BrandLogo,
    ButtonDirective,
    GlassCard,
    PageHeader,
    SectionCard,
    ThemeToggle,
    LucideArrowRight,
    LucideChartColumn,
    LucideCode,
    LucideExternalLink,
    LucideHeartHandshake,
    LucideShieldCheck,
    LucideSparkles,
    LucideTimer,
    LucideUsersRound,
    LucideVideo,
  ],
  templateUrl: './about.html',
})
export class AboutPage {
  private readonly route = inject(ActivatedRoute);
  protected readonly auth = inject(AuthService);

  protected readonly standalone = Boolean(this.route.snapshot.data['standalone']);

  protected readonly homePath = computed(() => {
    const role = this.auth.membership()?.role;
    return role === 'admin' ? '/admin' : '/app';
  });

  protected readonly setupPath = computed(() => {
    const role = this.auth.membership()?.role;
    return role === 'admin' ? '/admin/setup' : '/app/setup';
  });
}
