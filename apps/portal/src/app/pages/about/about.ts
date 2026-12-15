import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideArrowRight, LucideDynamicIcon, LucideExternalLink } from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { PRODUCT_FEATURES } from '../../core/product/product-features';
import { BrandLogo } from '../../shared/ui/brand-logo';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { GlassCard } from '../../shared/ui/glass-card';
import { PageHeader } from '../../shared/ui/page-header';
import { ThemeToggle } from '../../shared/ui/theme-toggle';

interface PluginItem {
  readonly name: string;
  readonly platform: string;
  readonly logo: string;
}

interface PluginGroup {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly items: readonly PluginItem[];
}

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
    ThemeToggle,
    LucideArrowRight,
    LucideDynamicIcon,
    LucideExternalLink,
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

  protected readonly hoveredNode = signal<'ide' | 'chrome' | null>(null);

  /** Rendered from the product catalog. Add a feature there to show it here. */
  protected readonly ideaPoints = PRODUCT_FEATURES;

  protected readonly pluginGroups: readonly PluginGroup[] = [
    {
      id: 'browsers',
      label: 'Browsers',
      description: 'Install the browser extension in Chrome, Edge, Brave, or Opera.',
      items: [
        { name: 'Chrome', platform: 'Browser', logo: '/images/chrome-logo.png' },
        { name: 'Edge', platform: 'Browser', logo: '/images/edge-logo.png' },
        { name: 'Brave', platform: 'Browser', logo: '/images/brave-logo.png' },
        { name: 'Opera', platform: 'Browser', logo: '/images/opera-logo.png' },
      ],
    },
    {
      id: 'meetings',
      label: 'Meetings',
      description: 'That same extension tracks Google Meet, Zoom, and Microsoft Teams.',
      items: [
        { name: 'Meet', platform: 'Google Meet', logo: '/images/meet-logo.png' },
        { name: 'Zoom', platform: 'Zoom', logo: '/images/zoom-logo.png' },
        { name: 'Teams', platform: 'Microsoft Teams', logo: '/images/teams-logo.png' },
      ],
    },
    {
      id: 'editors',
      label: 'Editors',
      description: 'Editor plugins track coding time and mark Git commits and pushes in the IDE you already use.',
      items: [
        { name: 'VS Code', platform: 'Editor', logo: '/images/vscode-logo.png' },
        { name: 'Cursor', platform: 'Editor', logo: '/images/cursor-logo.png' },
        { name: 'Antigravity', platform: 'Editor', logo: '/images/antigravity-logo.png' },
        { name: 'Visual Studio', platform: '.NET · VSIX', logo: '/images/visual-studio-logo.png' },
        { name: 'Android Studio', platform: 'Flutter · Plugin', logo: '/images/android-studio-logo.png' },
      ],
    },
  ];
}
