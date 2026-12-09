/**
 * Regression tests for the Cursor / VS Code offline queue (real EventQueue, stubbed fetch + memento).
 * Covers: ack removal without resurrection, 401 keeps queue, transient retry, poisoned event isolation,
 * persist-before-send, batch size cap.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '../..');
const outfile = path.join(root, 'scripts', '.queue.test.cjs');
const vscodeStub = path.join(root, 'scripts', 'vscode-stub.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'queue.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
  alias: {
    vscode: vscodeStub,
    '@runtime/tracking-core': path.join(repoRoot, 'packages/tracking-core/src/index.ts'),
  },
});

const require = createRequire(import.meta.url);
const { EventQueue } = require(outfile);

const QUEUE_KEY = 'runtime.eventQueue';
const ACKED_KEY = 'runtime.ackedEventIds';

function memento(seed = {}) {
  const data = { ...seed };
  return {
    get: (key) => data[key],
    update: (key, value) => {
      if (value === undefined) delete data[key];
      else data[key] = value;
      return Promise.resolve();
    },
    _data: data,
  };
}

/** Scripted server: decide per batch what happens. */
let server = null;
const requests = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push(body.events);
  const outcome = await server(body.events);
  if (outcome.status !== 200) {
    return { ok: false, status: outcome.status, text: async () => outcome.text ?? 'error', json: async () => ({}) };
  }
  return { ok: true, status: 200, text: async () => '', json: async () => ({ ackedIds: outcome.ids }) };
};

const ev = (id, at = '2026-12-09T10:00:00.000Z') => ({
  id,
  occurredAt: at,
  type: 'context_start',
  source: 'editor',
  sessionId: 's1',
});

function makeQueue(store, cfg = { supabaseUrl: 'https://abc.supabase.co', deviceToken: 'tok' }, onUnauthorized) {
  const q = new EventQueue(store, () => cfg, () => {}, onUnauthorized);
  return q;
}

/** Bypass the 5s throttle so tests can flush repeatedly. */
async function flushNow(q) {
  q.lastFlushAttempt = 0;
  await q.flush();
}

const ackAll = async (events) => ({ status: 200, ids: events.map((e) => e.id) });

let passed = 0;
async function test(name, fn) {
  requests.length = 0;
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('editor queue');

await test('persist before send: enqueue writes storage even with no device token', async () => {
  const store = memento();
  const q = makeQueue(store, { supabaseUrl: '', deviceToken: undefined });
  server = ackAll;
  await q.enqueueMany([ev('1'), ev('2')]);
  assert.equal(store._data[QUEUE_KEY].length, 2);
  await flushNow(q);
  assert.equal(requests.length, 0, 'must not upload without a token');
  assert.equal(store._data[QUEUE_KEY].length, 2, 'events stay queued');
});

await test('acknowledged events leave storage and are not resurrected by another window', async () => {
  const store = memento();
  const windowA = makeQueue(store);
  const windowB = makeQueue(store); // holds an older snapshot of the same queue
  server = ackAll;

  await windowA.enqueueMany([ev('1'), ev('2'), ev('3')]);
  await windowB.load();
  await flushNow(windowA);
  assert.equal(store._data[QUEUE_KEY].length, 0, 'acked events removed');

  // Window B later writes a new event from its stale view.
  await windowB.enqueue(ev('4', '2026-12-09T10:05:00.000Z'));
  const ids = store._data[QUEUE_KEY].map((e) => e.id);
  assert.deepEqual(ids, ['4'], 'previously acked 1-3 must not come back');
  assert.ok(store._data[ACKED_KEY].includes('1'));
});

await test('401 keeps the queue and reports unauthorized', async () => {
  const store = memento();
  let unauthorized = 0;
  const q = makeQueue(store, undefined, () => {
    unauthorized += 1;
  });
  server = async () => ({ status: 401, text: 'Invalid or revoked device token.' });
  await q.enqueueMany([ev('1'), ev('2')]);
  await flushNow(q);
  assert.equal(unauthorized, 1);
  assert.equal(store._data[QUEUE_KEY].length, 2, 'queue must survive device-auth rejection');
  assert.equal(q.syncState, 'offline');
});

await test('transient 500 keeps events queued and sets error state', async () => {
  const store = memento();
  const q = makeQueue(store);
  server = async () => ({ status: 500, text: 'boom' });
  await q.enqueueMany([ev('1')]);
  await flushNow(q);
  assert.equal(store._data[QUEUE_KEY].length, 1);
  assert.equal(q.syncState, 'error');
  assert.match(q.lastError, /boom/);
});

await test('one poisoned event does not block the rest and is surfaced', async () => {
  const store = memento();
  const q = makeQueue(store);
  server = async (events) => {
    if (events.some((e) => e.id === 'bad')) {
      return { status: 400, text: 'Invalid event in batch.' };
    }
    return ackAll(events);
  };
  await q.enqueueMany([ev('1'), ev('bad'), ev('3'), ev('4')]);
  await flushNow(q);
  assert.equal(store._data[QUEUE_KEY]?.length ?? 0, 0, 'good events synced, bad one dropped');
  assert.equal(q.rejectedTotal, 1);
  assert.equal(q.syncState, 'error');
  assert.match(q.lastError, /1 event\(s\) rejected/);
});

await test('batches never exceed the ingest limit of 100', async () => {
  const store = memento();
  const q = makeQueue(store);
  server = ackAll;
  const events = Array.from({ length: 250 }, (_, i) => ev(`e${i}`, `2026-12-09T10:00:${String(i % 60).padStart(2, '0')}.000Z`));
  await q.enqueueMany(events);
  for (let i = 0; i < 20 && (store._data[QUEUE_KEY]?.length ?? 0) > 0; i += 1) {
    await flushNow(q);
  }
  assert.equal(store._data[QUEUE_KEY]?.length ?? 0, 0);
  assert.ok(requests.length >= 7);
  for (const batch of requests) {
    assert.ok(batch.length <= 100, `batch of ${batch.length} exceeds 100`);
  }
});

console.log(`\n${passed} passed`);
process.exit(0);
