import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonDirective } from '../ui/button.directive';
import { EmptyState } from '../ui/empty-state';

export interface ShareRow {
  /** Stable identity when two rows can share a label. */
  id?: string;
  label: string;
  /** Shown under the label when two rows share a name. */
  hint?: string;
  /** Fraction of the total, 0 to 1. */
  share: number;
  detail: string;
  /** Bar color. Meeting-only projects use their provider color. */
  color?: string;
}

/** Ranked rows with a native progress bar. Progress elements keep the value accessible without inline styles. */
@Component({
  selector: 'app-share-list',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ButtonDirective, EmptyState],
  template: `
    @if (rows().length === 0) {
      <app-empty-state [title]="emptyText()" [description]="emptyDescription()">
        @if (emptyActionLabel(); as label) {
          @if (emptyActionLink(); as link) {
            <a appButton variant="secondary" [routerLink]="link">{{ label }}</a>
          }
        }
      </app-empty-state>
    } @else {
    @if (showSearch()) {
      <label class="sr-only" [attr.for]="searchId">Filter this list</label>
      <input
        [id]="searchId"
        type="search"
        [value]="query()"
        (input)="onQuery($event)"
        placeholder="Filter"
        class="mb-3 block h-9 w-full rounded-xl border border-glass-line bg-foreground/[0.04] px-3 text-sm text-foreground placeholder:text-muted/80 focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      />
    }

    <ul class="flex flex-col gap-4" [class.max-h-80]="scrollable()" [class.overflow-y-auto]="scrollable()" [class.pe-1]="scrollable()">
      @for (row of visibleRows(); track trackRow($index, row)) {
        <li class="group -mx-2 flex flex-col gap-2 rounded-xl px-2 py-1.5 transition-colors hover:bg-foreground/[0.05]">
          <div class="flex items-start justify-between gap-3 text-sm">
            <div class="min-w-0">
              <p class="truncate font-medium text-foreground" [title]="row.label">{{ row.label }}</p>
              @if (row.hint) {
                <p class="truncate text-xs text-muted" [title]="row.hint">{{ row.hint }}</p>
              }
            </div>
            <span class="shrink-0 font-mono text-xs tabular-nums text-muted">{{ row.detail }}</span>
          </div>
          <div
            class="h-2 w-full overflow-hidden rounded-full bg-foreground/10"
            role="progressbar"
            [attr.aria-valuenow]="percent(row.share)"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-label]="row.label + ', ' + percentLabel(row.share)"
          >
            <div
              class="h-full rounded-full bg-accent transition-[filter] duration-150 group-hover:brightness-125"
              [style.width.%]="percent(row.share)"
              [style.background-color]="row.color || null"
            ></div>
          </div>
        </li>
      } @empty {
        <li class="text-sm text-muted">{{ emptyMessage() }}</li>
      }
    </ul>

    @if (canToggle()) {
      <button
        type="button"
        class="mt-3 text-sm font-medium text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        (click)="expanded.set(!expanded())"
      >
        {{ expanded() ? 'Show less' : 'Show all ' + filteredRows().length }}
      </button>
    }
    }
  `,
})
export class ShareList {
  readonly rows = input.required<readonly ShareRow[]>();
  readonly emptyText = input<string>('Nothing tracked in this period yet.');
  readonly emptyDescription = input('It will appear here once there is activity in this period.');
  readonly emptyActionLabel = input<string | null>(null);
  readonly emptyActionLink = input<string | null>(null);
  /** Show this many rows until the user expands the list. 0 shows every row. */
  readonly previewCount = input(0);
  /** Show a filter when the list is longer than `previewCount`. */
  readonly searchable = input(false);

  protected readonly searchId = `share-filter-${Math.random().toString(36).slice(2, 8)}`;
  protected readonly query = signal('');
  protected readonly expanded = signal(false);

  protected readonly filteredRows = computed(() => {
    const term = this.query().trim().toLowerCase();
    const rows = this.rows();
    if (!term) {
      return rows;
    }
    return rows.filter(
      (row) => row.label.toLowerCase().includes(term) || (row.hint?.toLowerCase().includes(term) ?? false),
    );
  });

  protected readonly showSearch = computed(
    () => this.searchable() && this.previewCount() > 0 && this.rows().length > this.previewCount(),
  );

  protected readonly canToggle = computed(() => {
    const preview = this.previewCount();
    return preview > 0 && !this.query().trim() && this.filteredRows().length > preview;
  });

  protected readonly visibleRows = computed(() => {
    const rows = this.filteredRows();
    const preview = this.previewCount();
    if (this.query().trim() || this.expanded() || preview <= 0) {
      return rows;
    }
    return rows.slice(0, preview);
  });

  protected readonly scrollable = computed(
    () => this.previewCount() > 0 && this.visibleRows().length > this.previewCount(),
  );

  protected readonly emptyMessage = computed(() =>
    this.query().trim() ? 'No matches for that filter.' : this.emptyText(),
  );

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected trackRow(index: number, row: ShareRow): string {
    return row.id ?? `${row.label}:${row.detail}:${index}`;
  }

  protected percent(share: number): number {
    return Math.min(100, Math.max(0, share * 100));
  }

  protected percentLabel(share: number): string {
    return `${Math.round(this.percent(share))} percent`;
  }
}
