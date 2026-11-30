import { randomUUID } from 'crypto';
import request from 'supertest';
import { WagerStatus } from '../src';
import { Harness, STAKE, createHarness, twoLinkedPlayers } from './harness';

describe('paging and filtering GET /wagers (#65)', () => {
  let h: Harness;
  let server: any;
  let me: string;
  const ids: string[] = [];
  const matches: string[] = [];

  beforeAll(async () => {
    h = await createHarness();
    server = h.app.getHttpServer();
    const { alice, bob } = await twoLinkedPlayers(h);
    me = alice.id;
    for (let i = 0; i < 120; i++) {
      const matchId = randomUUID();
      const wager = await h.wagers.create({ matchId, playerAId: alice.id, playerBId: bob.id, stakeAmount: STAKE });
      ids.push(wager.id);
      matches.push(matchId);
    }
    // Ties and sub-millisecond differences are what break naive cursors.
    await h.dataSource.query(
      `UPDATE pvp_wagers SET "createdAt" = timestamptz '2026-01-01 00:00:00+00'
         + (('x' || substr(md5(id::text), 1, 4))::bit(16)::int % 7) * interval '1 microsecond'`,
    );
  }, 60_000);
  afterAll(() => h.close());

  const get = (query: string, player = me) => request(server).get(`/wagers${query}`).set('x-player', player);

  it('returns all 120 wagers exactly once at limit=50', async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const res: request.Response = await get(`?limit=50${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
      sizes.push(res.body.items.length);
      seen.push(...res.body.items.map((w: { id: string }) => w.id));
      cursor = res.body.nextCursor;
    } while (cursor && sizes.length < 10);

    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(120);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('returns at most one wager for a match, and none to a stranger', async () => {
    const res = await get(`?matchId=${matches[7]}`).expect(200);
    expect(res.body.items.map((w: { id: string }) => w.id)).toEqual([ids[7]]);
    expect(res.body.nextCursor).toBeNull();
    expect((await get(`?matchId=${matches[7]}`, 'mallory').expect(200)).body.items).toEqual([]);
  });

  it('filters by one or more statuses', async () => {
    await h.wagers.cancel(ids[0], me);
    const one = await get('?status=cancelled').expect(200);
    expect(one.body.items.map((w: { id: string }) => w.id)).toEqual([ids[0]]);
    const two = await get(`?status=cancelled&status=pending&limit=100`).expect(200);
    expect(two.body.items).toHaveLength(100);
    expect(two.body.items.every((w: { status: WagerStatus }) => ['cancelled', 'pending'].includes(w.status))).toBe(true);
  });

  it('rejects bad parameters', async () => {
    for (const query of ['?limit=0', '?limit=101', '?limit=ten', '?status=nope', '?cursor=garbage']) {
      await get(query).expect(400);
    }
  });

  it('keeps the plain array behind legacyWagerListArray', async () => {
    const legacy = await createHarness({ legacyWagerListArray: true });
    try {
      const res = await request(legacy.app.getHttpServer()).get('/wagers').set('x-player', 'p').expect(200);
      expect(res.body).toEqual([]);
    } finally {
      await legacy.close();
    }
  });

  it('indexes both player columns with createdAt', async () => {
    const rows = await h.dataSource.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'pvp_wagers' AND schemaname = current_schema()`,
    );
    expect(rows.map((r: { indexname: string }) => r.indexname)).toEqual(
      expect.arrayContaining(['IDX_pvp_wagers_playerAId_createdAt', 'IDX_pvp_wagers_playerBId_createdAt']),
    );
  });
});
