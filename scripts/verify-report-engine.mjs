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
assert(
  projectSum === overlapFixture.expectedCodingSeconds,
  `AT-4 sum(projects.codingSeconds) expected ${overlapFixture.expectedCodingSeconds}, got ${projectSum}`,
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

console.log('Pass: report-engine year, AT-4 multi-IDE overlap, and meeting preemption checks');
