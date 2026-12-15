import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  LucideArrowRight,
  LucideCheck,
  LucideCode,
  LucideCopy,
  LucideDownload,
  LucideFolderOpen,
  LucideGlobe,
  LucideKeyRound,
  LucideTerminal,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { GlassCard } from '../../shared/ui/glass-card';
import { PageHeader } from '../../shared/ui/page-header';
import { SectionCard } from '../../shared/ui/section-card';
import { SegmentOption, SegmentedControl } from '../../shared/ui/segmented-control';
import {
  ANDROID_STUDIO_PLUGIN_VERSION,
  CHROME_EXTENSION_VERSION,
  EDITOR_EXTENSION_VERSION,
  VISUAL_STUDIO_EXTENSION_VERSION,
} from './extension-versions';

type PlatformTab = 'chrome' | 'ide' | 'visual-studio' | 'android-studio';

const FRAGMENT_PLATFORMS: Record<string, PlatformTab> = {
  'setup-chrome': 'chrome',
  'setup-editor': 'ide',
  'setup-visual-studio': 'visual-studio',
  'setup-android-studio': 'android-studio',
};

@Component({
  selector: 'app-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ButtonDirective,
    GlassCard,
    PageHeader,
    SectionCard,
    SegmentedControl,
    LucideArrowRight,
    LucideCheck,
    LucideCode,
    LucideCopy,
    LucideDownload,
    LucideFolderOpen,
    LucideGlobe,
    LucideKeyRound,
    LucideTerminal,
  ],
  templateUrl: './setup.html',
})
export class SetupPage {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);

  constructor() {
    // Update notices deep-link to a plugin guide, for example /app/setup#setup-visual-studio.
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => this.openFragment(fragment));
  }

  protected readonly platformOptions: readonly SegmentOption[] = [
    { value: 'chrome', label: 'Browser extension' },
    { value: 'ide', label: 'VS Code, Cursor & Antigravity' },
    { value: 'visual-studio', label: 'Visual Studio' },
    { value: 'android-studio', label: 'Android Studio' },
  ];

  protected readonly activePlatform = signal<PlatformTab>('chrome');
  protected readonly copiedKey = signal<string | null>(null);

  protected readonly devicesPath = computed(() =>
    this.auth.membership()?.role === 'admin' ? '/admin/devices' : '/app/devices',
  );

  protected readonly chromeVersion = CHROME_EXTENSION_VERSION;
  protected readonly ideVersion = EDITOR_EXTENSION_VERSION;
  protected readonly visualStudioVersion = VISUAL_STUDIO_EXTENSION_VERSION;
  protected readonly androidStudioVersion = ANDROID_STUDIO_PLUGIN_VERSION;
  protected readonly chromeZipName = `runtime-chrome-extension-${CHROME_EXTENSION_VERSION}.zip`;
  protected readonly ideVsixName = `runtime-editor-${EDITOR_EXTENSION_VERSION}.vsix`;
  protected readonly visualStudioVsixName = `runtime-visual-studio-${VISUAL_STUDIO_EXTENSION_VERSION}.vsix`;
  protected readonly androidStudioZipName = `runtime-android-studio-${ANDROID_STUDIO_PLUGIN_VERSION}.zip`;
  protected readonly chromeDownloadUrl = `/downloads/${this.chromeZipName}`;
  protected readonly ideDownloadUrl = `/downloads/${this.ideVsixName}`;
  protected readonly visualStudioDownloadUrl = `/downloads/${this.visualStudioVsixName}`;
  protected readonly androidStudioDownloadUrl = `/downloads/${this.androidStudioZipName}`;
  protected readonly ideInstallCommand = `code --install-extension ${this.ideVsixName}`;

  protected setPlatform(value: string): void {
    if (value === 'chrome' || value === 'ide' || value === 'visual-studio' || value === 'android-studio') {
      this.activePlatform.set(value);
    }
  }

  private openFragment(fragment: string | null): void {
    const platform = fragment ? FRAGMENT_PLATFORMS[fragment] : undefined;
    if (!platform || !fragment) {
      return;
    }
    this.activePlatform.set(platform);
    // Wait one render so the selected platform's guide exists before scrolling to it.
    setTimeout(() => document.getElementById(fragment)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  protected jumpToGuide(platform: PlatformTab): void {
    this.activePlatform.set(platform);
    const target = document.getElementById('setup-guide');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  protected async copyText(key: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.copiedKey.set(key);
      setTimeout(() => {
        if (this.copiedKey() === key) {
          this.copiedKey.set(null);
        }
      }, 2000);
    } catch {
      // Clipboard API may be blocked in non-secure contexts; ignore silently.
    }
  }
}
