import { Account, Asset, Contract, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { randomUUID } from 'crypto';
import { hasEnoughStake, isPotPastDeadline } from '../src/lib/escrow';
import { InvalidStakeEnvelopeError, PvpEscrowClient, SorobanRpc, addressToScVal, potIdToScVal } from '@lyricsflip-toolkit/sdk';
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

const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function stakeEnvelope(
  player: string,
  potId: string,
  { contract = CONTRACT_ID, fn = 'stake' }: { contract?: string; fn?: string } = {},
) {
  const builder = new TransactionBuilder(new Account(player, '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  });
  builder.addOperation(new Contract(contract).call(fn, potIdToScVal(potId), addressToScVal(player)));
  return builder.setTimeout(60).build();
}

describe('assertIsStake rejects tampered transactions before signing', () => {
  const rpc = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: Networks.TESTNET });
  const client = new PvpEscrowClient(rpc, CONTRACT_ID);
  const potId = randomUUID();
  const player = Keypair.random().publicKey();

  it('accepts a correctly built stake envelope', () => {
    const tx = stakeEnvelope(player, potId);
    expect(() => client.assertIsStake(tx, potId, player)).not.toThrow();
  });

  it('rejects a stake with the wrong amount (different pot)', () => {
    const tamperedPot = randomUUID();
    const tx = stakeEnvelope(player, tamperedPot);
    expect(() => client.assertIsStake(tx, potId, player)).toThrow(InvalidStakeEnvelopeError);
  });

  it('rejects a stake targeting a different contract', () => {
    const otherContract = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
    const tx = stakeEnvelope(player, potId, { contract: otherContract });
    expect(() => client.assertIsStake(tx, potId, player)).toThrow(InvalidStakeEnvelopeError);
  });

  it('rejects a transaction with an extra payment operation smuggled in', () => {
    const builder = new TransactionBuilder(new Account(player, '1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    });
    builder.addOperation(new Contract(CONTRACT_ID).call('stake', potIdToScVal(potId), addressToScVal(player)));
    builder.addOperation(
      Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }),
    );
    const tx = builder.setTimeout(60).build();
    expect(() => client.assertIsStake(tx, potId, player)).toThrow(InvalidStakeEnvelopeError);
  });

  it('rejects a non-stake contract call', () => {
    const tx = stakeEnvelope(player, potId, { fn: 'claim_refund' });
    expect(() => client.assertIsStake(tx, potId, player)).toThrow(InvalidStakeEnvelopeError);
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