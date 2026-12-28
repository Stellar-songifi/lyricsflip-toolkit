import {
  I128_MAX,
  InvalidAmountError,
  MAX_TOKEN_DECIMALS,
  TOKEN_DECIMALS,
  addStroops,
  assertPositiveStroops,
  assertTokenDecimals,
  fromBaseUnits,
  fromStroops,
  isAtLeast,
  multiplyStroops,
  toBaseUnits,
  toBigInt,
  toStroops,
} from './amount';

describe('amount', () => {
  it('scales display amounts by 10^7', () => {
    expect(toStroops('1')).toBe('10000000');
    expect(toStroops('10.5')).toBe('105000000');
    expect(toStroops('0.0000001')).toBe('1');
    expect(toStroops('0')).toBe('0');
  });

  it('converts decimals exactly, without floating-point drift', () => {
    expect(addStroops(toStroops('0.1'), toStroops('0.2'))).toBe(toStroops('0.3'));
  });

  it('keeps precision beyond the 2^53 safe-integer range', () => {
    const stroops = toStroops('9007199254.7407407');
    expect(stroops).toBe('90071992547407407');
    expect(String(Number(stroops))).not.toBe(stroops);
    expect(fromStroops(stroops)).toBe('9007199254.7407407');
  });

  it('rejects more than seven decimal places instead of truncating', () => {
    expect(() => toStroops('0.00000001')).toThrow(InvalidAmountError);
  });

  it('rejects negatives, blanks and non-numeric text', () => {
    for (const bad of ['-1', '', 'abc', '1.2.3', '1e7', '.5', '+1']) {
      expect(() => toStroops(bad)).toThrow(InvalidAmountError);
    }
  });

  it('rejects numbers so a float cannot be smuggled in', () => {
    expect(() => toStroops(10.5 as unknown as string)).toThrow(InvalidAmountError);
    expect(() => toBigInt(5 as unknown as string)).toThrow(InvalidAmountError);
  });

  it('rejects values outside the i128 range', () => {
    expect(() => toBigInt((I128_MAX + 1n).toString())).toThrow(InvalidAmountError);
    expect(toBigInt(I128_MAX.toString())).toBe(I128_MAX);
  });

  it('formats stroops for display', () => {
    expect(fromStroops('10000000')).toBe('1.0');
    expect(fromStroops('105000000')).toBe('10.5');
    expect(fromStroops('1')).toBe('0.0000001');
    expect(fromStroops('-5000000')).toBe('-0.5');
  });

  it('does stroop arithmetic on bigints', () => {
    expect(multiplyStroops('5000000', 2)).toBe('10000000');
    expect(isAtLeast('10', '9')).toBe(true);
    expect(isAtLeast('9', '10')).toBe(false);
  });

  it('requires stakes to be positive and normalises them', () => {
    expect(assertPositiveStroops('007')).toBe('7');
    expect(() => assertPositiveStroops('0')).toThrow(/greater than zero/);
    expect(() => assertPositiveStroops('-3')).toThrow(/greater than zero/);
  });

  describe('precision-aware helpers', () => {
    it('converts 1.25 to 125 at precision two and 12500000 at seven', () => {
      expect(toBaseUnits('1.25', 2)).toBe('125');
      expect(toBaseUnits('1.25', 7)).toBe('12500000');
      expect(toBaseUnits('1.25', TOKEN_DECIMALS)).toBe(toStroops('1.25'));
    });

    it('rejects excess fractional digits instead of rounding', () => {
      expect(() => toBaseUnits('1.255', 2)).toThrow(InvalidAmountError);
      expect(() => toBaseUnits('1.250', 2)).toThrow(InvalidAmountError);
      expect(() => toBaseUnits('0.5', 0)).toThrow(InvalidAmountError);
      expect(() => toBaseUnits('0.00000001', 7)).toThrow(InvalidAmountError);
      expect(() => toBaseUnits('1.255', 2)).toThrow('at most 2 decimal places');
    });

    it('handles zero-decimal and high-precision tokens', () => {
      expect(toBaseUnits('42', 0)).toBe('42');
      expect(fromBaseUnits('42', 0)).toBe('42');
      expect(toBaseUnits('1.000000000000000001', 18)).toBe('1000000000000000001');
      expect(fromBaseUnits('1000000000000000001', 18)).toBe('1.000000000000000001');
    });

    it('round-trips through fromBaseUnits at the same precision', () => {
      expect(fromBaseUnits('125', 2)).toBe('1.25');
      expect(fromBaseUnits('100', 2)).toBe('1.0');
      expect(fromBaseUnits('-5', 2)).toBe('-0.05');
      expect(fromBaseUnits('12500000', 7)).toBe(fromStroops('12500000'));
    });

    it('keeps the i128 bound at every precision', () => {
      expect(() => toBaseUnits(I128_MAX.toString(), 1)).toThrow('too large');
      expect(toBaseUnits(I128_MAX.toString(), 0)).toBe(I128_MAX.toString());
    });

    it('rejects an invalid precision', () => {
      for (const bad of [-1, 1.5, Number.NaN, MAX_TOKEN_DECIMALS + 1]) {
        expect(() => assertTokenDecimals(bad)).toThrow(InvalidAmountError);
        expect(() => toBaseUnits('1', bad)).toThrow(InvalidAmountError);
        expect(() => fromBaseUnits('1', bad)).toThrow(InvalidAmountError);
      }
      expect(assertTokenDecimals(MAX_TOKEN_DECIMALS)).toBe(MAX_TOKEN_DECIMALS);
    });
  });
});

import { parseStakeAmount, MAX_STAKE_AMOUNT } from './amount';

describe('parseStakeAmount (open_pot bound, shared with Rust)', () => {
  it('accepts one stroop', () => {
    expect(parseStakeAmount('1')).toBe(1n);
    expect(parseStakeAmount(1n)).toBe(1n);
  });

  it('accepts the maximum allowed stake', () => {
    expect(MAX_STAKE_AMOUNT).toBe((1n << 126n) - 1n);
    expect(parseStakeAmount(MAX_STAKE_AMOUNT)).toBe(MAX_STAKE_AMOUNT);
    expect(parseStakeAmount(MAX_STAKE_AMOUNT.toString())).toBe(MAX_STAKE_AMOUNT);
  });

  it('rejects zero', () => {
    expect(() => parseStakeAmount('0')).toThrow(InvalidAmountError);
    expect(() => parseStakeAmount(0n)).toThrow(InvalidAmountError);
  });

  it('rejects negatives', () => {
    expect(() => parseStakeAmount('-1')).toThrow(InvalidAmountError);
    expect(() => parseStakeAmount(-1n)).toThrow(InvalidAmountError);
  });

  it('rejects one above the maximum', () => {
    expect(() => parseStakeAmount(MAX_STAKE_AMOUNT + 1n)).toThrow(InvalidAmountError);
    expect(() => parseStakeAmount((MAX_STAKE_AMOUNT + 1n).toString())).toThrow(InvalidAmountError);
  });

  it('rejects malformed input', () => {
    expect(() => parseStakeAmount('abc')).toThrow(InvalidAmountError);
    expect(() => parseStakeAmount('1.5')).toThrow(InvalidAmountError);
  });
});
