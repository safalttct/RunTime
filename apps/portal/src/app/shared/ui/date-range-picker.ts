import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LucideCalendar, LucideChevronDown } from '@lucide/angular';
import {
  formatYmd,
  mondayIndex,
  shiftYmd,
  ymdInReportZone,
} from '../../core/analytics/dashboard-math';
import { ButtonDirective } from './button.directive';
import { FieldDirective } from './field.directive';

export type DatePreset =
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last7FromYesterday'
  | 'last14'
  | 'last30'
  | 'week'
  | 'lastWeek'
  | 'thisMonth'
  | 'lastMonth'
  | 'custom';

export interface DateRangeSelection {
  preset: DatePreset;
  range: 'today' | 'week' | 'custom';
  year: number;
  from?: string;
  to?: string;
  label: string;
  shortLabel: string;
}

const ALL_PRESETS: readonly { value: DatePreset; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'This week' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last14', label: 'Last 14 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'custom', label: 'Custom range' },
];

const COMPACT_PRESETS: readonly { value: DatePreset; label: string }[] = ALL_PRESETS.filter(
  (p) => p.value !== 'last30' && p.value !== 'lastMonth',
);

export function buildDateRangeSelection(
  preset: DatePreset,
  customFromYmd?: string,
  customToYmd?: string,
): DateRangeSelection {
  const today = ymdInReportZone(new Date());
  const yesterday = shiftYmd(today, -1);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));

  if (preset === 'today') {
    return {
      preset,
      range: 'today',
      year,
      label: `Today, ${formatYmd(today)}.`,
      shortLabel: 'Today',
    };
  }

  if (preset === 'yesterday') {
    return {
      preset,
      range: 'custom',
      year: Number(yesterday.slice(0, 4)),
      from: `${yesterday}T00:00:00+05:30`,
      to: `${yesterday}T23:59:59+05:30`,
      label: `Yesterday, ${formatYmd(yesterday)}.`,
      shortLabel: 'Yesterday',
    };
  }

  if (preset === 'last7') {
    const start = shiftYmd(today, -6);
    return {
      preset,
      range: 'custom',
      year: Number(start.slice(0, 4)),
      from: `${start}T00:00:00+05:30`,
      to: `${today}T23:59:59+05:30`,
      label: `Last 7 Days, ${formatYmd(start)} to ${formatYmd(today)}.`,
      shortLabel: 'Last 7 Days',
    };
  }

  if (preset === 'last7FromYesterday') {
    const start = shiftYmd(yesterday, -6);
    return {
      preset,
      range: 'custom',
      year: Number(start.slice(0, 4)),
      from: `${start}T00:00:00+05:30`,
      to: `${yesterday}T23:59:59+05:30`,
      label: `Last 7 Days from Yesterday, ${formatYmd(start)} to ${formatYmd(yesterday)}.`,
      shortLabel: 'Last 7 Days from Yesterday',
    };
  }

  if (preset === 'last14') {
    const start = shiftYmd(today, -13);
    return {
      preset,
      range: 'custom',
      year: Number(start.slice(0, 4)),
      from: `${start}T00:00:00+05:30`,
      to: `${today}T23:59:59+05:30`,
      label: `Last 14 Days, ${formatYmd(start)} to ${formatYmd(today)}.`,
      shortLabel: 'Last 14 Days',
    };
  }

  if (preset === 'last30') {
    const start = shiftYmd(today, -29);
    return {
      preset,
      range: 'custom',
      year: Number(start.slice(0, 4)),
      from: `${start}T00:00:00+05:30`,
      to: `${today}T23:59:59+05:30`,
      label: `Last 30 Days, ${formatYmd(start)} to ${formatYmd(today)}.`,
      shortLabel: 'Last 30 Days',
    };
  }

  if (preset === 'week') {
    const monday = shiftYmd(today, -mondayIndex(today));
    return {
      preset,
      range: 'week',
      year,
      label: `This Week, ${formatYmd(monday)} to ${formatYmd(shiftYmd(monday, 6))}.`,
      shortLabel: 'This Week',
    };
  }

  if (preset === 'lastWeek') {
    const thisMonday = shiftYmd(today, -mondayIndex(today));
    const start = shiftYmd(thisMonday, -7);
    const end = shiftYmd(thisMonday, -1);
    return {
      preset,
      range: 'custom',
      year: Number(start.slice(0, 4)),
      from: `${start}T00:00:00+05:30`,
      to: `${end}T23:59:59+05:30`,
      label: `Last Week, ${formatYmd(start)} to ${formatYmd(end)}.`,
      shortLabel: 'Last Week',
    };
  }

  if (preset === 'thisMonth') {
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    return {
      preset,
      range: 'custom',
      year,
      from: `${start}T00:00:00+05:30`,
      to: `${today}T23:59:59+05:30`,
      label: `This Month, ${formatYmd(start)} to ${formatYmd(today)}.`,
      shortLabel: 'This Month',
    };
  }

  if (preset === 'lastMonth') {
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    const start = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
    const end = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return {
      preset,
      range: 'custom',
      year: prevYear,
      from: `${start}T00:00:00+05:30`,
      to: `${end}T23:59:59+05:30`,
      label: `Last Month, ${formatYmd(start)} to ${formatYmd(end)}.`,
      shortLabel: 'Last Month',
    };
  }

  const start = customFromYmd || shiftYmd(today, -6);
  const end = customToYmd && customToYmd >= start ? customToYmd : today;
  return {
    preset: 'custom',
    range: 'custom',
    year: Number(start.slice(0, 4)),
    from: `${start}T00:00:00+05:30`,
    to: `${end}T23:59:59+05:30`,
    label: `Custom Range, ${formatYmd(start)} to ${formatYmd(end)}.`,
    shortLabel: `${formatYmd(start)} – ${formatYmd(end)}`,
  };
}

function spanLabel(selection: DateRangeSelection): string {
  if (selection.preset === 'today' || selection.preset === 'yesterday') {
    return selection.label.replace(/\.$/, '').replace(/^[^,]+,\s*/, '');
  }
  if (selection.from && selection.to) {
    const from = selection.from.slice(0, 10);
    const to = selection.to.slice(0, 10);
    return `${formatYmd(from)} – ${formatYmd(to)}`;
  }
  return selection.label.replace(/\.$/, '').replace(/^[^,]+,\s*/, '');
}

/** Single accessible period control. Opens a sheet on mobile, a popover on wide screens. */
@Component({
  selector: 'app-date-range-picker',
  host: {
    class: 'relative inline-flex max-w-full',
    '[class.z-30]': 'open()',
    '[class.w-full]': 'fullWidth()',
    '[class.block]': 'fullWidth()',
    '(document:keydown.escape)': 'closeMenu()',
    '(document:click)': 'onDocumentClick($event)',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    ButtonDirective,
    FieldDirective,
    LucideCalendar,
    LucideChevronDown,
  ],
  template: `
    <button
      #trigger
      type="button"
      class="inline-flex min-h-11 max-w-full items-center gap-2 rounded-2xl border border-glass-line bg-glass-strong px-3 py-2 text-start shadow-glass backdrop-blur-md transition-colors hover:border-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      [class.w-full]="fullWidth()"
      [class.justify-between]="fullWidth()"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="menuId"
      [attr.aria-label]="'Period: ' + activeLabel() + ', ' + activeSpan()"
      aria-haspopup="dialog"
      (click)="toggleMenu()"
    >
      <svg lucideCalendar [size]="16" class="shrink-0 text-muted" aria-hidden="true"></svg>
      <span class="min-w-0 truncate text-sm font-medium text-foreground">{{ activeLabel() }}</span>
      <span class="hidden min-w-0 truncate text-xs text-muted sm:inline">{{ activeSpan() }}</span>
      <svg
        lucideChevronDown
        [size]="16"
        class="shrink-0 text-muted transition-transform"
        [class.rotate-180]="open()"
      ></svg>
    </button>

    @if (open()) {
      <dialog
        #sheet
        [id]="menuId"
        class="m-0 mt-auto w-full max-w-none rounded-t-3xl border border-glass-line bg-glass-strong p-0 shadow-glass backdrop:bg-background/70 backdrop:backdrop-blur-sm open:flex open:flex-col sm:hidden"
        (click)="onSheetBackdrop($event)"
        (close)="onSheetClose()"
      >
        <div class="flex max-h-[min(70dvh,32rem)] flex-col pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div class="flex items-center justify-between gap-3 border-b border-glass-line px-4 py-3">
            <h2 class="font-heading text-base font-medium text-foreground">Select period</h2>
            <button type="button" appButton variant="ghost" class="min-h-11 px-3" (click)="closeMenu()">
              Close
            </button>
          </div>
          <ng-container *ngTemplateOutlet="presetList" />
        </div>
      </dialog>

      <div
        role="dialog"
        [attr.aria-label]="'Select period'"
        class="absolute top-full z-50 mt-2 hidden w-[min(22rem,calc(100vw-1.5rem))] rounded-2xl border border-glass-line bg-glass-solid p-2 shadow-glass sm:block"
        [class.end-0]="align() === 'end'"
        [class.start-0]="align() === 'start'"
      >
        <ng-container *ngTemplateOutlet="presetList" />
      </div>
    }

    <ng-template #presetList>
      <ul class="flex flex-col gap-0.5 overflow-y-auto p-2" role="listbox" aria-label="Date range presets">
        @for (item of visiblePresets(); track item.value) {
          <li>
            <button
              type="button"
              role="option"
              class="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-start text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              [class]="
                preset() === item.value
                  ? 'bg-accent-strong text-white'
                  : 'text-foreground hover:bg-foreground/[0.06]'
              "
              [attr.aria-selected]="preset() === item.value"
              (click)="selectPreset(item.value)"
            >
              @if (item.value === 'custom') {
                <svg lucideCalendar [size]="14" class="shrink-0"></svg>
              }
              {{ item.label }}
            </button>
          </li>
        }
      </ul>

      @if (preset() === 'custom' || showCustomForm()) {
        <form class="flex flex-col gap-3 border-t border-glass-line p-3" (ngSubmit)="applyCustom()">
          <div class="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
            <div class="flex min-w-0 flex-col gap-1.5">
              <label [attr.for]="fromId" class="text-xs font-medium text-muted">From</label>
              <input
                [id]="fromId"
                appField
                type="date"
                name="fromYmd"
                [max]="toYmd()"
                [ngModel]="fromYmd()"
                (ngModelChange)="fromYmd.set($event)"
              />
            </div>
            <div class="flex min-w-0 flex-col gap-1.5">
              <label [attr.for]="toId" class="text-xs font-medium text-muted">To</label>
              <input
                [id]="toId"
                appField
                type="date"
                name="toYmd"
                [min]="fromYmd()"
                [ngModel]="toYmd()"
                (ngModelChange)="toYmd.set($event)"
              />
            </div>
          </div>
          <button appButton type="submit" class="w-full">Apply range</button>
        </form>
      }
    </ng-template>
  `,
})
export class DateRangePicker {
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly preset = input<DatePreset>('today');
  readonly align = input<'start' | 'end'>('start');
  /** Stretch across the parent. Prefer compact (default) next to page actions. */
  readonly fullWidth = input(false);
  readonly compact = input(false);
  readonly rangeChange = output<DateRangeSelection>();

  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly sheet = viewChild<ElementRef<HTMLDialogElement>>('sheet');

  protected readonly open = signal(false);
  protected readonly showCustomForm = signal(false);
  protected readonly menuId = `drp-${Math.random().toString(36).slice(2, 8)}`;
  protected readonly fromId = `${this.menuId}-from`;
  protected readonly toId = `${this.menuId}-to`;

  protected readonly visiblePresets = computed(() =>
    this.compact() ? COMPACT_PRESETS : ALL_PRESETS,
  );
  protected readonly fromYmd = signal(shiftYmd(ymdInReportZone(new Date()), -6));
  protected readonly toYmd = signal(ymdInReportZone(new Date()));

  protected readonly activeSelection = computed(() =>
    buildDateRangeSelection(this.preset(), this.fromYmd(), this.toYmd()),
  );
  protected readonly activeLabel = computed(() => this.activeSelection().shortLabel);
  protected readonly activeSpan = computed(() => spanLabel(this.activeSelection()));

  constructor() {
    effect(() => {
      if (this.preset() === 'custom') {
        this.showCustomForm.set(true);
      }
    });
  }

  protected toggleMenu(): void {
    if (this.open()) {
      this.closeMenu();
      return;
    }
    this.open.set(true);
    setTimeout(() => {
      const dialog = this.sheet()?.nativeElement;
      if (dialog && !dialog.open && window.matchMedia('(max-width: 639px)').matches) {
        dialog.showModal();
      }
    }, 0);
  }

  protected closeMenu(): void {
    const dialog = this.sheet()?.nativeElement;
    if (dialog?.open) {
      dialog.close();
      return;
    }
    if (this.open()) {
      this.open.set(false);
      this.trigger().nativeElement.focus();
    }
  }

  protected onSheetClose(): void {
    this.open.set(false);
    this.trigger().nativeElement.focus();
  }

  protected onSheetBackdrop(event: MouseEvent): void {
    if (event.target === this.sheet()?.nativeElement) {
      this.closeMenu();
    }
  }

  protected onDocumentClick(event: Event): void {
    if (!this.open()) {
      return;
    }
    if (this.sheet()?.nativeElement.open) {
      return;
    }
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.closeMenu();
    }
  }

  protected selectPreset(next: DatePreset): void {
    if (next === 'custom') {
      this.showCustomForm.set(true);
      this.rangeChange.emit(buildDateRangeSelection('custom', this.fromYmd(), this.toYmd()));
      return;
    }
    this.showCustomForm.set(false);
    this.rangeChange.emit(buildDateRangeSelection(next));
    this.closeMenu();
  }

  protected applyCustom(): void {
    this.showCustomForm.set(true);
    this.rangeChange.emit(buildDateRangeSelection('custom', this.fromYmd(), this.toYmd()));
    this.closeMenu();
  }
}
