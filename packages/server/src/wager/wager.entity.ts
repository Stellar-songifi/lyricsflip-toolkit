import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * `pending` → `awaiting_stakes` → `staked` → `settling` → `won` | `refunded`.
 *
 * - `cancelled`: ended before any money moved (declined, or never accepted).
 * - `failed`: needs an operator; `failureReason` says why.
 *
 * Postgres enforces the row invariants with CHECK constraints:
 * `CHK_pvp_wagers_distinct_players` (from `CreatePvpTables1760000000000`), and
 * from `AddWagerInvariantChecks1760000000002`: `CHK_pvp_wagers_stake_amount`,
 * `CHK_pvp_wagers_settlement_kind`,
 * `CHK_pvp_wagers_won`, `CHK_pvp_wagers_winner_kind`,
 * `CHK_pvp_wagers_winner_player` and `CHK_pvp_wagers_reconcile_attempts`.
 */
export enum WagerStatus {
  PENDING = 'pending',
  AWAITING_STAKES = 'awaiting_stakes',
  STAKED = 'staked',
  SETTLING = 'settling',
  WON = 'won',
  REFUNDED = 'refunded',
  CANCELLED = 'cancelled',
  FAILED = 'failed',
}

/** What a settlement is trying to do. Recorded before any network call. */
export enum SettlementKind {
  PAYOUT = 'payout',
  REFUND = 'refund',
}

/**
 * Machine-readable reason a wager failed. Recorded alongside the free-text
 * `failureReason` so observers (metrics, alerts) never have to parse prose.
 *
 * - `retries_exhausted`: the reconciler gave up after `reconcileAttempts`.
 * - `settlement_error`: a settlement attempt failed but retries remain.
 * - `stake_error`: a stake confirmation failed.
 * - `unknown`: legacy rows written before this column existed.
 */
export enum WagerFailureCategory {
  RETRIES_EXHAUSTED = 'retries_exhausted',
  SETTLEMENT_ERROR = 'settlement_error',
  STAKE_ERROR = 'stake_error',
  UNKNOWN = 'unknown',
}

export const TERMINAL_STATUSES: readonly WagerStatus[] = [
  WagerStatus.WON,
  WagerStatus.REFUNDED,
  WagerStatus.CANCELLED,
  WagerStatus.FAILED,
];

/**
 * One staked head-to-head match. The wager's own `id` is the escrow pot key
 * (a UUID is exactly the contract's 16-byte session id), so the game's match
 * id can be any string.
 */
@Entity('pvp_wagers')
@Index('IDX_pvp_wagers_playerAId_createdAt', ['playerAId', 'createdAt'])
@Index('IDX_pvp_wagers_playerBId_createdAt', ['playerBId', 'createdAt'])
export class Wager {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** The game's identifier for the match this wager is attached to. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 128 })
  matchId: string;

  /** The player who proposed the wager. */
  @Column({ type: 'varchar', length: 128 })
  playerAId: string;

  /** The invited player. Nothing is asked of them until they accept. */
  @Column({ type: 'varchar', length: 128 })
  playerBId: string;

  /** Stroops each player stakes, as a string — never a float. */
  @Column({ type: 'varchar', length: 40 })
  stakeAmount: string;

  @Index()
  @Column({ type: 'enum', enum: WagerStatus, enumName: 'pvp_wager_status', default: WagerStatus.PENDING })
  status: WagerStatus;

  /** Wallets fixed when the pot is opened. Payouts go to these, not to a later link. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  playerAAddress: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  playerBAddress: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  acceptedAt: Date | null;

  /** Ledger after which players can reclaim their own stakes on-chain. */
  @Column({ type: 'integer', nullable: true })
  potDeadlineLedger: number | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  playerAStakeTxHash: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  playerBStakeTxHash: string | null;

  /** Set only once the stake is confirmed (on-chain, or recorded in mock mode). */
  @Column({ type: 'timestamptz', nullable: true })
  playerAStakedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  playerBStakedAt: Date | null;

  @Column({ type: 'enum', enum: SettlementKind, enumName: 'pvp_settlement_kind', nullable: true })
  settlementKind: SettlementKind | null;

  /** Recorded with the settlement intent, before the payout is submitted. */
  @Column({ type: 'varchar', length: 128, nullable: true })
  winnerId: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  settlementTxHash: string | null;

  @Column({ type: 'integer', nullable: true })
  settlementLedger: number | null;

  @Column({ type: 'integer', default: 0 })
  reconcileAttempts: number;

  /**
   * When the reconciler may next attempt this wager. `null` means "due now"
   * (never attempted, or explicitly reset). Set by the reconciler's backoff
   * policy so retry timing does not depend on `updatedAt` or sweep cadence.
   */
  @Index('IDX_pvp_wagers_nextAttemptAt')
  @Column({ type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  @Column({ type: 'text', nullable: true })
  failureReason: string | null;

  /**
   * Machine-readable failure cause. `null` while the wager has not failed.
   * Legacy rows migrated from before this column are backfilled to `unknown`
   * when `failureReason` is set, so exhaustion detection never depends on the
   * wording of `failureReason`.
   */
  @Index('IDX_pvp_wagers_failureCategory')
  @Column({
    type: 'enum',
    enum: WagerFailureCategory,
    enumName: 'pvp_wager_failure_category',
    nullable: true,
  })
  failureCategory: WagerFailureCategory | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
