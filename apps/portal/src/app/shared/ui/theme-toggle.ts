import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input } from '@angular/core';
import { LucideMonitor, LucideMoon, LucideSun } from '@lucide/angular';
import { ThemePreference, ThemeService } from '../../core/theme/theme.service';

interface ThemeOption {
  value: ThemePreference;
  label: string;
}

@Component({
  selector: 'app-theme-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideSun, LucideMoon, LucideMonitor],
  template: `
    <div
      role="group"
      aria-label="Colour theme"
      class="inline-flex items-center gap-1 rounded-2xl border border-glass-line bg-glass-strong p-1 shadow-glass backdrop-blur-md"
      [class.w-full]="block()"
      [class.justify-stretch]="block()"
    >
      @for (option of options; track option.value) {
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-xl text-muted transition-colors duration-200 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
          [class]="
            (compact() ? 'size-9' : 'size-11 sm:size-9') +
            ' ' +
            (block() ? 'flex-1' : '') +
            ' ' +
            (theme.preference() === option.value
              ? 'bg-foreground/10 text-foreground'
              : 'hover:bg-foreground/[0.06]')
          "
          [attr.aria-pressed]="theme.preference() === option.value"
          [attr.aria-label]="option.label + ' theme'"
          [attr.title]="option.label"
          (click)="theme.setPreference(option.value)"
        >
          @switch (option.value) {
            @case ('light') {
              <svg lucideSun [size]="18" [strokeWidth]="1.75"></svg>
            }
            @case ('dark') {
              <svg lucideMoon [size]="18" [strokeWidth]="1.75"></svg>
            }
            @default {
              <svg lucideMonitor [size]="18" [strokeWidth]="1.75"></svg>
            }
          }
        </button>
      }
    </div>
  `,
})
export class ThemeToggle {
  protected readonly theme = inject(ThemeService);

  /** Smaller controls for dense menus and auth headers. */
  readonly compact = input(false, { transform: booleanAttribute });
  /** Stretch across the parent (account menu / drawer). */
  readonly block = input(false, { transform: booleanAttribute });

  protected readonly options: readonly ThemeOption[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'System' },
  ];
}
