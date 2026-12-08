import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ThemeService } from '../../core/theme/theme.service';

export type BrandLogoSize = 'sm' | 'md' | 'lg';

const HEIGHT: Record<BrandLogoSize, string> = {
  sm: 'h-6',
  md: 'h-8',
  lg: 'h-10 sm:h-12',
};

/** Official wordmark. Dark logo (cream) on dark surfaces, light logo (ink) on light surfaces. */
@Component({
  selector: 'app-brand-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex shrink-0' },
  template: `<img
    [src]="src()"
    alt="RunTime"
    width="1361"
    height="270"
    decoding="async"
    [class]="imageClass()"
  />`,
})
export class BrandLogo {
  private readonly theme = inject(ThemeService);

  readonly size = input<BrandLogoSize>('md');

  protected readonly src = computed(() =>
    this.theme.isDark() ? 'brand/logos/runtime-dark.svg' : 'brand/logos/runtime-light.svg',
  );

  protected readonly imageClass = computed(() => `${HEIGHT[this.size()]} w-auto`);
}
