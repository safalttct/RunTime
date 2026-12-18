import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWeekendMemberRows,
  isIstWeekend,
  isIstWeekendAt,
  istWeekendBounds,
  recentIstWeekends,
  weekdayElapsedMs,
} from '../src/app/core/reports/weekend-support.ts';
import {
  evaluateDeviceConnection,
  type ConnectionTarget,
  type DeviceConnectionInput,
} from '../src/app/core/devices/connection-check.ts';
import { buildReport, type EventRow, type ManualRow } from '../../../supabase/functions/_shared/report-engine.ts';

const LATEST = new Map<ConnectionTarget, string>([
  ['editor', '0.1.19'],
  ['chrome', '0.1.19'],
  ['visual_studio', '0.1.5'],
  ['android_studio', '0.1.3'],
]);

test('AT-1: weekend bounds are Saturday 00:00 through Monday 00:00 IST (Monday excluded)', () => {
  assert.equal(isIstWeekend('2026-12-11'), false); // Friday
  assert.equal(isIstWeekend('2026-12-12'), true);  // Saturday
  assert.equal(isIstWeekend('2026-12-13'), true);  // Sunday
  assert.equal(isIstWeekend('2026-12-14'), false); // Monday

  assert.equal(isIstWeekendAt(Date.parse('2026-12-11T23:59:59+05:30')), false);
  assert.equal(isIstWeekendAt(Date.parse('2026-12-12T00:00:00+05:30')), true);
  assert.equal(isIstWeekendAt(Date.parse('2026-12-13T23:59:59+05:30')), true);
  assert.equal(isIstWeekendAt(Date.parse('2026-12-14T00:00:00+05:30')), false);

  const bounds = istWeekendBounds('2026-12-12', '2026-12-12');
  assert.equal(bounds.saturday, '2026-12-12');
  assert.equal(bounds.sunday, '2026-12-13');
  assert.equal(bounds.fromIso, '2026-12-12T00:00:00+05:30');
  assert.equal(bounds.toIso, '2026-12-13T23:59:59.999+05:30');
  assert.equal(bounds.isCurrentWeekend, true);

  // On Monday, recentIstWeekends starts with the just-completed weekend.
  const onMonday = recentIstWeekends('2026-12-14', 2);
  assert.equal(onMonday[0].saturday, '2026-12-12');
  assert.equal(onMonday[0].isCurrentWeekend, false);
  assert.equal(onMonday[1].saturday, '2026-12-05');
});

test('AT-2 & AT-3 & AT-4: midnight splits, overlap dedupe, and contributorDays Sat/Sun breakdown', () => {
  const bounds = istWeekendBounds('2026-12-12', '2026-12-12');
  const events: EventRow[] = [
    // Alice: Fri 23:50 -> Sat 00:05 with 2-min heartbeats (15m total; 5m on Saturday after midnight clip)
    {
      id: 'e1',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'context_start',
      occurred_at: '2026-12-11T23:50:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e1b',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-11T23:52:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e1c',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-11T23:54:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e1d',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-11T23:56:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e1e',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-11T23:58:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e2',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T00:00:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e2b',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T00:02:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    {
      id: 'e2c',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'context_stop',
      occurred_at: '2026-12-12T00:05:00+05:30',
      project_id: 'p1',
      session_id: 's1',
    },
    // Alice: Sun 23:50 -> Mon 00:05 (15m total; only 10m on Sunday before Mon 00:00)
    {
      id: 'e3',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'context_start',
      occurred_at: '2026-12-13T23:50:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e3b',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-13T23:52:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e3c',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-13T23:54:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e3d',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-13T23:56:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e3e',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-13T23:58:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e4',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-14T00:00:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    {
      id: 'e4b',
      owner_user_id: 'u-alice',
      source: 'editor',
      type: 'context_stop',
      occurred_at: '2026-12-14T00:05:00+05:30',
      project_id: 'p1',
      session_id: 's2',
    },
    // Bob: Sat 10:00–10:10 coding + Sat 10:05–10:15 meeting -> 15m combined (overlap deduped)
    {
      id: 'e5',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'context_start',
      occurred_at: '2026-12-12T10:00:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e5b',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T10:02:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e5c',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T10:04:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e5d',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T10:06:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e5e',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'heartbeat',
      occurred_at: '2026-12-12T10:08:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e6',
      owner_user_id: 'u-bob',
      source: 'editor',
      type: 'context_stop',
      occurred_at: '2026-12-12T10:10:00+05:30',
      project_id: 'p1',
      session_id: 's3',
    },
    {
      id: 'e7',
      owner_user_id: 'u-bob',
      source: 'meet',
      type: 'meet_join',
      occurred_at: '2026-12-12T10:05:00+05:30',
      project_id: 'p1',
      session_id: 'm1',
    },
    {
      id: 'e8',
      owner_user_id: 'u-bob',
      source: 'meet',
      type: 'meet_leave',
      occurred_at: '2026-12-12T10:15:00+05:30',
      project_id: 'p1',
      session_id: 'm1',
    },
  ];
  const manual: ManualRow[] = [];

  const payload = buildReport(
    events,
    [],
    bounds.year,
    undefined,
    'all',
    new Map([['p1', 'RunTime']]),
    new Map([
      ['u-alice', 'Alice'],
      ['u-bob', 'Bob'],
    ]),
    new Date(bounds.fromIso),
    new Date(bounds.toIso),
    manual,
  );

  const rows = buildWeekendMemberRows(payload, bounds);
  const alice = rows.find((r) => r.userId === 'u-alice');
  const bob = rows.find((r) => r.userId === 'u-bob');

  assert.ok(alice);
  assert.equal(alice.saturdaySeconds, 5 * 60); // 00:00 -> 00:05 after midnight clip
  assert.equal(alice.sundaySeconds, 10 * 60);  // 23:50 -> 24:00 (Mon 00:00 excluded)
  assert.equal(alice.combinedSeconds, 15 * 60);

  assert.ok(bob);
  assert.equal(bob.saturdaySeconds, 15 * 60);  // 10:00 -> 10:15 deduped
  assert.equal(bob.sundaySeconds, 0);
  assert.equal(bob.combinedSeconds, 15 * 60);
});

test('AT-5: no missing-activity stale alert on weekends; revoked and outdated warnings preserved', () => {
  const baseDevice: DeviceConnectionInput = {
    id: 'd1',
    label: 'Cursor @ dev',
    source: 'editor',
    clientApp: 'cursor',
    clientVersion: '0.1.19',
    createdAt: '2026-12-01T09:00:00+05:30',
    revokedAt: null,
    lastActivityAt: '2026-12-11T18:00:00+05:30', // Friday 6 PM IST
    lastProjectId: 'p1',
    lastProjectName: 'RunTime',
  };

  // Saturday 7 PM (25h later) -> NOT stale
  const satCheck = evaluateDeviceConnection(baseDevice, LATEST, Date.parse('2026-12-12T19:00:00+05:30'));
  assert.equal(satCheck.state, 'tracking');

  // Sunday 7 PM (49h later) -> NOT stale
  const sunCheck = evaluateDeviceConnection(baseDevice, LATEST, Date.parse('2026-12-13T19:00:00+05:30'));
  assert.equal(sunCheck.state, 'tracking');

  // Monday 10 AM (only 16h of weekday time: Fri 18:00-24:00 = 6h + Mon 00:00-10:00 = 10h) -> NOT stale
  assert.equal(
    weekdayElapsedMs(Date.parse('2026-12-11T18:00:00+05:30'), Date.parse('2026-12-14T10:00:00+05:30')),
    16 * 60 * 60 * 1000,
  );
  const monCheck = evaluateDeviceConnection(baseDevice, LATEST, Date.parse('2026-12-14T10:00:00+05:30'));
  assert.equal(monCheck.state, 'tracking');

  // Tuesday 10 AM (40h of weekday time > 24h) -> stale
  const tueCheck = evaluateDeviceConnection(baseDevice, LATEST, Date.parse('2026-12-15T10:00:00+05:30'));
  assert.equal(tueCheck.state, 'stale');

  // Revoked warning still fires on Saturday
  const revokedSat = evaluateDeviceConnection(
    { ...baseDevice, revokedAt: '2026-12-12T10:00:00+05:30' },
    LATEST,
    Date.parse('2026-12-12T19:00:00+05:30'),
  );
  assert.equal(revokedSat.state, 'revoked');

  // Outdated version warning still fires on Saturday
  const outdatedSat = evaluateDeviceConnection(
    { ...baseDevice, clientVersion: '0.1.18' },
    LATEST,
    Date.parse('2026-12-12T19:00:00+05:30'),
  );
  assert.equal(outdatedSat.state, 'tracking');
  assert.equal(outdatedSat.isOutdated, true);
});
