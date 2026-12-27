import type { Wager } from './wager.entity';

export type PvpEventType =
  | 'wager.created'
  | 'wager.accepted'
  | 'wager.staked'
  | 'wager.won'
  | 'wager.refunded'
  | 'wager.cancelled'
  | 'wager.failed';

/**
 * Emitted through `PvpSettlementOptions.onEvent`, right after the status change
 * commits. Delivery is not durable: a crash in between loses the event, so
 * handlers should be able to recover from the wager row.
 */
export interface PvpEvent {
  type: PvpEventType;
  wager: Wager;
}

import type { Repository } from 'typeorm';
import type { WagerEvent } from './wager-event.entity';

/**
 * Wager event consumption contract
 * ---------------------------------
 * Events are persisted to `pvp_wager_events` by `WagerService.emit` and read
 * back through `listWagerEvents`.
 *
 * - **Cursor**: a page is identified by a composite cursor (`createdAt`, `id`).
 *   The pair is unique because `id` is a UUID; ordering by both columns gives a
 *   total order even when two events share a timestamp.
 * - **Deduplication**: consumers must track the last processed `event.id` and
 *   skip any event whose `id` is at or before it. Replaying a page returns the
 *   same event identities, so idempotent handlers can simply re-run.
 * - **Replay**: the reader is idempotent. Calling it twice with the same cursor
 *   yields the same events in the same order.
 * - **Checkpoint**: persist the cursor of the last processed event. Resuming
 *   from that cursor returns events strictly after it, in order.
 */
export interface WagerEventCursor {
  createdAt: Date;
  id: string;
}

export interface WagerEventPage {
  events: WagerEvent[];
  /** Cursor to pass to the next call; `null` when this is the last page. */
  nextCursor: WagerEventCursor | null;
}

/**
 * Reads one page of persisted wager events for `wagerId`.
 *
 * @param repo   repository for `WagerEvent`
 * @param wagerId wager to list events for
 * @param cursor cursor returned by the previous page (omit for the first page)
 * @param limit  max events per page (default 100)
 */
export async function listWagerEvents(
  repo: Repository<WagerEvent>,
  wagerId: string,
  cursor?: WagerEventCursor,
  limit = 100,
): Promise<WagerEventPage> {
  const qb = repo
    .createQueryBuilder('e')
    .where('e.wagerId = :wagerId', { wagerId })
    .orderBy('e.createdAt', 'ASC')
    .addOrderBy('e.id', 'ASC')
    .take(limit + 1);

  if (cursor) {
    qb.andWhere(
      '(e.createdAt > :createdAt OR (e.createdAt = :createdAt AND e.id > :id))',
      cursor,
    );
  }

  const rows = await qb.getMany();
  const hasMore = rows.length > limit;
  const events = hasMore ? rows.slice(0, limit) : rows;
  const last = events[events.length - 1];

  return {
    events,
    nextCursor:
      hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}
