import { Account, Keypair, Networks, SorobanDataBuilder, xdr } from '@stellar/stellar-sdk';
import { SorobanRpc, SorobanRpcOptions } from './soroban-rpc';

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function setup(options: Partial<SorobanRpcOptions> = {}) {
  const logger = { warn: jest.fn() };
  const client = new SorobanRpc({
    rpcUrl: 'http://localhost:1',
    networkPassphrase: Networks.TESTNET,
    logger,
    ...options,
  });
  const feeStats = jest.spyOn(client.server, 'getFeeStats');
  const good = (p90: string) => feeStats.mockResolvedValueOnce({ sorobanInclusionFee: { p90 } } as never);
  jest.spyOn(client.server, 'simulateTransaction').mockResolvedValue({
    _parsed: true,
    transactionData: new SorobanDataBuilder(),
    minResourceFee: '0',
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  } as never);
  jest.spyOn(client.server, 'getAccount').mockImplementation(async (id: string) => new Account(id, '1'));
  const send = jest.spyOn(client.server, 'sendTransaction').mockRejectedValue(new Error('offline'));
  const build = () =>
    client.buildInvocation(new Account(Keypair.random().publicKey(), '1'), CONTRACT, 'refund', []);
  return { client, logger, feeStats, good, send, build };
}

describe('inclusion fee fallback (#84)', () => {
  it('logs and uses the floor when getFeeStats fails and nothing is cached', async () => {
    const { client, logger, feeStats, build } = setup();
    feeStats.mockRejectedValue(new Error('rpc blip'));

    const transaction = await build();

    expect(transaction.fee).toBe('100');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/rpc blip.*100 stroops/));
    await expect(client.submit(transaction)).resolves.toMatchObject({
      status: 'pending',
      feeFallback: { source: 'floor', fee: '100' },
    });
  });

  it.each(['failure', '0', '-5'])('logs and reuses the last good fee after a %s', async (bad) => {
    const { logger, feeStats, good, build } = setup();
    good('5000');
    expect((await build()).fee).toBe('5000');
    expect(logger.warn).not.toHaveBeenCalled();

    if (bad === 'failure') feeStats.mockRejectedValueOnce(new Error('rpc blip'));
    else good(bad);

    expect((await build()).fee).toBe('5000');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('5000 stroops'));
  });

  it('reports the fallback on a sequenced submission and a fee-bump', async () => {
    const { client, feeStats, send, build } = setup();
    feeStats.mockRejectedValue(new Error('rpc blip'));

    const sequenced = await client.submitSequenced(Keypair.random(), build);
    const bumped = client.sponsorFee(await build(), Keypair.random()).transaction;

    expect(sequenced.feeFallback?.source).toBe('floor');
    expect((await client.submit(bumped)).feeFallback?.source).toBe('floor');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('lets onFeeFallback abort before anything is submitted', async () => {
    const { client, feeStats, send, build } = setup({
      onFeeFallback: () => {
        throw new Error('retry later');
      },
    });
    feeStats.mockRejectedValue(new Error('rpc blip'));

    await expect(client.submitSequenced(Keypair.random(), build)).rejects.toThrow('retry later');
    expect(send).not.toHaveBeenCalled();
  });
});
