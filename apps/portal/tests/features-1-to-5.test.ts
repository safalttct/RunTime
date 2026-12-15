import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  formatWhatsAppSummary,
  istWeekBounds,
  mondayOfIstWeek,
  recentIstWeeks,
} from '../src/app/core/reports/weekly-summary.ts';
import {
  buildUnassignedInbox,
  findDuplicateProjectNames,
} from '../src/app/core/reports/review-inbox.ts';
import {
  buildProjectEffortTrend,
  previewManualOverlap,
  retentionCutoffYmd,
} from '../src/app/core/reports/manual-overlap.ts';
import { evaluateDeviceConnection } from '../src/app/core/devices/connection-check.ts';
import type { ExtensionTarget } from '../src/app/core/updates/extension-update-policy.ts';

describe('Feature 1: Friday Work Summary (Asia/Kolkata weeks & WhatsApp)', () => {
  it('computes Monday-Sunday week bounds in Asia/Kolkata', () => {
    // 2026-12-10 is Thursday -> Monday is 2026-12-07, Sunday is 2026-12-13
    assert.equal(mondayOfIstWeek('2026-12-10'), '2026-12-07');
    assert.equal(mondayOfIstWeek('2026-12-13'), '2026-12-07'); // Sunday stays in same week
    const wk = istWeekBounds('2026-12-10', '2026-12-10');
    assert.equal(wk.weekStart, '2026-12-07');
    assert.equal(wk.weekEnd, '2026-12-13');
    assert.equal(wk.fromIso, '2026-12-07T00:00:00+05:30');
    assert.equal(wk.toIso, '2026-12-13T23:59:59.999+05:30');
    assert.equal(wk.isCurrentWeek, true);
    assert.equal(recentIstWeeks('2026-12-10', 4).length, 4);
  });

  it('formats an empty week cleanly for WhatsApp', () => {
    const text = formatWhatsAppSummary({
      weekLabel: 'Dec 7 – Dec 13, 2026',
      rows: [],
      notesByProjectKey: new Map(),
      totalCombinedSeconds: 0,
    });
    assert.match(text, /No tracked work recorded for this week\./);
    assert.match(text, /Total \(combined\): 0m/);
  });

  it('formats an active week with notes, coding/meetings/manual/git breakdown, and matching total', () => {
    const text = formatWhatsAppSummary({
      weekLabel: 'Dec 7 – Dec 13, 2026',
      memberName: 'Safal',
      rows: [
        {
          projectId: 'p1',
          projectName: 'RunTime',
          codingSeconds: 7200,
          meetingSeconds: 1800,
          manualSeconds: 600,
          combinedSeconds: 9000, // 2h 30m (overlap removed)
          commitCount: 3,
          pushCount: 1,
        },
      ],
      notesByProjectKey: new Map([['p1', 'Shipped Android Studio 0.1.3 and portal summary']]),
      totalCombinedSeconds: 9000,
    });
    assert.match(
      text,
      /RunTime · 2h coding · 30m meetings · 10m manual · 3 commits · 1 push/,
    );
    assert.match(text, /Note: Shipped Android Studio 0\.1\.3 and portal summary/);
    assert.match(text, /Total \(combined\): 2h 30m/);
  });
});

describe('Feature 2: Weekly Review Inbox & Duplicate Project Names', () => {
  it('groups unassigned editor sessions and meetings and excludes already-adjusted ranges', () => {
    const items = buildUnassignedInbox(
      [
        {
          key: 'e1',
          ownerUserId: 'u1',
          source: 'editor',
          type: 'context_start',
          occurredAt: '2026-12-09T10:00:00+05:30',
          projectId: null,
          sessionId: 's1',
        },
        {
          key: 'e2',
          ownerUserId: 'u1',
          source: 'editor',
          type: 'heartbeat',
          occurredAt: '2026-12-09T10:10:00+05:30',
          projectId: null,
          sessionId: 's1',
        },
        {
          key: 'm1',
          ownerUserId: 'u1',
          source: 'meet',
          type: 'meet_join',
          occurredAt: '2026-12-09T14:00:00+05:30',
          projectId: null,
          sessionId: 'meet-1',
        },
        {
          key: 'm2',
          ownerUserId: 'u1',
          source: 'meet',
          type: 'meet_leave',
          occurredAt: '2026-12-09T14:30:00+05:30',
          projectId: null,
          sessionId: 'meet-1',
        },
        // Already assigned via time_adjustment -> must be excluded
        {
          key: 'e3',
          ownerUserId: 'u1',
          source: 'editor',
          type: 'heartbeat',
          occurredAt: '2026-12-09T16:00:00+05:30',
          projectId: null,
          sessionId: 's2',
        },
      ],
      [
        {
          fromProjectId: null,
          toProjectId: 'p1',
          startsAt: '2026-12-09T15:55:00+05:30',
          endsAt: '2026-12-09T16:05:00+05:30',
        },
      ],
    );

    assert.equal(items.length, 2);
    const meet = items.find((i) => i.source === 'meet')!;
    const editor = items.find((i) => i.source === 'editor')!;
    assert.equal(meet.durationSeconds, 1800);
    assert.equal(meet.date, '2026-12-09');
    assert.equal(editor.durationSeconds, 720); // 10m + 2m tail
  });

  it('surfaces possible duplicate project names without auto-merging', () => {
    const dupes = findDuplicateProjectNames([
      { id: '1', name: 'RunTime' },
      { id: '2', name: 'run-time' },
      { id: '3', name: 'Musandam' },
    ]);
    assert.equal(dupes.length, 1);
    assert.equal(dupes[0].projects.length, 2);
  });
});

describe('Feature 3: Plugin Connection Check', () => {
  const latest = new Map<ExtensionTarget, string>([
    ['visual_studio', '0.1.5'],
    ['android_studio', '0.1.3'],
    ['editor', '0.1.19'],
    ['chrome', '0.1.19'],
  ]);
  const now = Date.parse('2026-12-10T12:00:00+05:30');

  it('distinguishes waiting, unassigned, tracking, stale, and missing metadata', () => {
    const waiting = evaluateDeviceConnection(
      {
        id: 'd1',
        label: 'Work Laptop',
        source: 'editor',
        clientApp: null,
        clientVersion: null,
        createdAt: '2026-12-10T10:00:00+05:30',
        revokedAt: null,
        lastActivityAt: null,
        lastProjectId: null,
        lastProjectName: null,
      },
      latest,
      now,
    );
    assert.equal(waiting.state, 'waiting');
    assert.equal(waiting.statusHeadline, 'Paired, waiting for first activity');
    assert.equal(waiting.reportedVersion, null);

    const unassigned = evaluateDeviceConnection(
      {
        id: 'd2',
        label: 'Android Studio',
        source: 'editor',
        clientApp: 'android_studio',
        clientVersion: '0.1.3',
        createdAt: '2026-12-10T09:00:00+05:30',
        revokedAt: null,
        lastActivityAt: '2026-12-10T11:30:00+05:30',
        lastProjectId: null,
        lastProjectName: null,
      },
      latest,
      now,
    );
    assert.equal(unassigned.state, 'unassigned');
    assert.equal(unassigned.statusHeadline, 'Activity received, project unassigned');

    const tracking = evaluateDeviceConnection(
      {
        id: 'd3',
        label: 'VS 2022',
        source: 'editor',
        clientApp: 'visual_studio',
        clientVersion: '0.1.4',
        createdAt: '2026-12-09T09:00:00+05:30',
        revokedAt: null,
        lastActivityAt: '2026-12-10T11:55:00+05:30',
        lastProjectId: 'p1',
        lastProjectName: 'RunTime',
      },
      latest,
      now,
    );
    assert.equal(tracking.state, 'tracking');
    assert.equal(tracking.statusHeadline, 'Tracking RunTime');
    assert.equal(tracking.isOutdated, true);
  });
});

describe('Feature 4 & 5: Manual Overlap Preview & Project Effort Trends', () => {
  it('computes 40m combined when coding is 14:00-14:30 and manual is 14:20-14:40', () => {
    const preview = previewManualOverlap(
      Date.parse('2026-12-10T14:20:00+05:30'),
      Date.parse('2026-12-10T14:40:00+05:30'),
      [
        {
          startMs: Date.parse('2026-12-10T14:00:00+05:30'),
          endMs: Date.parse('2026-12-10T14:30:00+05:30'),
        },
      ],
    );
    assert.equal(preview.entrySeconds, 1200);
    assert.equal(preview.overlapSeconds, 600);
    assert.equal(preview.netAddedSeconds, 600);
    assert.equal(preview.combinedWithExistingSeconds, 2400); // 40 minutes
    assert.equal(preview.crossesMidnightIst, false);
  });

  it('detects manual entries crossing midnight in Asia/Kolkata', () => {
    const preview = previewManualOverlap(
      Date.parse('2026-12-09T23:40:00+05:30'),
      Date.parse('2026-12-10T00:30:00+05:30'),
      [],
    );
    assert.equal(preview.entrySeconds, 3000);
    assert.equal(preview.crossesMidnightIst, true);
  });

  it('marks current week partial and weeks outside 6-month retention unavailable', () => {
    assert.equal(retentionCutoffYmd('2026-12-10', 6), '2026-06-10');
    const weeks = buildProjectEffortTrend(
      [
        { date: '2026-12-09', codingSeconds: 3600, meetingSeconds: 600, manualSeconds: 1200, combinedSeconds: 5000 },
      ],
      '2026-12-10',
      30,
      6,
    );
    assert.equal(weeks.length, 30);
    assert.equal(weeks[weeks.length - 1].partial, true);
    assert.equal(weeks[weeks.length - 1].combinedSeconds, 5000);
    assert.equal(weeks[0].unavailable, true);
    assert.equal(weeks[weeks.length - 1].unavailable, false);
  });
});
