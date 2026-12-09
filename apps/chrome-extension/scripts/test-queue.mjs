/**
 * Regression tests for the Chrome Meet offline queue (real queue module, stubbed fetch + chrome.storage).
 * Covers: persist-before-send, dedupe, ack removal, events enqueued mid-flight survive,
 * 401 pauses but keeps the queue, poisoned event isolation, untrusted host refused.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '../..');
const outfile = path.join(root, 'scripts', '.queue.test.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'lib', 'queue.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
  alias: { '@runtime/tracking-core': path.join(repoRoot, 'packages/tracking-core/src/index.ts') },
});

// chrome.storage.local stub (only what storage.ts uses).
const data = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => {
        const list = Array.isArray(keys) ? keys : Object.keys(keys);
        const out = {};
        for (const k of list) if (data[k] !== undefined) out[k] = data[k];
        return out;
      },
      set: async (obj) => {
        Object.assign(data, obj);
      },
      remove: async (keys) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
      },
    },
  },
  runtime: { lastError: undefined },
};

let scripted = null;
const requests = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push(body.events);
  const outcome = await scripted(body.events);
  if (outcome.status !== 200) {
    return { ok: false, status: outcome.status, text: async () => outcome.text ?? 'error', json: async () => ({}) };
  }
  return { ok: true, status: 200, text: async () => '', json: async () => ({ ackedIds: outcome.ids }) };
};

const require = createRequire(import.meta.url);
const queue = require(outfile);
const { enqueueEvents, flushQueue } = queue;

const TRUSTED = 'https://abc.supabase.co';
const ev = (id, at = '2026-12-09T10:00:00.000Z') => ({
  id,
  occurredAt: at,
  type: 'meet_checkpoint',
  source: 'meet',
  sessionId: 'call-1',
});

async function reset(extra = {}) {
  for (const k of Object.keys(data)) delete data[k];
  Object.assign(data, {
    supabaseUrl: TRUSTED,
    deviceToken: 'tok',
    eventQueue: [],
    sessions: {},
    projects: [],
    ...extra,
  });
  requests.length = 0;
  scripted = null;
}

const ackAll = async (events) => ({ status: 200, ids: events.map((e) => e.id) });

let passed = 0;
async function test(name, fn) {
  await reset();
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('chrome queue');

await test('persist before send and dedupe repeated ids', async () => {
  await reset({ deviceToken: undefined });
  await enqueueEvents([ev('1'), ev('2')]);
  await enqueueEvents([ev('2'), ev('3')]);
  assert.deepEqual(data.eventQueue.map((e) => e.id), ['1', '2', '3']);
  assert.equal(requests.length, 0);
});

await test('acknowledged events are removed from storage', async () => {
  scripted = ackAll;
  await enqueueEvents([ev('1'), ev('2')]);
  await flushQueue();
  assert.equal(data.eventQueue.length, 0);
  assert.equal(data.syncError, undefined);
});

await test('events enqueued while an upload is in flight are not dropped', async () => {
  scripted = async (events) => {
    // Another part of the service worker enqueues while this request is pending.
    await enqueueEvents([ev('late', '2026-12-09T10:09:00.000Z')]);
    return { status: 200, ids: events.map((e) => e.id) };
  };
  await enqueueEvents([ev('1'), ev('2')]);
  await flushQueue();
  assert.deepEqual(data.eventQueue.map((e) => e.id), ['late']);
});

await test('401 pauses the device session but keeps the queue', async () => {
  scripted = async () => ({ status: 401, text: 'Invalid or revoked device token.' });
  await enqueueEvents([ev('1'), ev('2')]);
  await flushQueue();
  assert.equal(data.deviceToken, undefined, 'token cleared so popup asks to sign in');
  assert.equal(data.eventQueue.length, 2, 'queued activity preserved for the same account');
  assert.match(data.syncError, /Sign in to resume/);
});

await test('poisoned event is isolated, rest of queue syncs', async () => {
  scripted = async (events) => {
    if (events.some((e) => e.id === 'bad')) {
      return { status: 400, text: 'Invalid event in batch.' };
    }
    return ackAll(events);
  };
  await enqueueEvents([ev('1'), ev('bad'), ev('3')]);
  await flushQueue();
  assert.equal(data.eventQueue.length, 0);
  assert.match(data.syncError, /1 event\(s\) rejected/);
});

await test('transient failure keeps events and records an error', async () => {
  scripted = async () => ({ status: 503, text: 'unavailable' });
  await enqueueEvents([ev('1')]);
  await flushQueue();
  assert.equal(data.eventQueue.length, 1);
  assert.match(data.syncError, /unavailable/);
});

await test('device token is never sent to an untrusted Supabase host', async () => {
  await reset({ supabaseUrl: 'https://attacker.example.com' });
  scripted = ackAll;
  await enqueueEvents([ev('1')]);
  await flushQueue();
  assert.equal(requests.length, 0);
  assert.equal(data.eventQueue.length, 1);
});

console.log(`\n${passed} passed`);
process.exit(0);
