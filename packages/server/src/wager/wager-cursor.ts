/** Position in a player's wager list: the last row of the previous page. */
export interface WagerCursor {
  /** UTC, with the microseconds Postgres stores. */
  createdAt: string;
  id: string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeCursor(cursor: WagerCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`).toString('base64url');
}

/** `null` for anything {@link encodeCursor} didn't produce. */
export function decodeCursor(text: string): WagerCursor | null {
  const [createdAt, id, ...rest] = Buffer.from(text, 'base64url').toString('utf8').split('|');
  if (rest.length || !TIMESTAMP.test(createdAt) || !UUID.test(id ?? '')) return null;
  // Reject impossible dates here rather than letting Postgres raise on them.
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== createdAt.slice(0, 19)) {
    return null;
  }
  return { createdAt, id };
}
