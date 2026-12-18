/**
 * Verifies Asia/Kolkata year placement, meeting preemption, and multi-IDE overlap union
 * directly against supabase/functions/_shared/report-engine.ts and shared fixtures.
 */
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const tempOut = path.join(root, 'scripts', '.report-engine.verify.cjs');
await esbuild.build({
  entryPoints: [path.join(root, 'supabase', 'functions', '_shared', 'report-engine.ts')],
  outfile: tempOut,
  bundle: true,
  platform: 'node',
  format: 'cjs',
});

let engine;
try {
  engine = require(tempOut);
} finally {
  rmSync(tempOut, { force: true });
}

const { buildReport, yearInZone } = engine;

// 1. Asia/Kolkata year placement
const dec31Ist = '2025-12-31T10:00:00.000Z';
assert(yearInZone(dec31Ist) === 2025, `expected 2025 got ${yearInZone(dec31Ist)}`);
const jan1Ist = '2025-12-31T18:30:00.000Z';
assert(yearInZone(jan1Ist) === 2026, `expected 2026 got ${yearInZone(jan1Ist)}`);

// 2. Shared AT-4 fixture: two IDEs active in the same 10-minute window -> at most 600s
const overlapFixture = JSON.parse(
  readFileSync(path.join(root, 'packages/tracking-core/fixtures/duration-and-overlap.json'), 'utf8'),
);
const overlapReport = buildReport(
  overlapFixture.events,
  [],
  overlapFixture.year,
  undefined,
  'all',
  new Map([
    [overlapFixture.projectA, 'Backend API'],
    [overlapFixture.projectB, 'Flutter App'],
  ]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date(overlapFixture.from),
  new Date(overlapFixture.to),
);

assert(
  overlapReport.codingSeconds === overlapFixture.expectedCodingSeconds,
  `AT-4 codingSeconds expected ${overlapFixture.expectedCodingSeconds}, got ${overlapReport.codingSeconds}`,
);
assert(
  overlapReport.combinedSeconds === overlapFixture.expectedCombinedSeconds,
  `AT-4 combinedSeconds expected ${overlapFixture.expectedCombinedSeconds}, got ${overlapReport.combinedSeconds}`,
);
const projectSum = overlapReport.projects.reduce((sum, p) => sum + p.codingSeconds, 0);
const expectedSummed =
  overlapFixture.expectedSummedProjectCodingSeconds ?? overlapFixture.expectedCodingSeconds;
assert(
  projectSum === expectedSummed,
  `AT-4 sum(projects.codingSeconds) expected ${expectedSummed} (concurrent projects keep their effort), got ${projectSum}`,
);

// 3. Meeting preemption over coding: 10m coding + 5m overlapping meeting -> 10m combined
const meetOverlapEvents = [
  ...overlapFixture.events.slice(0, 3),
  {
    id: 'm0000001-0000-4000-8000-000000000001',
    owner_user_id: overlapFixture.ownerUserId,
    source: 'meet',
    type: 'meet_join',
    occurred_at: '2026-12-09T04:32:00.000Z',
    project_id: overlapFixture.projectA,
    session_id: 'meet:s1',
  },
  {
    id: 'm0000002-0000-4000-8000-000000000002',
    owner_user_id: overlapFixture.ownerUserId,
    source: 'meet',
    type: 'meet_leave',
    occurred_at: '2026-12-09T04:37:00.000Z',
    project_id: overlapFixture.projectA,
    session_id: 'meet:s1',
  },
];
const preemptReport = buildReport(
  meetOverlapEvents,
  [],
  overlapFixture.year,
  undefined,
  'all',
  new Map([[overlapFixture.projectA, 'Backend API']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date(overlapFixture.from),
  new Date(overlapFixture.to),
);
assert(preemptReport.codingSeconds === 600, `expected 600 coding, got ${preemptReport.codingSeconds}`);
assert(preemptReport.meetingSeconds === 300, `expected 300 meeting, got ${preemptReport.meetingSeconds}`);
assert(preemptReport.combinedSeconds === 600, `expected 600 combined, got ${preemptReport.combinedSeconds}`);

// 4. Midnight crossing: 23:58 to 00:02 Asia/Kolkata (18:28Z to 18:32Z)
// Heartbeats straddle midnight at 23:59 (18:29Z) and 00:01 (18:31Z) -> exact 120s each day!
const midnightEvents = [
  { id: 'mid-1', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T18:28:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:mid' },
  { id: 'mid-2', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T18:29:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:mid' },
  { id: 'mid-3', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T18:31:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:mid' },
  { id: 'mid-4', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop',  occurred_at: '2026-12-09T18:32:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:mid' },
];
const twoDayReport = buildReport(
  midnightEvents,
  [],
  2026,
  undefined,
  'editor',
  new Map([[overlapFixture.projectA, 'Backend API']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date('2026-12-08T18:30:00.000Z'), // 2026-12-09 00:00:00 IST
  new Date('2026-12-10T18:29:59.999Z'), // 2026-12-10 23:59:59.999 IST
);
const dec9Row = twoDayReport.timeline.find((r) => r.date === '2026-12-09');
const dec10Row = twoDayReport.timeline.find((r) => r.date === '2026-12-10');
assert(dec9Row?.codingSeconds === 120, `Midnight Dec 9 expected 120s, got ${dec9Row?.codingSeconds}`);
assert(dec10Row?.codingSeconds === 120, `Midnight Dec 10 expected 120s, got ${dec10Row?.codingSeconds}`);

// Single-day reports with padded event sets must clip strictly to each IST day (120s each)
const dec9Single = buildReport(
  midnightEvents,
  [],
  2026,
  undefined,
  'editor',
  new Map([[overlapFixture.projectA, 'Backend API']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date('2026-12-08T18:30:00.000Z'),
  new Date('2026-12-09T18:29:59.999Z'),
);
const dec10Single = buildReport(
  midnightEvents,
  [],
  2026,
  undefined,
  'editor',
  new Map([[overlapFixture.projectA, 'Backend API']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date('2026-12-09T18:30:00.000Z'),
  new Date('2026-12-10T18:29:59.999Z'),
);
assert(dec9Single.codingSeconds === 120, `Single-day Dec 9 expected 120s, got ${dec9Single.codingSeconds}`);
assert(dec10Single.codingSeconds === 120, `Single-day Dec 10 expected 120s, got ${dec10Single.codingSeconds}`);

// 5. Project switch A -> B: A=[10:00..10:04] (240s), B=[10:04..10:07] (180s), total=420s
const switchEvents = [
  { id: 'sw-1', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T04:30:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:a' },
  { id: 'sw-2', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T04:32:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:a' },
  { id: 'sw-3', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop',  occurred_at: '2026-12-09T04:34:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:a' },
  { id: 'sw-4', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T04:34:00.000Z', project_id: overlapFixture.projectB, session_id: 'vs:b' },
  { id: 'sw-5', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T04:36:00.000Z', project_id: overlapFixture.projectB, session_id: 'vs:b' },
  { id: 'sw-6', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop',  occurred_at: '2026-12-09T04:37:00.000Z', project_id: overlapFixture.projectB, session_id: 'vs:b' },
];
const switchReport = buildReport(
  switchEvents,
  [],
  2026,
  undefined,
  'editor',
  new Map([[overlapFixture.projectA, 'Project A'], [overlapFixture.projectB, 'Project B']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date(overlapFixture.from),
  new Date(overlapFixture.to),
);
const pA = switchReport.projects.find((p) => p.projectId === overlapFixture.projectA);
const pB = switchReport.projects.find((p) => p.projectId === overlapFixture.projectB);
assert(pA?.codingSeconds === 240, `Switch Project A expected 240s, got ${pA?.codingSeconds}`);
assert(pB?.codingSeconds === 180, `Switch Project B expected 180s, got ${pB?.codingSeconds}`);
assert(switchReport.codingSeconds === 420, `Switch total expected 420s, got ${switchReport.codingSeconds}`);

// 6. Idle > 5m gap + wake: [10:00..10:04] (240s) + unattended gap [10:04..12:04] (0s) + [12:04..12:06] (120s) = 360s
const idleWakeEvents = [
  { id: 'iw-1', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T04:30:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:s1' },
  { id: 'iw-2', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T04:32:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:s1' },
  { id: 'iw-3', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop',  occurred_at: '2026-12-09T04:34:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:s1' },
  { id: 'iw-4', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T06:34:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:s2' },
  { id: 'iw-5', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop',  occurred_at: '2026-12-09T06:36:00.000Z', project_id: overlapFixture.projectA, session_id: 'vs:s2' },
];
const idleWakeReport = buildReport(
  idleWakeEvents,
  [],
  2026,
  undefined,
  'editor',
  new Map([[overlapFixture.projectA, 'Project A']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date(overlapFixture.from),
  new Date(overlapFixture.to),
);
assert(idleWakeReport.codingSeconds === 360, `Idle+wake expected 360s, got ${idleWakeReport.codingSeconds}`);

// 7. Manual entry overlap: coding 14:00-14:30 IST (30m, 2-min heartbeats) + manual 14:20-14:40 IST (20m) -> combined 40m (2400s)
const manualOverlapEvents = [
  { id: 'mo-1', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_start', occurred_at: '2026-12-09T14:00:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-2', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:02:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-3', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:04:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-4', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:06:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-5', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:08:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-6', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:10:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-7', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:12:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-8', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:14:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-9', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',     occurred_at: '2026-12-09T14:16:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-10', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:18:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-11', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:20:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-12', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:22:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-13', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:24:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-14', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:26:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-15', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'heartbeat',    occurred_at: '2026-12-09T14:28:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
  { id: 'mo-16', owner_user_id: overlapFixture.ownerUserId, source: 'editor', type: 'context_stop', occurred_at: '2026-12-09T14:30:00+05:30', project_id: overlapFixture.projectA, session_id: 'vs:mo' },
];
const manualOverlapEntries = [
  {
    id: 'man-1',
    owner_user_id: overlapFixture.ownerUserId,
    project_id: overlapFixture.projectA,
    starts_at: '2026-12-09T14:20:00+05:30',
    ends_at: '2026-12-09T14:40:00+05:30',
    note: 'Deployment support',
  },
];
const manualOverlapReport = buildReport(
  manualOverlapEvents,
  [],
  2026,
  undefined,
  'all',
  new Map([[overlapFixture.projectA, 'Project A']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date(overlapFixture.from),
  new Date(overlapFixture.to),
  manualOverlapEntries,
);
assert(manualOverlapReport.codingSeconds === 1800, `Manual overlap coding expected 1800s, got ${manualOverlapReport.codingSeconds}`);
assert(manualOverlapReport.manualSeconds === 1200, `Manual overlap manual expected 1200s, got ${manualOverlapReport.manualSeconds}`);
assert(manualOverlapReport.combinedSeconds === 2400, `Manual overlap combined expected 2400s (40m), got ${manualOverlapReport.combinedSeconds}`);

// 8. Manual entry crossing midnight IST: 23:40 Dec 9 -> 00:30 Dec 10 (20m on Dec 9, 30m on Dec 10)
const midnightManual = [
  {
    id: 'man-mid',
    owner_user_id: overlapFixture.ownerUserId,
    project_id: overlapFixture.projectA,
    starts_at: '2026-12-09T23:40:00+05:30',
    ends_at: '2026-12-10T00:30:00+05:30',
    note: 'Late release check',
  },
];
const midnightManualReport = buildReport(
  [],
  [],
  2026,
  undefined,
  'all',
  new Map([[overlapFixture.projectA, 'Project A']]),
  new Map([[overlapFixture.ownerUserId, 'Dev One']]),
  new Date('2026-12-09T00:00:00+05:30'),
  new Date('2026-12-10T23:59:59.999+05:30'),
  midnightManual,
);
const manualDec9Row = midnightManualReport.timeline.find((r) => r.date === '2026-12-09');
const manualDec10Row = midnightManualReport.timeline.find((r) => r.date === '2026-12-10');
assert(manualDec9Row?.manualSeconds === 1200, `Midnight manual Dec 9 expected 1200s, got ${manualDec9Row?.manualSeconds}`);
assert(manualDec10Row?.manualSeconds === 1800, `Midnight manual Dec 10 expected 1800s, got ${manualDec10Row?.manualSeconds}`);
assert(midnightManualReport.combinedSeconds === 3000, `Midnight manual total expected 3000s, got ${midnightManualReport.combinedSeconds}`);

console.log('Pass: report-engine year, AT-4 overlap, meeting preemption, midnight IST split, project switch, idle+wake, manual overlap, and midnight manual checks');
