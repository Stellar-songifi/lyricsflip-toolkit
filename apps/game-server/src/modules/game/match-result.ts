/** A finished head-to-head match: one winner, or a draw. */
export type HeadToHeadResult = { winnerId: string } | { draw: true };

/**
 * Decides a head-to-head match from the scores the server recorded. Only
 * the two session players count, and a player missing from `scores`
 * scored zero. Throws unless there are exactly two distinct players and
 * every recorded score for them is a finite, non-negative number.
 */
export function headToHeadResult(
  playerIds: string[],
  scores: Record<string, number>,
): HeadToHeadResult {
  if (playerIds.length !== 2) {
    throw new Error(`A head-to-head result needs two players, got ${playerIds.length}`);
  }
  const [a, b] = playerIds;
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    throw new Error('A head-to-head result needs two non-empty player ids');
  }
  if (a === b) {
    throw new Error(`A head-to-head result needs two distinct players, got "${a}" twice`);
  }
  const scoreA = recordedScore(scores, a);
  const scoreB = recordedScore(scores, b);
  if (scoreA === scoreB) return { draw: true };
  return { winnerId: scoreA > scoreB ? a : b };
}

/** Reads a player's recorded score, defaulting an absent score to zero. */
function recordedScore(scores: Record<string, number>, playerId: string): number {
  const raw = scores?.[playerId];
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new Error(`Invalid recorded score for player "${playerId}": ${String(raw)}`);
  }
  return raw;
}
