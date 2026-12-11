import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ThemeService } from './core/theme/theme.service';
import { SeoService } from './core/seo/seo.service';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
})
export class App {
  // Injected at the root so the theme (and theme-color meta) is applied on every route.
  constructor() {
    inject(ThemeService);
    inject(SeoService);
  }
}
