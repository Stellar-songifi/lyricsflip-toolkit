import { Keypair } from '@stellar/stellar-sdk';
import {
  PvpEscrowClient,
  SorobanRpc,
  addressToScVal,
  derivePotView,
  potViewForPlayer,
  type OnChainPot,
  type PlayerPotView,
  type PotView,
  type Submission,
} from '@lyricsflip-toolkit/sdk';
import type { Api } from './api';
import { PVP_ESCROW_CONTRACT_ID, SOROBAN_RPC_URL, assertTestNetwork } from './config';

/**
 * Client-side escape hatch for staked pots (issues #118, #119).
 *
 * Everything here talks only to Soroban RPC — never the game server — so a
 * player can read their pot, check their stake-token balance, and reclaim a
 * stake past its deadline even when the game server is down or unresponsive.
 */

export interface EscrowContext {
  rpc: SorobanRpc;
  client: PvpEscrowClient;
  contractId: string;
  rpcUrl: string;
}

/** Thrown when the escrow contract / RPC endpoint is not configured. */
export class EscrowUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EscrowUnavailableError';
  }
}

/**
 * Builds an {@link EscrowContext} from configuration, falling back to the
 * server-advertised RPC URL only when `EXPO_PUBLIC_SOROBAN_RPC_URL` is unset.
 * The contract id must be configured; there is no safe default.
 */
export async function getEscrowContext(api: Api): Promise<EscrowContext> {
  if (!PVP_ESCROW_CONTRACT_ID) {
    throw new EscrowUnavailableError(
      'Escrow contract is not configured. Set EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID to the deployed ' +
        'pvp-escrow contract id for your testnet deployment (see apps/mobile/.env.example).',
    );
  }

  let rpcUrl = SOROBAN_RPC_URL;
  let networkPassphrase = process.env.EXPO_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? '';

  if (!rpcUrl || !networkPassphrase) {
    // Only needed when the env config is incomplete; requires the server.
    const info = await api.faucet.info().catch(() => null);
    if (!info) {
      throw new EscrowUnavailableError(
        'Could not reach Soroban RPC to reclaim your stake. Please try again later.',
      );
    }
    rpcUrl = rpcUrl || info.rpcUrl || '';
    networkPassphrase = networkPassphrase || info.networkPassphrase || '';
  }

  if (!rpcUrl || !networkPassphrase) {
    throw new EscrowUnavailableError('Soroban RPC is not available on this server.');
  }
  assertTestNetwork(networkPassphrase);

  const rpc = new SorobanRpc({ rpcUrl, networkPassphrase });
  const client = new PvpEscrowClient(rpc, PVP_ESCROW_CONTRACT_ID);
  return { rpc, rpcUrl, client, contractId: PVP_ESCROW_CONTRACT_ID };
}

/** Reads a pot straight from the contract; `null` if none exists for `potId`. */
export async function readPot(api: Api, potId: string): Promise<OnChainPot | null> {
  const { client } = await getEscrowContext(api);
  return client.getPot(potId);
}

/** True once the pot's `deadline_ledger` has passed relative to `latestLedger`. */
export function isPotPastDeadline(pot: OnChainPot, latestLedger: number): boolean {
  return latestLedger > pot.deadlineLedger;
}

export interface PotSnapshot {
  pot: OnChainPot | null;
  pastDeadline: boolean;
  latestLedger: number | null;
  /** Derived per-player view; `null` until the pot and ledger are both known. */
  view: PotView | null;
}

/** Reads a pot and whether its deadline has passed, in a single RPC context. */
export async function getPotSnapshot(api: Api, potId: string): Promise<PotSnapshot> {
  const { rpc, client } = await getEscrowContext(api);
  const pot = await client.getPot(potId);
  let latestLedger: number | null = null;
  try {
    latestLedger = (await rpc.server.getLatestLedger()).sequence;
  } catch {
    latestLedger = null;
  }
  const pastDeadline = pot !== null && latestLedger !== null && isPotPastDeadline(pot, latestLedger);
  const view = pot !== null && latestLedger !== null ? derivePotView(pot, latestLedger) : null;
  return { pot, pastDeadline, latestLedger, view };
}

/** Returns the derived view for the wallet's address, or `null` if unavailable. */
export function walletPotView(snapshot: PotSnapshot | null, player: string): PlayerPotView | null {
  return snapshot?.view ? potViewForPlayer(snapshot.view, player) : null;
}

/** Reads the player's balance of the stake token, in stroops. */
export async function getStakeTokenBalance(
  api: Api,
  player: string,
  tokenAddress?: string,
): Promise<bigint> {
  const { rpc, client } = await getEscrowContext(api);
  const tokens = tokenAddress ? [tokenAddress] : (await client.getConfig()).tokens;
  if (tokens.length !== 1) throw new EscrowUnavailableError('Specify the stake token for this pot.');
  const token = tokens[0];
  const raw = await rpc.read(token, 'balance', [addressToScVal(player)]);
  return toBigInt(raw);
}

/** True when `balance` covers `stakeAmount` (both in stroops). */
export function hasEnoughStake(balance: bigint, stakeAmount: bigint): boolean {
  return balance >= stakeAmount;
}

/**
 * Builds, validates and submits `claim_refund(potId, player)` from the device
 * wallet, directly to Soroban RPC. The built transaction is validated with
 * {@link PvpEscrowClient.assertIsClaimRefund} before it is signed (same pattern
 * as the stake flow, #114/#118).
 */
export async function claimRefund(
  api: Api,
  wallet: Keypair,
  potId: string,
): Promise<Submission> {
  const { rpc, client } = await getEscrowContext(api);
  const player = wallet.publicKey();
  const transaction = await client.buildClaimRefund(potId, player);
  client.assertIsClaimRefund(transaction, potId, player);
  return rpc.signAndSubmit(transaction, [wallet]);
}

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (typeof value === 'string') return BigInt(value);
  throw new EscrowUnavailableError('Unexpected token balance format from the network.');
}