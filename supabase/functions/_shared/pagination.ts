/**
 * Cursor pagination helpers for list Edge Functions.
 *
 * Opt-in contract (backward compatible):
 * - No `limit` and no `cursor` query param: legacy call. Returns up to LEGACY_PAGE_SIZE rows
 *   and a `nextCursor` so callers that ignore it keep working.
 * - `limit` and/or `cursor` present: paged call. Default DEFAULT_PAGE_SIZE, hard cap MAX_PAGE_SIZE.
 *
 * Cursors are opaque base64url strings wrapping { v: <last ordering value> }.
 */

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const LEGACY_PAGE_SIZE = 100;

export interface ListParams {
  paged: boolean;
  pageSize: number;
  /** Ordering value of the last row already returned, or null for the first page. */
  after: string | null;
}

export type ParseListParamsResult =
  | { ok: true; value: ListParams }
  | { ok: false; error: string };

export function parseListParams(url: URL): ParseListParamsResult {
  const rawLimit = url.searchParams.get('limit');
  const rawCursor = url.searchParams.get('cursor');
  const paged = url.searchParams.has('limit') || url.searchParams.has('cursor');

  let pageSize = paged ? DEFAULT_PAGE_SIZE : LEGACY_PAGE_SIZE;
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
      return { ok: false, error: 'limit must be a positive integer.' };
    }
    pageSize = Math.min(Number(rawLimit), MAX_PAGE_SIZE);
  }

  let after: string | null = null;
  if (rawCursor !== null && rawCursor !== '') {
    after = decodeCursor(rawCursor);
    if (after === null) {
      return { ok: false, error: 'cursor is invalid.' };
    }
  }

  return { ok: true, value: { paged, pageSize, after } };
}

export function encodeCursor(value: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ v: value }));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(cursor: string): string | null {
  try {
    const normalized = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown };
    return typeof parsed.v === 'string' ? parsed.v : null;
  } catch {
    return null;
  }
}

/**
 * Given rows fetched with `limit: pageSize + 1`, returns the rows to send and the cursor for
 * the next page (null when there are no more rows).
 */
export function finishPage<T>(
  rows: readonly T[],
  pageSize: number,
  orderValue: (row: T) => string,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > pageSize;
  const items = hasMore ? rows.slice(0, pageSize) : [...rows];
  const last = items[items.length - 1];
  const nextCursor = hasMore && last !== undefined ? encodeCursor(orderValue(last)) : null;
  return { items, nextCursor };
}
