import { randomUUID } from 'crypto';
import request from 'supertest';
import { Harness, createHarness } from './harness';

describe('deterministic, bounded audit history (#359)', () => {
  let h: Harness;
  let server: any;
  let wagerId: string;
  const ids: string[] = [];
  let expectedIds: string[] = [];

  beforeAll(async () => {
    h = await createHarness({ authorizeOperator: (req: any) => req.headers['x-operator'] ?? null });
    server = h.app.getHttpServer();
    wagerId = randomUUID();
    // 120 rows spread across three timestamps, including large equal-time
    // groups, so ordering must use the id tie-break as well as createdAt.
    const timestamps = [
      '2026-01-01T00:00:00.000000Z',
      '2026-01-01T00:00:00.000001Z',
      '2026-01-01T00:00:01.000000Z',
    ];
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 120; i++) {
      const id = randomUUID();
      ids.push(id);
      rows.push({
        id,
        wagerId,
        operatorId: `operator-${i}`,
        action: i % 2 === 0 ? 'retry_settlement' : 'force_refund',
        outcome: i % 3 === 0 ? 'refused' : 'applied',
        reason: `action ${i}`,
        details: { index: i },
        createdAt: timestamps[i % timestamps.length],
      });
    }
    rows.sort(
      (a, b) =>
        String(a.createdAt).localeCompare(String(b.createdAt)) ||
        String(a.id).localeCompare(String(b.id)),
    );
    // The order the database must return: createdAt first (with microseconds), then id.
    expectedIds = rows.map((row) => String(row.id));
    for (const row of rows) {
      await h.dataSource.query(
        `INSERT INTO pvp_wager_audit
           (id, "wagerId", "operatorId", action, outcome, reason, details, "createdAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
        [
          row.id,
          row.wagerId,
          row.operatorId,
          row.action,
          row.outcome,
          row.reason,
          JSON.stringify(row.details),
          row.createdAt,
        ],
      );
    }
  });
  afterAll(() => h.close());

  const get = (query = '') =>
    request(server).get(`/ops/wagers/${wagerId}/audit${query}`).set('x-operator', 'olive');

  it('pages equal-time actions in a repeatable (createdAt, id) order', async () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const res: request.Response = await get(
        `?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      ).expect(200);
      sizes.push(res.body.items.length);
      const pageIds = res.body.items.map((r: { id: string }) => r.id);
      pages.push(pageIds);
      seen.push(...pageIds);
      cursor = res.body.nextCursor;
    } while (cursor && sizes.length < 10);

    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(120);
    expect(seen).toEqual(expectedIds);
    // Each page continues immediately after the previous page's final action.
    for (let i = 1; i < pages.length; i++) {
      const before = seen.indexOf(pages[i - 1][pages[i - 1].length - 1]);
      const after = seen.indexOf(pages[i][0]);
      expect(after).toBe(before + 1);
    }
    // Repeatable across runs: the same first page comes back in the same order.
    const firstAgain = await get('?limit=50').expect(200);
    expect(firstAgain.body.items.map((r: { id: string }) => r.id)).toEqual(pages[0]);
  });

  it('orders equal-time actions by id ascending across pages', async () => {
    // The first 80 rows share two timestamps a microsecond apart, 40 each.
    // Within each timestamp group, ids must come back ascending and repeatable.
    const page1 = (await get('?limit=40').expect(200)).body;
    const page2 = (await get(`?limit=40&cursor=${encodeURIComponent(page1.nextCursor)}`).expect(200)).body;
    expect(page1.items.map((r: { id: string }) => r.id)).toEqual(expectedIds.slice(0, 40));
    expect(page2.items.map((r: { id: string }) => r.id)).toEqual(expectedIds.slice(40, 80));
    expect([...page1.items.map((r: { id: string }) => r.id)].sort()).toEqual(
      page1.items.map((r: { id: string }) => r.id),
    );
  });

  it('rejects bad limits and cursors', async () => {
    for (const query of ['?limit=0', '?limit=101', '?limit=ten', '?cursor=garbage']) {
      await get(query).expect(400);
    }
  });

  it('returns an empty page with no continuation for a wager with no audit rows', async () => {
    const res = await request(server)
      .get(`/ops/wagers/${randomUUID()}/audit`)
      .set('x-operator', 'olive')
      .expect(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });
});
