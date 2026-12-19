import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DEFAULTS, PVP_SETTLEMENT_OPTIONS, PvpSettlementOptions } from '../options';
import { Wager, WagerStatus } from '../wager/wager.entity';
import { WagerService } from '../wager/wager.service';

/** Arbitrary key for the Postgres advisory lock that serialises sweeps. */
export const RECONCILE_LOCK_KEY = 7_139_001;

/**
 * Periodically calls `WagerService.reconcile` on wagers that have sat in a
 * non-terminal state: accepted-but-unopened pots, stakes submitted without
 * a confirmation, expired invitations and stake windows, and settlements
 * whose outcome was unknown. A Postgres advisory lock keeps it to one
 * instance at a time.
 *
 * Adapted from Lyricsflip_server `src/tokens/services/wager-reconcile.job.ts`;
 * attempts now live on the wager row, so a restart doesn't reset them.
 */
@Injectable()
export class WagerReconcilerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WagerReconcilerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  /** Number of wagers that were due at the start of the last sweep. */
  private backlog = 0;
  /** Number of wagers selected for reconciliation in the last sweep. */
  private selected = 0;
  /** Wall-clock duration of the last completed sweep, in milliseconds. */
  private lastSweepDurationMs = 0;

  constructor(
    private readonly wagers: WagerService,
    private readonly dataSource: DataSource,
    @Inject(PVP_SETTLEMENT_OPTIONS) private readonly options: PvpSettlementOptions,
  ) {}

  onApplicationBootstrap(): void {
    if (this.options.reconcile?.enabled === false) return;
    const intervalMs =
      (this.options.reconcile?.intervalSeconds ?? DEFAULTS.reconcileIntervalSeconds) * 1000;
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    // Let an in-flight sweep finish so a settlement isn't cut off mid-write.
    await this.running;
  }

  /** Backlog size (due wagers) observed at the start of the last sweep. */
  getBacklogSize(): number {
    return this.backlog;
  }

  /** Wagers selected for reconciliation in the last sweep. */
  getSelectedCount(): number {
    return this.selected;
  }

  /** Duration of the last completed sweep, in milliseconds. */
  getLastSweepDurationMs(): number {
    return this.lastSweepDurationMs;
  }

  /** Runs one sweep unless another instance (or this one) is already sweeping. */
  sweep(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.sweepWithLock().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async sweepWithLock(): Promise<void> {
    const runner = this.dataSource.createQueryRunner();
    const startedAt = process.hrtime.bigint();
    let outcome: 'success' | 'failed' | 'skipped' = 'failed';
    try {
      await runner.connect();
      const [{ locked }] = await runner.query('SELECT pg_try_advisory_lock($1) AS locked', [
        RECONCILE_LOCK_KEY,
      ]);
      if (!locked) {
        outcome = 'skipped';
        return;
      }
      try {
        await this.reconcileDue();
        outcome = 'success';
      } finally {
        await runner.query('SELECT pg_advisory_unlock($1)', [RECONCILE_LOCK_KEY]);
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.error({
        message: 'Wager reconcile sweep failed',
        event: 'reconciliation.sweep.failed',
        error: { name: error.name, message: error.message, stack: error.stack },
      });
    } finally {
      if (!runner.isReleased) await runner.release();
      const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
      try {
        this.options.observability?.onReconcileSweep?.({
          outcome,
          durationSeconds,
          backlog: this.backlog,
          selected: this.selected,
        });
      } catch (err) {
        this.logger.warn(`Reconcile metrics observer threw: ${(err as Error).message}`);
      }
    }
  }

  private async reconcileDue(): Promise<void> {
    const startedAt = Date.now();
    const minAgeMs =
      (this.options.reconcile?.minAgeSeconds ?? DEFAULTS.reconcileMinAgeSeconds) * 1000;
    const concurrency = Math.max(
      1,
      this.options.reconcile?.concurrency ?? DEFAULTS.reconcileConcurrency,
    );
    const budgetMs =
      (this.options.reconcile?.timeBudgetSeconds ?? DEFAULTS.reconcileTimeBudgetSeconds) * 1000;
    const deadline = startedAt + budgetMs;

    const cutoff = new Date(startedAt - minAgeMs);
    const due = await this.wagers.findNeedingAttention(cutoff);
    this.backlog = await this.wagers.countNeedingAttention(cutoff);
    this.selected = due.length;
    this.logger.log(
      `Wager reconcile sweep: ${this.backlog} due wager(s), ${due.length} selected, ` +
        `concurrency ${concurrency}`,
    );

    let next = 0;
    let processed = 0;
    const worker = async (): Promise<void> => {
      while (next < due.length) {
        // Stop picking new wagers once the budget is spent; in-flight ones finish.
        if (Date.now() >= deadline) return;
        const wager = due[next++];
        processed++;
        try {
          const after = await this.wagers.reconcile(wager.id);
          if (after.status !== wager.status) {
            this.logger.log(`Wager ${wager.id}: ${wager.status} → ${after.status}`);
          }
          this.reportExhaustion(after);
        } catch (err) {
          this.logger.warn(`Reconcile of wager ${wager.id} threw: ${(err as Error).message}`);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, () => worker()));

    this.lastSweepDurationMs = Date.now() - startedAt;
    this.logger.log(
      `Wager reconcile sweep finished: ${processed}/${due.length} processed in ` +
        `${this.lastSweepDurationMs}ms (budget ${budgetMs}ms)`,
    );
  }

  /** Reports a wager that this sweep moved to `failed` by running out of attempts. */
  private reportExhaustion(wager: Wager): void {
    if (wager.status !== WagerStatus.FAILED) return;
    const exhausted = /^Settlement did not land after (\d+) attempts$/.exec(wager.failureReason ?? '');
    if (!exhausted) return;
    const attempts = Number(exhausted[1]);
    const failureReason = wager.failureReason as string;
    this.logger.error({
      message: 'Wager exhausted reconciliation attempts',
      event: 'reconciliation.exhausted',
      wagerId: wager.id,
      attempts,
      failureReason,
    });
    try {
      this.options.observability?.onReconcileExhausted?.({ wagerId: wager.id, attempts, failureReason });
    } catch (err) {
      this.logger.warn(`Reconcile exhaustion observer threw: ${(err as Error).message}`);
    }
  }
}
