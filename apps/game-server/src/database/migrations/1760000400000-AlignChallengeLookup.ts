import { MigrationInterface, QueryRunner } from 'typeorm';

export class AlignChallengeLookup1760000400000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TYPE "challenges_status_enum" ADD VALUE IF NOT EXISTS 'cancelled'`);
    await runner.query('CREATE INDEX "IDX_challenges_hostUserId" ON "challenges" ("hostUserId")');
    await runner.query('CREATE INDEX "IDX_challenges_invitedUserId" ON "challenges" ("invitedUserId")');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX "IDX_challenges_invitedUserId"');
    await runner.query('DROP INDEX "IDX_challenges_hostUserId"');
    // PostgreSQL cannot remove an enum label in place. Preserve existing cancellations.
  }
}
