import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWagerFailureCategory1760000000006 implements MigrationInterface {
  name = 'AddWagerFailureCategory1760000000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pvp_wagers" ADD COLUMN IF NOT EXISTS "failureCategory" character varying`,
    );
    await queryRunner.query(
      `ALTER TABLE "pvp_wagers" ADD COLUMN IF NOT EXISTS "failureAttempts" integer`,
    );

    // Backfill legacy rows whose failureReason matches the historical
    // "Settlement did not land after N attempts" wording.
    await queryRunner.query(`
      UPDATE "pvp_wagers"
      SET "failureCategory" = 'exhausted_retries',
          "failureAttempts" = COALESCE(
            NULLIF(substring("failureReason" FROM 'after ([0-9]+) attempts?'), '')::integer,
            0
          )
      WHERE "failureCategory" IS NULL
        AND "failureReason" IS NOT NULL
        AND "failureReason" ~* 'Settlement did not land after [0-9]+ attempts?'
    `);

    // Any other failed wager with a reason but no recognized category is
    // recorded as an unrelated failure so it never counts as exhaustion.
    await queryRunner.query(`
      UPDATE "pvp_wagers"
      SET "failureCategory" = 'unrelated'
      WHERE "failureCategory" IS NULL
        AND "failureReason" IS NOT NULL
        AND btrim("failureReason") <> ''
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pvp_wagers" DROP COLUMN IF EXISTS "failureAttempts"`,
    );
    await queryRunner.query(
      `ALTER TABLE "pvp_wagers" DROP COLUMN IF EXISTS "failureCategory"`,
    );
  }
}