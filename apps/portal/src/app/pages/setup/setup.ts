import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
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
  CHROME_EXTENSION_VERSION,
  EDITOR_EXTENSION_VERSION,
} from './extension-versions';

type PlatformTab = 'chrome' | 'ide';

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

  protected readonly platformOptions: readonly SegmentOption[] = [
    { value: 'chrome', label: 'Chrome Extension' },
    { value: 'ide', label: 'VS Code & Cursor' },
  ];

  protected readonly activePlatform = signal<PlatformTab>('chrome');
  protected readonly copiedKey = signal<string | null>(null);

  protected readonly devicesPath = computed(() =>
    this.auth.membership()?.role === 'admin' ? '/admin/devices' : '/app/devices',
  );

  protected readonly chromeVersion = CHROME_EXTENSION_VERSION;
  protected readonly ideVersion = EDITOR_EXTENSION_VERSION;
  protected readonly chromeZipName = `runtime-chrome-extension-${CHROME_EXTENSION_VERSION}.zip`;
  protected readonly ideVsixName = `runtime-editor-${EDITOR_EXTENSION_VERSION}.vsix`;
  protected readonly chromeDownloadUrl = `/downloads/${this.chromeZipName}`;
  protected readonly ideDownloadUrl = `/downloads/${this.ideVsixName}`;
  protected readonly ideInstallCommand = `code --install-extension ${this.ideVsixName}`;

  protected setPlatform(value: string): void {
    if (value === 'chrome' || value === 'ide') {
      this.activePlatform.set(value);
    }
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
