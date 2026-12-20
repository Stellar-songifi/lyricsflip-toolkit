import { randomUUID } from 'node:crypto';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { createAppDataSource } from './data-source';
import { detectSchemaDrift, formatSchemaDrift, tableForQuery } from './schema-drift';

/**
 * Runs the committed migrations against an empty database with `synchronize`
 * disabled, then compares the runtime entities to the resulting schema.
 *
 * Needs Postgres: `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_NAME`
 * (the same variables the TypeORM CLI uses).
 */
describe('schema drift', () => {
  const originalEnv = process.env;

  const schema = 'drift_' + randomUUID().replace(/-/g, '');
  const isolated = { schema, extra: { options: '-c search_path=' + schema } };
  let database: DataSource;
  beforeAll(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      JWT_SECRET: originalEnv.JWT_SECRET ?? 'schema-drift-test-secret',
    };
    database = await createAppDataSource().initialize();
    await database.query(`CREATE SCHEMA "${schema}"`);
    const source = createAppDataSource().setOptions(isolated);
    await source.initialize();
    try {
      await source.runMigrations();
    } finally {
      await source.destroy();
    }
  }, 30000);

  afterAll(async () => {
    if (database?.isInitialized) {
      try {
        await database.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await database.destroy();
      }
    }
    process.env = originalEnv;
  });

  it('reports no pending DDL after running the committed migrations', async () => {
    const dataSource = createAppDataSource().setOptions(isolated);
    await dataSource.initialize();
    try {
      const drift = await detectSchemaDrift(dataSource);
      expect(drift).toEqual([]);
    } finally {
      await dataSource.destroy();
    }
  });

  it('fails and names the table when an entity declares an extra column', async () => {
    @Entity('game_sessions')
    class DriftedGameSession {
      @PrimaryGeneratedColumn('uuid')
      id!: string;

      @Column({ type: 'text', nullable: true })
      driftProbeColumn!: string | null;
    }

    const drifted = new DataSource({
      ...createAppDataSource().options,
      ...isolated,
      entities: [DriftedGameSession],
      synchronize: false,
    });

    await drifted.initialize();
    try {
      const drift = await detectSchemaDrift(drifted);
      expect(drift.length).toBeGreaterThan(0);
      expect(drift.map((entry) => entry.table)).toContain('game_sessions');
      expect(formatSchemaDrift(drift)).toContain('game_sessions');
    } finally {
      await drifted.destroy();
    }
  });

  it('attributes a DDL statement to the table it touches', () => {
    expect(
      tableForQuery('ALTER TABLE "game_sessions" ADD "drift_probe_column" text', []),
    ).toBe('game_sessions');
  });
});
