import { GuessOutcome } from '../src/modules/game/scoring';
import 'reflect-metadata';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { PVP_MIGRATIONS } from '../../../packages/server/src/migrations';
import { GameMode, GameSession, GameSessionStatus } from '../src/modules/game/entities/game-session.entity';
import { GameService } from '../src/modules/game/game.service';
import { Difficulty, Lyric } from '../src/modules/lyrics/entities/lyric.entity';
import { LyricsService } from '../src/modules/lyrics/lyrics.service';
import { PlayerLevel, User } from '../src/modules/users/entities/user.entity';
import { XpEvent } from '../src/modules/users/entities/xp-event.entity';
import { UsersService } from '../src/modules/users/users.service';

/**
 * The queries behind issues #95 to #98, against a real Postgres. Builds only
 * the entities it needs, so it doesn't boot the app.
 */
describe('player data queries (e2e)', () => {
  const database = `${process.env.DB_NAME}_player_data`;
  let db: DataSource;
  let users: UsersService;
  let lyrics: LyricsService;
  let games: GameService;

  beforeAll(async () => {
    const connection = {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      password: process.env.DB_PASSWORD,
    };
    const admin = new Client({ ...connection, user: process.env.DB_USERNAME, database: 'postgres' });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${database}"`);
    await admin.end();

    db = await new DataSource({
      type: 'postgres',
      ...connection,
      username: process.env.DB_USERNAME,
      database,
      entities: [User, XpEvent, Lyric, GameSession],
      migrations: [__dirname + '/../src/database/migrations/*.ts', ...PVP_MIGRATIONS],
    }).initialize();
    await db.runMigrations();

    users = new UsersService(db.getRepository(User));
    lyrics = new LyricsService(db.getRepository(Lyric));
    games = new GameService(db.getRepository(GameSession), lyrics, users, {} as never, {} as never);
  });
  afterAll(() => db?.destroy());

  const newUser = (username: string) => db.getRepository(User).save({ username });

  it('lands both increments of two concurrent awardXp calls (#98)', async () => {
    const { id } = await newUser('racer');
    await users.awardXp(id, 400, GuessOutcome.CORRECT);

    await Promise.all([users.awardXp(id, 100, GuessOutcome.CORRECT), users.awardXp(id, 100, GuessOutcome.CORRECT)]);

    expect(await users.findById(id)).toMatchObject({
      xp: 600,
      score: 600,
      correctGuesses: 3,
      level: PlayerLevel.GOSSIP_REGULAR,
    });
  });

  it('writes gamesPlayed and walletVerifiedAt (#97)', async () => {
    const a = await newUser('a');
    const b = await newUser('b');
    const bystander = await newUser('bystander');

    await users.recordGamePlayed([a.id, b.id]);
    await users.markWalletVerified(a.id);

    expect(await users.findById(a.id)).toMatchObject({ gamesPlayed: 1, walletVerifiedAt: expect.any(Date) });
    expect(await users.findById(b.id)).toMatchObject({ gamesPlayed: 1, walletVerifiedAt: null });
    expect(await users.findById(bystander.id)).toMatchObject({ gamesPlayed: 0 });
  });

  it('returns only the caller’s over sessions, paged, newest first (#96)', async () => {
    const me = (await newUser('me')).id;
    const other = (await newUser('other')).id;
    const add = (playerIds: string[], status: GameSessionStatus, day: number) =>
      db.getRepository(GameSession).save({
        mode: GameMode.ROOM,
        status,
        playerIds,
        createdAt: new Date(Date.UTC(2026, 0, day)),
      });
    const oldest = await add([me], GameSessionStatus.FINISHED, 1);
    const middle = await add([other, me], GameSessionStatus.CANCELLED, 2);
    const newest = await add([me, other], GameSessionStatus.FINISHED, 3);
    await add([me], GameSessionStatus.ACTIVE, 4);
    await add([other], GameSessionStatus.FINISHED, 5);

    const ids = async (page: number) =>
      (await games.historyForUser(me, { page, limit: 2 })).map((s) => s.id);

    expect(await ids(1)).toEqual([newest.id, middle.id]);
    expect(await ids(2)).toEqual([oldest.id]);
  });

  it('picks random lyrics without a sort, respecting excludeIds (#95)', async () => {
    const rows = await db.getRepository(Lyric).save(
      Array.from({ length: 5 }, (_, i) => ({
        snippet: `snippet ${i}`,
        artist: 'artist',
        title: `title ${i}`,
        genre: 'Pop',
        decade: 2010,
        difficulty: Difficulty.EASY,
      })),
    );
    const excluded = [rows[0].id, rows[1].id];

    const counts = new Map<string, number>();
    for (let i = 0; i < 600; i++) {
      const { id } = await lyrics.getRandom(excluded);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    // Three candidates, about 200 picks each.
    expect([...counts.keys()].sort()).toEqual(rows.slice(2).map((r) => r.id).sort());
    for (const count of counts.values()) expect(count).toBeGreaterThan(130);
    await expect(lyrics.getRandom(rows.map((r) => r.id))).rejects.toThrow('No lyrics available');
  });
});
