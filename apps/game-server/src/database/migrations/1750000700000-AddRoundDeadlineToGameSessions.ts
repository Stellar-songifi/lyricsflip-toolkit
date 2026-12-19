import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Duplicate of AddRoundDeadlineToGameSessions1750000650000, which owns the
 * `roundStartedAt` and `roundSeconds` columns. This revision is a no-op so a
 * single revert of it can never drop columns the earlier migration created,
 * and reapplying it is idempotent.
 */
export class AddRoundDeadlineToGameSessions1750000700000 implements MigrationInterface {
  name = 'AddRoundDeadlineToGameSessions1750000700000';

  public async up(_queryRunner: QueryRunner): Promise<void> {
    // Column ownership lives in AddRoundDeadlineToGameSessions1750000650000.
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Nothing to undo: the earlier migration owns both columns.
  }
}
