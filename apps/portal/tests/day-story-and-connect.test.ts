import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

async function bundle(entry: string, outfile: string) {
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    alias: {
      '@runtime/tracking-core': path.join(root, 'packages/tracking-core/src/index.ts'),
    },
  });
  const mod = require(outfile);
  rmSync(outfile, { force: true });
  return mod;
}

const dayStory = (await bundle(
  path.join(root, 'apps/portal/src/app/core/reports/day-story.ts'),
  path.join(root, 'apps/portal/tests/.day-story.test.cjs'),
)) as {
  formatCompactDuration: (sec: number) => string;
  summarizeDay: (rows: { label: string; durationSeconds: number }[], totalSeconds: number) => string;
  describeDayIntervals: (
    blocks: { label: string; startMin: number; endMin: number }[],
  ) => Array<
    | { kind: 'interval'; label: string; startClock: string; endClock: string; durationLabel: string; durationSeconds: number }
    | { kind: 'gap'; untilClock: string; durationLabel: string }
  >;
  describeDay: (blocks: { label: string; startMin: number; endMin: number }[]) => string;
};

const engine = (await bundle(
  path.join(root, 'supabase/functions/_shared/report-engine.ts'),
  path.join(root, 'apps/portal/tests/.reassign-engine.test.cjs'),
)) as {
  buildReport: (...args: unknown[]) => {
    codingSeconds: number;
    combinedSeconds: number;
    projects: Array<{ projectId: string | null; projectName: string; combinedSeconds: number }>;
  };
};

test('formatCompactDuration formats positive sub-minute durations as <1 min', () => {
  assert.equal(dayStory.formatCompactDuration(0), '0m');
  assert.equal(dayStory.formatCompactDuration(15), '<1 min');
  assert.equal(dayStory.formatCompactDuration(59), '<1 min');
  assert.equal(dayStory.formatCompactDuration(60), '1m');
  assert.equal(dayStory.formatCompactDuration(4320), '1h 12m');
});

test('summarizeDay shows daily total and short project breakdown', () => {
  const summary = dayStory.summarizeDay(
    [
      { label: 'RunTime', durationSeconds: 4320 },
      { label: 'Unassigned', durationSeconds: 30 },
    ],
    4350,
  );
  assert.equal(summary, '1h 12m · RunTime 1h 12m, Unassigned <1 min');
});

test('describeDayIntervals preserves gaps, exact timestamps, and <1 min without 10:35–10:35', () => {
  // 10:35:05 to 10:35:25 (20s), then a gap until 10:50:00, then 10:50:00 to 10:55:00
  const items = dayStory.describeDayIntervals([
    { label: 'RunTime', startMin: 10 * 60 + 35 + 5 / 60, endMin: 10 * 60 + 35 + 25 / 60 },
    { label: 'RunTime', startMin: 10 * 60 + 50, endMin: 10 * 60 + 55 },
  ]);
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, 'interval');
  if (items[0].kind === 'interval') {
    assert.equal(items[0].durationLabel, '<1 min');
    assert.equal(items[0].startClock, '10:35:05');
    assert.equal(items[0].endClock, '10:35:25');
  }
  assert.equal(items[1].kind, 'gap');
  if (items[1].kind === 'gap') {
    assert.equal(items[1].untilClock, '10:50:00');
  }
  const legacy = dayStory.describeDay([
    { label: 'RunTime', startMin: 10 * 60 + 35 + 5 / 60, endMin: 10 * 60 + 35 + 25 / 60 },
  ]);
  assert.doesNotMatch(legacy, /10:35–10:35/);
  assert.match(legacy, /<1 min/);
});

test('historical plan project reassignment via time_adjustments preserves original events and combined total', () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const runtimeId = '22222222-2222-4222-8222-222222222222';
  const planProjId = '33333333-3333-4333-8333-333333333333';
  const events = [
    {
      id: 'e1000001-0000-4000-8000-000000000001',
      owner_user_id: owner,
      source: 'editor',
      type: 'context_start',
      occurred_at: '2026-12-14T04:58:00.000Z', // 10:28 IST
      project_id: runtimeId,
      session_id: 'win-1:human:s1',
    },
    {
      id: 'e1000002-0000-4000-8000-000000000002',
      owner_user_id: owner,
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-14T05:00:00.000Z', // 10:30 IST
      project_id: planProjId,
      session_id: 'win-1:human:s1',
    },
    {
      id: 'e1000003-0000-4000-8000-000000000003',
      owner_user_id: owner,
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-14T05:05:00.000Z', // 10:35 IST
      project_id: runtimeId,
      session_id: 'win-1:human:s1',
    },
    {
      id: 'e1000004-0000-4000-8000-000000000004',
      owner_user_id: owner,
      source: 'editor',
      type: 'context_stop',
      occurred_at: '2026-12-14T05:10:00.000Z', // 10:40 IST
      project_id: runtimeId,
      session_id: 'win-1:human:s1',
    },
  ];
  const names = new Map([
    [runtimeId, 'RunTime'],
    [planProjId, 'chrome_browsing_&_zoom_plan_d2773436.plan.md'],
  ]);
  const from = new Date('2026-12-13T18:30:00.000Z');
  const to = new Date('2026-12-14T18:29:59.999Z');

  const before = engine.buildReport(events, [], 2026, undefined, 'all', names, new Map([[owner, 'Member']]), from, to);
  const adjustments = [
    {
      owner_user_id: owner,
      from_project_id: planProjId,
      to_project_id: runtimeId,
      starts_at: '2026-12-14T04:58:00.000Z',
      ends_at: '2026-12-14T05:10:00.000Z',
    },
  ];
  const after = engine.buildReport(events, adjustments, 2026, undefined, 'all', names, new Map([[owner, 'Member']]), from, to);

  // Combined daily total is strictly identical before and after reassignment.
  assert.equal(after.combinedSeconds, before.combinedSeconds);
  assert.equal(after.codingSeconds, before.codingSeconds);
  // Plan project row is gone; all time is attributed to RunTime.
  assert.equal(after.projects.length, 1);
  assert.equal(after.projects[0].projectId, runtimeId);
  assert.equal(after.projects[0].combinedSeconds, before.combinedSeconds);
});

test('extension-connect page has keyboard-accessible Back to dashboard routerLink with role-aware route', () => {
  const html = readFileSync(
    path.join(root, 'apps/portal/src/app/pages/extension-connect/extension-connect.html'),
    'utf8',
  );
  const ts = readFileSync(
    path.join(root, 'apps/portal/src/app/pages/extension-connect/extension-connect.ts'),
    'utf8',
  );
  assert.match(html, /\[routerLink\]="dashboardPath\(\)"/);
  assert.match(html, /Back to dashboard/);
  assert.doesNotMatch(html, /queryParams/);
  assert.match(ts, /this\.auth\.homePathForRole\(this\.auth\.membership\(\)\?\.role\)/);
  assert.match(ts, /return to your meeting, continue browsing, or open your dashboard/i);
});
