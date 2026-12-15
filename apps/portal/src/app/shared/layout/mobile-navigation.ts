import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { LucideX } from '@lucide/angular';
import { filter } from 'rxjs/operators';
import { ButtonDirective } from '../ui/button.directive';
import { AppSidebar, NavItem } from './app-sidebar';

/**
 * Off-canvas navigation for small screens. Uses a native modal <dialog>, which gives
 * focus trapping and Escape to close. We additionally lock background scroll and
 * return focus to the opener when the drawer closes.
 */
@Component({
  selector: 'app-mobile-navigation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppSidebar, ButtonDirective, LucideX],
  template: `
    <dialog
      #dialog
      aria-labelledby="mobile-nav-title"
      class="m-0 ms-auto h-dvh max-h-none w-[min(20rem,88vw)] max-w-none bg-transparent p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pe-[max(0.75rem,env(safe-area-inset-right))] backdrop:bg-background/70 backdrop:backdrop-blur-sm open:flex"
      (click)="onBackdropClick($event)"
      (close)="onDialogClose()"
      (cancel)="onDialogClose()"
    >
      <div class="flex h-full flex-col gap-3">
        <div class="flex items-center justify-between gap-3 px-1">
          <h2 id="mobile-nav-title" class="font-heading text-base font-medium text-foreground">Navigation</h2>
          <button
            type="button"
            appButton
            variant="secondary"
            class="size-11 shrink-0 px-0"
            aria-label="Close navigation"
            (click)="close()"
          >
            <svg lucideX [size]="18"></svg>
          </button>
        </div>
        <div class="min-h-0 flex-1">
          <app-sidebar [items]="items()" (navigate)="close()" />
        </div>
      </div>
    </dialog>
  `,
})
export class MobileNavigation {
  readonly items = input.required<readonly NavItem[]>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private opener: HTMLElement | null = null;
  private lockedOverflow = '';

  constructor() {
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => this.close());
  }

  open(opener?: HTMLElement | null): void {
    const element = this.dialog().nativeElement;
    if (element.open) {
      return;
    }
    this.opener = opener ?? (document.activeElement as HTMLElement | null);
    this.lockScroll();
    element.showModal();
  }

  close(): void {
    const element = this.dialog().nativeElement;
    if (element.open) {
      element.close();
    }
  }

  protected onBackdropClick(event: MouseEvent): void {
    // Clicks on the dialog itself (not its content) land on the backdrop area.
    if (event.target === this.dialog().nativeElement) {
      this.close();
    }
  }

  protected onDialogClose(): void {
    this.unlockScroll();
    const target = this.opener;
    this.opener = null;
    // Defer so the dialog finishes removing itself from the top layer first.
    setTimeout(() => target?.focus(), 0);
  }

  private lockScroll(): void {
    this.lockedOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
  }

  private unlockScroll(): void {
    document.documentElement.style.overflow = this.lockedOverflow;
    this.lockedOverflow = '';
  }
}
