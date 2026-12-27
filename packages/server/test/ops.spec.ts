import { randomUUID } from 'crypto';
import request from 'supertest';
import { Wager, WagerStatus } from '../src';
import { parseCommand } from '../src/cli/ops';
import { Harness, STAKE, createHarness, twoLinkedPlayers } from './harness';

describe('operator tooling for failed wagers (#57)', () => {
  let h: Harness;
  let server: any;
  beforeAll(async () => {
    h = await createHarness({
      reconcile: { enabled: false, maxAttempts: 2 },
      authorizeOperator: (req: any) => req.headers['x-operator'] ?? null,
    });
    server = h.app.getHttpServer();
  });
  afterAll(() => h.close());
  beforeEach(() => h.gateway.reset());

  /** A payout that never lands, until the wager gives up. */
  async function failedPayout() {
    const players = await twoLinkedPlayers(h);
    const wager = await h.wagers.create({
      matchId: randomUUID(),
      playerAId: players.alice.id,
      playerBId: players.bob.id,
      stakeAmount: STAKE,
    });
    await h.wagers.accept(wager.id, players.bob.id);
    await h.wagers.submitStake(wager.id, players.alice.id, null);
    await h.wagers.submitStake(wager.id, players.bob.id, null);
    h.gateway.inject('resolve', 'drop', 'drop');
    await h.wagers.settle(wager.id, { winnerId: players.alice.id });
    await h.wagers.reconcile(wager.id);
    const failed = await h.wagers.reconcile(wager.id);
    expect(failed.status).toBe(WagerStatus.FAILED);
    h.gateway.reset();
    return { ...players, wager: failed };
  }

  const act = (id: string, action: string, body: object, operator = 'olive') =>
    request(server).post(`/ops/wagers/${id}/${action}`).set('x-operator', operator).send(body);

  it('refuses players and anonymous requests', async () => {
    const { wager, alice } = await failedPayout();
    await request(server).get('/ops/wagers/failed').expect(403);
    await request(server).get('/ops/wagers/failed').set('x-player', alice.id).expect(403);
    await request(server).post(`/ops/wagers/${wager.id}/force-refund`).set('x-player', alice.id).send({ reason: 'x' }).expect(403);
    expect(await h.wagers.auditTrail(wager.id)).toEqual({ items: [], nextCursor: null });
  });

  it('lists failed wagers with the reason and the pot', async () => {
    const { wager } = await failedPayout();
    const list = await request(server).get('/ops/wagers/failed').set('x-operator', 'olive').expect(200);
    const entry = list.body.find((f: { wager: Wager }) => f.wager.id === wager.id);
    expect(entry.wager.failureReason).toMatch(/did not land/);
    expect(entry.pot).toMatchObject({ status: 'staked', playerAStaked: true, playerBStaked: true });
  });

  it('pages failed wagers in order and limits concurrent pot reads', async () => {
    for (let i = 0; i < 7; i++) await failedPayout();
    const expected = (await h.wagers.listFailed()).map(({ wager }) => wager.id);
    const read = h.gateway.getPot.bind(h.gateway);
    let active = 0;
    let peak = 0;
    const spy = jest.spyOn(h.gateway, 'getPot').mockImplementation(async (id) => {
      peak = Math.max(peak, ++active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return await read(id);
      } finally {
        active--;
      }
    });
    const page = (cursor?: string) =>
      request(server).get('/ops/wagers/failed').set('x-operator', 'olive').query({ limit: 6, cursor });
    try {
      const first = (await page().expect(200)).body;
      expect(first.items).toHaveLength(6);
      expect(first.nextCursor).toEqual(expect.any(String));
      expect(peak).toBe(5);
      const second = (await page(first.nextCursor).expect(200)).body;
      expect(second.nextCursor).toBeNull();
      expect([...first.items, ...second.items].map(({ wager }) => wager.id)).toEqual(expected);
      await page('invalid').expect(400);
    } finally {
      spy.mockRestore();
    }
  });

  it('retries the recorded settlement and audits who, what and why', async () => {
    const { wager } = await failedPayout();

    const res = await act(wager.id, 'retry-settlement', { reason: 'RPC is back' }).expect(200);

    expect(res.body).toMatchObject({ status: WagerStatus.WON, failureReason: null });
    const [row, ...rest] = (await h.wagers.auditTrail(wager.id)).items;
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      operatorId: 'olive',
      action: 'retry_settlement',
      outcome: 'applied',
      reason: 'RPC is back',
      details: { fromStatus: 'failed', pot: { status: 'staked' } },
    });
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it('refunds both stakes', async () => {
    const { wager } = await failedPayout();

    const res = await act(wager.id, 'force-refund', { reason: 'match was void' }).expect(200);

    expect(res.body).toMatchObject({ status: WagerStatus.REFUNDED, winnerId: null });
    expect((await h.gateway.getPot(wager.id))?.status).toBe('refunded');
  });

  it('marks a hand-settled pot only once the pot shows it', async () => {
    const { wager, alice } = await failedPayout();
    const body = { txHash: 'manual-tx', reason: 'resolved with the CLI' };

    await act(wager.id, 'mark-resolved', body).expect(409);
    await h.gateway.inner.resolve(wager.id, alice.address);
    const res = await act(wager.id, 'mark-resolved', body).expect(200);

    expect(res.body).toMatchObject({ status: WagerStatus.WON, settlementTxHash: 'manual-tx' });
    expect((await h.wagers.auditTrail(wager.id)).items.map((r) => r.outcome)).toEqual(['refused', 'applied']);
    expect(h.gateway.calls).toEqual([]);
  });

  it('refuses every action the pot disagrees with, and audits the refusal', async () => {
    const { wager, bob } = await failedPayout();
    // Paid to the wrong player.
    await h.gateway.inner.resolve(wager.id, bob.address);

    await act(wager.id, 'retry-settlement', { reason: 'r' }).expect(409);
    await act(wager.id, 'force-refund', { reason: 'r' }).expect(409);
    await act(wager.id, 'mark-resolved', { txHash: 't', reason: 'r' }).expect(409);

    expect((await h.wagers.findById(wager.id)).status).toBe(WagerStatus.FAILED);
    expect(h.gateway.calls).toEqual([]);
    const trail = (await h.wagers.auditTrail(wager.id)).items;
    expect(trail.map((r) => r.outcome)).toEqual(['refused', 'refused', 'refused']);
  });

  it("refuses a pot whose stake doesn't match the wager", async () => {
    const { wager } = await failedPayout();
    await h.dataSource.getRepository(Wager).update({ id: wager.id }, { stakeAmount: '1' });
    const res = await act(wager.id, 'force-refund', { reason: 'r' }).expect(409);
    expect(res.body.message).toMatch(/do not match/);
  });

  it('applies only one of two racing actions, auditing both', async () => {
    const { wager } = await failedPayout();
    const results = await Promise.all([
      act(wager.id, 'force-refund', { reason: 'a' }, 'olive'),
      act(wager.id, 'force-refund', { reason: 'b' }, 'omar'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await h.wagers.auditTrail(wager.id)).items.map((r) => r.outcome).sort()).toEqual(['applied', 'refused']);
  });

  it('requires a reason', async () => {
    const { wager } = await failedPayout();
    await act(wager.id, 'force-refund', {}).expect(400);
    await act(wager.id, 'force-refund', { reason: '   ' }).expect(400);
  });

  it('turns CLI commands into the same requests', () => {
    expect(parseCommand(['list'])).toEqual({ method: 'GET', path: '/ops/wagers/failed' });
    expect(parseCommand(['resolve', 'w1', 'tx', '--reason', 'why'])).toEqual({
      method: 'POST',
      path: '/ops/wagers/w1/mark-resolved',
      body: { txHash: 'tx', reason: 'why' },
    });
    expect(() => parseCommand(['refund', 'w1'])).toThrow(/Usage/);
    expect(() => parseCommand(['nope'])).toThrow(/Usage/);
    expect(parseCommand(['audit', 'w1', '--limit', '20', '--cursor', 'abc'])).toEqual({
      method: 'GET',
      path: '/ops/wagers/w1/audit?limit=20&cursor=abc',
    });
    expect(() => parseCommand(['audit', 'w1', '--limit', '101'])).toThrow(/Usage/);
    expect(() => parseCommand(['audit', 'w1', '--cursor'])).toThrow(/Usage/);
    expect(() => parseCommand(['retry', 'w1', '--reason', 'r', '--cursor', 'abc'])).toThrow(/Usage/);
  });
});
