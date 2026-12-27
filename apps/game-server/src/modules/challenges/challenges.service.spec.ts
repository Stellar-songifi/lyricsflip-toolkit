// GameService is injected as a fake below; stub the module so its imports don't load.
jest.mock('../game/game.service', () => ({ GameService: class GameService {} }));
// Only the stroop helpers are used here; load them without the rest of the toolkit.
jest.mock('@lyricsflip-toolkit/server', () => jest.requireActual('../../../../../packages/sdk/src/amount'));
import { ForbiddenException } from '@nestjs/common';
import { InternalServerErrorException } from '@nestjs/common';
import { getMetadataArgsStorage } from 'typeorm';
import { ChallengesService } from './challenges.service';
import { Challenge, ChallengeStatus } from './entities/challenge.entity';

/** The driver error PostgreSQL raises when `UQ_challenges_code` is violated. */
function uniqueViolation(shape: 'driverError' | 'top-level' = 'driverError'): Error {
  const error = new Error('duplicate key value violates unique constraint "UQ_challenges_code"');
  return shape === 'driverError'
    ? Object.assign(error, { driverError: { code: '23505' } })
    : Object.assign(error, { code: '23505' });
}

function setup() {
  /** Rows the repository actually accepted — a rejected `save` lands in none. */
  const persisted: Array<Record<string, unknown>> = [];
  const repo = {
    create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
    save: jest.fn(async (row: Record<string, unknown>) => {
      persisted.push(row);
      return row;
    }),
    findOne: jest.fn(async () => null),
  };
  const users = {
    findByUsername: jest.fn(async () => null as { id: string; username: string } | null),
    findById: jest.fn(async () => ({ id: 'host', username: 'hostie' })),
  };
  const notifications = { push: jest.fn(async () => undefined) };

  const service = new ChallengesService(
    repo as never,
    {} as never, // gameService
    {} as never, // wagerService
    {} as never, // walletLinks — not reached without a stakeAmount
    users as never,
    notifications as never,
  );
  return { service, repo, users, notifications, persisted };
}

const codeOfCall = (call: unknown[] | undefined) => (call?.[0] as { code: string }).code;

describe('ChallengesService unique challenge codes', () => {
  it('retries once with a new code when the insert collides', async () => {
    const { service, repo, persisted } = setup();
    repo.save.mockRejectedValueOnce(uniqueViolation());

    const summary = await service.create('host');

    expect(repo.save).toHaveBeenCalledTimes(2);
    expect(persisted).toHaveLength(1);
    const [first, second] = repo.create.mock.calls.map(codeOfCall);
    expect(second).not.toBe(first);
    expect(summary.code).toBe(second);
  });

  it('fails as a 500, not a plain Error, when two inserts collide in a row', async () => {
    const { service, repo } = setup();
    repo.save.mockRejectedValue(uniqueViolation());

    const error = await service.create('host').catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InternalServerErrorException);
    expect((error as InternalServerErrorException).getStatus()).toBe(500);
    // One attempt plus exactly one retry — no unbounded looping.
    expect(repo.save).toHaveBeenCalledTimes(2);
  });

  it('neither retries nor swallows a failure that is not a collision', async () => {
    const { service, repo } = setup();
    const connectionLost = Object.assign(new Error('connection terminated'), { code: '08006' });
    repo.save.mockRejectedValue(connectionLost);

    await expect(service.create('host')).rejects.toBe(connectionLost);
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it('recognises the violation whether the code sits on the error or its driverError', async () => {
    const { service, repo } = setup();
    repo.save.mockRejectedValueOnce(uniqueViolation('top-level'));

    await expect(service.create('host')).resolves.toMatchObject({
      status: ChallengeStatus.PENDING,
    });
    expect(repo.save).toHaveBeenCalledTimes(2);
  });

  it('never probes for a free code, so no check can race the insert', async () => {
    const { service, repo } = setup();

    await service.create('host');

    // The old loop's `findOne`-then-`save` proved nothing: two requests could
    // both read a code as free. Uniqueness is the constraint's job now.
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it('generates readable six-character codes with no look-alike characters', async () => {
    const { service, repo } = setup();

    for (let i = 0; i < 25; i += 1) {
      await service.create('host');
    }

    const codes = repo.create.mock.calls.map(codeOfCall);
    expect(codes).toHaveLength(25);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-9]{6}$/);
      expect(code).not.toMatch(/[0O1I]/);
    }
    expect(new Set(codes).size).toBeGreaterThan(1);
  });

  it('pushes the code that was actually persisted, after a retry', async () => {
    const { service, repo, users, notifications } = setup();
    users.findByUsername.mockResolvedValue({ id: 'friend', username: 'friend' });
    repo.save.mockRejectedValueOnce(uniqueViolation());

    await service.create('host', undefined, 'friend');

    const persistedCode = codeOfCall(repo.create.mock.calls[1]);
    expect(notifications.push).toHaveBeenCalledWith(
      'friend',
      'challenge.invite',
      expect.stringContaining(persistedCode),
      expect.objectContaining({
        code: persistedCode,
        url: `https://lyricsflip.stellarsongifi.com/challenge/${persistedCode}`,
      }),
    );
  });
});

describe('challenges schema', () => {
  it('keeps the unique index on code the insert retry depends on', () => {
    // Without this constraint a colliding insert succeeds as a duplicate code
    // instead of raising 23505, and the retry above never fires.
    const onCode = getMetadataArgsStorage().uniques.find(
      (index) => index.target === Challenge && (index.columns as string[]).includes('code'),
    );

    expect(onCode).toBeDefined();
    expect(onCode?.name).toBe('UQ_challenges_code');
  });
});

describe('ChallengesService rematch (#90)', () => {
  function rematchSetup(stakeAmount: string | null, status = 'finished') {
    const rows: Array<Record<string, any>> = [{ gameSessionId: 'session', stakeAmount }];
    const repo = {
      create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
      save: jest.fn(async (row: Record<string, unknown>) => {
        if (!rows.includes(row)) rows.push(row);
        return row;
      }),
      findOne: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((row) =>
            where.rematchOfSessionId
              ? row.rematchOfSessionId === where.rematchOfSessionId && row.status !== 'expired'
              : row.gameSessionId === where.gameSessionId,
          ) ?? null,
      ),
    };
    const games = {
      requireParticipant: jest.fn(async () => ({
        mode: 'head_to_head',
        status,
        playerIds: ['alice', 'bob'],
      })),
    };
    const wallets = { getAddress: jest.fn(async () => 'GADDRESS') };
    const users = { findById: jest.fn(async (id: string) => ({ id, username: id })) };
    const notifications = { push: jest.fn(async () => undefined) };
    const service = new ChallengesService(
      repo as never,
      games as never,
      {} as never,
      wallets as never,
      users as never,
      notifications as never,
    );
    return { service, repo, rows, notifications };
  }

  it('challenges the previous opponent at the same stake', async () => {
    const { service, rows, notifications } = rematchSetup('50000000');

    const summary = await service.rematch('session', 'bob');

    expect(summary).toMatchObject({ hostUserId: 'bob', stakeAmount: '50000000', status: 'pending' });
    expect(rows[1]).toMatchObject({ invitedUserId: 'alice', rematchOfSessionId: 'session' });
    expect(notifications.push).toHaveBeenCalledWith(
      'alice',
      'challenge.invite',
      expect.stringContaining('rematch'),
      expect.objectContaining({ code: summary.code }),
    );
  });

  it('gives the second player the same challenge instead of a rival one', async () => {
    const { service, repo, notifications } = rematchSetup(null);

    const first = await service.rematch('session', 'alice');
    const second = await service.rematch('session', 'bob');

    expect(second.code).toBe(first.code);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(notifications.push).toHaveBeenCalledTimes(1);
  });

  it('returns the winner when both players insert at once', async () => {
    const { service, repo, rows } = rematchSetup(null);
    repo.save.mockImplementationOnce(async () => {
      rows.push({ code: 'WINNER', rematchOfSessionId: 'session', status: 'pending', expiresAt: new Date(Date.now() + 60_000) });
      throw Object.assign(new Error('duplicate'), {
        driverError: { code: '23505', constraint: 'UQ_challenges_live_rematch' },
      });
    });

    await expect(service.rematch('session', 'alice')).resolves.toMatchObject({ code: 'WINNER' });
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it('refuses a match that has not finished', async () => {
    const { service } = rematchSetup(null, 'active');
    await expect(service.rematch('session', 'alice')).rejects.toThrow(/finished/);
  });
});

function pendingChallenge(overrides: Partial<Challenge> = {}): Challenge {
  return {
    id: 'c1',
    code: 'ABC123',
    hostUserId: 'host',
    invitedUserId: null,
    stakeAmount: null,
    status: ChallengeStatus.PENDING,
    gameSessionId: null,
    wagerId: null,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    ...overrides,
  } as Challenge;
}

function setupCancel(challenge: Challenge) {
  const repo = {
    findOne: jest.fn(async () => challenge),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const users = {
    findById: jest.fn(async () => ({ id: challenge.hostUserId, username: 'hostie' })),
    findByUsername: jest.fn(async () => null),
  };
  const notifications = { push: jest.fn(async () => undefined) };
  const service = new ChallengesService(
    repo as never,
    {} as never,
    {} as never,
    {} as never,
    users as never,
    notifications as never,
  );
  return { service, repo, users, notifications };
}

describe('ChallengesService cancel (issue #105)', () => {
  it('lets the host cancel a pending challenge', async () => {
    const { service, repo } = setupCancel(pendingChallenge());

    const summary = await service.cancel('ABC123', 'host');

    expect(summary.status).toBe(ChallengeStatus.CANCELLED);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'c1', status: ChallengeStatus.PENDING },
      { status: ChallengeStatus.CANCELLED },
    );
  });

  it('rejects a non-host cancel with 403', async () => {
    const { service } = setupCancel(pendingChallenge());

    await expect(service.cancel('ABC123', 'intruder')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('notifies the invited player when the host cancels', async () => {
    const { service, notifications } = setupCancel(pendingChallenge({ invitedUserId: 'friend' }));

    await service.cancel('ABC123', 'host');

    expect(notifications.push).toHaveBeenCalledWith(
      'friend',
      'challenge.cancel',
      expect.stringContaining('cancelled'),
      expect.objectContaining({ code: 'ABC123' }),
    );
  });

  it('makes a later accept fail with a clear cancelled message', async () => {
    const { service } = setupCancel(pendingChallenge({ status: ChallengeStatus.CANCELLED }));

    await expect(service.accept('ABC123', 'joiner')).rejects.toThrow(/cancelled/);
  });
});

describe('ChallengesService stake validation (issue #33)', () => {
  function stakedSetup(limits = { minStroops: '100', maxStroops: '1000000' }) {
    const repo = {
      create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
      save: jest.fn(async (row: Record<string, unknown>) => row),
      findOne: jest.fn(async () => null),
    };
    const config = { get: jest.fn(() => limits) };
    const service = new ChallengesService(
      repo as never,
      {} as never,
      {} as never,
      { getAddress: jest.fn(async () => 'GHOST') } as never,
      { findByUsername: jest.fn(async () => null) } as never,
      {} as never,
      config as never,
    );
    return { service, repo };
  }

  it.each(['0', '000'])('rejects a zero stake "%s" with a 400', async (stake) => {
    const { service, repo } = stakedSetup();
    await expect(service.create('host', stake)).rejects.toMatchObject({ status: 400 });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('rejects an amount past the i128 boundary', async () => {
    const { service } = stakedSetup({ minStroops: '1', maxStroops: (1n << 200n).toString() });
    const tooBig = (1n << 127n).toString();
    await expect(service.create('host', tooBig)).rejects.toMatchObject({ status: 400 });
  });

  it('enforces the configured limits with a clear message', async () => {
    const { service } = stakedSetup();
    await expect(service.create('host', '99')).rejects.toThrow('at least 100 stroops');
    await expect(service.create('host', '1000001')).rejects.toThrow('at most 1000000 stroops');
  });

  it('stores the stake without leading zeros', async () => {
    const { service } = stakedSetup();
    const summary = await service.create('host', '000500');
    expect(summary.stakeAmount).toBe('500');
  });
});

describe('ChallengesService.accept is atomic (issue #34)', () => {
  function acceptSetup() {
    const pending = {
      id: 'c1',
      code: 'ABCDEF',
      hostUserId: 'host',
      invitedUserId: null,
      stakeAmount: '500',
      status: ChallengeStatus.PENDING,
      expiresAt: new Date(Date.now() + 60_000),
      gameSessionId: null as string | null,
      wagerId: null as string | null,
    };
    // Committed state, plus a staged copy the transaction writes to.
    const db = { challenge: { ...pending }, sessions: [] as string[] };
    const manager: {
      update: jest.Mock;
      createQueryBuilder: jest.Mock;
      findOne: jest.Mock;
    } = {
      update: jest.fn(),
      createQueryBuilder: jest.fn(),
      findOne: jest.fn(),
    };
    const repo = {
      findOne: jest.fn(async () => ({ ...db.challenge })),
      manager: {
        transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => {
          const staged = { challenge: { ...db.challenge }, sessions: [...db.sessions] };
          manager.update.mockImplementation(
            async (_e: unknown, where: { status?: string }, set: Record<string, unknown>) => {
              if (where.status && staged.challenge.status !== where.status) return { affected: 0 };
              Object.assign(staged.challenge, set);
              return { affected: 1 };
            },
          );
          manager.findOne.mockImplementation(async () => ({ ...staged.challenge }));
          manager.createQueryBuilder.mockImplementation(() => {
            const qb: {
              _set?: Record<string, unknown>;
              _where?: { status?: string };
              update: () => unknown;
              set: (set: Record<string, unknown>) => unknown;
              where: (sql: string, params: { status?: string }) => unknown;
              execute: () => Promise<{ affected: number }>;
            } = {
              update: () => qb,
              set: (set) => {
                qb._set = set;
                return qb;
              },
              where: (_sql, params) => {
                qb._where = params;
                return qb;
              },
              execute: async () => {
                if (qb._where?.status && staged.challenge.status !== qb._where.status) {
                  return { affected: 0 };
                }
                if (staged.challenge.expiresAt.getTime() <= Date.now()) return { affected: 0 };
                Object.assign(staged.challenge, qb._set as Record<string, unknown>);
                return { affected: 1 };
              },
            };
            return qb;
          });
          stagedRef.current = staged;
          const result = await fn(manager); // throws → staged is discarded
          Object.assign(db, staged);
          return result;
        }),
      },
    };
    const stagedRef: { current: typeof db | null } = { current: null };
    const gameService = {
      createSession: jest.fn(async () => {
        stagedRef.current!.sessions.push('s1');
        return { id: 's1' };
      }),
      joinSession: jest.fn(async () => ({ id: 's1' })),
    };
    const wagerService = {
      create: jest.fn(async () => ({ id: 'w1' })),
      accept: jest.fn(async () => ({ id: 'w1' })),
    };
    const service = new ChallengesService(
      repo as never,
      gameService as never,
      wagerService as never,
      { getAddress: jest.fn(async () => 'GJOINER') } as never,
      {} as never,
      {} as never,
    );
    return { service, db, gameService, wagerService };
  }

  it('leaves the challenge pending and creates no session when createSession throws', async () => {
    const { service, db, gameService } = acceptSetup();
    gameService.createSession.mockRejectedValueOnce(new Error('boom'));

    await expect(service.accept('ABCDEF', 'joiner')).rejects.toThrow('boom');
    expect(db.challenge.status).toBe(ChallengeStatus.PENDING);
    expect(db.sessions).toEqual([]);
  });

  it('leaves no orphan session when wagerService.create throws', async () => {
    const { service, db, wagerService } = acceptSetup();
    wagerService.create.mockRejectedValueOnce(new Error('no wager'));

    await expect(service.accept('ABCDEF', 'joiner')).rejects.toThrow('no wager');
    expect(db.sessions).toEqual([]);
    expect(db.challenge).toMatchObject({ status: ChallengeStatus.PENDING, gameSessionId: null });
  });

  it('creates no session when the invitation elapsed before the claim', async () => {
    const { service, db, gameService } = acceptSetup();
    db.challenge.expiresAt = new Date(Date.now() - 1_000);

    await expect(service.accept('ABCDEF', 'joiner')).rejects.toThrow(/expired/);
    expect(db.sessions).toEqual([]);
    expect(db.challenge.status).toBe(ChallengeStatus.PENDING);
    expect(gameService.createSession).not.toHaveBeenCalled();
  });

  it('commits accepted-with-session before talking to the chain', async () => {
    const { service, db, wagerService } = acceptSetup();
    wagerService.accept.mockImplementationOnce(async () => {
      expect(db.challenge).toMatchObject({ status: ChallengeStatus.ACCEPTED, gameSessionId: 's1' });
      throw new Error('rpc down');
    });

    await expect(service.accept('ABCDEF', 'joiner')).resolves.toEqual({
      gameSessionId: 's1',
      wagerId: 'w1',
      pending: true,
    });
    expect(db.challenge).toMatchObject({
      status: ChallengeStatus.ACCEPTED,
      gameSessionId: 's1',
      wagerId: 'w1',
    });
  });

  it('resumes the committed match on retry without creating a second session or wager', async () => {
    const { service, db, gameService, wagerService } = acceptSetup();
    wagerService.accept.mockRejectedValueOnce(new Error('rpc down'));

    const first = await service.accept('ABCDEF', 'joiner');
    expect(first).toEqual({ gameSessionId: 's1', wagerId: 'w1', pending: true });

    const retry = await service.accept('ABCDEF', 'joiner');
    expect(retry).toEqual({ gameSessionId: 's1', wagerId: 'w1' });
    expect(gameService.createSession).toHaveBeenCalledTimes(1);
    expect(wagerService.create).toHaveBeenCalledTimes(1);
    expect(db.sessions).toEqual(['s1']);
    expect(db.challenge).toMatchObject({ gameSessionId: 's1', wagerId: 'w1' });
  });
});
