import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PvpEvent, WagerService, WagerStatus } from '@lyricsflip-toolkit/server';
import { GameMode } from '../game/entities/game-session.entity';
import { GameService, SessionFinishedEvent } from '../game/game.service';
import { headToHeadResult } from '../game/match-result';
import { MetricsService, SettlementOutcome, SettlementStage } from '../../metrics/metrics.service';
import { RequestContext } from '../../config/request-context';

/** How a settlement attempt was triggered. */
export type SettlementTrigger = 'session.finished' | 'sweeper.recovery';

/**
 * Shared structured event emitted once per settlement attempt, on both the
 * normal completion path and the sweeper recovery path. `matchId` is the game
 * session id, so an attempt is searchable even when no HTTP request id exists.
 */
export interface SettlementOutcomeEvent {
  message: string;
  event: 'settlement.outcome';
  matchId: string;
  wagerId: string | null;
  trigger: SettlementTrigger;
  outcome: SettlementOutcome | 'skipped';
  requestId?: string;
}

/**
 * Connects LyricsFlip matches to the toolkit's wagers. A wager's `matchId`
 * is the game session id.
 *
 * - When the server finishes a head-to-head session, it settles the wager
 *   from the scores it recorded. No client can trigger or influence this.
 * - A staked session only becomes playable once both stakes are confirmed.
 * - A session whose wager ends before play (cancelled or refunded) is
 *   cancelled.
 */
@Injectable()
export class SettlementListener {
  private readonly logger = new Logger(SettlementListener.name);
  public enabled = true;

  constructor(
    private readonly wagers: WagerService,
    private readonly games: GameService,
    private readonly metrics: MetricsService,
    private readonly requestContext?: RequestContext,
  ) {}

  @OnEvent('game.session.finished', { async: true, promisify: true })
  async onSessionFinished(event: SessionFinishedEvent): Promise<void> {
    if (!this.enabled) return;
    if (event.mode !== GameMode.HEAD_TO_HEAD) return;
    const startedAt = process.hrtime.bigint();
    try {
      const result = headToHeadResult(event.playerIds, event.scores);
      const wager = await this.wagers.settleMatch(event.sessionId, result);
      if (wager) {
        const outcome = settlementOutcome(wager.status);
        if (outcome) this.recordSettlement(outcome, startedAt);
        const stage = settlementStage(wager.status);
        if (stage) this.metrics.observeSettlementStage(stage);
        this.logOutcome({
          matchId: event.sessionId,
          wagerId: wager.id,
          trigger: 'session.finished',
          outcome: outcome ?? 'skipped',
          requestId: event.requestId ?? this.requestContext?.requestId,
        });
      }
    } catch (err) {
      this.recordSettlement('failed', startedAt);
      // The wager stays as it was; the reconciler and operators take over.
      const error = err instanceof Error ? err : new Error(String(err));
      this.logOutcome({
        matchId: event.sessionId,
        wagerId: null,
        trigger: 'session.finished',
        outcome: 'failed',
        requestId: event.requestId ?? this.requestContext?.requestId,
      });
      this.logger.error({
        message: 'Session settlement failed',
        event: 'settlement.failed',
        requestId: event.requestId ?? this.requestContext?.requestId,
        matchId: event.sessionId,
        sessionId: event.sessionId,
        error: {
          name: error.name,
          message: error.message,
          stack: error.stack,
        },
      });
    }
  }

  /** Emits the shared outcome event; one per settlement attempt. */
  private logOutcome(payload: Omit<SettlementOutcomeEvent, 'message' | 'event'>): void {
    const entry: SettlementOutcomeEvent = {
      message: `Settlement ${payload.outcome} for match ${payload.matchId}`,
      event: 'settlement.outcome',
      ...payload,
    };
    if (entry.outcome === 'failed') this.logger.error(entry);
    else this.logger.log(entry);
  }

  private recordSettlement(outcome: SettlementOutcome, startedAt: bigint): void {
    const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
    this.metrics.observeSettlement(outcome, durationSeconds);
  }

  @OnEvent('pvp.wager.staked', { async: true, promisify: true })
  async onWagerStaked(event: PvpEvent): Promise<void> {
    await this.games.activate(event.wager.matchId);
  }

  @OnEvent('pvp.wager.cancelled', { async: true, promisify: true })
  @OnEvent('pvp.wager.refunded', { async: true, promisify: true })
  @OnEvent('pvp.wager.failed', { async: true, promisify: true })
  async onWagerEndedEarly(event: PvpEvent): Promise<void> {
    // Only cancels a session still waiting; a played match is untouched.
    await this.games.cancel(event.wager.matchId);
  }
}

/**
 * How far a returned wager got. A wager that is still `settling` was submitted
 * but not confirmed, so it counts as an attempt and as pending work, never as
 * a confirmation.
 */
export function settlementStage(status: WagerStatus): SettlementStage | null {
  switch (status) {
    case WagerStatus.SETTLING:
      return 'pending';
    case WagerStatus.WON:
    case WagerStatus.REFUNDED:
      return 'confirmed';
    case WagerStatus.FAILED:
      return 'attempted';
    default:
      return null;
  }
}

export function settlementOutcome(status: WagerStatus): SettlementOutcome | null {
  switch (status) {
    case WagerStatus.WON:
      return 'won';
    case WagerStatus.REFUNDED:
      return 'refunded';
    case WagerStatus.FAILED:
      return 'failed';
    default:
      return null;
  }
}
