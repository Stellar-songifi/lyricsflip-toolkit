import { MigrationInterface, QueryRunner } from 'typeorm';

export class IntegrateGameAndPushFields1760000300000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE "game_sessions"
      ADD COLUMN "currentCard" jsonb,
      ADD COLUMN "xpAwarded" jsonb NOT NULL DEFAULT '{}'`);
    await runner.query('ALTER TABLE "users" ADD COLUMN "partialGuesses" integer NOT NULL DEFAULT 0');
    // Existing inbox entries must never be sent again when the retry job starts.
    await runner.query(`ALTER TABLE "notifications"
      ADD COLUMN "pushStatus" varchar NOT NULL DEFAULT 'skipped',
      ADD COLUMN "pushAttempts" integer NOT NULL DEFAULT 0,
      ADD COLUMN "pushError" text`);
    await runner.query(`ALTER TABLE "notifications" ALTER COLUMN "pushStatus" SET DEFAULT 'pending'`);
    await runner.query(`CREATE TABLE "push_receipts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "receiptId" varchar(255) NOT NULL,
      "token" varchar(255) NOT NULL,
      "createdAt" timestamp NOT NULL DEFAULT now()
    )`);
    await runner.query('CREATE INDEX ON "push_receipts" ("receiptId")');
    await runner.query('CREATE INDEX ON "push_receipts" ("token")');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "push_receipts"');
    await runner.query(`ALTER TABLE "notifications"
      DROP COLUMN "pushStatus", DROP COLUMN "pushAttempts", DROP COLUMN "pushError"`);
    await runner.query('ALTER TABLE "users" DROP COLUMN "partialGuesses"');
    await runner.query('ALTER TABLE "game_sessions" DROP COLUMN "currentCard", DROP COLUMN "xpAwarded"');
  }
}
