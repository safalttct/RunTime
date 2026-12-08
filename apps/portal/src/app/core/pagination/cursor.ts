/** Shared page size for portal list screens. Mirrors the server default (20). */
export const PAGE_SIZE = 20;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  error: string | null;
}

/** Encodes an ordering value as an opaque base64url cursor. */
export function encodeCursor(value: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ v: value }));
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes a cursor produced by `encodeCursor`. Returns null for anything malformed. */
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
 * Turns rows fetched with `limit: size + 1` into a page. The extra row proves another page exists
 * without a count query; it is dropped from the returned items.
 */
export function pageFromRows<T>(
  rows: readonly T[],
  size: number,
  orderValue: (row: T) => string,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > size;
  const items = hasMore ? rows.slice(0, size) : [...rows];
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && last !== undefined ? encodeCursor(orderValue(last)) : null,
  };
}
