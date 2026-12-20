import {
  DailyService,
  DAILY_LEADERBOARD_DEFAULT_LIMIT,
  DAILY_LEADERBOARD_MAX_LIMIT,
  DAILY_LYRIC_COUNT,
} from './daily.service';

/**
 * Minimal in-memory stand-ins so this needs no Postgres. `lyricIdsFor` reads the
 * catalog, excludes recent picks, inserts the day, then re-reads it.
 */
function setup(allIds: string[], recent: Array<{ lyricIds: string[] }> = []) {
  let inserted: { lyricIds: string[] } | null = null;
  const days = {
    findOne: jest.fn(async () => null),
    find: jest.fn(async () => recent),
    findOneOrFail: jest.fn(async () => inserted ?? { lyricIds: [] }),
    createQueryBuilder: jest.fn(() => ({
      insert: () => ({
        values: (v: { lyricIds: string[] }) => {
          inserted = v;
          return { orIgnore: () => ({ execute: async () => undefined }) };
        },
      }),
    })),
  };
  const lyricsRepo = { find: jest.fn(async () => allIds.map((id) => ({ id }))) };
  const service = new DailyService(
    days as never,
    {} as never, // attempts
    lyricsRepo as never,
    {} as never, // lyrics service
    {} as never, // users
  );
  return { service, days };
}

describe('DailyService.lyricIdsFor (issue #102)', () => {
  it('throws a clear error when the catalog is smaller than a day needs', async () => {
    const tooFew = Array.from({ length: DAILY_LYRIC_COUNT - 1 }, (_, i) => `lyric-${i}`);
    const { service } = setup(tooFew);

    await expect(service.lyricIdsFor('2026-09-30')).rejects.toThrow(/Not enough lyrics/);
  });

  it('excludes the previous days\' picks from today\'s pool', async () => {
    const all = Array.from({ length: 10 }, (_, i) => `lyric-${String(i).padStart(2, '0')}`);
    const recent = [{ lyricIds: all.slice(0, 5) }];
    const { service } = setup(all, recent);

    const picked = await service.lyricIdsFor('2026-09-30');

    expect(picked).toHaveLength(DAILY_LYRIC_COUNT);
    for (const id of picked) expect(recent[0].lyricIds).not.toContain(id);
  });
});

/**
 * Records the query builder calls so the ordering and limit can be asserted
 * without Postgres. `rows` is what the query would return.
 */
function setupLeaderboard(rows: Array<{ userId: string; username: string; points: number }>) {
  const calls: { orderBy: Array<[string, string]>; limit?: number } = { orderBy: [] };
  const qb = {
    select: () => qb,
    addSelect: () => qb,
    innerJoin: () => qb,
    where: () => qb,
    groupBy: () => qb,
    addGroupBy: () => qb,
    orderBy: (col: string, dir: string) => {
      calls.orderBy = [[col, dir]];
      return qb;
    },
    addOrderBy: (col: string, dir: string) => {
      calls.orderBy.push([col, dir]);
      return qb;
    },
    limit: (n: number) => {
      calls.limit = n;
      return qb;
    },
    getRawMany: async () => [...rows].sort((a, b) => {
      for (const [column, direction] of calls.orderBy) {
        const key = column.split('.').pop() as keyof typeof a;
        const order = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
        if (order) return direction === 'ASC' ? order : -order;
      }
      return 0;
    }).slice(0, calls.limit),
  };
  const attempts = { createQueryBuilder: jest.fn(() => qb) };
  const service = new DailyService(
    {} as never,
    attempts as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, calls };
}

describe('DailyService.leaderboard (issue #312)', () => {
  it('orders by points, then username, then userId so ties are deterministic', async () => {
    const { service, calls } = setupLeaderboard([]);

    await service.leaderboard('2026-09-30');

    expect(calls.orderBy).toEqual([
      ['points', 'DESC'],
      ['u.username', 'ASC'],
      ['a.userId', 'ASC'],
    ]);
  });

  it('clamps a request for 101 entries to 100', async () => {
    const { service, calls } = setupLeaderboard([]);

    await service.leaderboard('2026-09-30', 101);

    expect(calls.limit).toBe(DAILY_LEADERBOARD_MAX_LIMIT);
  });

  it('falls back to the default for invalid limits and clamps low values to 1', async () => {
    const invalid = setupLeaderboard([]);
    await invalid.service.leaderboard('2026-09-30', Number.NaN);
    expect(invalid.calls.limit).toBe(DAILY_LEADERBOARD_DEFAULT_LIMIT);

    const zero = setupLeaderboard([]);
    await zero.service.leaderboard('2026-09-30', 0);
    expect(zero.calls.limit).toBe(1);
  });

  it('keeps a tied group spanning the final visible place in a stable order', async () => {
    // Three players on 30 points; the limit of 2 cuts through the tie. The
    // fake applies the same ORDER BY + LIMIT the query builder was given.
    const tied = [
      { userId: 'u-3', username: 'carol', points: 30 },
      { userId: 'u-1', username: 'alice', points: 30 },
      { userId: 'u-2', username: 'bob', points: 30 },
    ];
    const { service, calls } = setupLeaderboard(tied);

    const first = await service.leaderboard('2026-09-30', 2);
    const second = await service.leaderboard('2026-09-30', 2);

    expect(first).toEqual(second);
    expect(first.map((r) => r.username)).toEqual(['alice', 'bob']);
    expect(calls.orderBy).toEqual([
      ['points', 'DESC'],
      ['u.username', 'ASC'],
      ['a.userId', 'ASC'],
    ]);
  });
});