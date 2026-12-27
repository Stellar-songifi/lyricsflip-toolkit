import { Networks } from '@stellar/stellar-sdk';

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

export const API_TIMEOUT_MS = process.env.EXPO_PUBLIC_API_TIMEOUT_MS
  ? Number(process.env.EXPO_PUBLIC_API_TIMEOUT_MS)
  : 30_000;

export const NETWORK_PASSPHRASE =
  process.env.EXPO_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;

/** Empty string disables friendbot funding, e.g. when the server sponsors stake fees (#60). */
export const FRIENDBOT_URL = process.env.EXPO_PUBLIC_FRIENDBOT_URL ?? 'https://friendbot.stellar.org';

/**
 * The deployed `pvp-escrow` contract id. The mobile app reads pots and builds
 * `claim_refund` straight against this contract + Soroban RPC (issue #118), so
 * a player can recover a stake even when the game server is unavailable.
 */
export const PVP_ESCROW_CONTRACT_ID = process.env.EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID ?? '';

/**
 * Soroban RPC endpoint used to read pots and submit `claim_refund` directly
 * (issue #118). When unset, the app falls back to the RPC URL advertised by the
 * game server's faucet endpoint — but setting it explicitly lets a player
 * recover a stake even while the game server is offline.
 */
export const SOROBAN_RPC_URL = process.env.EXPO_PUBLIC_SOROBAN_RPC_URL ?? '';

/**
 * The app's wallet is a key on the device (see docs/wallet-spike.md). That is
 * only acceptable for a free testnet token, so every other network is refused.
 */
export const ALLOWED_PASSPHRASES = new Set<string>([Networks.TESTNET, 'Standalone Network ; February 2017']);

export function assertTestNetwork(passphrase: string): void {
  if (!ALLOWED_PASSPHRASES.has(passphrase)) {
    throw new Error(`This app only signs on test networks, not "${passphrase}"`);
  }
}
