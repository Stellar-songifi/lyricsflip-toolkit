import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexed XP ledger for weekly rankings (issue #281). Rows are written by
 * `UsersService.awardXp` in the same transaction as the lifetime `users.xp`
 * increment. No backfill: the ledger starts empty, so weekly rankings only
 * count awards recorded after this migration.
 */
export class AddXpEventLedger1760000200000 implements MigrationInterface {
  name = 'AddXpEventLedger1760000200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "xp_event" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" uuid NOT NULL,
        "xp" integer NOT NULL,
        "source" varchar(32) NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_xp_event_user_created" ON "xp_event" ("userId", "createdAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_xp_event_user_created"`);
    await queryRunner.query(`DROP TABLE "xp_event"`);
  }
}
