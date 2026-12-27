import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createAppDataSource } from '../src/config/data-source';
import { Difficulty, Lyric } from '../src/modules/lyrics/entities/lyric.entity';

export const LYRICS = Array.from({ length: 14 }, (_, i) => ({
  snippet: `Test snippet number ${i} la la la`,
  artist: `Artist ${i}`,
  title: `Song Title ${i}`,
  genre: 'Pop',
  decade: 2010,
  difficulty: Difficulty.EASY,
}));

/** Recreates the e2e database, runs every migration and seeds lyrics. */
export async function resetDatabase(): Promise<void> {
  const name = process.env.DB_NAME as string;
  const admin = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  const dataSource = createAppDataSource();
  await dataSource.initialize();
  await dataSource.runMigrations();
  await dataSource.getRepository(Lyric).save(LYRICS);
  await dataSource.destroy();
}

export async function bootApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  // Supertest clients share a loopback proxy. Give each wallet its own sign-in quota.
  app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');
  await app.listen(0, '127.0.0.1');
  return app;
}

export interface Player {
  id: string;
  token: string;
  wallet: Keypair;
}

let nextClient = 1;

/** Signs in with a fresh wallet through SEP-10. */
export async function signIn(app: INestApplication): Promise<Player> {
  const wallet = Keypair.random();
  const clientIp = `192.0.2.${nextClient++}`;
  const server = app.getHttpServer();
  const challenge = await request(server)
    .post('/auth/stellar/challenge')
    .set('X-Forwarded-For', clientIp)
    .send({ walletAddress: wallet.publicKey() })
    .expect(201);
  const tx = TransactionBuilder.fromXDR(challenge.body.transactionXdr, Networks.TESTNET);
  tx.sign(wallet);
  const verified = await request(server)
    .post('/auth/stellar/verify')
    .set('X-Forwarded-For', clientIp)
    .send({ walletAddress: wallet.publicKey(), signedTransactionXdr: tx.toXDR() })
    .expect(201);
  return { id: verified.body.user.id, token: verified.body.accessToken, wallet };
}

export function auth(player: Player): [string, string] {
  return ['Authorization', `Bearer ${player.token}`];
}

/** Polls `check` until it returns a truthy value or the timeout passes. */
export async function eventually<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
