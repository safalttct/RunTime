import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export interface ShareRow {
  label: string;
  /** Fraction of the total, 0 to 1. */
  share: number;
  detail: string;
}

/** Ranked rows with a native progress bar. Progress elements keep the value accessible without inline styles. */
@Component({
  selector: 'app-share-list',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="flex flex-col gap-4">
      @for (row of rows(); track row.label) {
        <li class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-3 text-sm">
            <span class="min-w-0 truncate font-medium text-foreground">{{ row.label }}</span>
            <span class="shrink-0 font-mono text-xs tabular-nums text-muted">{{ row.detail }}</span>
          </div>
          <progress
            class="block h-2 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-foreground/10 [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-accent"
            max="100"
            [value]="percent(row.share)"
            [attr.aria-label]="row.label + ', ' + percentLabel(row.share)"
          ></progress>
        </li>
      } @empty {
        <li class="text-sm text-muted">{{ emptyText() }}</li>
      }
    </ul>
  `,
})
export class ShareList {
  readonly rows = input.required<readonly ShareRow[]>();
  readonly emptyText = input<string>('Nothing tracked in this period yet.');

  protected percent(share: number): number {
    return Math.min(100, Math.max(0, share * 100));
  }

  protected percentLabel(share: number): string {
    return `${Math.round(this.percent(share))} percent`;
  }
}
