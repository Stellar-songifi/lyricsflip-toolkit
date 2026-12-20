import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { Subscription } from 'rxjs';
import { randomInt, randomUUID } from 'crypto';
import { PvpEvent, Wager, WagerService, WagerStatus } from '@lyricsflip-toolkit/server';
import { pvpEvents } from './events';

type SettlementState = 'pending' | 'settling' | 'settled';

interface FlipOutcome {
  wagerId: string;
  winnerId: string;
  state: SettlementState;
}

/** Page size for the startup recovery scan. */
const RECOVERY_PAGE_SIZE = 50;

/**
 * The whole game. A flip is a wager; once both stakes are confirmed the
 * server flips a coin and settles. The toolkit does everything else:
 * accepting, staking, escrow, reconciliation.
 */
@Injectable()
export class CoinFlipService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CoinFlipService.name);
  private subscription?: Subscription;

  /**
   * In-process outcome cache. In a real deployment this would be
   * backed by a database with a unique constraint on `wagerId`; the map below
   * models that atomic insert-or-load semantics in-process.
   */
  private readonly outcomes = new Map<string, FlipOutcome>();

  /** In-flight settlement promises, so concurrent callbacks share one payout. */
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly wagers: WagerService,
    @InjectRepository(Wager) private readonly rows: Repository<Wager>,
  ) {}

  async onModuleInit() {
    this.subscription = pvpEvents.subscribe((event) => void this.onEvent(event));
    await this.recoverOutstandingFlips();
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
  }

  /** Player A proposes a flip against player B. B accepts via the toolkit's routes. */
  propose(playerAId: string, playerBId: string, stakeAmount: string) {
    return this.wagers.create({ matchId: randomUUID(), playerAId, playerBId, stakeAmount });
  }

  /** Flips as soon as both stakes are in. */
  async onEvent(event: PvpEvent): Promise<void> {
    if (event.type !== 'wager.staked') return;
    const { wager } = event;
    await this.settleFlip(wager.id, wager.playerAId, wager.playerBId);
  }

  /**
   * Atomically insert-or-load the outcome for a wager. The first caller draws
   * the winner; every later caller (duplicate delivery, concurrent callback,
   * recovery scan) in this process reuses the same winner.
   */
  private getOrCreateOutcome(wagerId: string, playerAId: string, playerBId: string): FlipOutcome {
    const existing = this.outcomes.get(wagerId);
    if (existing) return existing;

    const outcome: FlipOutcome = {
      wagerId,
      winnerId: randomInt(2) === 0 ? playerAId : playerBId,
      state: 'pending',
    };
    this.outcomes.set(wagerId, outcome);
    return outcome;
  }

  /**
   * Idempotent outcome + settlement path shared by the event handler and the
   * startup recovery scan. Only the first caller performs the payout; all
   * other callers observe the committed outcome.
   */
  private async settleFlip(wagerId: string, playerAId: string, playerBId: string): Promise<void> {
    const outcome = this.getOrCreateOutcome(wagerId, playerAId, playerBId);

    if (outcome.state === 'settled') {
      this.logger.log(`Flip ${wagerId}: committed result ${outcome.winnerId} wins`);
      return;
    }

    const pending = this.inFlight.get(wagerId);
    if (pending) {
      await pending;
      this.logger.log(`Flip ${wagerId}: committed result ${outcome.winnerId} wins`);
      return;
    }

    const settlement = (async () => {
      outcome.state = 'settling';
      this.logger.log(`Flip ${wagerId}: ${outcome.winnerId} wins`);
      await this.wagers.settle(wagerId, { winnerId: outcome.winnerId });
      outcome.state = 'settled';
    })();

    this.inFlight.set(wagerId, settlement);
    try {
      await settlement;
    } finally {
      this.inFlight.delete(wagerId);
    }
  }

  /**
   * Scan outstanding funded flips on startup in bounded pages and settle any
   * that were missed while the subscriber was absent. Per-item errors are
   * isolated so one failure does not block the next.
   */
  private async recoverOutstandingFlips(): Promise<void> {
    let cursor: string | undefined;

    for (;;) {
      let page: Wager[];
      try {
        page = await this.rows.find({
          where: { status: WagerStatus.STAKED, ...(cursor ? { id: MoreThan(cursor) } : {}) },
          order: { id: 'ASC' },
          take: RECOVERY_PAGE_SIZE,
        });
      } catch (error) {
        this.logger.error(`Recovery scan failed: ${(error as Error).message}`);
        return;
      }

      if (!page || page.length === 0) return;

      for (const wager of page) {
        try {
          await this.settleFlip(wager.id, wager.playerAId, wager.playerBId);
        } catch (error) {
          this.logger.error(
            `Recovery failed for flip ${wager.id}: ${(error as Error).message}`,
          );
        }
      }

      if (page.length < RECOVERY_PAGE_SIZE) return;
      cursor = page[page.length - 1].id;
    }
  }
}
