import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideCalendar } from '@lucide/angular';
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
  | 'week'
  | 'last7'
  | 'last30'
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
}

const PRESETS: readonly { value: DatePreset; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'custom', label: 'Custom' },
];

export function buildDateRangeSelection(
  preset: DatePreset,
  customFromYmd?: string,
  customToYmd?: string,
): DateRangeSelection {
  const today = ymdInReportZone(new Date());
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));

  if (preset === 'today') {
    return { preset, range: 'today', year, label: `Today, ${formatYmd(today)}.` };
  }

  if (preset === 'week') {
    const monday = shiftYmd(today, -mondayIndex(today));
    return {
      preset,
      range: 'week',
      year,
      label: `This week, ${formatYmd(monday)} to ${formatYmd(shiftYmd(monday, 6))}.`,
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
      label: `Last 7 days, ${formatYmd(start)} to ${formatYmd(today)}.`,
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
      label: `Last 30 days, ${formatYmd(start)} to ${formatYmd(today)}.`,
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
      label: `This month, ${formatYmd(start)} to ${formatYmd(today)}.`,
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
      label: `Last month, ${formatYmd(start)} to ${formatYmd(end)}.`,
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
    label: `Custom range, ${formatYmd(start)} to ${formatYmd(end)}.`,
  };
}

/** Preset + custom From/To calendar date range picker aligned to Asia/Kolkata. */
@Component({
  selector: 'app-date-range-picker',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ButtonDirective, FieldDirective, LucideCalendar],
  template: `
    <div class="flex flex-col gap-3">
      <div
        role="group"
        aria-label="Date range presets"
        class="flex flex-wrap items-center gap-1 rounded-2xl border border-glass-line bg-glass-strong p-1 shadow-glass backdrop-blur-md"
      >
        @for (item of presets; track item.value) {
          <button
            type="button"
            [attr.aria-pressed]="preset() === item.value"
            (click)="selectPreset(item.value)"
            [class]="
              (preset() === item.value
                ? 'bg-accent-strong text-white shadow-glass-accent'
                : 'text-muted hover:bg-foreground/[0.06] hover:text-foreground') +
              ' inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:text-sm'
            "
          >
            @if (item.value === 'custom') {
              <svg lucideCalendar [size]="14" class="shrink-0"></svg>
            }
            {{ item.label }}
          </button>
        }
      </div>

      @if (preset() === 'custom') {
        <form
          class="flex flex-wrap items-end gap-3 rounded-2xl border border-glass-line bg-glass p-3 shadow-glass backdrop-blur-md"
          (ngSubmit)="applyCustom()"
        >
          <div class="flex min-w-[9.5rem] flex-1 flex-col gap-1.5">
            <label for="drp-from" class="text-xs font-medium text-muted">From</label>
            <input
              id="drp-from"
              appField
              type="date"
              name="fromYmd"
              [max]="toYmd()"
              [ngModel]="fromYmd()"
              (ngModelChange)="fromYmd.set($event)"
            />
          </div>
          <div class="flex min-w-[9.5rem] flex-1 flex-col gap-1.5">
            <label for="drp-to" class="text-xs font-medium text-muted">To</label>
            <input
              id="drp-to"
              appField
              type="date"
              name="toYmd"
              [min]="fromYmd()"
              [ngModel]="toYmd()"
              (ngModelChange)="toYmd.set($event)"
            />
          </div>
          <button appButton type="submit" class="w-full sm:w-auto">Apply</button>
        </form>
      }
    </div>
  `,
})
export class DateRangePicker {
  readonly preset = input<DatePreset>('today');
  readonly rangeChange = output<DateRangeSelection>();

  protected readonly presets = PRESETS;
  protected readonly fromYmd = signal(shiftYmd(ymdInReportZone(new Date()), -6));
  protected readonly toYmd = signal(ymdInReportZone(new Date()));

  protected selectPreset(next: DatePreset): void {
    if (next === 'custom') {
      this.rangeChange.emit(buildDateRangeSelection('custom', this.fromYmd(), this.toYmd()));
      return;
    }
    this.rangeChange.emit(buildDateRangeSelection(next));
  }

  protected applyCustom(): void {
    this.rangeChange.emit(buildDateRangeSelection('custom', this.fromYmd(), this.toYmd()));
  }
}
