/**
 * Regression tests for shared queue + trust helpers (no VS Code / Chrome host).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'scripts', '.queue-core.test.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'queue-core.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
});

const require = createRequire(import.meta.url);
const {
  mergeQueueById,
  addTombstones,
  sendBatchWithIsolation,
  isTrustedSupabaseUrl,
  isTrustedPortalUrl,
  TOMBSTONE_LIMIT,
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

const ev = (id, at = '2026-12-09T00:00:00.000Z') => ({ id, occurredAt: at });

console.log('queue-core');

await test('stale snapshot cannot resurrect acknowledged events (tombstones win)', () => {
  const stored = [ev('a'), ev('b'), ev('c')];
  const merged = mergeQueueById(stored, [ev('b')], new Set(['a', 'b']));
  assert.deepEqual(merged.map((e) => e.id), ['c']);
});

await test('merge is order-stable by occurredAt and de-duplicates ids', () => {
  const merged = mergeQueueById(
    [ev('x', '2026-12-09T00:00:02.000Z')],
    [ev('y', '2026-12-09T00:00:01.000Z'), ev('x', '2026-12-09T00:00:02.000Z')],
  );
  assert.deepEqual(merged.map((e) => e.id), ['y', 'x']);
});

await test('tombstones are capped at TOMBSTONE_LIMIT, most recent kept', () => {
  const ids = Array.from({ length: TOMBSTONE_LIMIT + 10 }, (_, i) => `id-${i}`);
  const out = addTombstones([], ids);
  assert.equal(out.length, TOMBSTONE_LIMIT);
  assert.equal(out.at(-1), `id-${TOMBSTONE_LIMIT + 9}`);
  assert.equal(out.includes('id-0'), false);
});

await test('isolation: one permanently rejected event does not block the rest', async () => {
  const batch = [ev('1'), ev('bad'), ev('3'), ev('4')];
  const send = async (events) => {
    if (events.some((e) => e.id === 'bad')) {
      const err = new Error('invalid');
      err.status = 400;
      err.permanent = true;
      throw err;
    }
    return events.map((e) => e.id);
  };
  const result = await sendBatchWithIsolation(batch, send, (err) => err.permanent === true);
  assert.deepEqual([...result.acked].sort(), ['1', '3', '4']);
  assert.deepEqual(result.rejected.map((e) => e.id), ['bad']);
  assert.equal(result.error, undefined);
});

await test('isolation: transient error stops the walk but keeps earlier acks and rejects', async () => {
  // [1,2,bad,4]: whole batch is rejected → split. [1,2] acks. [bad,4] rejected → split.
  // [bad] permanent → rejected. [4] hits a network failure → stop, keep the rest queued.
  const batch = [ev('1'), ev('2'), ev('bad'), ev('4')];
  const send = async (events) => {
    if (events.some((e) => e.id === 'bad')) {
      const err = new Error('invalid');
      err.permanent = true;
      throw err;
    }
    if (events.some((e) => e.id === '4')) {
      throw new Error('network down');
    }
    return events.map((e) => e.id);
  };
  const result = await sendBatchWithIsolation(batch, send, (err) => err.permanent === true);
  assert.deepEqual([...result.acked].sort(), ['1', '2']);
  assert.deepEqual(result.rejected.map((e) => e.id), ['bad']);
  assert.ok(result.error instanceof Error);
});

await test('transient failure on the whole batch acknowledges nothing', async () => {
  const result = await sendBatchWithIsolation(
    [ev('1'), ev('2')],
    async () => {
      throw new Error('503');
    },
    () => false,
  );
  assert.equal(result.acked.size, 0);
  assert.equal(result.rejected.length, 0);
  assert.ok(result.error instanceof Error);
});

await test('trusted Supabase hosts: https *.supabase.co and local CLI only', () => {
  assert.equal(isTrustedSupabaseUrl('https://zqoxnpsyylpwsxdpusuj.supabase.co'), true);
  assert.equal(isTrustedSupabaseUrl('http://127.0.0.1:54321'), true);
  assert.equal(isTrustedSupabaseUrl('http://localhost:54321'), true);
  assert.equal(isTrustedSupabaseUrl('https://attacker.example.com'), false);
  assert.equal(isTrustedSupabaseUrl('https://supabase.co.evil.com'), false);
  assert.equal(isTrustedSupabaseUrl('http://zqox.supabase.co'), false);
  assert.equal(isTrustedSupabaseUrl('https://user:pass@x.supabase.co'), false);
  assert.equal(isTrustedSupabaseUrl('not a url'), false);
  assert.equal(isTrustedSupabaseUrl(''), false);
  assert.equal(isTrustedSupabaseUrl(undefined), false);
});

await test('trusted portal: production and local dev only', () => {
  assert.equal(isTrustedPortalUrl('https://myruntime.vercel.app'), true);
  assert.equal(isTrustedPortalUrl('http://localhost:4200'), true);
  assert.equal(isTrustedPortalUrl('https://myruntime.vercel.app.evil.com'), false);
  assert.equal(isTrustedPortalUrl('http://myruntime.vercel.app'), false);
  assert.equal(isTrustedPortalUrl('https://evil.example'), false);
});

console.log(`\n${passed} passed`);
process.exit(0);
