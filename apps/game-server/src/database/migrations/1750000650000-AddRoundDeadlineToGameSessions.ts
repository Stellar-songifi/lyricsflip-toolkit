import { MigrationInterface, QueryRunner } from 'typeorm';

/** The round deadline columns the entity declares but no migration created. */
export class AddRoundDeadlineToGameSessions1750000650000 implements MigrationInterface {
  name = 'AddRoundDeadlineToGameSessions1750000650000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "game_sessions" ADD COLUMN IF NOT EXISTS "roundStartedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "game_sessions" ADD COLUMN IF NOT EXISTS "roundSeconds" integer NOT NULL DEFAULT 20`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "game_sessions" DROP COLUMN IF EXISTS "roundSeconds"`);
    await queryRunner.query(`ALTER TABLE "game_sessions" DROP COLUMN IF EXISTS "roundStartedAt"`);
  }
}
