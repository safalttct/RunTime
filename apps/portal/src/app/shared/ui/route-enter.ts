import { Directive, ElementRef, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

/**
 * Replays the page entrance animation when the route changes.
 * The first navigation is skipped so the initial CSS animation is not restarted.
 */
@Directive({
  selector: '[appRouteEnter]',
  host: { class: 'route-enter' },
})
export class RouteEnter {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly router = inject(Router);

  constructor() {
    let first = true;
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        if (first) {
          first = false;
          return;
        }
        const element = this.host.nativeElement;
        element.classList.remove('route-enter');
        void element.offsetWidth;
        element.classList.add('route-enter');
      });
  }
}
