import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { Repository } from 'typeorm';
import { upsertLyrics } from '../../database/seeds/upsert-lyrics';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { Lyric } from './entities/lyric.entity';
import { LyricsController } from './lyrics.controller';
import { LyricsService } from './lyrics.service';

const SECRET = 'test-secret';
const NEW_LYRIC = {
  snippet: 'a new line',
  title: 'New Song',
  artist: 'New Artist',
  genre: 'Pop',
  decade: 2020,
};

/** An in-memory stand-in for the lyrics repository, so this needs no Postgres. */
function createLyricsRepo() {
  const rows: Lyric[] = [];
  return {
    rows,
    create: (input: Partial<Lyric>) => ({ ...input }) as Lyric,
    merge: (target: Lyric, patch: Partial<Lyric>) => Object.assign(target, patch),
    save: async (lyric: Lyric) => {
      if (!lyric.id) rows.push(Object.assign(lyric, { id: `lyric-${rows.length + 1}` }));
      return lyric;
    },
    findOne: async ({ where }: { where: Partial<Lyric> }) =>
      rows.find((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof Lyric] === value),
      ) ?? null,
    createQueryBuilder: () => {
      const qb = {
        select: () => qb,
        getRawOne: async () => ({ total: String(rows.length) }),
        offset: () => qb,
        getQuery: () => 'SELECT id FROM lyrics',
        getParameters: () => ({}),
        where: () => qb,
        setParameters: () => qb,
        orderBy: () => qb,
        limit: () => qb,
        andWhere: () => qb,
        getOne: async () => rows[rows.length - 1] ?? null,
      };
      return qb;
    },
  };
}

describe('LyricsController (issue #94)', () => {
  let app: INestApplication;
  const repo = createLyricsRepo();
  const bearer = (role: string) =>
    `Bearer ${new JwtService({ secret: SECRET }).sign({ sub: role })}`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [LyricsController],
      providers: [
        LyricsService,
        JwtStrategy,
        { provide: getRepositoryToken(Lyric), useValue: repo },
        { provide: ConfigService, useValue: { get: () => ({ secret: SECRET }) } },
        {
          // The token subject doubles as the user's role.
          provide: UsersService,
          useValue: { findById: async (id: string) => ({ id, role: id, tokenVersion: 0 }) },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    jest.spyOn(app.get(LyricsService), 'count').mockResolvedValue(10);
    await app.init();
  });

  afterAll(() => app.close());

  it('refuses anonymous callers and ordinary players', async () => {
    await request(app.getHttpServer()).post('/lyrics').send(NEW_LYRIC).expect(401);
    for (const [method, path] of [
      ['get', '/lyrics'],
      ['post', '/lyrics'],
    ] as const) {
      await request(app.getHttpServer())
        [method](path)
        .set('Authorization', bearer('player'))
        .expect(403);
    }
    expect(repo.rows).toHaveLength(0);
  });

  it('lets an admin add a lyric that getRandom() then serves', async () => {
    const created = await request(app.getHttpServer())
      .post('/lyrics')
      .set('Authorization', bearer('admin'))
      .send({ ...NEW_LYRIC, aliases: ['Newbie'] })
      .expect(201);

    const served = await app.get(LyricsService).getRandom();
    expect(served.id).toBe(created.body.id);
  });

  it('rejects a duplicate and an invalid body', async () => {
    const post = (body: object) =>
      request(app.getHttpServer()).post('/lyrics').set('Authorization', bearer('admin')).send(body);

    await post(NEW_LYRIC).expect(409);
    await post({ ...NEW_LYRIC, decade: 2015 }).expect(400);
  });

  it('re-seeding upserts instead of duplicating', async () => {
    const seed = [{ ...NEW_LYRIC, snippet: 'seeded line' }];
    const typed = repo as unknown as Repository<Lyric>;

    expect(await upsertLyrics(typed, seed)).toEqual({ inserted: 1, updated: 0 });
    expect(await upsertLyrics(typed, seed)).toEqual({ inserted: 0, updated: 1 });
    expect(repo.rows.filter((row) => row.snippet === 'seeded line')).toHaveLength(1);
  });
});
