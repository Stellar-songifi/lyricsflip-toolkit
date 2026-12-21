import { Logger } from '@nestjs/common';
import type { EscrowReadiness, PvpEscrowClient } from '@lyricsflip-toolkit/server';

const log = new Logger('readiness');

/**
 * Checks whether the escrow contract can open a new match for `token`.
 *
 * Returns the {@link EscrowReadiness} snapshot — no transaction is submitted.
 * Call this before `propose()` to surface contract state to the player in
 * plain language:
 *
 * ```
 * const r = await checkReadiness(escrow, token);
 * if (r.status !== 'ready') throw new ServiceUnavailableException(statusMessage(r));
 * ```
 */
export async function checkReadiness(
  escrow: PvpEscrowClient,
  token: string,
): Promise<EscrowReadiness> {
  const readiness = await escrow.getReadiness(token);
  switch (readiness.status) {
    case 'ready':
      log.debug(`Escrow is ready (feeBps=${readiness.config.feeBps})`);
      break;
    case 'maintenance':
      log.warn('Escrow is paused — new matches are suspended until maintenance ends');
      break;
    case 'unsupported':
      log.warn(`Token ${readiness.token} is not on the escrow allowlist`);
      break;
    case 'unknown':
      log.error(`Escrow readiness check failed: ${(readiness.error as Error)?.message ?? readiness.error}`);
      break;
  }
  return readiness;
}

/**
 * A human-readable explanation of a non-ready state, suitable for an HTTP
 * error body or a player-facing notification.
 */
export function statusMessage(readiness: EscrowReadiness): string {
  switch (readiness.status) {
    case 'ready':
      return 'The escrow is ready.';
    case 'maintenance':
      return 'The escrow is under maintenance. Try again shortly.';
    case 'unsupported':
      return `Token ${readiness.token} is not supported by this escrow contract.`;
    case 'unknown':
      return 'Could not reach the contract. Try again later.';
  }
}
