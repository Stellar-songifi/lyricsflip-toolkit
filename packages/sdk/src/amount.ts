/**
 * Token amounts in base units ("stroops"), carried as decimal strings.
 *
 * Amounts are never a JavaScript `number`: Soroban stores them as i128, and a
 * 7-decimal token overflows the 2^53 safe-integer range at ~900 million
 * tokens. Strings cross the database, the API and the network without losing
 * a stroop; convert to `bigint` for arithmetic.
 *
 * Ported from Stellar-songifi/Lyricsflip_server `src/stellar/amount.util.ts`.
 */
export type Stroops = string;

/** Decimal places of a Stellar classic asset (and of most Soroban tokens). */
export const TOKEN_DECIMALS = 7;
export const STROOPS_PER_TOKEN = 10n ** BigInt(TOKEN_DECIMALS);
export const I128_MAX = (1n << 127n) - 1n;
export const I128_MIN = -(1n << 127n);

/**
 * Largest precision the helpers accept. An i128 holds 38 full decimal digits,
 * so a larger scale could not represent even one whole token.
 */
export const MAX_TOKEN_DECIMALS = 38;

const STROOPS_PATTERN = /^-?\d+$/;
const DISPLAY_AMOUNT_PATTERN = /^(\d+)(?:\.(\d+))?$/;

/** Thrown for a malformed or out-of-range amount. */
export class InvalidAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAmountError';
  }
}

/** Parses a stroop string, rejecting anything that isn't a whole i128. */
export function toBigInt(stroops: Stroops): bigint {
  if (typeof stroops !== 'string' || !STROOPS_PATTERN.test(stroops)) {
    throw new InvalidAmountError(
      `Invalid stroop amount "${String(stroops)}": expected a whole number as a string`,
    );
  }
  const value = BigInt(stroops);
  if (value > I128_MAX || value < I128_MIN) {
    throw new InvalidAmountError(`Stroop amount "${stroops}" does not fit in an i128`);
  }
  return value;
}

/** Throws unless `decimals` is a whole number from 0 to {@link MAX_TOKEN_DECIMALS}. */
export function assertTokenDecimals(decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS) {
    throw new InvalidAmountError(
      `Invalid token precision "${String(decimals)}": expected a whole number from 0 to ${MAX_TOKEN_DECIMALS}`,
    );
  }
  return decimals;
}

/**
 * Converts a display amount into base units at the token's precision, on the
 * string itself so values like "0.1" survive exactly. `decimals` comes from
 * the token's metadata (the SEP-41 `decimals()` of the token contract); see
 * the README. More fractional digits than `decimals` throw rather than round,
 * so "1.255" at precision two is an error, not 125 or 126.
 */
export function toBaseUnits(displayAmount: string, decimals: number): Stroops {
  assertTokenDecimals(decimals);
  if (typeof displayAmount !== 'string') {
    throw new InvalidAmountError('Token amounts must be strings to avoid float rounding');
  }
  const trimmed = displayAmount.trim();
  const match = DISPLAY_AMOUNT_PATTERN.exec(trimmed);
  if (!match || (match[2] ?? '').length > decimals) {
    throw new InvalidAmountError(
      `Invalid token amount "${displayAmount}": expected a non-negative decimal with at most ${decimals} decimal places`,
    );
  }
  const [, whole, fraction = ''] = match;
  const value = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (value > I128_MAX) {
    throw new InvalidAmountError(`Token amount "${displayAmount}" is too large`);
  }
  return value.toString();
}

/**
 * Converts base units to a display string at the token's precision. A token
 * with decimals keeps at least one decimal ("10.0"); a zero-decimal token
 * shows whole numbers ("10").
 */
export function fromBaseUnits(units: Stroops, decimals: number): string {
  assertTokenDecimals(decimals);
  const value = toBigInt(units);
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const sign = negative ? '-' : '';
  if (decimals === 0) {
    return `${sign}${magnitude}`;
  }
  const scale = 10n ** BigInt(decimals);
  const whole = magnitude / scale;
  const fraction = (magnitude % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${sign}${whole}.${fraction || '0'}`;
}

/**
 * Converts a display amount ("10", "10.5", "0.0000001") into stroops at the
 * default seven decimals. Same as `toBaseUnits(displayAmount, TOKEN_DECIMALS)`.
 */
export function toStroops(displayAmount: string): Stroops {
  return toBaseUnits(displayAmount, TOKEN_DECIMALS);
}

/**
 * Converts stroops to a display string at the default seven decimals, keeping
 * at least one decimal ("10.0"). Same as `fromBaseUnits(stroops, TOKEN_DECIMALS)`.
 */
export function fromStroops(stroops: Stroops): string {
  return fromBaseUnits(stroops, TOKEN_DECIMALS);
}

export function addStroops(a: Stroops, b: Stroops): Stroops {
  return (toBigInt(a) + toBigInt(b)).toString();
}

export function multiplyStroops(a: Stroops, factor: number | bigint): Stroops {
  return (toBigInt(a) * BigInt(factor)).toString();
}

export function isAtLeast(a: Stroops, b: Stroops): boolean {
  return toBigInt(a) >= toBigInt(b);
}

/** Validates a stake and returns it normalised (no leading zeros). */
export function assertPositiveStroops(amount: Stroops, field = 'amount'): Stroops {
  const value = toBigInt(amount);
  if (value <= 0n) {
    throw new InvalidAmountError(`${field} must be greater than zero`);
  }
  return value.toString();
}

/**
 * Maximum stake the escrow contract accepts in a single pot.
 * Mirrors `MAX_STAKE_AMOUNT` in `contracts/pvp-escrow/src/lib.rs`:
 *   i128::MAX / 2
 */
export const MAX_STAKE_AMOUNT = I128_MAX / 2n;

/**
 * Parses and validates a stake amount for pot creation, matching the
 * contract's `open_pot` bound: 0 < amount <= MAX_STAKE_AMOUNT.
 * Returns a bigint for `nativeToScVal`. Does not affect generic conversions.
 */
export function parseStakeAmount(amount: Stroops | bigint, field = 'stakeAmount'): bigint {
  const value = typeof amount === 'bigint' ? amount : toBigInt(amount);
  if (value <= 0n) {
    throw new InvalidAmountError(`${field} must be greater than zero`);
  }
  if (value > MAX_STAKE_AMOUNT) {
    throw new InvalidAmountError(
      `${field} exceeds MAX_STAKE_AMOUNT (${MAX_STAKE_AMOUNT.toString()} stroops)`,
    );
  }
  return value;
}
