import { Account, Asset, Contract, Keypair, Networks, Operation, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { randomUUID } from 'crypto';
import {
  type EscrowReadiness,
  InvalidClaimRefundEnvelopeError,
  InvalidStakeEnvelopeError,
  PvpEscrowClient,
  PvpEscrowError,
  addressToScVal,
  derivePotView,
  isContractError,
  potIdToScVal,
  potViewForPlayer,
  type OnChainPot,
} from './pvp-escrow-client';
import { SimulationError, SorobanRpc } from './soroban-rpc';

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const OTHER_CONTRACT = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';

function envelope(build: (b: TransactionBuilder) => TransactionBuilder, source = Keypair.random().publicKey()) {
  const builder = new TransactionBuilder(new Account(source, '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  });
  return build(builder).setTimeout(60).build();
}

describe('PvpEscrowClient', () => {
  const rpc = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: Networks.TESTNET });
  const client = new PvpEscrowClient(rpc, CONTRACT);
  const potId = randomUUID();
  const player = Keypair.random().publicKey();
  const stakeCall = (contract = CONTRACT, fn = 'stake', pot = potId, who = player) =>
    new Contract(contract).call(fn, potIdToScVal(pot), addressToScVal(who));

  describe('assertIsStake', () => {
    it('accepts exactly the stake it would have issued', () => {
      const tx = envelope((b) => b.addOperation(stakeCall()));
      expect(() => client.assertIsStake(tx, potId, player)).not.toThrow();
    });

    it.each([
      ['a different contract', () => stakeCall(OTHER_CONTRACT)],
      ['a different function', () => stakeCall(CONTRACT, 'claim_refund')],
      ['a different pot', () => stakeCall(CONTRACT, 'stake', randomUUID())],
      ['a different player', () => stakeCall(CONTRACT, 'stake', potId, Keypair.random().publicKey())],
    ])('rejects %s', (_, op) => {
      const tx = envelope((b) => b.addOperation(op()));
      expect(() => client.assertIsStake(tx, potId, player)).toThrow(InvalidStakeEnvelopeError);
    });

    it('rejects extra operations riding along', () => {
      const tx = envelope((b) =>
        b
          .addOperation(stakeCall())
          .addOperation(
            Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }),
          ),
      );
      expect(() => client.assertIsStake(tx, potId, player)).toThrow(/exactly one operation/);
    });

    it('rejects an operation that is not a contract call', () => {
      const tx = envelope((b) =>
        b.addOperation(Operation.bumpSequence({ bumpTo: '10' })),
      );
      expect(() => client.assertIsStake(tx, potId, player)).toThrow(/not a contract invocation/);
    });
  });

  describe('assertIsClaimRefund', () => {
    const claimCall = (contract = CONTRACT, pot = potId, who = player) =>
      new Contract(contract).call('claim_refund', potIdToScVal(pot), addressToScVal(who));

    it('accepts exactly the claim_refund it would have issued', () => {
      const tx = envelope((b) => b.addOperation(claimCall()));
      expect(() => client.assertIsClaimRefund(tx, potId, player)).not.toThrow();
    });

    it.each([
      ['a different contract', () => claimCall(OTHER_CONTRACT)],
      ['a different pot', () => claimCall(CONTRACT, randomUUID())],
      ['a different player', () => claimCall(CONTRACT, potId, Keypair.random().publicKey())],
    ])('rejects %s', (_, op) => {
      const tx = envelope((b) => b.addOperation(op()));
      expect(() => client.assertIsClaimRefund(tx, potId, player)).toThrow(InvalidClaimRefundEnvelopeError);
    });

    it('rejects a stake call masquerading as a claim', () => {
      const tx = envelope((b) => b.addOperation(stakeCall()));
      expect(() => client.assertIsClaimRefund(tx, potId, player)).toThrow(/different function/);
    });

    it('rejects extra operations riding along', () => {
      const tx = envelope((b) =>
        b
          .addOperation(claimCall())
          .addOperation(
            Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }),
          ),
      );
      expect(() => client.assertIsClaimRefund(tx, potId, player)).toThrow(/exactly one operation/);
    });

    it('round-trips the claim built by buildClaimRefund', async () => {
      const built = envelope((b) => b.addOperation(claimCall()));
      const buildInvocation = jest.spyOn(rpc, 'buildInvocation').mockResolvedValue(built);
      const tx = await client.buildClaimRefund(potId, player);
      expect(buildInvocation).toHaveBeenCalledWith(
        player,
        CONTRACT,
        'claim_refund',
        [potIdToScVal(potId), addressToScVal(player)],
        undefined,
      );
      expect(() => client.assertIsClaimRefund(tx, potId, player)).not.toThrow();
      expect(() => client.assertIsClaimRefund(tx, randomUUID(), player)).toThrow(InvalidClaimRefundEnvelopeError);
    });
  });

  describe('getPotTerms', () => {
    it('decodes the snapshot terms stored for a pot', async () => {
      const feeRecipient = Keypair.random().publicKey();
      const read = jest.spyOn(rpc, 'read').mockResolvedValue({
        version: 1,
        fee_bps: 250,
        fee_recipient: feeRecipient,
      });
      await expect(client.getPotTerms(potId)).resolves.toEqual({
        version: 1,
        feeBps: 250,
        feeRecipient,
      });
      expect(read).toHaveBeenCalledWith(CONTRACT, 'get_pot_terms', [potIdToScVal(potId)]);
      read.mockRestore();
    });

    it('reads legacy pots as version 0 with no fee recipient when the fee is off', async () => {
      const read = jest.spyOn(rpc, 'read').mockResolvedValue({
        version: 0,
        fee_bps: 0,
        fee_recipient: null,
      });
      await expect(client.getPotTerms(potId)).resolves.toEqual({
        version: 0,
        feeBps: 0,
        feeRecipient: null,
      });
      read.mockRestore();
    });
  });

  describe('derivePotView', () => {
    const playerA = 'G...A';
    const playerB = 'G...B';
    const basePot: OnChainPot = {
      playerA,
      playerB,
      token: 'C...TOKEN',
      stakeAmount: '500',
      playerAStaked: true,
      playerBStaked: true,
      status: 'staked',
      deadlineLedger: 100,
    };

    it('shows A returned and B remaining after A claims', () => {
      const view = derivePotView({ ...basePot, playerAStaked: false }, 101);
      expect(view.pastDeadline).toBe(true);
      expect(view.remainingPot).toBe('500');
      expect(view.fullyRefunded).toBe(false);
      expect(potViewForPlayer(view, playerA)).toMatchObject({
        depositState: 'returned',
        returnedAmount: '500',
        heldAmount: '0',
        claimable: false,
      });
      expect(potViewForPlayer(view, playerB)).toMatchObject({
        depositState: 'held',
        returnedAmount: '0',
        heldAmount: '500',
        claimable: true,
      });
    });

    it('does not infer who deposited from a closed refund', () => {
      const view = derivePotView(
        { ...basePot, playerAStaked: false, playerBStaked: false, status: 'refunded' },
        101,
      );
      expect(view.remainingPot).toBe('0');
      expect(view.fullyRefunded).toBe(true);
      for (const player of [playerA, playerB]) {
        expect(potViewForPlayer(view, player)).toMatchObject({
          depositState: 'refunded',
          returnedAmount: null,
          heldAmount: '0',
          claimable: false,
        });
      }
    });

    it('shows the same result regardless of claim order', () => {
      const bFirst = derivePotView({ ...basePot, playerBStaked: false }, 101);
      expect(potViewForPlayer(bFirst, playerA)).toMatchObject({ depositState: 'held' });
      expect(potViewForPlayer(bFirst, playerB)).toMatchObject({ depositState: 'returned' });
      const aFirst = derivePotView({ ...basePot, playerAStaked: false }, 101);
      expect(potViewForPlayer(aFirst, playerA)).toMatchObject({ depositState: 'returned' });
      expect(potViewForPlayer(aFirst, playerB)).toMatchObject({ depositState: 'held' });
    });

    it('does not allow claims before the deadline and keeps both deposits held', () => {
      const view = derivePotView(basePot, 100);
      expect(view.pastDeadline).toBe(false);
      expect(view.remainingPot).toBe('1000');
      expect(potViewForPlayer(view, playerA)?.claimable).toBe(false);
      expect(potViewForPlayer(view, playerB)?.claimable).toBe(false);
    });
  });

  describe('potIdToScVal', () => {
    it('encodes a UUID as its 16 raw bytes', () => {
      const value = potIdToScVal('00112233-4455-6677-8899-aabbccddeeff');
      const native = scValToNative(value);
      expect(native).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(native).toString('hex')).toBe('00112233445566778899aabbccddeeff');
    });

    it('rejects anything that is not a UUID', () => {
      expect(() => potIdToScVal('match-42')).toThrow(/not a UUID/);
      expect(() => potIdToScVal('0011')).toThrow(/not a UUID/);
    });
  });

  describe('isContractError', () => {
    /** A host `error` diagnostic event: topics `[error, SCError]`. */
    const errorEvent = (error: xdr.ScError) =>
      new xdr.DiagnosticEvent({
        inSuccessfulContractCall: false,
        event: new xdr.ContractEvent({
          ext: xdr.ExtensionPoint.v0(),
          contractId: null,
          type: xdr.ContractEventType.diagnostic,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: [xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(error)],
              data: xdr.ScVal.scvVoid(),
            }),
          ),
        }),
      });
    const contractError = (code: number) => errorEvent(xdr.ScError.sceContract(code));
    const hostError = errorEvent(xdr.ScError.sceBudget(xdr.ScErrorCode.scecExceededLimit));
    const failure = (message: string, events: xdr.DiagnosticEvent[]) =>
      new SimulationError('get_pot', CONTRACT, message, events);
    const logger = { warn: jest.fn() };
    beforeEach(() => logger.warn.mockClear());

    it('maps the deadline overflow contract error to code 22', () => {
      expect(PvpEscrowError.DeadlineOverflow).toBe(22);
      const err = failure('HostError', [contractError(PvpEscrowError.DeadlineOverflow)]);
      expect(isContractError(err, PvpEscrowError.DeadlineOverflow, logger)).toBe(true);
      expect(isContractError(err, PvpEscrowError.InvalidTimeout, logger)).toBe(false);
    });

    it('reads the code from the diagnostic events, whatever the message says', () => {
      const err = failure('reworded beyond recognition', [contractError(5)]);
      expect(isContractError(err, 5, logger)).toBe(true);
      expect(isContractError(err, 15, logger)).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('trusts the events over a message that disagrees', () => {
      expect(isContractError(failure('Error(Contract, #5)', [contractError(6)]), 5, logger)).toBe(false);
    });

    it('uses the error the call ended with, not one caught along the way', () => {
      expect(failure('x', [contractError(5), contractError(6)]).contractErrorCode).toBe(6);
      expect(failure('Error(Contract, #5)', [contractError(5), hostError]).contractErrorCode).toBeNull();
    });

    it('falls back to the message, loudly, when there are no events', () => {
      const err = failure('HostError: Error(Contract, #5)', []);
      expect(isContractError(err, 5, logger)).toBe(true);
      expect(isContractError(err, 15, logger)).toBe(false);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(isContractError(new Error('Error(Contract, #5)'), 5, logger)).toBe(false);
    });

    it('makes getPot and buildInvocation use the events of a real simulation', async () => {
      const server = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: Networks.TESTNET });
      jest.spyOn(server.server, 'getFeeStats').mockResolvedValue({ sorobanInclusionFee: { p90: '100' } } as never);
      jest.spyOn(server.server, 'simulateTransaction').mockResolvedValue({
        _parsed: true,
        error: 'opaque',
        events: [contractError(5)],
      } as never);
      const escrow = new PvpEscrowClient(server, CONTRACT);

      await expect(escrow.getPot(potId)).resolves.toBeNull();
      await expect(
        server.buildInvocation(new Account(player, '1'), CONTRACT, 'stake', []),
      ).rejects.toMatchObject({ name: 'SimulationError', contractErrorCode: 5 });
    });
  });
});

const TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const OTHER_TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const baseConfig = {
  admin: Keypair.random().publicKey(),
  resolver: Keypair.random().publicKey(),
  tokens: [TOKEN],
  feeBps: 0,
  feeRecipient: null,
};

describe('PvpEscrowClient.getReadiness', () => {
  function makeClient(isPaused: boolean | Error, config: typeof baseConfig | Error) {
    const sorobanRpc = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: Networks.TESTNET });
    const escrow = new PvpEscrowClient(sorobanRpc, CONTRACT);
    jest.spyOn(sorobanRpc, 'read').mockImplementation((_contractId, method) => {
      if (method === 'is_paused') {
        if (isPaused instanceof Error) return Promise.reject(isPaused);
        return Promise.resolve(isPaused);
      }
      // get_config
      if (config instanceof Error) return Promise.reject(config);
      // Return the raw shape getConfig() expects
      return Promise.resolve({
        admin: config.admin,
        resolver: config.resolver,
        tokens: config.tokens,
        fee_bps: config.feeBps,
        fee_recipient: config.feeRecipient,
      });
    });
    return escrow;
  }

  it('reports maintenance when the contract is paused', async () => {
    const escrow = makeClient(true, baseConfig);
    const result = await escrow.getReadiness(TOKEN);
    expect(result.status).toBe('maintenance');
    expect((result as Extract<EscrowReadiness, { status: 'maintenance' }>).config.tokens).toEqual([TOKEN]);
  });

  it('reports unsupported when the token is absent from the allowlist', async () => {
    const escrow = makeClient(false, baseConfig);
    const result = await escrow.getReadiness(OTHER_TOKEN);
    expect(result.status).toBe('unsupported');
    const r = result as Extract<EscrowReadiness, { status: 'unsupported' }>;
    expect(r.token).toBe(OTHER_TOKEN);
    expect(r.config.tokens).toEqual([TOKEN]);
  });

  it('reports ready when the contract is live and the token is accepted', async () => {
    const escrow = makeClient(false, baseConfig);
    const result = await escrow.getReadiness(TOKEN);
    expect(result.status).toBe('ready');
    expect((result as Extract<EscrowReadiness, { status: 'ready' }>).config.feeBps).toBe(0);
  });

  it('reports unknown when a read call fails, and carries the error', async () => {
    const cause = new Error('RPC timeout');
    const escrow = makeClient(cause, baseConfig);
    const result = await escrow.getReadiness(TOKEN);
    expect(result.status).toBe('unknown');
    expect((result as Extract<EscrowReadiness, { status: 'unknown' }>).error).toBe(cause);
  });

  it('submits no transaction', async () => {
    const sorobanRpc = new SorobanRpc({ rpcUrl: 'http://localhost:1', networkPassphrase: Networks.TESTNET });
    const escrow = new PvpEscrowClient(sorobanRpc, CONTRACT);
    jest.spyOn(sorobanRpc, 'read').mockResolvedValue(false);
    const send = jest.spyOn(sorobanRpc.server, 'sendTransaction');
    await escrow.getReadiness(TOKEN).catch(() => {/* getConfig will throw, that's fine */});
    expect(send).not.toHaveBeenCalled();
  });
});
