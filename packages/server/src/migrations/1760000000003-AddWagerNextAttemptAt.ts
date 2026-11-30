import { MigrationInterface, QueryRunner } from 'typeorm';

/** The reconciler's backoff schedule: the entity had the column, no migration created it. */
export class AddWagerNextAttemptAt1760000000003 implements MigrationInterface {
  name = 'AddWagerNextAttemptAt1760000000003';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "pvp_wagers" ADD "nextAttemptAt" timestamptz`);
    await queryRunner.query(
      `CREATE INDEX "IDX_pvp_wagers_nextAttemptAt" ON "pvp_wagers" ("nextAttemptAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_pvp_wagers_nextAttemptAt"`);
    await queryRunner.query(`ALTER TABLE "pvp_wagers" DROP COLUMN "nextAttemptAt"`);
  }
}
