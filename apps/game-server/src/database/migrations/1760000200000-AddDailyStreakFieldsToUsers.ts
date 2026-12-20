import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Persists the three daily-streak fields the `User` entity already declares
 * (issue #279):
 *
 *   - `dailyStreak` / `longestDailyStreak` — consecutive-day counters.
 *   - `lastDailyCompletedDate` — the UTC day of the last completed daily.
 *
 * Existing rows start at zero with a null date, matching the entity defaults.
 */
export class AddDailyStreakFieldsToUsers1760000200000 implements MigrationInterface {
  name = 'AddDailyStreakFieldsToUsers1760000200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "dailyStreak" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "longestDailyStreak" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "lastDailyCompletedDate" date
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN "lastDailyCompletedDate",
        DROP COLUMN "longestDailyStreak",
        DROP COLUMN "dailyStreak"
    `);
  }
}
