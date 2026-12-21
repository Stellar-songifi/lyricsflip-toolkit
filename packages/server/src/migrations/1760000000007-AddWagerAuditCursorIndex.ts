import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index for paging a wager's audit history oldest first by `(createdAt, id)`
 * (#359). It also serves lookups by wager alone, so the two-column index is
 * replaced.
 */
export class AddWagerAuditCursorIndex1760000000007 implements MigrationInterface {
  name = 'AddWagerAuditCursorIndex1760000000007';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_pvp_wager_audit_wagerId_createdAt_id" ON "pvp_wager_audit" ("wagerId", "createdAt", "id")`,
    );
    await queryRunner.query(`DROP INDEX "IDX_pvp_wager_audit_wagerId_createdAt"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_pvp_wager_audit_wagerId_createdAt" ON "pvp_wager_audit" ("wagerId", "createdAt")`,
    );
    await queryRunner.query(`DROP INDEX "IDX_pvp_wager_audit_wagerId_createdAt_id"`);
  }
}
