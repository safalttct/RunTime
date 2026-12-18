/**
 * Canonical interval-engine acceptance tests (fake clock, exact seconds).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'scripts', '.interval-engine.test.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'interval-engine.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
});

const require = createRequire(import.meta.url);
const {
  CODING_GAP_SECONDS,
  TAIL_CREDIT_SECONDS,
  sessionKindFromEvent,
  unionIntervals,
  sumIntervalSeconds,
  computeCodingIntervals,
  computeProjectAndCombinedTotals,
  computeCodingTotalsFromEvents,
} = require(outfile);

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok  ${name}`);
    });
}

const OWNER = '20000000-0000-4000-8000-00000000000a';
const PROJ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJ_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function ev(partial) {
  return {
    id: partial.id,
    owner_user_id: OWNER,
    source: 'editor',
    type: partial.type,
    occurred_at: partial.at,
    project_id: partial.projectId ?? null,
    session_id: partial.sessionId ?? null,
    language: partial.language ?? null,
  };
}

console.log('interval-engine');

await test('constants match the timing rule (5m gap, 0s tail)', () => {
  assert.equal(CODING_GAP_SECONDS, 300);
  assert.equal(TAIL_CREDIT_SECONDS, 0);
});

await test('sessionKindFromEvent classifies human / agent / operation', () => {
  assert.equal(sessionKindFromEvent({ session_id: 'w1:human:1' }), 'human');
  assert.equal(sessionKindFromEvent({ session_id: 'w1:agent:conv' }), 'agent');
  assert.equal(sessionKindFromEvent({ session_id: 'w1:op:build' }), 'operation');
  assert.equal(sessionKindFromEvent({ language: 'cursor-agent' }), 'agent');
  assert.equal(sessionKindFromEvent({ language: 'build' }), 'operation');
  assert.equal(sessionKindFromEvent({ session_id: 'legacy-window' }), 'human');
});

await test('unionIntervals merges overlaps and preserves gaps', () => {
  const unioned = unionIntervals([
    { startMs: 0, endMs: 1000 },
    { startMs: 500, endMs: 1500 },
    { startMs: 3000, endMs: 4000 },
  ]);
  assert.deepEqual(unioned, [
    { startMs: 0, endMs: 1500 },
    { startMs: 3000, endMs: 4000 },
  ]);
  assert.equal(sumIntervalSeconds(unioned), 2.5);
});

await test('git milestones contribute zero duration', () => {
  const totals = computeCodingTotalsFromEvents([
    ev({
      id: 'g1',
      type: 'git_commit',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 'git:commit:abc',
    }),
    ev({
      id: 'g2',
      type: 'git_push',
      at: '2026-12-17T04:31:00.000Z',
      projectId: PROJ_A,
      sessionId: 'git:push:abc',
    }),
  ]);
  assert.equal(totals.codingSeconds, 0);
  assert.equal(totals.summedProjectCodingSeconds, 0);
});

await test('context_stop closes with 0s tail; open session has 0s tail', () => {
  const closed = computeCodingIntervals([
    ev({
      id: '1',
      type: 'context_start',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 's1',
    }),
    ev({
      id: '2',
      type: 'context_stop',
      at: '2026-12-17T04:35:00.000Z',
      projectId: PROJ_A,
      sessionId: 's1',
    }),
  ]);
  assert.equal(sumIntervalSeconds(closed), 300);

  const open = computeCodingIntervals([
    ev({
      id: '3',
      type: 'heartbeat',
      at: '2026-12-17T05:00:00.000Z',
      projectId: PROJ_A,
      sessionId: 's2',
    }),
  ]);
  assert.equal(sumIntervalSeconds(open), 0);
});

await test('gaps beyond CODING_GAP_SECONDS do not bridge', () => {
  const intervals = computeCodingIntervals([
    ev({
      id: '1',
      type: 'heartbeat',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 's1',
    }),
    ev({
      id: '2',
      type: 'heartbeat',
      at: '2026-12-17T04:36:00.000Z',
      projectId: PROJ_A,
      sessionId: 's1',
    }),
  ]);
  // 6 minutes > 5 minute gap → no bridge, 0s tail on first pulse
  assert.equal(sumIntervalSeconds(intervals), 0);
});

await test('canonical 10:00-10:30 acceptance fixture', () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(root, 'fixtures', 'acceptance-10-30.json'), 'utf8'),
  );
  const totals = computeCodingTotalsFromEvents(fixture.events);
  const a = totals.projects.find((p) => p.projectId === fixture.projectA);
  const b = totals.projects.find((p) => p.projectId === fixture.projectB);
  assert.equal(a?.codingSeconds, fixture.expected.projectASeconds);
  assert.equal(b?.codingSeconds, fixture.expected.projectBSeconds);
  assert.equal(totals.summedProjectCodingSeconds, fixture.expected.summedProjectCodingSeconds);
  assert.equal(totals.codingSeconds, fixture.expected.codingSeconds);
});

await test('human review overlapping agent in same project unions once', () => {
  const intervals = computeCodingIntervals([
    ev({
      id: 'op1',
      type: 'context_start',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:op:1',
      language: 'build',
    }),
    ev({
      id: 'op2',
      type: 'context_stop',
      at: '2026-12-17T04:40:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:op:1',
      language: 'build',
    }),
    ev({
      id: 'h1',
      type: 'context_start',
      at: '2026-12-17T04:35:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:human:1',
      language: 'typescript',
    }),
    ev({
      id: 'h2',
      type: 'context_stop',
      at: '2026-12-17T04:42:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:human:1',
      language: 'typescript',
    }),
  ]);
  const totals = computeProjectAndCombinedTotals(intervals);
  assert.equal(totals.codingSeconds, 12 * 60);
  assert.equal(totals.projects[0].codingSeconds, 12 * 60);
  assert.equal(totals.projects[0].humanCodingSeconds, 7 * 60);
  assert.equal(totals.projects[0].operationCodingSeconds, 10 * 60);
});

await test('two windows on the same repository union into one project total', () => {
  const totals = computeCodingTotalsFromEvents([
    ev({
      id: 'w1s',
      type: 'context_start',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w1:human:1',
    }),
    ev({
      id: 'w1e',
      type: 'context_stop',
      at: '2026-12-17T04:40:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w1:human:1',
    }),
    ev({
      id: 'w2s',
      type: 'context_start',
      at: '2026-12-17T04:35:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w2:human:1',
    }),
    ev({
      id: 'w2e',
      type: 'context_stop',
      at: '2026-12-17T04:45:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w2:human:1',
    }),
  ]);
  assert.equal(totals.projects.length, 1);
  assert.equal(totals.projects[0].codingSeconds, 15 * 60);
  assert.equal(totals.codingSeconds, 15 * 60);
});

await test('offline replay preserves original occurred_at totals', () => {
  const events = [
    ev({
      id: '1',
      type: 'context_start',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 'offline:1',
    }),
    ev({
      id: '2',
      type: 'heartbeat',
      at: '2026-12-17T04:32:00.000Z',
      projectId: PROJ_A,
      sessionId: 'offline:1',
    }),
    ev({
      id: '3',
      type: 'context_stop',
      at: '2026-12-17T04:34:00.000Z',
      projectId: PROJ_A,
      sessionId: 'offline:1',
    }),
  ];
  const a = computeCodingTotalsFromEvents(events);
  const b = computeCodingTotalsFromEvents([...events].reverse());
  assert.equal(a.codingSeconds, 4 * 60);
  assert.equal(b.codingSeconds, 4 * 60);
});

await test('crash mid-operation bounds to last evidence (0s synthetic tail)', () => {
  const totals = computeCodingTotalsFromEvents([
    ev({
      id: '1',
      type: 'context_start',
      at: '2026-12-17T04:30:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:op:crash',
      language: 'build',
    }),
    ev({
      id: '2',
      type: 'heartbeat',
      at: '2026-12-17T04:32:00.000Z',
      projectId: PROJ_A,
      sessionId: 'w:op:crash',
      language: 'build',
    }),
    // no context_stop — crash
  ]);
  assert.equal(totals.codingSeconds, 2 * 60);
});

await test('crossing midnight splits correctly when consumers clip by day', () => {
  const intervals = computeCodingIntervals([
    ev({
      id: '1',
      type: 'context_start',
      at: '2026-12-16T18:25:00.000Z', // 23:55 IST
      projectId: PROJ_A,
      sessionId: 'midnight:1',
    }),
    ev({
      id: '2',
      type: 'context_stop',
      at: '2026-12-16T18:35:00.000Z', // 00:05 IST next day
      projectId: PROJ_A,
      sessionId: 'midnight:1',
    }),
  ]);
  assert.equal(sumIntervalSeconds(intervals), 10 * 60);
  const midnightMs = Date.parse('2026-12-16T18:30:00.000Z');
  const day1 = intervals
    .map((iv) => ({
      startMs: iv.startMs,
      endMs: Math.min(iv.endMs, midnightMs),
    }))
    .filter((iv) => iv.endMs > iv.startMs);
  const day2 = intervals
    .map((iv) => ({
      startMs: Math.max(iv.startMs, midnightMs),
      endMs: iv.endMs,
    }))
    .filter((iv) => iv.endMs > iv.startMs);
  assert.equal(sumIntervalSeconds(day1), 5 * 60);
  assert.equal(sumIntervalSeconds(day2), 5 * 60);
});

console.log(`\n${passed} passed`);
