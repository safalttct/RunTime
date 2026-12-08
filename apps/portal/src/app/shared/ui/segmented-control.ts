import { ChangeDetectionStrategy, Component, model, input } from '@angular/core';

export interface SegmentOption {
  value: string;
  label: string;
}

@Component({
  selector: 'app-segmented-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      role="group"
      [attr.aria-label]="groupLabel()"
      class="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-glass-line bg-glass-strong p-1 shadow-glass backdrop-blur-md"
    >
      @for (option of options(); track option.value) {
        <button
          type="button"
          class="min-h-11 shrink-0 rounded-xl px-3.5 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9 motion-reduce:transition-none"
          [class]="
            option.value === value()
              ? 'bg-accent-strong text-white shadow-glass-accent'
              : 'text-muted hover:text-foreground'
          "
          [attr.aria-pressed]="option.value === value()"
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
