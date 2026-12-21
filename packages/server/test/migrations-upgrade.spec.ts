import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { DataSource, MigrationInterface } from 'typeorm';
import { PVP_MIGRATIONS } from '../src';
import { AddSep10Redeemed1760000000001 } from '../src/migrations/1760000000001-AddSep10Redeemed';
import { AddWagerInvariantChecks1760000000002 } from '../src/migrations/1760000000002-AddWagerInvariantChecks';
import { CreatePvpTables1760000000000 } from '../src/migrations/1760000000000-CreatePvpTables';
import { CreatePvpWagerEvents1760000000002 } from '../src/migrations/1760000000002-CreatePvpWagerEvents';
import { DATABASE_URL } from './harness';

/**
 * Upgrade fixtures for the shared migration timestamp (issue #361).
 *
 * `AddWagerInvariantChecks1760000000002` and
 * `CreatePvpWagerEvents1760000000002` share timestamp 1760000000002, so a
 * host may already have either one applied when it installs the other.
 * Every partial history — and the empty database — must converge on the
 * same schema, a second run must be empty, and existing wagers survive.
 */

type MigrationClass = new () => MigrationInterface;

const BASE: MigrationClass[] = [CreatePvpTables1760000000000, AddSep10Redeemed1760000000001];

const FIXTURES: Array<{ name: string; applied: MigrationClass[] }> = [
  { name: 'empty database', applied: [] },
  {
    name: 'only invariant checks at 1760000000002',
    applied: [...BASE, AddWagerInvariantChecks1760000000002],
  },
  {
    name: 'only wager events at 1760000000002',
    applied: [...BASE, CreatePvpWagerEvents1760000000002],
  },
  {
    name: 'both shared-timestamp migrations',
    applied: [...BASE, AddWagerInvariantChecks1760000000002, CreatePvpWagerEvents1760000000002],
  },
];

async function withSchema<T>(fn: (schema: string) => Promise<T>): Promise<T> {
  const schema = `pvp_mig_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    return await fn(schema);
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
}

async function runMigrations(schema: string, migrations: MigrationClass[]) {
  const dataSource = new DataSource({
    type: 'postgres',
    url: DATABASE_URL,
    schema,
    // Raw SQL and TypeORM-generated DDL must target the same fixture schema.
    extra: { options: `-c search_path=${schema}` },
    migrations,
    synchronize: false,
    logging: false,
  });
  await dataSource.initialize();
  try {
    return await dataSource.runMigrations();
  } finally {
    await dataSource.destroy();
  }
}

async function snapshot(schema: string) {
  // Let pg_get_constraintdef render local enum types without random schema prefixes.
  const client = new Client({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  await client.connect();
  try {
    const constraints = await client.query(
      `SELECT con.conname AS name, pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE ns.nspname = $1 AND rel.relname = 'pvp_wagers' AND con.contype = 'c'
        ORDER BY con.conname`,
      [schema],
    );
    const eventColumns = await client.query(
      `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'pvp_wager_events'
        ORDER BY ordinal_position`,
      [schema],
    );
    const indexes = await client.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 ORDER BY indexname`,
      [schema],
    );
    const applied = await client.query(
      `SELECT name FROM "${schema}"."migrations" ORDER BY timestamp, name`,
    );
    return {
      constraints: constraints.rows,
      eventColumns: eventColumns.rows,
      indexes: indexes.rows.map((row) => row.indexname),
      applied: applied.rows.map((row) => row.name),
    };
  } finally {
    await client.end();
  }
}

async function insertWager(schema: string): Promise<string> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(
      `INSERT INTO "${schema}"."pvp_wagers"
         ("matchId", "playerAId", "playerBId", "stakeAmount")
       VALUES ($1, 'alice', 'bob', '10000000')
       RETURNING id`,
      [randomUUID()],
    );
    return result.rows[0].id as string;
  } finally {
    await client.end();
  }
}

async function wagerExists(schema: string, id: string): Promise<boolean> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(
      `SELECT count(*)::int AS count FROM "${schema}"."pvp_wagers" WHERE id = $1`,
      [id],
    );
    return result.rows[0].count === 1;
  } finally {
    await client.end();
  }
}

describe('migration upgrade fixtures (#361)', () => {
  it('discovers migrations in timestamp order with unique names', () => {
    const names = PVP_MIGRATIONS.map((migration) => migration.name);
    expect(new Set(names).size).toBe(names.length);

    const timestamps = names.map((name) => Number(name.match(/(\d+)$/)?.[1]));
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));

    // The 1760000000002 pair is the only permitted shared timestamp;
    // future migrations must use a distinct, increasing timestamp
    // (see the convention in src/migrations/index.ts).
    const duplicates = timestamps.filter(
      (timestamp, index) => timestamps.indexOf(timestamp) !== index,
    );
    expect(duplicates).toEqual([1760000000002]);
  });

  it.each(FIXTURES.map((fixture) => [fixture.name, fixture] as const))(
    'converges from %s, second run empty, wagers survive',
    async (_name, fixture) => {
      await withSchema(async (schema) => {
        if (fixture.applied.length > 0) {
          await runMigrations(schema, fixture.applied);
        }
        const wagerId = fixture.applied.length > 0 ? await insertWager(schema) : null;

        const upgraded = await runMigrations(schema, PVP_MIGRATIONS);
        expect(upgraded.length).toBe(PVP_MIGRATIONS.length - fixture.applied.length);

        const after = await snapshot(schema);
        expect(after.applied).toHaveLength(PVP_MIGRATIONS.length);
        expect(after.constraints.map((row) => row.name)).toEqual(
          expect.arrayContaining([
            'CHK_pvp_wagers_distinct_players',
            'CHK_pvp_wagers_stake_amount',
            'CHK_pvp_wagers_settlement_kind',
            'CHK_pvp_wagers_won',
            'CHK_pvp_wagers_winner_kind',
            'CHK_pvp_wagers_winner_player',
            'CHK_pvp_wagers_reconcile_attempts',
          ]),
        );
        expect(after.eventColumns.map((row) => row.column_name)).toEqual([
          'id',
          'wagerId',
          'type',
          'payload',
          'createdAt',
          'deliveredAt',
          'attempts',
        ]);
        expect(after.indexes).toContain('IDX_pvp_wager_events_deliveredAt_createdAt');

        const secondRun = await runMigrations(schema, PVP_MIGRATIONS);
        expect(secondRun).toEqual([]);
        expect(await snapshot(schema)).toEqual(after);

        if (wagerId) {
          expect(await wagerExists(schema, wagerId)).toBe(true);
        }
      });
    },
  );

  it('every fixture converges on the identical schema', async () => {
    const snapshots = [];
    for (const fixture of FIXTURES) {
      const snap = await withSchema(async (schema) => {
        if (fixture.applied.length > 0) {
          await runMigrations(schema, fixture.applied);
        }
        await runMigrations(schema, PVP_MIGRATIONS);
        return snapshot(schema);
      });
      snapshots.push(snap);
    }
    for (const snap of snapshots.slice(1)) {
      expect(snap).toEqual(snapshots[0]);
    }
  });
});
