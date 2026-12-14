import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { formatDuration } from '@runtime/tracking-core';
import { reportTimeZone, ymdInReportZone } from '../../core/analytics/dashboard-math';
import type { ReportBrowsingVisit, ReportPayload } from '../../core/reports/report.service';
import { EmptyState } from '../ui/empty-state';
import { SectionCard } from '../ui/section-card';

@Component({
  selector: 'app-browsing-activities-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, EmptyState, SectionCard],
  template: `
    <app-section-card
      [title]="'Browsing activities · ' + headline()"
      [description]="description()"
    >
      <button
        actions
        type="button"
        class="text-sm font-medium text-accent"
        (click)="expanded.set(!expanded())"
        [attr.aria-expanded]="expanded()"
      >
        {{ expanded() ? 'Collapse' : 'Expand' }}
      </button>

      @if (emptyMessage(); as message) {
        <app-empty-state [title]="message.title" [description]="message.description" />
      } @else if (expanded()) {
        @if (memberView()) {
          <div class="overflow-auto">
            <table class="w-full border-collapse text-left text-sm">
              <caption class="sr-only">Browsing visits in {{ timeZone() }}</caption>
              <thead>
                <tr class="border-b border-glass-line text-xs uppercase tracking-[0.12em] text-muted">
                  <th scope="col" class="py-3 pe-4 font-medium">Date</th>
                  <th scope="col" class="py-3 pe-4 font-medium">Start–End</th>
                  <th scope="col" class="py-3 pe-4 font-medium">Page title</th>
                  <th scope="col" class="py-3 pe-4 font-medium">URL</th>
                  <th scope="col" class="py-3 text-end font-medium">Duration</th>
                </tr>
              </thead>
              <tbody>
                @for (visit of pageRows(); track visit.visitId + visit.startedAt) {
                  <tr class="border-b border-glass-line/60 last:border-0">
                    <td class="py-3 pe-4 font-mono text-xs tabular-nums text-muted">{{ visit.date }}</td>
                    <td class="py-3 pe-4 font-mono text-xs tabular-nums text-muted">
                      {{ visit.startedAt | date: 'shortTime' : timeZone() }}–{{ visit.endedAt | date: 'shortTime' : timeZone() }}
                    </td>
                    <td class="py-3 pe-4 text-foreground">{{ visit.pageTitle || 'Untitled' }}</td>
                    <td class="py-3 pe-4">
                      <p class="font-medium text-foreground">{{ visit.domain }}</p>
                      <p class="truncate font-mono text-xs text-muted" [title]="visit.sanitizedUrl">{{ visit.sanitizedUrl }}</p>
                    </td>
                    <td class="py-3 text-end font-mono tabular-nums text-foreground">{{ formatDuration(visit.seconds) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (totalPages() > 1) {
            <div class="mt-3 flex items-center justify-end gap-2">
              <button type="button" class="text-sm text-accent" [disabled]="page() === 0" (click)="page.set(page() - 1)">Previous</button>
              <span class="font-mono text-xs text-muted">{{ page() + 1 }} / {{ totalPages() }}</span>
              <button type="button" class="text-sm text-accent" [disabled]="page() + 1 >= totalPages()" (click)="page.set(page() + 1)">Next</button>
            </div>
          }
        } @else {
          <p class="text-sm text-muted">Aggregate browsing duration only. Page titles and URLs stay with each member.</p>
          <ul class="mt-3 flex flex-col gap-2">
            @for (row of contributorRows(); track row.userId) {
              <li class="flex items-center justify-between gap-3 text-sm">
                <span class="text-foreground">{{ row.displayName }}</span>
                <span class="font-mono tabular-nums text-foreground">{{ formatDuration(row.browsingSeconds ?? 0) }}</span>
              </li>
            }
          </ul>
        }
      }
    </app-section-card>
  `,
})
export class BrowsingActivitiesCard {
  readonly report = input.required<ReportPayload>();
  readonly memberView = input(true);
  readonly timeZone = input(reportTimeZone());
  readonly expanded = signal(false);
  readonly page = signal(0);
  readonly pageSize = 20;
  readonly formatDuration = formatDuration;

  readonly headline = computed(() => {
    const data = this.report();
    if (!data.browsingEnabled) {
      return 'Off';
    }
    return formatDuration(data.browsingSeconds ?? 0);
  });

  readonly description = computed(() => {
    const data = this.report();
    if (!data.browsingEnabled) {
      return 'Browsing tracking is off.';
    }
    if ((data.browsingRawSeconds ?? 0) === 0) {
      return 'No browsing recorded in this period.';
    }
    if ((data.browsingSeconds ?? 0) === 0) {
      return '0m (all browsing overlapped with meetings).';
    }
    return `Active browsing outside meetings, ${this.timeZone()}.`;
  });

  readonly emptyMessage = computed(() => {
    const data = this.report();
    if (!data.browsingEnabled) {
      return {
        title: 'Browsing tracking is off',
        description: 'Enable browsing tracking in the Chrome extension to record visits from that moment onward.',
      };
    }
    if ((data.browsingRawSeconds ?? 0) === 0) {
      return {
        title: 'No browsing recorded in this period',
        description: 'Change the date range, or browse with tracking enabled.',
      };
    }
    if ((data.browsingSeconds ?? 0) === 0) {
      return {
        title: '0m (all browsing overlapped with meetings)',
        description: 'Browsing time that overlapped a confirmed meeting is excluded from this total.',
      };
    }
    return null;
  });

  readonly visits = computed(() => this.report().browsingVisits ?? []);

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.visits().length / this.pageSize)));

  readonly pageRows = computed(() => {
    const start = this.page() * this.pageSize;
    return this.visits().slice(start, start + this.pageSize);
  });

  readonly contributorRows = computed(() => this.report().contributors ?? []);

  protected readonly unusedDate = ymdInReportZone;
}

export type { ReportBrowsingVisit };
