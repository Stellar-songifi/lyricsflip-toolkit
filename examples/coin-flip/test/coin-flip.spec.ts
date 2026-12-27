import { randomUUID } from 'crypto';
import { Client } from 'pg';

// Isolate this run in its own schema before the app reads its config.
const schema = `coin_flip_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
process.env.DATABASE_URL =
  process.env.PVP_TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lyricsflip_test';
process.env.DATABASE_SCHEMA = schema;

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import request from 'supertest';
import { WagerService } from '@lyricsflip-toolkit/server';
import { CoinFlipService } from '../src/coin-flip.service';
import { AppModule } from '../src/app.module';

describe('coin flip (mock settlement)', () => {
  let app: INestApplication;
  let server: any;

  beforeAll(async () => {
    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    await pg.query(`CREATE SCHEMA "${schema}"`);
    await pg.end();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
  });

  async function login() {
    const wallet = Keypair.random();
    const challenge = await request(server).post('/login/challenge').send({ address: wallet.publicKey() }).expect(200);
    const tx = TransactionBuilder.fromXDR(challenge.body.transactionXdr, Networks.TESTNET);
    tx.sign(wallet);
    const res = await request(server)
      .post('/login/verify')
      .send({ address: wallet.publicKey(), signedTransactionXdr: tx.toXDR() })
      .expect(200);
    return { id: wallet.publicKey(), auth: ['Authorization', `Bearer ${res.body.token}`] as [string, string] };
  }

  it('flips a coin and pays one of the two players once both have staked', async () => {
    const alice = await login();
    const bob = await login();

    const flip = await request(server)
      .post('/flips')
      .set(...alice.auth)
      .send({ opponent: bob.id, stakeAmount: '10000000' })
      .expect(201);
    const id = flip.body.id;

    // Everything below is the toolkit's own routes.
    await request(server).post(`/wagers/${id}/accept`).set(...bob.auth).expect(200);
    await request(server).post(`/wagers/${id}/stake`).set(...alice.auth).send({}).expect(200);
    await request(server).post(`/wagers/${id}/stake`).set(...bob.auth).send({}).expect(200);

    let wager: any;
    for (let i = 0; i < 50; i++) {
      wager = (await request(server).get(`/wagers/${id}`).set(...alice.auth)).body;
      if (wager.status === 'won') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(wager.status).toBe('won');
    expect([alice.id, bob.id]).toContain(wager.winnerId);
  });

  it('asks nothing of the opponent until they accept', async () => {
    const alice = await login();
    const bob = await login();
    const flip = await request(server)
      .post('/flips')
      .set(...alice.auth)
      .send({ opponent: bob.id, stakeAmount: '10000000' })
      .expect(201);
    await request(server).post(`/wagers/${flip.body.id}/stake`).set(...bob.auth).send({}).expect(400);
  });

  it('gives players no way to pick the winner', async () => {
    const alice = await login();
    await request(server).post('/wagers/00000000-0000-4000-8000-000000000000/settle').set(...alice.auth).expect(404);
  });
});

describe('coin flip outcome persistence and recovery', () => {
  let app: INestApplication;
  let server: any;
  let pg: Client;


  async function boot() {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const instance = moduleRef.createNestApplication();
    instance.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await instance.init();
    return instance;
  }

  beforeAll(async () => {
    pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    await pg.query(`CREATE SCHEMA "${schema}"`);
    await pg.query(`SET search_path TO "${schema}"`);
    app = await boot();
    // Record actual transitions of mock escrow pots, even across app restarts.
    await pg.query(`
      CREATE TABLE payouts (wager_id uuid NOT NULL);
      CREATE FUNCTION record_payout() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO payouts VALUES (NEW.id);
        RETURN NEW;
      END $$;
      CREATE TRIGGER record_payout AFTER UPDATE ON pvp_mock_pots
        FOR EACH ROW WHEN (NEW.status = 'resolved' AND OLD.status <> 'resolved')
        EXECUTE FUNCTION record_payout();
    `);
    server = app.getHttpServer();
  });

  afterAll(async () => {
    try {
      await app?.close();
      await pg.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await pg.end();
    }
  });

  async function login() {
    const wallet = Keypair.random();
    const challenge = await request(server).post('/login/challenge').send({ address: wallet.publicKey() }).expect(200);
    const tx = TransactionBuilder.fromXDR(challenge.body.transactionXdr, Networks.TESTNET);
    tx.sign(wallet);
    const res = await request(server)
      .post('/login/verify')
      .send({ address: wallet.publicKey(), signedTransactionXdr: tx.toXDR() })
      .expect(200);
    return { id: wallet.publicKey(), auth: ['Authorization', `Bearer ${res.body.token}`] as [string, string] };
  }

  async function createFundedFlip() {
    const alice = await login();
    const bob = await login();
    const flip = await request(server)
      .post('/flips')
      .set(...alice.auth)
      .send({ opponent: bob.id, stakeAmount: '10000000' })
      .expect(201);
    const id = flip.body.id;
    await request(server).post(`/wagers/${id}/accept`).set(...bob.auth).expect(200);
    await request(server).post(`/wagers/${id}/stake`).set(...alice.auth).send({}).expect(200);
    await request(server).post(`/wagers/${id}/stake`).set(...bob.auth).send({}).expect(200);
    return { id, alice, bob };
  }

  async function waitForWager(id: string, auth: [string, string], predicate: (w: any) => boolean) {
    let wager: any;
    for (let i = 0; i < 100; i++) {
      wager = (await request(server).get(`/wagers/${id}`).set(...auth)).body;
      if (predicate(wager)) return wager;
      await new Promise((r) => setTimeout(r, 50));
    }
    return wager;
  }

  async function payoutCount(wagerId: string) {
    const res = await pg.query(
      `SELECT COUNT(*)::int AS count FROM payouts WHERE wager_id = $1`,
      [wagerId],
    );
    return res.rows[0].count as number;
  }

  it('records a single winner and a single payout for simultaneous wager.staked callbacks', async () => {
    const { id, alice, bob } = await createFundedFlip();

    const settled = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(settled.status).toBe('won');
    expect([alice.id, bob.id]).toContain(settled.winnerId);

    // Re-deliver the same event concurrently; the committed outcome must be reused.
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(server).post(`/wagers/${id}/stake`).set(...alice.auth).send({}),
      ),
    );
    for (const res of results) {
      expect([200, 400, 409]).toContain(res.status);
    }

    const after = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(after.winnerId).toBe(settled.winnerId);
    expect(await payoutCount(id)).toBe(1);
  });

  it('reuses the persisted winner after a restart and logs the committed result', async () => {
    const { id, alice, bob } = await createFundedFlip();
    const settled = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(settled.status).toBe('won');
    const winner = settled.winnerId;
    expect([alice.id, bob.id]).toContain(winner);

    await app.close();
    app = await boot();
    server = app.getHttpServer();

    const after = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(after.winnerId).toBe(winner);
    expect(await payoutCount(id)).toBe(1);
  });

  it('recovers a wager funded while the subscriber was absent', async () => {
    const alice = await login();
    const bob = await login();
    const flip = await request(server)
      .post('/flips')
      .set(...alice.auth)
      .send({ opponent: bob.id, stakeAmount: '10000000' })
      .expect(201);
    const id = flip.body.id;
    await request(server).post(`/wagers/${id}/accept`).set(...bob.auth).expect(200);
    await request(server).post(`/wagers/${id}/stake`).set(...alice.auth).send({}).expect(200);

    app.get(CoinFlipService).onModuleDestroy();
    await request(server).post(`/wagers/${id}/stake`).set(...bob.auth).send({}).expect(200);
    expect(await payoutCount(id)).toBe(0);
    await app.close();
    app = await boot();
    server = app.getHttpServer();

    const recovered = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(recovered.status).toBe('won');
    expect([alice.id, bob.id]).toContain(recovered.winnerId);
    expect(await payoutCount(id)).toBe(1);
  });

  it('does not let a failing flip block the next during recovery', async () => {
    app.get(CoinFlipService).onModuleDestroy();
    const flips = [await createFundedFlip(), await createFundedFlip()];
    const [first, second] = flips.sort((a, b) => a.id.localeCompare(b.id));
    await app.close();
    const settle = jest.spyOn(WagerService.prototype, 'settle')
      .mockRejectedValueOnce(new Error('simulated settlement failure'));
    try {
      app = await boot();
      server = app.getHttpServer();
      expect(settle.mock.calls.map(([id]) => id)).toEqual([first.id, second.id]);
    } finally {
      settle.mockRestore();
    }

    const secondSettled = await waitForWager(second.id, second.alice.auth, (w) => w.status === 'won');
    expect(secondSettled.status).toBe('won');
    expect([second.alice.id, second.bob.id]).toContain(secondSettled.winnerId);
  });

  it('leaves already completed flips unchanged', async () => {
    const { id, alice } = await createFundedFlip();
    const settled = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(settled.status).toBe('won');
    const winner = settled.winnerId;
    const payoutsBefore = await payoutCount(id);

    await app.close();
    app = await boot();
    server = app.getHttpServer();

    const after = await waitForWager(id, alice.auth, (w) => w.status === 'won');
    expect(after.status).toBe('won');
    expect(after.winnerId).toBe(winner);
    expect(await payoutCount(id)).toBe(payoutsBefore);
  });
});
