import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc as stellarRpc,
  xdr,
} from '@stellar/stellar-sdk';
import { SorobanRpc } from './soroban-rpc';

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
/** Nothing listens on port 1, so connections are refused. */
const DEAD = 'http://127.0.0.1:1';

/** A minimal RPC node: answers each method with `answer(method)`. */
async function startNode(answer: (method: string) => { status?: number; body?: object }) {
  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const { id, method } = JSON.parse(raw);
      calls.push(method);
      const { status = 200, body = {} } = answer(method);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const retval = xdr.ScVal.scvU32(7).toXDR('base64');

const healthy = (method: string) => ({
  body: {
    result: {
      getFeeStats: { sorobanInclusionFee: { p90: '200' } },
      simulateTransaction: {
        latestLedger: 1,
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder().build().toXDR('base64'),
        results: [{ auth: [], xdr: retval }],
      },
      sendTransaction: { status: 'PENDING', hash: 'x', latestLedger: 1, latestLedgerCloseTime: '1' },
    }[method],
  },
});

function signed() {
  const signer = Keypair.random();
  const transaction = new TransactionBuilder(new Account(signer.publicKey(), '0'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.manageData({ name: 'noop', value: 'x' }))
    .setTimeout(60)
    .build();
  transaction.sign(signer);
  return transaction;
}

describe('SorobanRpc failover (#88)', () => {
  let node: Awaited<ReturnType<typeof startNode>>;
  const nodes: Array<{ close(): Promise<void> }> = [];
  const start = async (answer: Parameters<typeof startNode>[0]) => {
    const started = await startNode(answer);
    nodes.push(started);
    return started;
  };
  const client = (rpcUrl: string[]) =>
    new SorobanRpc({ rpcUrl, networkPassphrase: Networks.TESTNET, httpTimeoutMs: 1_000 });

  beforeEach(async () => {
    node = await start(healthy);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(nodes.splice(0).map((n) => n.close()));
  });

  it('builds and reads through the healthy endpoint when the first is dead', async () => {
    const rpc = client([DEAD, node.url]);

    await expect(rpc.read(CONTRACT, 'get_config', [])).resolves.toBe(7);
    const built = await rpc.buildInvocation(
      new Account(Keypair.random().publicKey(), '0'),
      CONTRACT,
      'get_config',
      [],
    );

    expect(built.operations).toHaveLength(1);
    expect(node.calls).toEqual(expect.arrayContaining(['simulateTransaction', 'getFeeStats']));
  });

  it('submits through the healthy endpoint and honours a per-call pollAttempts', async () => {
    const rpc = client([DEAD, node.url]);
    const poll = jest
      .spyOn(stellarRpc.Server.prototype, 'pollTransaction')
      .mockResolvedValue({ status: 'SUCCESS', ledger: 9 } as never);

    const result = await rpc.submit(signed(), 90);

    expect(result.status).toBe('confirmed');
    expect(node.calls).toContain('sendTransaction');
    expect(poll).toHaveBeenCalledWith(result.hash, expect.objectContaining({ attempts: 90 }));
  });

  it.each([503, 429])('moves on from an HTTP %i and skips that endpoint while it cools down', async (status) => {
    const failing = await start(() => ({ status }));
    const rpc = client([failing.url, node.url]);

    await rpc.read(CONTRACT, 'get_config', []);
    await rpc.read(CONTRACT, 'get_config', []);

    expect(failing.calls).toHaveLength(1);
    expect(node.calls).toHaveLength(2);
  });

  it('does not fail over when a node answers with an error', async () => {
    const refusing = await start(() => ({ body: { error: { code: -32600, message: 'bad request' } } }));
    const rpc = client([refusing.url, node.url]);

    await expect(rpc.read(CONTRACT, 'get_config', [])).rejects.toMatchObject({ code: -32600 });
    expect(node.calls).toHaveLength(0);
  });

  it('never reports failed when a silent endpoint may have accepted the transaction', async () => {
    const silent = await start(() => ({ status: 504 }));
    const rejecting = await start(() => ({
      body: { result: { status: 'TRY_AGAIN_LATER', hash: 'x' } },
    }));
    const rpc = new SorobanRpc({
      rpcUrl: [silent.url, rejecting.url],
      networkPassphrase: Networks.TESTNET,
      tryAgainAttempts: 0,
    });
    jest
      .spyOn(stellarRpc.Server.prototype, 'pollTransaction')
      .mockResolvedValue({ status: 'NOT_FOUND' } as never);

    const tx = signed();
    const hash = Buffer.from(tx.hash()).toString('hex');
    await expect(rpc.submit(tx)).resolves.toMatchObject({ status: 'pending', hash });
    const restarted = client([rejecting.url]);
    const lookup = jest.spyOn(stellarRpc.Server.prototype, 'getTransaction')
      .mockResolvedValue({ status: 'SUCCESS', ledger: 7 } as never);
    await expect(restarted.lookup(hash)).resolves.toMatchObject({ status: 'confirmed', hash });
    expect(lookup).toHaveBeenCalledWith(hash);
    expect(rejecting.calls.filter((method) => method === 'sendTransaction')).toHaveLength(1);
  });

  it('is pending, not failed, when every endpoint is down', async () => {
    const rpc = client([DEAD, 'http://127.0.0.1:2']);
    await expect(rpc.submit(signed())).resolves.toMatchObject({ status: 'pending' });
  });

  it('refuses an empty endpoint list', () => {
    expect(() => client([])).toThrow(/at least one/);
  });
});

describe('RPC observations and cancellation', () => {
  it('reports cooldown, switch and recovery without leaking URLs', async () => {
    const events: string[] = [];
    const rpc = new SorobanRpc({
      rpcUrl: ['https://a.example', 'https://b.example'],
      networkPassphrase: Networks.TESTNET,
      endpointCooldownMs: 0,
      onEndpointCooldown: ({ endpoint }) => events.push('down ' + endpoint),
      onEndpointSwitch: ({ from, to }) => events.push(from + ' to ' + to),
      onEndpointRecovery: ({ endpoint }) => {
        events.push('up ' + endpoint);
        throw new Error('observer failure');
      },
    });
    const request = jest.fn().mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(1);
    await rpc.withFailover(request);
    await expect(rpc.withFailover(request)).resolves.toBe(1);
    expect(events).toEqual(['down 0', '0 to 1', 'up 0']);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('stops confirmation and allows a later lookup of the same hash', async () => {
    const rpc = new SorobanRpc({ rpcUrl: DEAD, networkPassphrase: Networks.TESTNET });
    const controller = new AbortController();
    const lookup = jest.spyOn(rpc, 'lookup').mockImplementationOnce(async (hash) => {
      controller.abort();
      return { hash, status: 'pending' };
    }).mockResolvedValue({ hash: 'tx', status: 'confirmed' });
    await expect(rpc.waitFor('tx', { signal: controller.signal })).resolves.toEqual({
      hash: 'tx', status: 'pending', cancelled: true,
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    await expect(rpc.lookup('tx')).resolves.toMatchObject({ status: 'confirmed' });
  });
});
