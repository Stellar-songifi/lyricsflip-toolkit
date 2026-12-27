import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum GameMode {
  SOLO = 'solo',
  ROOM = 'room',
  HEAD_TO_HEAD = 'head_to_head',
}

/** Seats in a room when its host doesn't ask for a number. */
export const DEFAULT_ROOM_MAX_PLAYERS = 8;
export const MIN_ROOM_MAX_PLAYERS = 2;
export const MAX_ROOM_MAX_PLAYERS = 50;

export enum GameSessionStatus {
  /** Created, but not playable yet (a staked match waits for both stakes). */
  WAITING = 'waiting',
  ACTIVE = 'active',
  FINISHED = 'finished',
  /** Never played: the stakes weren't made, or the match was abandoned. */
  CANCELLED = 'cancelled',
}

/**
 * A single player's answer for one round. `outcome` mirrors the guess result
 * (`correct` / `wrong` / `timeout`); `points` is what the answer scored.
 */
export interface RoundAnswer {
  outcome: string;
  points: number;
  /** Per-answer score components; absent on answers stored before issue #321. */
  breakdown?: {
    base: number;
    streak: number;
    difficulty: number;
    speed: number;
  };
}

/**
 * The graded fields of the card dealt for the current round, captured when it
 * was dealt (issue #305). Scoring and the reveal read this snapshot rather than
 * the live `lyrics` row, so a catalog edit mid-round can't change the answer
 * current players are being graded against. Newly dealt cards snapshot the
 * latest revision.
 */
export interface ActiveCardSnapshot {
  id: string;
  snippet: string;
  artist: string;
  title: string;
  genre: string;
  decade: number;
  difficulty: string;
  aliases: string[];
}

/**
 * A game session. Rounds live only in Postgres — there is no on-chain copy
 * of game state; the chain only holds stakes (see `contracts/pvp-escrow`).
 */
@Entity('game_sessions')
export class GameSession {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'enum', enum: GameMode })
  mode: GameMode;

  @Column({ type: 'enum', enum: GameSessionStatus, default: GameSessionStatus.WAITING })
  status: GameSessionStatus;

  // GIN index, created by migration: TypeORM can't declare the index type, so
  // it is told to leave this one alone.
  @Index('IDX_game_sessions_playerIds', { synchronize: false })
  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  playerIds: string[];

  /** Seats in a room, host included. `null` for other modes. */
  @Column({ type: 'int', nullable: true, default: null })
  maxPlayers: number | null;

  @Column({ type: 'uuid', nullable: true })
  currentLyricId: string | null;

  /**
   * Snapshot of the graded fields of the card dealt for the current round
   * (issue #305). `null` before the first card is dealt and after the session
   * finishes; older rows dealt before the snapshot existed fall back to the
   * live lyric row.
   */
  @Column({ type: 'jsonb', nullable: true, default: null })
  currentCard: ActiveCardSnapshot | null;

  @Column({ default: 0 })
  currentRound: number;

  /**
   * Rounds this session runs for before it finishes. Fixed at creation: the
   * configured `ROUNDS_PER_SESSION`, or a caller's per-session override. Stored
   * rather than read from config so a mid-flight config change can't move the
   * finishing line of a session already in progress.
   */
  @Column({ default: 10 })
  totalRounds: number;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  scores: Record<string, number>;

  /**
   * Per-player XP actually credited this session, keyed by userId. Kept apart
   * from `scores` so the solo XP cap is measured against prior awards rather
   * than the already-mutated game score (issue #290).
   */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  xpAwarded: Record<string, number>;

  /**
   * Per-player consecutive-correct-answer count, keyed by userId. Reset to 0
   * on a miss. Persisted so a restart mid-session keeps the streak that feeds
   * `STREAK_BONUS` (issue #2).
   */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  currentStreak: Record<string, number>;

  /**
   * Per-player answer state, keyed by round then userId. Lets a head-to-head
   * (or room) round advance only once every player has answered, and lets a
   * second guess by the same player in the same round be rejected (issue #26).
   */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  roundAnswers: Record<string, Record<string, RoundAnswer>>;

  /**
   * Lyric ids this session has already presented. Persisted so a restart can
   * never re-show a lyric within the same session (issue #2).
   */
  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  seenLyricIds: string[];

  /**
   * When the current round's card was first shown. Used with `roundSeconds` to
   * compute the deadline. `null` before the first card is dealt and after the
   * session finishes.
   */
  @Column({ type: 'timestamptz', nullable: true, default: null })
  roundStartedAt: Date | null;

  /**
   * Per-round time budget in seconds. Fixed at session creation from
   * `ROUND_SECONDS`, or a per-session override. Stored so a config change
   * can't silently shift the deadline of a session already in progress.
   */
  @Column({ default: 20 })
  roundSeconds: number;

  /** Genre filter chosen at creation; `null` means any genre. */
  @Column({ type: 'varchar', nullable: true, default: null })
  genre: string | null;

  /** Decade filter chosen at creation (e.g. `2010`); `null` means any decade. */
  @Column({ type: 'int', nullable: true, default: null })
  decade: number | null;

  /**
   * When the current lyric was served, the start of the speed-bonus clock.
   * `null` once the session finishes.
   */
  @Column({ type: 'timestamptz', nullable: true, default: null })
  currentLyricShownAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
