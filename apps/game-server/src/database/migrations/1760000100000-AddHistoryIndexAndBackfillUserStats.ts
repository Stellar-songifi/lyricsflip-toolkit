import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes `game_sessions.playerIds` for match history, and backfills the two
 * user columns nothing used to write. Timestamped after the toolkit's
 * migrations because it reads `pvp_wallet_links`.
 */
export class AddHistoryIndexAndBackfillUserStats1760000100000 implements MigrationInterface {
  name = 'AddHistoryIndexAndBackfillUserStats1760000100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_game_sessions_playerIds" ON "game_sessions" USING GIN ("playerIds")`,
    );
    await queryRunner.query(`
      UPDATE "users" u SET "gamesPlayed" = played.total
      FROM (
        SELECT player AS "userId", COUNT(*)::int AS total
        FROM "game_sessions", unnest("playerIds") AS player
        WHERE "status" = 'finished'
        GROUP BY player
      ) played
      WHERE u."id" = played."userId"
    `);
    // A wallet address is only ever stored after SEP-10 verification, so the
    // account's creation time stands in when there is no wallet link.
    await queryRunner.query(`
      UPDATE "users" u SET "walletVerifiedAt" = COALESCE(
        (SELECT l."verifiedAt" FROM "pvp_wallet_links" l
          WHERE l."playerId" = u."id"::text AND l."address" = u."walletAddress"),
        u."createdAt"
      )
      WHERE u."walletAddress" IS NOT NULL AND u."walletVerifiedAt" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The backfilled values are correct data, so only the index is removed.
    await queryRunner.query(`DROP INDEX "IDX_game_sessions_playerIds"`);
  }
}
