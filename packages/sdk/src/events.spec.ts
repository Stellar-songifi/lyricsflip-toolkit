import { Address, Keypair, StrKey, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { EventDecodeError, decodePvpEscrowEvents } from './events';
import { PvpEscrowClient } from './pvp-escrow-client';
import { SorobanRpc } from './soroban-rpc';

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const POT_ID = '00112233-4455-6677-8899-aabbccddeeff';
const ALICE = Keypair.random().publicKey();
const BOB = Keypair.random().publicKey();

const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
const address = (value: string) => new Address(value).toScVal();
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const sessionId = xdr.ScVal.scvBytes(Uint8Array.from(Buffer.from(POT_ID.replace(/-/g, ''), 'hex')));

/** An event as `#[contractevent]` encodes it: data is a map with sorted symbol keys. */
function event(name: string, topic: xdr.ScVal, data: Record<string, xdr.ScVal>, contract = CONTRACT) {
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(contract)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: [symbol(name), topic],
        data: xdr.ScVal.scvMap(
          Object.keys(data)
            .sort()
            .map((key) => new xdr.ScMapEntry({ key: symbol(key), val: data[key] })),
        ),
      }),
    ),
  });
}

/** A successful `getTransaction` result, with the meta round-tripped through XDR. */
function result(events: xdr.ContractEvent[]): rpc.Api.GetTransactionResponse {
  const meta = xdr.TransactionMeta.v4(
    new xdr.TransactionMetaV4({
      ext: xdr.ExtensionPoint.v0(),
      txChangesBefore: [],
      operations: [new xdr.OperationMetaV2({ ext: xdr.ExtensionPoint.v0(), changes: [], events })],
      txChangesAfter: [],
      sorobanMeta: null,
      events: [],
      diagnosticEvents: [],
    }),
  );
  return {
    status: rpc.Api.GetTransactionStatus.SUCCESS,
    ledger: 7,
    resultMetaXdr: xdr.TransactionMeta.fromXDR(meta.toXDR('base64'), 'base64'),
  } as unknown as rpc.Api.GetTransactionResponse;
}

const resolved = (feeRecipient: xdr.ScVal = address(BOB), contract = CONTRACT) =>
  event(
    'resolved',
    sessionId,
    { winner: address(ALICE), payout: i128(190n), fee: i128(10n), fee_recipient: feeRecipient },
    contract,
  );

const expectedResolved = {
  type: 'Resolved',
  sessionId: POT_ID,
  winner: ALICE,
  payout: '190',
  fee: '10',
  feeRecipient: BOB,
};

describe('decodePvpEscrowEvents', () => {
  it.each([
    [
      'PotOpened',
      event('pot_opened', sessionId, {
        player_a: address(ALICE),
        player_b: address(BOB),
        token: address(TOKEN),
        stake_amount: i128(100n),
        deadline_ledger: xdr.ScVal.scvU32(1234),
      }),
      { sessionId: POT_ID, playerA: ALICE, playerB: BOB, token: TOKEN, stakeAmount: '100', deadlineLedger: 1234 },
    ],
    [
      'Staked',
      event('staked', sessionId, { player: address(ALICE), stake_amount: i128(100n) }),
      { sessionId: POT_ID, player: ALICE, stakeAmount: '100' },
    ],
    ['Resolved', resolved(), expectedResolved],
    [
      'Refunded',
      event('refunded', sessionId, { player_a_amount: i128(100n), player_b_amount: i128(0n) }),
      { sessionId: POT_ID, playerAAmount: '100', playerBAmount: '0' },
    ],
    [
      'Claimed',
      event('claimed', sessionId, { player: address(BOB), amount: i128(100n) }),
      { sessionId: POT_ID, player: BOB, amount: '100' },
    ],
    [
      'RoleChanged',
      event('role_changed', symbol('resolver'), { address: address(ALICE) }),
      { role: 'resolver', address: ALICE },
    ],
  ])('decodes %s', (type, fixture, fields) => {
    expect(decodePvpEscrowEvents(result([fixture]), CONTRACT)).toEqual([{ type, ...fields }]);
  });

  it('decodes a missing fee recipient as null', () => {
    const [decoded] = decodePvpEscrowEvents(result([resolved(xdr.ScVal.scvVoid())]));
    expect(decoded).toMatchObject({ type: 'Resolved', feeRecipient: null });
  });

  it('skips other events and other contracts', () => {
    const events = [event('transfer', address(ALICE), {}), resolved(address(BOB), TOKEN), resolved()];
    expect(decodePvpEscrowEvents(result(events), CONTRACT)).toEqual([expectedResolved]);
  });

  it('rejects a known event with the wrong fields', () => {
    const broken = event('staked', sessionId, { player: address(ALICE) });
    expect(() => decodePvpEscrowEvents(result([broken]))).toThrow(/stake_amount/);
  });

  it('identifies the index and name of a malformed second known event', () => {
    // Index 0: a valid resolved event. Index 1: a staked event missing stake_amount.
    const good = resolved();
    const broken = event('staked', sessionId, { player: address(ALICE) });
    let caught: unknown;
    try {
      decodePvpEscrowEvents(result([good, broken]));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EventDecodeError);
    const err = caught as EventDecodeError;
    expect(err.eventIndex).toBe(1);
    expect(err.eventName).toBe('staked');
    expect(err.message).toMatch(/stake_amount/);
  });

  it('skips a token transfer without disturbing surrounding event order', () => {
    // token transfer (unknown name) sits between two valid pvp-escrow events
    const transfer = event('transfer', address(ALICE), {});
    const staked = event('staked', sessionId, { player: address(ALICE), stake_amount: i128(100n) });
    const claimed = event('claimed', sessionId, { player: address(BOB), amount: i128(100n) });
    const decoded = decodePvpEscrowEvents(result([staked, transfer, claimed]), CONTRACT);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toMatchObject({ type: 'Staked' });
    expect(decoded[1]).toMatchObject({ type: 'Claimed' });
  });
});

describe('events on a submission', () => {
  const client = () => {
    const sorobanRpc = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: 'test' });
    jest.spyOn(sorobanRpc.server, 'pollTransaction').mockResolvedValue(result([resolved()]) as never);
    const getTransaction = jest.spyOn(sorobanRpc.server, 'getTransaction').mockResolvedValue(result([resolved()]));
    return { sorobanRpc, getTransaction, escrow: new PvpEscrowClient(sorobanRpc, CONTRACT) };
  };

  it('are decoded only when asked for, with no extra request', async () => {
    const { sorobanRpc, getTransaction } = client();
    expect(await sorobanRpc.waitFor('a')).not.toHaveProperty('events');
    expect((await sorobanRpc.waitFor('a', { eventsFrom: CONTRACT })).events).toEqual([expectedResolved]);
    expect(getTransaction).not.toHaveBeenCalled();
  });

  it('can be fetched by transaction hash', async () => {
    const { escrow, getTransaction } = client();
    expect(await escrow.getEvents('a'.repeat(64))).toEqual([expectedResolved]);
    expect(getTransaction).toHaveBeenCalledTimes(1);
  });
});
