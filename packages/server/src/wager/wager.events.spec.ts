import { listWagerEvents } from './wager.events';
import type { WagerEvent } from './wager-event.entity';

// Minimal in-memory fake repository that mimics the TypeORM query builder
// used by listWagerEvents. It is deliberately small: it supports
// orderBy(createdAt).addOrderBy(id), where(wagerId), take(n), and the
// composite-cursor WHERE clause.
function makeRepo(rows: WagerEvent[]) {
  return {
    createQueryBuilder() {
      let data = [...rows];
      let limit: number | undefined;
      const qb = {
        where(_sql: string, params: { wagerId: string }) {
          data = data.filter((r) => r.wagerId === params.wagerId);
          return qb;
        },
        andWhere(_sql: string, params: { createdAt: Date; id: string }) {
          data = data.filter(
            (r) =>
              r.createdAt.getTime() > params.createdAt.getTime() ||
              (r.createdAt.getTime() === params.createdAt.getTime() &&
                r.id > params.id),
          );
          return qb;
        },
        orderBy(_col: string, _dir: 'ASC' | 'DESC') {
          data.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          return qb;
        },
        addOrderBy(_col: string, _dir: 'ASC' | 'DESC') {
          data.sort((a, b) =>
            a.createdAt.getTime() === b.createdAt.getTime()
              ? a.id.localeCompare(b.id)
              : 0,
          );
          return qb;
        },
        take(n: number) {
          limit = n;
          return qb;
        },
        async getMany() {
          return data.slice(0, limit);
        },
      };
      return qb;
    },
  } as unknown as import('typeorm').Repository<WagerEvent>;
}

const ev = (id: string, ts: number, wagerId = 'w1'): WagerEvent =>
  ({
    id,
    wagerId,
    type: 'wager.created',
    payload: {},
    createdAt: new Date(ts),
    deliveredAt: null,
    attempts: 0,
  }) as WagerEvent;

describe('listWagerEvents (LF-098)', () => {
  const rows = [
    ev('a', 1000),
    ev('b', 1000), // same timestamp — composite cursor must order by id
    ev('c', 2000),
    ev('d', 2000),
    ev('e', 3000),
  ];

  it('stops after two and resumes to retrieve the rest in order', async () => {
    const repo = makeRepo(rows);
    const page1 = await listWagerEvents(repo, 'w1', undefined, 2);
    expect(page1.events.map((e) => e.id)).toEqual(['a', 'b']);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listWagerEvents(repo, 'w1', page1.nextCursor!, 2);
    expect(page2.events.map((e) => e.id)).toEqual(['c', 'd']);

    const page3 = await listWagerEvents(repo, 'w1', page2.nextCursor!, 2);
    expect(page3.events.map((e) => e.id)).toEqual(['e']);
    expect(page3.nextCursor).toBeNull();
  });

  it('reprocessing a page preserves event identities', async () => {
    const repo = makeRepo(rows);
    const first = await listWagerEvents(repo, 'w1', undefined, 2);
    const again = await listWagerEvents(repo, 'w1', undefined, 2);
    expect(again.events.map((e) => e.id)).toEqual(first.events.map((e) => e.id));
  });
});
