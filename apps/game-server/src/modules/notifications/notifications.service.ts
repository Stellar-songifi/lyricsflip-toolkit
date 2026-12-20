import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { PvpEvent, fromStroops } from '@lyricsflip-toolkit/server';
import { isUniqueViolation } from '../../common/db-errors';
import { Notification } from './entities/notification.entity';
import { PushService } from '../push/push.service';
import { GameMode } from '../game/entities/game-session.entity';
import type { SessionFinishedEvent } from '../game/game.service';
import { deepLink } from './deep-links';

/** Position in a user's inbox: the last row of the previous page. */
export interface NotificationCursor {
  /** UTC, with the microseconds Postgres stores. */
  createdAt: string;
  id: string;
}

const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const CURSOR_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeNotificationCursor(cursor: NotificationCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`).toString('base64url');
}

/** `null` for anything {@link encodeNotificationCursor} didn't produce. */
export function decodeNotificationCursor(text: string): NotificationCursor | null {
  const [createdAt, id, ...rest] = Buffer.from(text, 'base64url').toString('utf8').split('|');
  if (rest.length || !CURSOR_TIMESTAMP.test(createdAt) || !CURSOR_UUID.test(id ?? '')) return null;
  // Reject impossible dates here rather than letting Postgres raise on them.
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== createdAt.slice(0, 19)) {
    return null;
  }
  return { createdAt, id };
}

/** Notification types that also go to the user's phone. */
const PUSHED = new Set(['challenge.invite', 'match.finished', 'wager.stake_requested', 'wager.won', 'wager.lost', 'wager.refunded']);

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notificationsRepository: Repository<Notification>,
    private readonly pushService: PushService,
  ) {}

  /**
   * Deterministic identity for a replayable business event: the same type,
   * recipient and match/wager always produce the same key, so a replayed event
   * collides on `UQ_notifications_eventKey` instead of inserting a duplicate.
   * Returns null when the event carries no match or wager to key on.
   */
  private eventKeyFor(
    userId: string,
    type: string,
    data: Record<string, unknown> | null,
  ): string | null {
    const wagerId = typeof data?.['wagerId'] === 'string' ? data['wagerId'] : null;
    const sessionId = typeof data?.['sessionId'] === 'string' ? data['sessionId'] : null;
    const subject = wagerId ?? sessionId;
    if (!subject) return null;
    return `${type}:${userId}:${subject}`;
  }

  /** Stores a notification and, for the types in PUSHED, sends it to the user's devices. */
  async push(
    userId: string,
    type: string,
    message: string,
    data: Record<string, unknown> | null = null,
  ): Promise<Notification> {
    const eventKey = this.eventKeyFor(userId, type, data);
    let saved: Notification;
    try {
      saved = await this.notificationsRepository.save(
        this.notificationsRepository.create({
          userId,
          type,
          message,
          data,
          eventKey,
          pushStatus: PUSHED.has(type) ? 'pending' : 'skipped',
        }),
      );
    } catch (err) {
      if (!eventKey || !isUniqueViolation(err)) throw err;
      // This business event was already announced: return the existing row
      // untouched rather than re-inserting or re-pushing it.
      const existing = await this.notificationsRepository.findOne({ where: { eventKey } });
      if (existing) return existing;
      throw err;
    }
    if (PUSHED.has(type)) {
      // Delivery is decoupled from the inbox save: a device lookup or transport
      // failure must never surface to the caller once the row is stored.
      void this.deliver(saved.id).catch((err: unknown) => {
        this.logger.warn(`push delivery failed for notification=${saved.id}: ${String(err)}`);
      });
    }
    return saved;
  }

  /**
   * Attempts push delivery for a stored notification, keyed by its original id.
   * Safe to retry: the inbox row is never re-created, only its delivery state updated.
   */
  async deliver(notificationId: string): Promise<void> {
    const notification = await this.notificationsRepository.findOne({ where: { id: notificationId } });
    if (!notification || notification.pushStatus === 'sent' || notification.pushStatus === 'skipped') return;
    try {
      await this.pushService.sendToUser(notification.userId, 'LyricsFlip', notification.message, {
        type: notification.type,
        ...(notification.data ?? {}),
      });
      await this.notificationsRepository.update(
        { id: notificationId },
        { pushStatus: 'sent', pushAttempts: notification.pushAttempts + 1, pushError: null },
      );
    } catch (err) {
      await this.notificationsRepository.update(
        { id: notificationId },
        { pushStatus: 'failed', pushAttempts: notification.pushAttempts + 1, pushError: String(err) },
      );
      throw err;
    }
  }

  /** Retries pending/failed push deliveries. */
  @Cron(CronExpression.EVERY_MINUTE)
  async retryPendingPushes(limit = 50): Promise<number> {
    const pending = await this.notificationsRepository.find({
      where: [{ pushStatus: 'pending' }, { pushStatus: 'failed' }],
      order: { createdAt: 'ASC' },
      take: limit,
    });
    let delivered = 0;
    for (const notification of pending) {
      try {
        await this.deliver(notification.id);
        delivered += 1;
      } catch (err) {
        this.logger.warn(`push retry failed for notification=${notification.id}: ${String(err)}`);
      }
    }
    return delivered;
  }

  async findForUser(
    userId: string,
    options: { limit?: number; cursor?: string; unread?: boolean } = {},
  ): Promise<{ items: Notification[]; nextCursor: string | null }> {
    const limit = Math.min(options.limit ?? 50, 100);
    let after: NotificationCursor | null = null;
    if (options.cursor) {
      after = decodeNotificationCursor(options.cursor);
      if (!after) throw new BadRequestException('Invalid cursor');
    }

    const builder = this.notificationsRepository
      .createQueryBuilder('n')
      .where('n.userId = :userId', { userId });
    if (options.unread === true) {
      builder.andWhere('n.read = false');
    }
    if (after) {
      builder.andWhere(
        '(n.createdAt, n.id) < (CAST(:createdAt AS timestamp), CAST(:id AS uuid))',
        after,
      );
    }
    // A `Date` drops the microseconds Postgres keeps, which would skip or repeat
    // rows at a page boundary, so the cursor carries the database's text.
    const { entities, raw } = await builder
      .addSelect(
        `to_char(n."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        'cursor_created_at',
      )
      .orderBy('n.createdAt', 'DESC')
      .addOrderBy('n.id', 'DESC')
      .limit(limit + 1)
      .getRawAndEntities();

    const items = entities.slice(0, limit);
    const last = items[items.length - 1];
    const nextCursor =
      entities.length > limit
        ? encodeNotificationCursor({ createdAt: raw[limit - 1].cursor_created_at, id: last.id })
        : null;
    return { items, nextCursor };
  }

  countUnread(userId: string): Promise<number> {
    return this.notificationsRepository.count({ where: { userId, read: false } });
  }

  /** Marks one of the user's own notifications read. */
  async markRead(id: string, userId: string): Promise<void> {
    await this.notificationsRepository.update({ id, userId }, { read: true });
  }

  /** Fire-and-forget helper that logs any push() rejection instead of letting it become unhandled. */
  private safePush(userId: string, type: string, message: string, data?: Record<string, unknown> | null): void {
    this.push(userId, type, message, data ?? null).catch((err: unknown) => {
      this.logger.error(`push failed for user=${userId} type=${type}: ${String(err)}`);
    });
  }

  @OnEvent('guess.submitted')
  handleGuessSubmitted(_payload: { sessionId: string; userId: string; outcome: string }) {
    // 'guess.correct' is not in PUSHED and fires for every correct guess, so writing a
    // Notification row for it generates DB noise with no value to the user. Skip it entirely.
  }

  @OnEvent('game.session.finished')
  handleSessionFinished(event: SessionFinishedEvent) {
    if (event.mode !== GameMode.HEAD_TO_HEAD) return;
    const data = { url: deepLink.results(event.sessionId), sessionId: event.sessionId };
    for (const userId of event.playerIds) {
      const mine = event.scores[userId] ?? 0;
      const theirs = event.playerIds.filter((id) => id !== userId).map((id) => event.scores[id] ?? 0)[0] ?? 0;
      const verdict = mine > theirs ? 'You won' : mine < theirs ? 'You lost' : "It's a draw";
      this.safePush(userId, 'match.finished', `${verdict}, ${mine}–${theirs}.`, data);
    }
  }

  @OnEvent('pvp.wager.accepted')
  handleWagerAccepted({ wager }: PvpEvent) {
    const stake = fromStroops(wager.stakeAmount);
    const message = `Your match is on. Stake ${stake} to start playing.`;
    const data = { url: deepLink.match(wager.matchId), sessionId: wager.matchId, wagerId: wager.id };
    this.safePush(wager.playerAId, 'wager.stake_requested', message, data);
    this.safePush(wager.playerBId, 'wager.stake_requested', message, data);
  }

  @OnEvent('pvp.wager.won')
  handleWagerWon({ wager }: PvpEvent) {
    const loserId = wager.winnerId === wager.playerAId ? wager.playerBId : wager.playerAId;
    const pot = fromStroops((BigInt(wager.stakeAmount) * 2n).toString());
    const data = { url: deepLink.results(wager.matchId), sessionId: wager.matchId, wagerId: wager.id };
    this.safePush(wager.winnerId as string, 'wager.won', `You won the pot: ${pot}.`, data);
    this.safePush(loserId, 'wager.lost', 'Your opponent took the pot this time.', data);
  }

  @OnEvent('pvp.wager.refunded')
  handleWagerRefunded({ wager }: PvpEvent) {
    const message = 'Your stake was returned.';
    const data = { url: deepLink.results(wager.matchId), sessionId: wager.matchId, wagerId: wager.id };
    this.safePush(wager.playerAId, 'wager.refunded', message, data);
    this.safePush(wager.playerBId, 'wager.refunded', message, data);
  }
}
