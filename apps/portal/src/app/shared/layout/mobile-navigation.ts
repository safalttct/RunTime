import { ChangeDetectionStrategy, Component, ElementRef, input, viewChild } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { ButtonDirective } from '../ui/button.directive';
import { AppSidebar, NavItem } from './app-sidebar';

/**
 * Off-canvas navigation for small screens. Uses a native modal <dialog>, which gives
 * focus trapping, Escape to close, and focus return without custom JavaScript.
 */
@Component({
  selector: 'app-mobile-navigation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppSidebar, ButtonDirective, LucideX],
  template: `
    <dialog
      #dialog
      aria-labelledby="mobile-nav-title"
      class="m-0 ms-auto h-dvh max-h-none w-[min(20rem,88vw)] max-w-none bg-transparent p-3 backdrop:bg-background/70 backdrop:backdrop-blur-sm open:flex"
      (click)="onBackdropClick($event)"
    >
      <div class="flex h-full flex-col gap-3">
        <div class="flex items-center justify-between gap-3 px-1">
          <h2 id="mobile-nav-title" class="font-heading text-base font-medium text-foreground">Navigation</h2>
          <button
            type="button"
            appButton
            variant="secondary"
            class="w-11 px-0"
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

  open(): void {
    const element = this.dialog().nativeElement;
    if (!element.open) {
      element.showModal();
    }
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
}
