/**
 * Basic timer behavior tests (no VS Code host required).
 * Active → timer runs; idle/stop → timer stops; API hydrate survives restart;
 * day resets only at Asia/Kolkata midnight.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'scripts', '.codingTimer.test.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'codingTimer.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
});

const require = createRequire(import.meta.url);
const {
  CodingTimer,
  formatTimerLabel,
  kolkataDateKey,
  TODAY_DATE_KEY,
  TODAY_SECONDS_KEY,
} = require(outfile);

function memoryStore(seed = {}) {
  const data = { ...seed };
  return {
    get(key) {
      return data[key];
    },
    update(key, value) {
      if (value === undefined) {
        delete data[key];
      } else {
        data[key] = value;
      }
      return Promise.resolve();
    },
    _data: data,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('codingTimer');

test('active session: timer runs and label shows at least 1 min', () => {
  const day = kolkataDateKey();
  const store = memoryStore({ [TODAY_DATE_KEY]: day, [TODAY_SECONDS_KEY]: 0 });
  const timer = new CodingTimer(store);
  const t0 = Date.now();
  timer.startSession(t0);
  assert.equal(timer.active, true);
  assert.equal(formatTimerLabel(timer.currentSeconds(t0), { active: true }), '1 min');
  assert.equal(formatTimerLabel(timer.currentSeconds(t0 + 90_000), { active: true }), '2 mins');
  timer.dispose();
});

test('idle/stop: timer stops and no longer reports active', () => {
  const day = kolkataDateKey();
  const store = memoryStore({ [TODAY_DATE_KEY]: day, [TODAY_SECONDS_KEY]: 0 });
  const timer = new CodingTimer(store);
  const t0 = Date.now();
  const updates = [];
  timer.setOnChange((seconds, active) => updates.push({ seconds, active }));
  timer.startSession(t0);
  timer.stopSession(t0 + 125_000);
  assert.equal(timer.active, false);
  assert.equal(timer.currentSeconds(t0 + 200_000), 125);
  assert.equal(formatTimerLabel(timer.currentSeconds(t0 + 200_000), { active: false }), '2 mins');
  const last = updates.at(-1);
  assert.equal(last.active, false);
  assert.equal(last.seconds, 125);
  timer.dispose();
});

test('stop settles seconds into store (survives reload)', () => {
  const day = kolkataDateKey();
  const store = memoryStore({
    [TODAY_DATE_KEY]: day,
    [TODAY_SECONDS_KEY]: 0,
  });
  const timer = new CodingTimer(store);
  const t0 = Date.now();
  timer.startSession(t0);
  timer.stopSession(t0 + 60_000);
  assert.equal(store._data[TODAY_SECONDS_KEY], 60);
  assert.equal(store._data[TODAY_DATE_KEY], day);

  const reloaded = new CodingTimer(store);
  assert.equal(reloaded.active, false);
  assert.equal(reloaded.currentSeconds(t0 + 120_000), 60);
  reloaded.dispose();
  timer.dispose();
});

test('API hydrate restores today after restart (max with local)', () => {
  const day = kolkataDateKey();
  const store = memoryStore({
    [TODAY_DATE_KEY]: day,
    [TODAY_SECONDS_KEY]: 20,
  });
  const timer = new CodingTimer(store);
  assert.equal(timer.currentSeconds(), 20);
  timer.applyServerToday(3600, day);
  assert.equal(timer.currentSeconds(), 3600);
  assert.equal(formatTimerLabel(timer.currentSeconds(), { active: false }), '1 hr');
  // Lower API value must not shrink local/API max.
  timer.applyServerToday(100, day);
  assert.equal(timer.currentSeconds(), 3600);
  timer.dispose();
});

test('live ticks do not wipe settled progress from storage race', () => {
  const day = kolkataDateKey();
  const store = memoryStore({
    [TODAY_DATE_KEY]: day,
    [TODAY_SECONDS_KEY]: 30,
  });
  const timer = new CodingTimer(store);
  const t0 = Date.now();
  timer.startSession(t0);
  assert.equal(timer.currentSeconds(t0 + 10_000), 40);
  assert.equal(timer.currentSeconds(t0 + 20_000), 50);
  timer.stopSession(t0 + 30_000);
  assert.equal(timer.currentSeconds(t0 + 40_000), 60);
  assert.equal(timer.active, false);
  timer.dispose();
});

test('inactive label floors; active label never stays on 0 mins', () => {
  assert.equal(formatTimerLabel(0, { active: false }), '0 mins');
  assert.equal(formatTimerLabel(0, { active: true }), '1 min');
  assert.equal(formatTimerLabel(59, { active: false }), '0 mins');
  assert.equal(formatTimerLabel(59, { active: true }), '1 min');
});

console.log(`\n${passed} passed`);
