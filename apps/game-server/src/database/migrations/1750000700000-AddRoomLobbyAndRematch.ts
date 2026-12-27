import { MigrationInterface, QueryRunner } from 'typeorm';

/** Room capacity (`maxPlayers`) and the link from a rematch to its match. */
export class AddRoomLobbyAndRematch1750000700000 implements MigrationInterface {
  name = 'AddRoomLobbyAndRematch1750000700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "game_sessions" ADD "maxPlayers" integer`);
    await queryRunner.query(`ALTER TABLE "challenges" ADD "rematchOfSessionId" uuid`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_challenges_live_rematch" ON "challenges" ("rematchOfSessionId") WHERE "status" IN ('pending', 'accepted')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "UQ_challenges_live_rematch"`);
    await queryRunner.query(`ALTER TABLE "challenges" DROP COLUMN "rematchOfSessionId"`);
    await queryRunner.query(`ALTER TABLE "game_sessions" DROP COLUMN "maxPlayers"`);
  }
}
