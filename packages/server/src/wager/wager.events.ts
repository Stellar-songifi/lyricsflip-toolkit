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
