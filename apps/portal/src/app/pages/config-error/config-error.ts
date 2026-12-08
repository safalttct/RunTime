import { ChangeDetectionStrategy, Component } from '@angular/core';
import { BackgroundEffects } from '../../shared/layout/background-effects';
import { BrandLogo } from '../../shared/ui/brand-logo';
import { GlassCard } from '../../shared/ui/glass-card';

@Component({
  selector: 'app-config-error',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackgroundEffects, BrandLogo, GlassCard],
  templateUrl: './config-error.html',
})
export class ConfigErrorPage {}
