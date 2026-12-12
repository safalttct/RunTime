/**
 * Fake-clock tests for Cursor Agent lifecycle tracking, multi-window isolation,
 * approval-wait/missing-stop bounds, and report-engine union replay.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '../..');
const trackerOut = path.join(root, 'scripts', '.agentTracker.test.cjs');
const reportOut = path.join(root, 'scripts', '.reportEngine.test.cjs');

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'agentTracker.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: trackerOut,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [path.join(repoRoot, 'supabase/functions/_shared/report-engine.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: reportOut,
    logLevel: 'silent',
  }),
]);

const require = createRequire(import.meta.url);
const {
  AgentTracker,
  AGENT_APPROVAL_TIMEOUT_MS,
  AGENT_HEARTBEAT_MS,
  AGENT_LANGUAGE,
  AGENT_STALE_TIMEOUT_MS,
} = require(trackerOut);
const { buildReport } = require(reportOut);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const MIN = 60_000;
const T0 = Date.parse('2026-12-11T08:30:00.000Z'); // 14:00:00 IST

console.log('agentTracker');

test('background execution: prompt submit does not start agent; confirmed execution emits heartbeats and stops cleanly', () => {
  const emitted = [];
  const prompts = [];
  const tracker = new AgentTracker(
    'win-musandam',
    () => ['D:\\GitHub\\Musandam'],
    (ev) => emitted.push(ev),
    (ws, ts) => prompts.push({ ws, ts }),
  );

  // Prompt submitted at 14:00:00 -> human prompt only, no agent start yet
  tracker.handleSignal({
    ts: T0,
    event: 'beforeSubmitPrompt',
    workspaceRoots: ['D:\\GitHub\\Musandam'],
    conversationHash: 'conv1',
  });
  assert.equal(prompts.length, 1);
  assert.equal(emitted.length, 0);

  // Confirmed execution starts at 14:00:00 (unopened file edit in background)
  tracker.handleSignal({
    ts: T0,
    event: 'afterFileEdit',
    workspaceRoots: ['D:\\GitHub\\Musandam'],
    conversationHash: 'conv1',
  });
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].type, 'context_start');
  assert.equal(emitted[1].type, 'heartbeat');
  assert.equal(emitted[0].language, AGENT_LANGUAGE);

  // Background ticks at 14:02, 14:04, 14:06, 14:08 (agent thinking/working)
  tracker.handleSignal({ ts: T0 + 3 * MIN, event: 'afterAgentThought', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv1' });
  tracker.handleSignal({ ts: T0 + 6 * MIN, event: 'postToolUse', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv1' });
  tracker.handleSignal({ ts: T0 + 9 * MIN, event: 'afterFileEdit', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv1' });
  tracker.handleSignal({ ts: T0 + 10 * MIN, event: 'stop', status: 'completed', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv1' });

  assert.equal(tracker.activeCount, 0);
  assert.equal(emitted.at(-1).type, 'context_stop');
  assert.equal(emitted.at(-1).occurredAt, new Date(T0 + 10 * MIN).toISOString());
});

test('approval wait: bounds pause at lastEvidenceAt after 3m and resumes on approval', () => {
  const emitted = [];
  const tracker = new AgentTracker(
    'win-musandam',
    () => ['D:\\GitHub\\Musandam'],
    (ev) => emitted.push(ev),
  );

  tracker.handleSignal({ ts: T0, event: 'beforeShellExecution', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv2' });
  assert.equal(tracker.activeCount, 1);

  // Waiting for user approval for 4 minutes -> tick closes at lastEvidenceAt (T0), not T0+4m
  tracker.tick(T0 + AGENT_APPROVAL_TIMEOUT_MS + 1000);
  assert.equal(tracker.activeCount, 0);
  assert.equal(emitted.at(-1).type, 'context_stop');
  assert.equal(emitted.at(-1).occurredAt, new Date(T0).toISOString());

  // User approves at T0+5m -> afterShellExecution resumes
  tracker.handleSignal({ ts: T0 + 5 * MIN, event: 'afterShellExecution', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv2' });
  assert.equal(tracker.activeCount, 1);
  tracker.handleSignal({ ts: T0 + 6 * MIN, event: 'stop', status: 'aborted', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv2' });
  assert.equal(tracker.activeCount, 0);
});

test('missing stop / crash: bounds interval at last reliable evidence after 5m', () => {
  const emitted = [];
  const tracker = new AgentTracker(
    'win-musandam',
    () => ['D:\\GitHub\\Musandam'],
    (ev) => emitted.push(ev),
  );

  tracker.handleSignal({ ts: T0, event: 'afterAgentThought', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv3' });
  tracker.handleSignal({ ts: T0 + 2 * MIN, event: 'afterFileEdit', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'conv3' });

  // No stop ever arrives; tick at T0+7m01s bounds stop to T0+2m
  tracker.tick(T0 + 2 * MIN + AGENT_STALE_TIMEOUT_MS + 1000);
  assert.equal(tracker.activeCount, 0);
  assert.equal(emitted.at(-1).type, 'context_stop');
  assert.equal(emitted.at(-1).occurredAt, new Date(T0 + 2 * MIN).toISOString());
});

test('two Cursor windows on different repos stay isolated', () => {
  const musandamEvents = [];
  const runtimeEvents = [];
  const winM = new AgentTracker('winM', () => ['D:\\GitHub\\Musandam'], (ev) => musandamEvents.push(ev));
  const winR = new AgentTracker('winR', () => ['D:\\GitHub\\RunTime'], (ev) => runtimeEvents.push(ev));

  const sigM = { ts: T0, event: 'afterFileEdit', workspaceRoots: ['D:\\GitHub\\Musandam'], conversationHash: 'cM' };
  const sigR = { ts: T0, event: 'afterFileEdit', workspaceRoots: ['D:\\GitHub\\RunTime'], conversationHash: 'cR' };

  winM.handleSignal(sigM);
  winR.handleSignal(sigM);
  winM.handleSignal(sigR);
  winR.handleSignal(sigR);

  assert.equal(musandamEvents.length, 2);
  assert.equal(runtimeEvents.length, 2);
  assert.ok(musandamEvents[0].sessionId.startsWith('winM:agent:cM'));
  assert.ok(runtimeEvents[0].sessionId.startsWith('winR:agent:cR'));
});

test('report-engine replay: 14:00-14:10 agent + 14:06-14:12 human = 12m combined; Meet overlap counted once', () => {
  const owner = 'user-1';
  const proj = 'proj-musandam';
  const events = [
    // Agent session: 14:00 - 14:10 (10m)
    { id: 'a1', owner_user_id: owner, source: 'editor', type: 'context_start', occurred_at: new Date(T0).toISOString(), project_id: proj, session_id: 'winM:agent:c1' },
    { id: 'a2', owner_user_id: owner, source: 'editor', type: 'heartbeat', occurred_at: new Date(T0 + 5 * MIN).toISOString(), project_id: proj, session_id: 'winM:agent:c1' },
    { id: 'a3', owner_user_id: owner, source: 'editor', type: 'context_stop', occurred_at: new Date(T0 + 10 * MIN).toISOString(), project_id: proj, session_id: 'winM:agent:c1' },
    // Human review session: 14:06 - 14:12 (6m)
    { id: 'h1', owner_user_id: owner, source: 'editor', type: 'context_start', occurred_at: new Date(T0 + 6 * MIN).toISOString(), project_id: proj, session_id: 'winM:human:h1' },
    { id: 'h2', owner_user_id: owner, source: 'editor', type: 'context_stop', occurred_at: new Date(T0 + 12 * MIN).toISOString(), project_id: proj, session_id: 'winM:human:h1' },
  ];

  const from = new Date('2026-12-10T18:30:00.000Z');
  const to = new Date('2026-12-11T18:29:59.999Z');
  const report = buildReport(events, [], 2026, undefined, 'all', new Map([[proj, 'Musandam']]), new Map([[owner, 'Safal']]), from, to);

  // Union of 14:00-14:10 and 14:06-14:12 = 14:00-14:12 = 720s (12m)
  assert.equal(report.codingSeconds, 720);
  assert.equal(report.combinedSeconds, 720);

  // Add overlapping Meet call 14:04 - 14:08 (4m) -> personal net combined still 12m (720s)!
  const withMeet = buildReport(
    [
      ...events,
      { id: 'm1', owner_user_id: owner, source: 'meet', type: 'meet_join', occurred_at: new Date(T0 + 4 * MIN).toISOString(), project_id: proj, session_id: 'meet-1' },
      { id: 'm2', owner_user_id: owner, source: 'meet', type: 'meet_leave', occurred_at: new Date(T0 + 8 * MIN).toISOString(), project_id: proj, session_id: 'meet-1' },
    ],
    [],
    2026,
    undefined,
    'all',
    new Map([[proj, 'Musandam']]),
    new Map([[owner, 'Safal']]),
    from,
    to,
  );
  assert.equal(withMeet.meetingSeconds, 240);
  assert.equal(withMeet.combinedSeconds, 720);
});

console.log(`\n${passed} passed`);
process.exit(0);
