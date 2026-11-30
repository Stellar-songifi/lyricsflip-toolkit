import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddLyricFiltersAliasesAndAdmin1750000700000 implements MigrationInterface {
  name = 'AddLyricFiltersAliasesAndAdmin1750000700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "lyrics"
        ADD "aliases" text array NOT NULL DEFAULT '{}',
        ADD "retiredAt" TIMESTAMP WITH TIME ZONE
    `);
    // roundStartedAt and roundSeconds are on the entity but had no migration.
    await queryRunner.query(`
      ALTER TABLE "game_sessions"
        ADD "genre" character varying,
        ADD "decade" integer,
        ADD "currentLyricShownAt" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "roundStartedAt" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "roundSeconds" integer NOT NULL DEFAULT 20
    `);
    await queryRunner.query(`ALTER TABLE "users" ADD "tokenVersion" integer NOT NULL DEFAULT 0`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "tokenVersion"`);
    await queryRunner.query(`
      ALTER TABLE "game_sessions"
        DROP COLUMN "genre",
        DROP COLUMN "decade",
        DROP COLUMN "currentLyricShownAt",
        DROP COLUMN "roundStartedAt",
        DROP COLUMN "roundSeconds"
    `);
    await queryRunner.query(`ALTER TABLE "lyrics" DROP COLUMN "aliases", DROP COLUMN "retiredAt"`);
  }
}
