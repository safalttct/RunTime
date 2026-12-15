import { ChangeDetectionStrategy, Component, model, input } from '@angular/core';

export interface SegmentOption {
  value: string;
  label: string;
}

@Component({
  selector: 'app-segmented-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 max-w-full' },
  template: `
    <div
      role="group"
      [attr.aria-label]="groupLabel()"
      class="flex w-full min-w-0 flex-wrap items-stretch gap-0.5 rounded-2xl border border-glass-line bg-glass-strong p-1 shadow-glass backdrop-blur-md"
    >
      @for (option of options(); track option.value) {
        <button
          type="button"
          class="min-h-11 min-w-0 grow basis-[4.75rem] truncate rounded-xl px-2 text-center text-xs font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9 sm:basis-0 sm:flex-1 sm:px-2.5 sm:text-sm motion-reduce:transition-none"
          [class]="
            option.value === value()
              ? 'bg-accent-strong text-white shadow-glass-accent'
              : 'text-muted hover:text-foreground'
          "
          [attr.aria-pressed]="option.value === value()"
          [attr.title]="option.label"
          (click)="value.set(option.value)"
        >
          {{ option.label }}
        </button>
      }
    </div>
  `,
})
export class SegmentedControl {
  readonly options = input.required<readonly SegmentOption[]>();
  readonly groupLabel = input.required<string>();
  readonly value = model.required<string>();
}
