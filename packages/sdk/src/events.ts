import { StrKey, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Stroops } from './amount';
import { bytesToHex } from './bytes';
import type { ResolvedEvent } from './pvp-escrow-client';

/**
 * Thrown when a contract event carries a recognized name but its fields do not
 * match the expected shape, indicating drift between the SDK and the contract.
 *
 * `eventIndex` is the zero-based position of the event in the transaction's
 * event list (spanning all contracts), so callers can pin-point which event
 * in a multi-event transaction caused the failure.
 *
 * Unknown events (names the SDK does not recognize) are silently skipped and
 * never produce this error. Only events whose names match a known type trigger
 * strict field validation.
 */
export class EventDecodeError extends Error {
  /** Zero-based index of the offending event in the full transaction event list. */
  readonly eventIndex: number;
  /** The event name as published by the contract (snake_case). */
  readonly eventName: string;

  constructor(eventName: string, eventIndex: number, field: string) {
    super(`Malformed ${eventName} event at index ${eventIndex}: bad or missing "${field}"`);
    this.name = 'EventDecodeError';
    this.eventName = eventName;
    this.eventIndex = eventIndex;
  }
}

export interface PotOpenedEvent {
  sessionId: string;
  playerA: string;
  playerB: string;
  token: string;
  stakeAmount: Stroops;
  deadlineLedger: number;
}

export interface StakedEvent {
  sessionId: string;
  player: string;
  stakeAmount: Stroops;
}

/** A player who never staked gets `'0'`. */
export interface RefundedEvent {
  sessionId: string;
  playerAAmount: Stroops;
  playerBAmount: Stroops;
}

export interface ClaimedEvent {
  sessionId: string;
  player: string;
  amount: Stroops;
}

export interface RoleChangedEvent {
  /** `resolver` or `admin`. */
  role: string;
  address: string;
}

/** A decoded pot or role event of the `pvp-escrow` contract; narrow it on `type`. */
export type PvpEscrowEvent =
  | ({ type: 'PotOpened' } & PotOpenedEvent)
  | ({ type: 'Staked' } & StakedEvent)
  | ({ type: 'Resolved' } & ResolvedEvent)
  | ({ type: 'Refunded' } & RefundedEvent)
  | ({ type: 'Claimed' } & ClaimedEvent)
  | ({ type: 'RoleChanged' } & RoleChangedEvent);

/**
 * The pvp-escrow events a `getTransaction` result carries, in the order they
 * were published. Other events (token transfers, admin events) are skipped,
 * and a transaction that did not succeed has none.
 *
 * Pass `contractId` to ignore every other contract. Without it, another
 * contract in the same transaction could publish an event of the same shape.
 *
 * Throws if an event has one of the contract's names but not its fields, which
 * means the SDK and the contract have drifted apart.
 */
export function decodePvpEscrowEvents(
  result: rpc.Api.GetTransactionResponse,
  contractId?: string,
): PvpEscrowEvent[] {
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) return [];
  const decoded: PvpEscrowEvent[] = [];
  const allEvents = contractEvents(result.resultMetaXdr);
  for (let i = 0; i < allEvents.length; i++) {
    const event = allEvents[i];
    if (event.type.name !== 'contract') continue;
    if (contractId !== undefined) {
      if (!event.contractId || StrKey.encodeContract(event.contractId.value) !== contractId) continue;
    }
    const known = decodeEvent(event.body.v0, i);
    if (known) decoded.push(known);
  }
  return decoded;
}

/** Where contract events live depends on the protocol's transaction meta version. */
function contractEvents(meta: xdr.TransactionMeta): xdr.ContractEvent[] {
  if (meta.type === 'v4') return meta.v4.operations.flatMap((operation) => operation.events);
  if (meta.type === 'v3') return meta.v3.sorobanMeta?.events ?? [];
  return [];
}

/**
 * `#[contractevent]` publishes the snake_case struct name as the first topic,
 * the `#[topic]` field next, and the remaining fields as a map keyed by name.
 *
 * Unknown event names return `null` and are silently skipped by the caller.
 * Known names that fail field validation throw {@link EventDecodeError}.
 *
 * @param eventIndex Zero-based index of this event in the full transaction
 *   event list, included in any thrown {@link EventDecodeError}.
 */
function decodeEvent(body: xdr.ContractEventV0, eventIndex: number): PvpEscrowEvent | null {
  const [name, topic] = body.topics.map((value) => scValToNative(value) as unknown);
  const data = () => (scValToNative(body.data) ?? {}) as Record<string, unknown>;
  const bad = (field: string): never => {
    throw new EventDecodeError(String(name), eventIndex, field);
  };
  const text = (value: unknown, field: string): string => (typeof value === 'string' ? value : bad(field));
  const amount = (value: unknown, field: string): Stroops =>
    typeof value === 'bigint' ? value.toString() : bad(field);
  const sessionId = (): string => {
    if (!(topic instanceof Uint8Array) || topic.length !== 16) return bad('session_id');
    return bytesToHex(topic).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  };

  switch (name) {
    case 'pot_opened': {
      const d = data();
      return {
        type: 'PotOpened',
        sessionId: sessionId(),
        playerA: text(d.player_a, 'player_a'),
        playerB: text(d.player_b, 'player_b'),
        token: text(d.token, 'token'),
        stakeAmount: amount(d.stake_amount, 'stake_amount'),
        deadlineLedger: typeof d.deadline_ledger === 'number' ? d.deadline_ledger : bad('deadline_ledger'),
      };
    }
    case 'staked': {
      const d = data();
      return {
        type: 'Staked',
        sessionId: sessionId(),
        player: text(d.player, 'player'),
        stakeAmount: amount(d.stake_amount, 'stake_amount'),
      };
    }
    case 'resolved': {
      const d = data();
      return {
        type: 'Resolved',
        sessionId: sessionId(),
        winner: text(d.winner, 'winner'),
        payout: amount(d.payout, 'payout'),
        fee: amount(d.fee, 'fee'),
        // `Option::None` is published as void, which decodes to `null`.
        feeRecipient: d.fee_recipient === null ? null : text(d.fee_recipient, 'fee_recipient'),
      };
    }
    case 'refunded': {
      const d = data();
      return {
        type: 'Refunded',
        sessionId: sessionId(),
        playerAAmount: amount(d.player_a_amount, 'player_a_amount'),
        playerBAmount: amount(d.player_b_amount, 'player_b_amount'),
      };
    }
    case 'claimed': {
      const d = data();
      return {
        type: 'Claimed',
        sessionId: sessionId(),
        player: text(d.player, 'player'),
        amount: amount(d.amount, 'amount'),
      };
    }
    case 'role_changed':
      return { type: 'RoleChanged', role: text(topic, 'role'), address: text(data().address, 'address') };
    default:
      return null;
  }
}
