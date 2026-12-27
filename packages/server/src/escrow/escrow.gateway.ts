import { Stroops } from '@lyricsflip-toolkit/sdk';

/** DI token for the active {@link EscrowGateway}. */
export const ESCROW_GATEWAY = Symbol('ESCROW_GATEWAY');

export type SettlementMode = 'mock' | 'stellar';

/**
 * What a submission is known to have done.
 *
 * - `confirmed`: included in a ledger and succeeded.
 * - `pending`: sent, but the outcome is not known yet. Never treat this as
 *   success or failure — reconcile it against the pot instead.
 * - `failed`: definitely did not change anything on-chain.
 */
export type SubmitStatus = 'confirmed' | 'pending' | 'failed';

export interface SubmitOutcome {
  status: SubmitStatus;
  txHash: string | null;
  ledger?: number;
  error?: string;
}

/** Mirrors the contract's `PotStatus`. */
export type PotStatus = 'open' | 'staked' | 'resolved' | 'refunded';

export interface PotState {
  playerA: string;
  playerB: string;
  /** The stake token contract; absent on gateways that move no tokens (mock). */
  token?: string;
  stakeAmount: Stroops;
  playerAStaked: boolean;
  playerBStaked: boolean;
  status: PotStatus;
  deadlineLedger: number;
  /** Who a resolved pot paid, on gateways that can tell (mock; the contract's `get_pot` can't). */
  winner?: string;
}

export interface OpenPotParams {
  potId: string;
  playerA: string;
  playerB: string;
  stakeAmount: Stroops;
  timeoutLedgers: number;
}

export interface OpenPotOutcome extends SubmitOutcome {
  deadlineLedger?: number;
}

/** A stake transaction for a player's wallet to sign. */
export interface UnsignedStake {
  /** Base64 transaction envelope XDR. */
  transactionXdr: string;
  networkPassphrase: string;
}

/** A stake authorisation entry for a smart wallet (or other relayed player) to sign. */
export interface UnsignedStakeAuth {
  /** Base64 `SorobanAuthorizationEntry` for the player to sign. */
  authEntryXdr: string;
  /** Last ledger at which the signature will be accepted. */
  expirationLedger: number;
  networkPassphrase: string;
}

/**
 * The on-chain side of settlement: one method per `pvp-escrow` call.
 *
 * `potId` is the wager id, a UUID, which maps onto the contract's 16-byte
 * session key. Implementations must never throw for an outcome that is
 * merely unknown; they return `pending` so the wager can be reconciled.
 */
export interface EscrowGateway {
  readonly mode: SettlementMode;

  openPot(params: OpenPotParams): Promise<OpenPotOutcome>;

  /**
   * Builds the stake transaction for `player`. Returns `null` when the
   * gateway needs no signature from the player (mock or custodial mode).
   */
  buildStake(potId: string, player: string, playerId: string): Promise<UnsignedStake | null>;

  /**
   * Submits `player`'s stake. `signedTransactionXdr` is the envelope the
   * wallet signed; it is `null` when {@link buildStake} returned `null`.
   */
  submitStake(
    potId: string,
    player: string,
    playerId: string,
    signedTransactionXdr: string | null,
  ): Promise<SubmitOutcome>;

  /**
   * Relayed stakes (#62): builds the player's authorisation entry for
   * `stake(potId, player)`, for a smart wallet that signs auth entries rather
   * than transactions. Absent on gateways that don't support relaying.
   */
  buildStakeAuth?(potId: string, player: string): Promise<UnsignedStakeAuth>;

  /**
   * Relayed stakes (#62): checks that `signedAuthEntryXdr` authorises exactly
   * `stake(potId, player)`, attaches it, and submits from a server account.
   */
  submitStakeAuth?(potId: string, player: string, signedAuthEntryXdr: string): Promise<SubmitOutcome>;

  /**
   * Builds `claim_refund(potId, player)` for the player to sign: their way to
   * take their own stake back once the pot's deadline has passed. Returns
   * `null` when no signature is needed (mock mode).
   */
  buildClaimRefund(potId: string, player: string): Promise<UnsignedStake | null>;

  /**
   * Submits `player`'s `claim_refund`. `signedTransactionXdr` is `null` when
   * {@link buildClaimRefund} returned `null`.
   */
  submitClaimRefund(
    potId: string,
    player: string,
    signedTransactionXdr: string | null,
  ): Promise<SubmitOutcome>;

  /** The latest ledger sequence, which pot deadlines are measured against. */
  currentLedger(): Promise<number>;

  resolve(potId: string, winner: string): Promise<SubmitOutcome>;

  refund(potId: string): Promise<SubmitOutcome>;

  /**
   * What became of a submitted transaction. Absent on gateways whose
   * submissions land immediately (mock).
   */
  lookup?(txHash: string): Promise<SubmitOutcome>;

  /** Reads the pot straight from the source of truth; `null` if absent. */
  getPot(potId: string): Promise<PotState | null>;

  /**
   * The resolver public key the gateway signs with right now, when it has one.
   * Present on `stellar` gateways only; used by the internal
   * `GET /wager/resolver-address` route so an operator can confirm the live
   * server matches the on-chain resolver.
   */
  currentResolverAddress?(): Promise<string>;
}
