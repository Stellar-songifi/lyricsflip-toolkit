import { hasEnoughStake, isPotPastDeadline } from '../src/lib/escrow';
import type { OnChainPot } from '@lyricsflip-toolkit/sdk';

function pot(deadlineLedger: number): OnChainPot {
  return {
    playerA: 'G...A',
    playerB: 'G...B',
    stakeAmount: '100',
    playerAStaked: true,
    playerBStaked: true,
    status: 'staked',
    deadlineLedger,
  };
}

describe('isPotPastDeadline', () => {
  it('is true once the latest ledger is past the deadline', () => {
    expect(isPotPastDeadline(pot(10), 11)).toBe(true);
  });

  it('is false at or before the deadline', () => {
    expect(isPotPastDeadline(pot(10), 10)).toBe(false);
    expect(isPotPastDeadline(pot(10), 9)).toBe(false);
  });
});

describe('hasEnoughStake', () => {
  it('is true when the balance covers the stake', () => {
    expect(hasEnoughStake(100n, 100n)).toBe(true);
    expect(hasEnoughStake(150n, 100n)).toBe(true);
  });

  it('is false when the balance is short', () => {
    expect(hasEnoughStake(99n, 100n)).toBe(false);
    expect(hasEnoughStake(0n, 1n)).toBe(false);
  });
});