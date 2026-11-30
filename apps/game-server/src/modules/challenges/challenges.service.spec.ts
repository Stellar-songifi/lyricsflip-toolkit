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
        url: `lyricsflip://challenge/${persistedCode}`,
      }),
    );
  });
});

describe('challenges schema', () => {
  it('keeps the unique index on code the insert retry depends on', () => {
    // Without this constraint a colliding insert succeeds as a duplicate code
    // instead of raising 23505, and the retry above never fires.
    const onCode = getMetadataArgsStorage().indices.find(
      (index) => index.target === Challenge && (index.columns as string[]).includes('code'),
    );

    expect(onCode).toBeDefined();
    expect(onCode?.unique).toBe(true);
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
import { ForbiddenException } from '@nestjs/common';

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
