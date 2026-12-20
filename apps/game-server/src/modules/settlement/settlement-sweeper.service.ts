import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { WagerService, WagerStatus } from '@lyricsflip-toolkit/server';
import { GameService } from '../game/game.service';
import { headToHeadResult } from '../game/match-result';
import { MetricsService } from '../../metrics/metrics.service';
import { settlementStage } from './settlement.listener';

/**
 * Arbitrary key for the Postgres advisory lock that serialises settlement
 * sweeps across multiple game-server instances.
 */
export const SETTLEMENT_SWEEPER_LOCK_KEY = 7_139_002;

/** Rows fetched per page. Each query is bounded by this limit. */
export const SETTLEMENT_SWEEPER_BATCH_SIZE = 50;

/** Wall-clock budget for one sweep pass, in milliseconds. */
export const SETTLEMENT_SWEEPER_MAX_PASS_MS = 5_000;

/** A row that keeps failing is skipped for this long before being retried. */
export const SETTLEMENT_SWEEPER_FAILURE_BACKOFF_MS = 60_000;

/** Stable completion key: a finished session's `updatedAt` plus its id. */
interface SweepCursor {
  updatedAt: string;
  id: string;
}

interface StuckRow {
  id: string;
  playerIds: any;
  scores: any;
  cursorUpdatedAt: string;
}

/** A waiting session whose wager ended before play. */
interface AbandonedRow {
  id: string;
  cursorUpdatedAt: string;
}

/** A waiting session whose wager is fully staked but never activated. */
interface StrandedRow {
  id: string;
  cursorUpdatedAt: string;
}

/**
 * Periodically searches for finished head-to-head sessions whose wagers remain
 * in the `staked` state (e.g. because the process crashed between finishing the
 * session and emitting the finish event, or the listener encountered an error),
 * and for waiting sessions whose wager ended before play, which it cancels.
 *
 * Runs with a Postgres advisory lock to ensure only one instance sweeps at a time.
 * Every wager settled this way is counted and logged as a lost event, and is
 * classified by `WagerStatus` into attempted, pending and confirmed work using
 * the same semantics as the settlement listener.
 */
@Injectable()
export class SettlementSweeperService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SettlementSweeperService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private totalSettledCount = 0;
  private totalAttemptedCount = 0;
  private totalPendingCount = 0;
  private totalConfirmedCount = 0;
  private totalCancelledCount = 0;
  private totalActivatedCount = 0;
  /** Where the previous pass stopped, so the next one resumes after it. */
  private cursor: SweepCursor | null = null;
  /** Cursor for the abandoned-session scan, kept separately from the wager scan. */
  private abandonedCursor: SweepCursor | null = null;
  /** Cursor for the stranded-activation scan, kept separately from the others. */
  private strandedCursor: SweepCursor | null = null;
  /** Rows that failed, keyed by session id, with the time they may be retried. */
  private readonly failedUntil = new Map<string, number>();

  constructor(
    private readonly wagers: WagerService,
    private readonly dataSource: DataSource,
    private readonly games: GameService,
    private readonly metrics?: MetricsService,
  ) {}

  /** Total number of wagers recovered and settled by this sweeper instance. */
  get settledCount(): number {
    return this.totalSettledCount;
  }

  /** Wagers the sweeper submitted a settlement for, whatever came of it. */
  get attemptedCount(): number {
    return this.totalAttemptedCount;
  }

  /** Wagers whose settlement was submitted but is not confirmed yet. */
  get pendingCount(): number {
    return this.totalPendingCount;
  }

  /** Wagers whose settlement is confirmed on chain (won or refunded). */
  get confirmedCount(): number {
    return this.totalConfirmedCount;
  }

  /** Total number of waiting sessions cancelled by this sweeper instance. */
  get cancelledCount(): number {
    return this.totalCancelledCount;
  }

  /** Total number of stranded waiting sessions activated by this sweeper instance. */
  get activatedCount(): number {
    return this.totalActivatedCount;
  }

  onApplicationBootstrap(): void {
    if (process.env.SETTLEMENT_SWEEPER_ENABLED === 'false') return;
    const intervalSeconds = Number(process.env.SETTLEMENT_SWEEPER_INTERVAL_SECONDS ?? 15);
    const intervalMs = Math.max(1, intervalSeconds) * 1000;
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  /**
   * Sweeps once with an advisory lock. Returns the number of stuck wagers
   * settled during this pass.
   */
  sweep(): Promise<number> {
    if (this.running) return this.running;
    this.running = this.sweepWithLock().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async sweepWithLock(): Promise<number> {
    let recovered = 0;
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [{ locked }] = await runner.query('SELECT pg_try_advisory_lock($1) AS locked', [
        SETTLEMENT_SWEEPER_LOCK_KEY,
      ]);
      if (!locked) return 0;
      try {
        recovered = await this.settleStuckWagers(runner);
        recovered += await this.cancelAbandonedSessions(runner);
        recovered += await this.activateStrandedSessions(runner);
      } finally {
        await runner.query('SELECT pg_advisory_unlock($1)', [SETTLEMENT_SWEEPER_LOCK_KEY]);
      }
    } catch (err) {
      this.logger.error('Settlement sweeper sweep failed', (err as Error).stack);
    } finally {
      await runner.release();
    }
    return recovered;
  }

  /**
   * Pages through finished sessions with staked wagers, ordered by the stable
   * completion key (`updatedAt`, `id`). Each query is limited to
   * `SETTLEMENT_SWEEPER_BATCH_SIZE` rows and the pass stops once
   * `SETTLEMENT_SWEEPER_MAX_PASS_MS` has elapsed, keeping the cursor so the
   * next pass resumes where this one stopped. A row that fails is backed off
   * and skipped, so it cannot starve the rows behind it.
   */
  private async settleStuckWagers(runner: QueryRunner): Promise<number> {
    let settledInPass = 0;
    const deadline = Date.now() + SETTLEMENT_SWEEPER_MAX_PASS_MS;
    const batchSize = SETTLEMENT_SWEEPER_BATCH_SIZE;
    let cursor = this.cursor;

    for (;;) {
      const stuckRows: StuckRow[] = await this.fetchStuckRows(runner, cursor, batchSize);
      if (stuckRows.length === 0) {
        // Reached the end of the table: the next pass starts from the top.
        this.cursor = null;
        break;
      }

      for (const row of stuckRows) {
        if (Date.now() >= deadline) break;
        cursor = { updatedAt: row.cursorUpdatedAt, id: row.id };
        this.cursor = cursor;
        if ((this.failedUntil.get(row.id) ?? 0) > Date.now()) continue;
        if (await this.settleRow(row)) settledInPass++;
      }

      if (Date.now() >= deadline) break;
      if (stuckRows.length < batchSize) {
        this.cursor = null;
        break;
      }
    }

    return settledInPass;
  }

  private fetchStuckRows(
    runner: QueryRunner,
    cursor: SweepCursor | null,
    limit: number,
  ): Promise<StuckRow[]> {
    const params: unknown[] = [limit];
    let after = '';
    if (cursor) {
      params.push(cursor.updatedAt, cursor.id);
      after = `AND (s."updatedAt", s.id) > ($2::timestamptz, $3::uuid)`;
    }
    return runner.query(
      `
      SELECT s.id,
             s."playerIds" AS "playerIds",
             s.scores,
             to_char(s."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorUpdatedAt"
      FROM game_sessions s
      INNER JOIN pvp_wagers w ON w."matchId" = CAST(s.id AS varchar)
      WHERE s.mode = 'head_to_head'
        AND s.status = 'finished'
        AND w.status = 'staked'
        ${after}
      ORDER BY s."updatedAt" ASC, s.id ASC
      LIMIT $1
      `,
      params,
    );
  }

  /**
   * Pages through waiting sessions whose wager already ended before play
   * (cancelled, refunded or failed) and cancels them, mirroring what the
   * settlement listener does when it is running. Finished and active sessions
   * are never selected, so they keep their state.
   */
  private async cancelAbandonedSessions(runner: QueryRunner): Promise<number> {
    let cancelledInPass = 0;
    const deadline = Date.now() + SETTLEMENT_SWEEPER_MAX_PASS_MS;
    const batchSize = SETTLEMENT_SWEEPER_BATCH_SIZE;
    let cursor = this.abandonedCursor;

    for (;;) {
      const rows: AbandonedRow[] = await this.fetchAbandonedRows(runner, cursor, batchSize);
      if (rows.length === 0) {
        this.abandonedCursor = null;
        break;
      }

      for (const row of rows) {
        if (Date.now() >= deadline) break;
        cursor = { updatedAt: row.cursorUpdatedAt, id: row.id };
        this.abandonedCursor = cursor;
        if ((this.failedUntil.get(row.id) ?? 0) > Date.now()) continue;
        if (await this.cancelRow(row)) cancelledInPass++;
      }

      if (Date.now() >= deadline) break;
      if (rows.length < batchSize) {
        this.abandonedCursor = null;
        break;
      }
    }

    return cancelledInPass;
  }

  private fetchAbandonedRows(
    runner: QueryRunner,
    cursor: SweepCursor | null,
    limit: number,
  ): Promise<AbandonedRow[]> {
    const params: unknown[] = [limit];
    let after = '';
    if (cursor) {
      params.push(cursor.updatedAt, cursor.id);
      after = `AND (s."updatedAt", s.id) > ($2::timestamptz, $3::uuid)`;
    }
    return runner.query(
      `
      SELECT s.id,
             to_char(s."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorUpdatedAt"
      FROM game_sessions s
      INNER JOIN pvp_wagers w ON w."matchId" = CAST(s.id AS varchar)
      WHERE s.mode = 'head_to_head'
        AND s.status = 'waiting'
        AND w.status IN ('cancelled', 'refunded', 'failed')
        ${after}
      ORDER BY s."updatedAt" ASC, s.id ASC
      LIMIT $1
      `,
      params,
    );
  }

  /**
   * Pages through waiting head-to-head sessions whose wager is fully staked
   * (both stakes confirmed) and activates them, recovering a `wager.staked`
   * event that was missed (e.g. the process restarted between the wager
   * becoming staked and the listener running). Partially funded wagers stay
   * `awaiting_stakes` and are never selected, so they remain waiting.
   */
  private async activateStrandedSessions(runner: QueryRunner): Promise<number> {
    let activatedInPass = 0;
    const deadline = Date.now() + SETTLEMENT_SWEEPER_MAX_PASS_MS;
    const batchSize = SETTLEMENT_SWEEPER_BATCH_SIZE;
    let cursor = this.strandedCursor;

    for (;;) {
      const rows: StrandedRow[] = await this.fetchStrandedRows(runner, cursor, batchSize);
      if (rows.length === 0) {
        this.strandedCursor = null;
        break;
      }

      for (const row of rows) {
        if (Date.now() >= deadline) break;
        cursor = { updatedAt: row.cursorUpdatedAt, id: row.id };
        this.strandedCursor = cursor;
        if ((this.failedUntil.get(row.id) ?? 0) > Date.now()) continue;
        if (await this.activateRow(row)) activatedInPass++;
      }

      if (Date.now() >= deadline) break;
      if (rows.length < batchSize) {
        this.strandedCursor = null;
        break;
      }
    }

    return activatedInPass;
  }

  private fetchStrandedRows(
    runner: QueryRunner,
    cursor: SweepCursor | null,
    limit: number,
  ): Promise<StrandedRow[]> {
    const params: unknown[] = [limit];
    let after = '';
    if (cursor) {
      params.push(cursor.updatedAt, cursor.id);
      after = `AND (s."updatedAt", s.id) > ($2::timestamptz, $3::uuid)`;
    }
    return runner.query(
      `
      SELECT s.id,
             to_char(s."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorUpdatedAt"
      FROM game_sessions s
      INNER JOIN pvp_wagers w ON w."matchId" = CAST(s.id AS varchar)
      WHERE s.mode = 'head_to_head'
        AND s.status = 'waiting'
        AND w.status = 'staked'
        AND w."playerAStakedAt" IS NOT NULL
        AND w."playerBStakedAt" IS NOT NULL
        ${after}
      ORDER BY s."updatedAt" ASC, s.id ASC
      LIMIT $1
      `,
      params,
    );
  }

  private async activateRow(row: StrandedRow): Promise<boolean> {
    try {
      await this.games.activate(row.id);
      this.totalActivatedCount++;
      this.failedUntil.delete(row.id);
      this.logger.warn(
        `Settlement sweeper activated stranded session ${row.id} ` +
          `(lost event detected; total activated: ${this.totalActivatedCount})`,
      );
      return true;
    } catch (err) {
      this.failedUntil.set(row.id, Date.now() + SETTLEMENT_SWEEPER_FAILURE_BACKOFF_MS);
      this.logger.error(
        `Settlement sweeper failed to activate stranded session ${row.id}`,
        (err as Error).stack,
      );
      return false;
    }
  }

  private async cancelRow(row: AbandonedRow): Promise<boolean> {
    try {
      await this.games.cancel(row.id);
      this.totalCancelledCount++;
      this.failedUntil.delete(row.id);
      this.logger.warn(
        `Settlement sweeper cancelled abandoned session ${row.id} ` +
          `(lost event detected; total cancelled: ${this.totalCancelledCount})`,
      );
      return true;
    } catch (err) {
      this.failedUntil.set(row.id, Date.now() + SETTLEMENT_SWEEPER_FAILURE_BACKOFF_MS);
      this.logger.error(
        `Settlement sweeper failed to cancel abandoned session ${row.id}`,
        (err as Error).stack,
      );
      return false;
    }
  }

  /**
   * Counts a returned wager by how far its settlement got, using the same
   * semantics as the listener: every returned wager is an attempt, only a
   * confirmed one is a confirmation, and a still-settling one stays visible
   * as pending work.
   */
  private recordStage(status: WagerStatus): void {
    const stage = settlementStage(status);
    if (!stage) return;
    this.totalAttemptedCount++;
    if (stage === 'pending') this.totalPendingCount++;
    if (stage === 'confirmed') this.totalConfirmedCount++;
    this.metrics?.observeSettlementStage(stage);
  }

  /** Counts a settlement that threw: an attempt, never a confirmation. */
  private recordFailedAttempt(): void {
    this.totalAttemptedCount++;
    this.metrics?.observeSettlementStage('attempted');
  }

  private async settleRow(row: StuckRow): Promise<boolean> {
    try {
      let playerIds: string[] = [];
      if (Array.isArray(row.playerIds)) {
        playerIds = row.playerIds;
      } else if (typeof row.playerIds === 'string') {
        playerIds = row.playerIds
          .replace(/^\{|\}$/g, '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
      }

      let scores: Record<string, number> = {};
      if (typeof row.scores === 'string') {
        try {
          scores = JSON.parse(row.scores);
        } catch {
          scores = {};
        }
      } else if (row.scores && typeof row.scores === 'object') {
        scores = row.scores;
      }

      const result = headToHeadResult(playerIds, scores);
      const wager = await this.wagers.settleMatch(row.id, result);
      if (wager) {
        this.totalSettledCount++;
        this.recordStage(wager.status);
        this.failedUntil.delete(row.id);
        this.logger.warn(
          `Settlement sweeper settled stuck wager ${wager.id} for finished session ${row.id} ` +
            `(lost event detected; total settled: ${this.totalSettledCount}, ` +
            `attempted: ${this.totalAttemptedCount}, pending: ${this.totalPendingCount}, ` +
            `confirmed: ${this.totalConfirmedCount})`,
        );
        return true;
      }
      return false;
    } catch (err) {
      this.recordFailedAttempt();
      this.failedUntil.set(row.id, Date.now() + SETTLEMENT_SWEEPER_FAILURE_BACKOFF_MS);
      this.logger.error(
        `Settlement sweeper failed to settle match for session ${row.id}`,
        (err as Error).stack,
      );
      return false;
    }
  }
}

/**
 * Parses a stored `scores` column into a playerId -> number map. Returns null
 * when the payload is malformed (unparseable JSON, non-object, or non-numeric
 * values) so callers can report a diagnostic instead of settling a bogus draw.
 */
function parseScores(raw: unknown): Record<string, number> | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const scores: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    scores[key] = value;
  }
  return scores;
}
