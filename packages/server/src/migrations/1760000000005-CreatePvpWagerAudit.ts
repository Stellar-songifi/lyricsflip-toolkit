import { MigrationInterface, QueryRunner } from 'typeorm';

/** The record of every operator action on a wager (#57). */
export class CreatePvpWagerAudit1760000000005 implements MigrationInterface {
  name = 'CreatePvpWagerAudit1760000000005';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // No foreign key: an audit row must outlive anything done to the wager.
    await queryRunner.query(`
      CREATE TABLE "pvp_wager_audit" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "wagerId" uuid NOT NULL,
        "operatorId" varchar(128) NOT NULL,
        "action" varchar(32) NOT NULL,
        "outcome" varchar(16) NOT NULL,
        "reason" text NOT NULL,
        "details" jsonb NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_pvp_wager_audit_wagerId_createdAt" ON "pvp_wager_audit" ("wagerId", "createdAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "pvp_wager_audit"`);
  }
}
