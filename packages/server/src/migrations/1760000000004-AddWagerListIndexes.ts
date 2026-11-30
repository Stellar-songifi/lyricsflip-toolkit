import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for paging a player's wagers newest first (#65). They also serve
 * lookups by player alone, so the single-column indexes are dropped.
 */
export class AddWagerListIndexes1760000000004 implements MigrationInterface {
  name = 'AddWagerListIndexes1760000000004';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['playerAId', 'playerBId']) {
      await queryRunner.query(
        `CREATE INDEX "IDX_pvp_wagers_${column}_createdAt" ON "pvp_wagers" ("${column}", "createdAt")`,
      );
      await queryRunner.query(`DROP INDEX "IDX_pvp_wagers_${column}"`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['playerAId', 'playerBId']) {
      await queryRunner.query(`CREATE INDEX "IDX_pvp_wagers_${column}" ON "pvp_wagers" ("${column}")`);
      await queryRunner.query(`DROP INDEX "IDX_pvp_wagers_${column}_createdAt"`);
    }
  }
}
