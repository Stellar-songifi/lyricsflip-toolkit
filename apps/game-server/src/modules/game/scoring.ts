import { Difficulty } from '../lyrics/entities/lyric.entity';
import { GameMode } from './entities/game-session.entity';

export enum GuessOutcome {
  CORRECT = 'correct',
  PARTIAL = 'partial',
  MISS = 'miss',
}

export const BASE_POINTS = {
  [GuessOutcome.CORRECT]: 100,
  [GuessOutcome.PARTIAL]: 50,
  [GuessOutcome.MISS]: 0,
};

export const STREAK_BONUS = 25;

export const DIFFICULTY_MULTIPLIER: Record<Difficulty, number> = {
  [Difficulty.EASY]: 1,
  [Difficulty.MEDIUM]: 1.5,
  [Difficulty.HARD]: 2,
};

/** The most a fast correct answer can add; decays linearly to 0 over the round. */
export const MAX_SPEED_BONUS = 50;

/** Which modes reward speed. The daily challenge never does. */
export const SPEED_BONUS_ENABLED: Record<GameMode, boolean> = {
  [GameMode.SOLO]: false,
  [GameMode.ROOM]: true,
  [GameMode.HEAD_TO_HEAD]: true,
};

/** A featured-artist credit and everything after it: "ft. X", "(feat. X)", "featuring X". */
const FEATURED_SUFFIX = /(?:\s+|\s*[([]\s*)(?:ft|feat|featuring)(?:\.\s*|\s+).*$/i;

/** A near-miss threshold: distance <= 20% of the target's length counts as partial. */
const PARTIAL_MATCH_RATIO = 0.2;

/**
 * Shortest target (in code points, after normalisation) that can earn partial
 * credit. Below this, `ceil(length * 0.2)` would allow a one-edit near miss on
 * a one- or two-letter title, so unrelated short answers would score. Exact
 * matches are unaffected and still count as correct at any length.
 */
export const MIN_PARTIAL_MATCH_LENGTH = 5;

/**
 * Lowercases, folds Latin diacritics ("Beyoncé" → "beyonce") and keeps letters
 * and digits from every script, so "Гори", "夜に駆ける" and Arabic titles stay
 * answerable. Emoji count as symbols too, so an all-emoji title still matches
 * itself. Everything else becomes a single space.
 */
function normalize(value: string): string {
  const folded = value
    .toLowerCase()
    .normalize('NFKD')
    // Only strip marks that follow a Latin base letter; in other scripts
    // (Devanagari, Arabic harakat, Japanese dakuten) the mark is meaningful.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC');
  return folded
    .replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Classic edit distance on code points, bounded by `maxDistance`. Returns a
 * value greater than `maxDistance` when the true distance exceeds it. Uses two
 * rolling rows, so memory is O(min(a, b)) rather than a full matrix.
 */
function levenshtein(left: string, right: string, maxDistance: number): number {
  const a = Array.from(left);
  const b = Array.from(right);

  // Length difference alone makes the threshold impossible.
  if (Math.abs(a.length - b.length) > maxDistance) {
    return maxDistance + 1;
  }

  // Keep the shorter string on the row axis to minimise allocation.
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const cols = long.length + 1;
  let prev = new Array<number>(cols);
  let curr = new Array<number>(cols);

  for (let j = 0; j < cols; j++) prev[j] = j;

  for (let i = 1; i <= short.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j < cols; j++) {
      const cost = short[i - 1] === long[j - 1] ? 0 : 1;
      const value = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }
    // Every later row is at least this far from the target row.
    if (rowMin > maxDistance) {
      return maxDistance + 1;
    }
    [prev, curr] = [curr, prev];
  }

  return prev[cols - 1];
}

function isNearMiss(guess: string, target: string): boolean {
  const length = Array.from(target).length;
  if (length < MIN_PARTIAL_MATCH_LENGTH) {
    return false;
  }
  const allowedDistance = Math.ceil(length * PARTIAL_MATCH_RATIO);
  return levenshtein(guess, target, allowedDistance) <= allowedDistance;
}

export interface MatchOptions {
  /** Alternate names that count the same as the target. */
  aliases?: string[];
  /** Ignore featured-artist credits on both sides of the comparison. */
  isArtist?: boolean;
}

export function classifyGuess(
  guess: string,
  target: string,
  { aliases = [], isArtist = false }: MatchOptions = {},
): GuessOutcome {
  const clean = (value: string) =>
    normalize(isArtist ? value.replace(FEATURED_SUFFIX, '') : value);
  const normalizedGuess = clean(guess);

  if (!normalizedGuess) {
    return GuessOutcome.MISS;
  }

  // Aliases first, then the canonical name. An exact hit on any of them wins
  // over a near miss on another.
  const candidates = [...aliases, target].map(clean).filter(Boolean);
  if (candidates.includes(normalizedGuess)) {
    return GuessOutcome.CORRECT;
  }
  if (candidates.some((candidate) => isNearMiss(normalizedGuess, candidate))) {
    return GuessOutcome.PARTIAL;
  }
  return GuessOutcome.MISS;
}

/** How long the answer took, against the window the bonus decays over. */
export interface AnswerTiming {
  elapsedMs: number;
  windowMs: number;
}

export function speedBonus({ elapsedMs, windowMs }: AnswerTiming): number {
  const remaining = 1 - Math.max(elapsedMs, 0) / windowMs;
  return Math.round(MAX_SPEED_BONUS * Math.max(remaining, 0));
}

export interface ScoreOptions extends MatchOptions {
  /** Pass only where the speed bonus is enabled. */
  timing?: AnswerTiming;
}

/** The components that add up to `points`, kept so a round recap can explain it. */
export interface ScoreBreakdown {
  base: number;
  streak: number;
  difficulty: number;
  speed: number;
}

export interface ScoreResult {
  outcome: GuessOutcome;
  points: number;
  breakdown: ScoreBreakdown;
}

export function scoreGuess(
  guess: string,
  target: string,
  difficulty: Difficulty,
  currentStreak: number,
  options: ScoreOptions = {},
): ScoreResult {
  const outcome = classifyGuess(guess, target, options);
  const base = BASE_POINTS[outcome];
  const isCorrect = outcome === GuessOutcome.CORRECT;
  const streakBonus = isCorrect && currentStreak > 0 ? STREAK_BONUS : 0;
  // Added after the multiplier so MAX_SPEED_BONUS is the real cap.
  const timeBonus = isCorrect && options.timing ? speedBonus(options.timing) : 0;
  const multiplied = Math.round((base + streakBonus) * DIFFICULTY_MULTIPLIER[difficulty]);
  const points = multiplied + timeBonus;

  return {
    outcome,
    points,
    breakdown: {
      base,
      streak: streakBonus,
      difficulty: multiplied - base - streakBonus,
      speed: timeBonus,
    },
  };
}

/**
 * Scores a guess that may name either the title or the artist, keeping
 * whichever classifies better.
 */
export function scoreLyricGuess(
  guess: string,
  lyric: { title: string; artist: string; difficulty: Difficulty; aliases?: string[] },
  currentStreak: number,
  timing?: AnswerTiming,
): ScoreResult {
  const { title, artist, difficulty, aliases } = lyric;
  const byTitle = scoreGuess(guess, title, difficulty, currentStreak, { aliases, timing });
  const byArtist = scoreGuess(guess, artist, difficulty, currentStreak, {
    aliases,
    timing,
    isArtist: true,
  });
  return byArtist.points > byTitle.points ? byArtist : byTitle;
}
