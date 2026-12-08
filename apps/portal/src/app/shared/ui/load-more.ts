import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { ButtonDirective } from './button.directive';

/** "Load more" control for cursor-paginated lists. Renders nothing when no further page exists. */
@Component({
  selector: 'app-load-more',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonDirective],
  host: { class: 'block' },
  template: `
    @if (hasMore()) {
      <div class="flex justify-center pt-4">
        <button
          appButton
          type="button"
          variant="secondary"
          [disabled]="loading()"
          [attr.aria-busy]="loading()"
          (click)="loadMore.emit()"
        >
          {{ loading() ? 'Loading…' : label() }}
        </button>
      </div>
    }
  `,
})
export class LoadMore {
  readonly hasMore = input.required<boolean>();
  readonly loading = input(false);
  readonly label = input('Load more');
  readonly loadMore = output<void>();
}
