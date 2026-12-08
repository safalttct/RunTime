/**
 * Pagination unit tests. Run with Node 23.6+ (type stripping is on by default):
 *   node --test scripts/pagination.test.ts
 *
 * Covers the portal cursor codec, the Edge Function helper, and cross-compatibility
 * (a cursor produced by the portal must be accepted by the server and vice versa).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as portal from '../apps/portal/src/app/core/pagination/cursor.ts';
import * as server from '../supabase/functions/_shared/pagination.ts';

describe('portal cursor codec', () => {
  it('round-trips ordinary and awkward values', () => {
    for (const value of ['Alpha', 'Müller / repo-αβ+/=', '', '  spaces  ', 'a'.repeat(300)]) {
      assert.equal(portal.decodeCursor(portal.encodeCursor(value)), value);
    }
  });

  it('produces URL-safe cursors without padding', () => {
    const cursor = portal.encodeCursor('??>>~~');
    assert.match(cursor, /^[A-Za-z0-9_-]+$/);
  });

  it('returns null for malformed cursors', () => {
    assert.equal(portal.decodeCursor('not base64 !!'), null);
    assert.equal(portal.decodeCursor(''), null);
    const noValue = Buffer.from(JSON.stringify({ x: 1 })).toString('base64url');
    assert.equal(portal.decodeCursor(noValue), null);
  });

  it('pageFromRows returns a cursor only when an extra row exists', () => {
    const rows = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    const first = portal.pageFromRows(rows, 2, (row) => row.name);
    assert.deepEqual(first.items, [{ name: 'a' }, { name: 'b' }]);
    assert.equal(portal.decodeCursor(first.nextCursor!), 'b');

    const last = portal.pageFromRows(rows.slice(1), 2, (row) => row.name);
    assert.equal(last.items.length, 2);
    assert.equal(last.nextCursor, null);

    const empty = portal.pageFromRows([], 2, (row: { name: string }) => row.name);
    assert.deepEqual(empty, { items: [], nextCursor: null });
  });
});

describe('server parseListParams', () => {
  it('treats a request with no paging params as legacy (cap 100, not paged)', () => {
    const result = server.parseListParams(new URL('https://x.test/projects'));
    assert.deepEqual(result, { ok: true, value: { paged: false, pageSize: 100, after: null } });
  });

  it('defaults to 20 when limit or cursor is present without a value for limit', () => {
    const result = server.parseListParams(new URL('https://x.test/projects?cursor='));
    assert.deepEqual(result, { ok: true, value: { paged: true, pageSize: 20, after: null } });
  });

  it('clamps limit to the server maximum of 100', () => {
    const result = server.parseListParams(new URL('https://x.test/projects?limit=500'));
    assert.equal(result.ok && result.value.pageSize, 100);
    assert.equal(result.ok && result.value.paged, true);
  });

  it('accepts an explicit small limit', () => {
    const result = server.parseListParams(new URL('https://x.test/projects?limit=5'));
    assert.equal(result.ok && result.value.pageSize, 5);
  });

  it('rejects non-positive or non-numeric limits', () => {
    for (const bad of ['0', '-3', 'abc', '2.5', '']) {
      const result = server.parseListParams(new URL(`https://x.test/projects?limit=${bad}`));
      assert.equal(result.ok, false, `limit=${bad} should be rejected`);
    }
  });

  it('rejects malformed cursors', () => {
    const result = server.parseListParams(new URL('https://x.test/projects?cursor=***'));
    assert.equal(result.ok, false);
  });

  it('decodes a valid cursor into the ordering value', () => {
    const cursor = server.encodeCursor('Beta');
    const result = server.parseListParams(new URL(`https://x.test/projects?cursor=${cursor}`));
    assert.equal(result.ok && result.value.after, 'Beta');
  });
});

describe('server finishPage', () => {
  it('drops the probe row and emits a cursor on the last returned row', () => {
    const rows = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    const page = server.finishPage(rows, 2, (row) => row.name);
    assert.deepEqual(page.items, [{ name: 'a' }, { name: 'b' }]);
    assert.equal(server.decodeCursor(page.nextCursor!), 'b');
  });

  it('returns no cursor when the result fits in one page', () => {
    const page = server.finishPage([{ name: 'a' }], 2, (row) => row.name);
    assert.equal(page.nextCursor, null);
    assert.equal(page.items.length, 1);
  });
});

describe('cross-compatibility', () => {
  it('a portal cursor is accepted by the server and vice versa', () => {
    const fromPortal = portal.encodeCursor('Gamma delta');
    assert.equal(server.decodeCursor(fromPortal), 'Gamma delta');

    const fromServer = server.encodeCursor('Epsilon');
    assert.equal(portal.decodeCursor(fromServer), 'Epsilon');
  });
});
