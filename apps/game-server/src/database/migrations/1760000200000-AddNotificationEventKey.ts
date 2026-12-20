import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNotificationEventKey1760000200000 implements MigrationInterface {
  name = 'AddNotificationEventKey1760000200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "notifications" ADD "eventKey" text`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_notifications_eventKey" ON "notifications" ("eventKey")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "UQ_notifications_eventKey"`);
    await queryRunner.query(`ALTER TABLE "notifications" DROP COLUMN "eventKey"`);
  }
}
