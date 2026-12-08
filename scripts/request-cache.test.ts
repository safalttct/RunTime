import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KeyedCache, TimedCache } from '../apps/portal/src/app/core/cache/request-cache.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TimedCache', () => {
  it('shares one in-flight load between concurrent callers', async () => {
    const cache = new TimedCache<number>(1000);
    let calls = 0;
    const load = () => {
      calls += 1;
      return Promise.resolve(42);
    };
    const [a, b] = await Promise.all([cache.get('team', load), cache.get('team', load)]);
    assert.equal(a, 42);
    assert.equal(b, 42);
    assert.equal(calls, 1);
  });

  it('reuses a settled value within the TTL and reloads after it', async () => {
    const cache = new TimedCache<number>(20);
    let calls = 0;
    const load = () => Promise.resolve(++calls);
    assert.equal(await cache.get('k', load), 1);
    assert.equal(await cache.get('k', load), 1);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(await cache.get('k', load), 2);
  });

  it('does not keep a failed load, so the next call retries', async () => {
    const cache = new TimedCache<number>(1000);
    let calls = 0;
    const load = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('network')) : Promise.resolve(7);
    };
    await assert.rejects(cache.get('k', load), /network/);
    assert.equal(await cache.get('k', load), 7);
    assert.equal(calls, 2);
  });

  it('invalidate drops the matching keys so the next call reloads', async () => {
    const cache = new TimedCache<number>(1000);
    let calls = 0;
    const load = () => Promise.resolve(++calls);
    await cache.get('team-a', load);
    await cache.get('team-b', load);
    cache.invalidate('team-a');
    assert.equal(await cache.get('team-a', load), 3);
    assert.equal(await cache.get('team-b', load), 2);
  });
});

describe('KeyedCache', () => {
  it('requests only the keys it has not seen, in one batch', async () => {
    const cache = new KeyedCache<string | null>(1000);
    const batches: string[][] = [];
    const load = (missing: readonly string[]) => {
      batches.push([...missing]);
      return Promise.resolve(new Map(missing.map((id) => [id, `name-${id}`] as const)));
    };
    const first = await cache.getMany(['a', 'b', 'a'], load);
    assert.deepEqual([...first.entries()], [
      ['a', 'name-a'],
      ['b', 'name-b'],
    ]);
    const second = await cache.getMany(['b', 'c'], load);
    assert.equal(second.get('b'), 'name-b');
    assert.equal(second.get('c'), 'name-c');
    assert.deepEqual(batches, [['a', 'b'], ['c']]);
  });

  it('shares keys that are already in flight with an overlapping call', async () => {
    const cache = new KeyedCache<string>(1000);
    const gate = deferred<Map<string, string>>();
    let calls = 0;
    const load = (missing: readonly string[]) => {
      calls += 1;
      return gate.promise.then((map) => new Map(missing.filter((id) => map.has(id)).map((id) => [id, map.get(id)!] as const)));
    };
    const one = cache.getMany(['x', 'y'], load);
    const two = cache.getMany(['y', 'z'], (missing) => {
      calls += 1;
      return Promise.resolve(new Map(missing.map((id) => [id, `late-${id}`] as const)));
    });
    gate.resolve(new Map([
      ['x', 'X'],
      ['y', 'Y'],
    ]));
    const [r1, r2] = await Promise.all([one, two]);
    assert.equal(r1.get('y'), 'Y');
    assert.equal(r2.get('y'), 'Y');
    assert.equal(r2.get('z'), 'late-z');
    assert.equal(calls, 2);
  });

  it('caches null values so missing profiles are not requested again', async () => {
    const cache = new KeyedCache<string | null>(1000);
    let calls = 0;
    const load = (missing: readonly string[]) => {
      calls += 1;
      return Promise.resolve(new Map(missing.map((id) => [id, null] as const)));
    };
    const first = await cache.getMany(['u1'], load);
    assert.equal(first.get('u1'), null);
    await cache.getMany(['u1'], load);
    assert.equal(calls, 1);
  });

  it('leaves keys uncached when the loader fails', async () => {
    const cache = new KeyedCache<string>(1000);
    let calls = 0;
    const load = (missing: readonly string[]) => {
      calls += 1;
      return Promise.resolve(calls === 1 ? null : new Map(missing.map((id) => [id, 'ok'] as const)));
    };
    assert.equal((await cache.getMany(['p'], load)).size, 0);
    assert.equal((await cache.getMany(['p'], load)).get('p'), 'ok');
  });
});
