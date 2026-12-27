import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { randomInt } from 'crypto';
import { Challenge, ChallengeStatus, REMATCH_CONSTRAINT } from './entities/challenge.entity';
import { GameService } from '../game/game.service';
import { GameMode, GameSessionStatus } from '../game/entities/game-session.entity';
import {
  InvalidAmountError,
  WagerService,
  WalletLinkService,
  assertPositiveStroops,
  fromStroops,
} from '@lyricsflip-toolkit/server';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';
import { NotificationsService } from '../notifications/notifications.service';
import { deepLink } from '../notifications/deep-links';
import { isUniqueViolation } from '../../common/db-errors';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I — easy to read aloud
const CODE_LENGTH = 6;
/** Used when no ConfigService is injected (unit tests). */
const DEFAULT_STAKE_LIMITS = { minStroops: '1', maxStroops: '10000000000000' };
const CHALLENGE_TTL_MS = 15 * 60 * 1000;
/** One insert, plus a single retry on collision. */
const CODE_INSERT_ATTEMPTS = 2;

/** The columns `create` decides; `code` is generated per attempt instead. */
type NewChallenge = Pick<
  Challenge,
  'hostUserId' | 'stakeAmount' | 'invitedUserId' | 'status' | 'expiresAt'
> &
  Partial<Pick<Challenge, 'rematchOfSessionId'>>;

/** True when the insert lost a race to another rematch of the same match. */
function isRematchTaken(err: unknown): boolean {
  const error = err as { constraint?: string; driverError?: { constraint?: string } } | null;
  return (error?.constraint ?? error?.driverError?.constraint) === REMATCH_CONSTRAINT;
}

class RematchTakenError extends Error {}

/**
 * Serialises live rematch creation per source session inside this process, so
 * simultaneous taps from both players queue up instead of racing to insert.
 * The `UQ_challenges_live_rematch` index still covers multiple instances.
 */
const rematchLocks = new Map<string, Promise<unknown>>();

async function withRematchLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const previous = rematchLocks.get(sessionId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  rematchLocks.set(sessionId, settled);
  try {
    return await run;
  } finally {
    if (rematchLocks.get(sessionId) === settled) rematchLocks.delete(sessionId);
  }
}

export interface ChallengeSummary {
  code: string;
  status: ChallengeStatus;
  hostUserId: string;
  /** Stroops each player stakes, or null for an unstaked match. Shown before accepting. */
  stakeAmount: string | null;
  gameSessionId: string | null;
  wagerId: string | null;
  expiresAt: Date;
}

export interface AcceptChallengeResult {
  gameSessionId: string;
  wagerId: string | null;
  /**
   * True when the session and wager are committed but opening the pot failed
   * after the commit. The joiner can retry the same code to resume.
   */
  pending?: boolean;
}

@Injectable()
export class ChallengesService {
  private readonly logger = new Logger(ChallengesService.name);

  constructor(
    @InjectRepository(Challenge)
    private readonly challengesRepository: Repository<Challenge>,
    private readonly gameService: GameService,
    private readonly wagerService: WagerService,
    private readonly walletLinks: WalletLinkService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** Bulk-expire PENDING challenges whose expiresAt has passed. Runs every minute. */
  @Cron(CronExpression.EVERY_MINUTE)
  async sweepExpiredChallenges(): Promise<void> {
    const result = await this.challengesRepository
      .createQueryBuilder()
      .update(Challenge)
      .set({ status: ChallengeStatus.EXPIRED })
      .where('status = :status AND "expiresAt" < NOW()', { status: ChallengeStatus.PENDING })
      .execute();
    if (result.affected && result.affected > 0) {
      this.logger.log(`Swept ${result.affected} expired challenge(s)`);
    }
  }

  async create(hostUserId: string, rawStake?: string, opponentUsername?: string): Promise<ChallengeSummary> {
    const stakeAmount = rawStake === undefined ? undefined : this.validateStake(rawStake);
    const invited = opponentUsername ? await this.users.findByUsername(opponentUsername) : null;
    if (invited?.id === hostUserId) {
      throw new BadRequestException("You can't challenge yourself");
    }
    if (stakeAmount && !(await this.walletLinks.getAddress(hostUserId))) {
      throw new BadRequestException('Link a wallet before creating a staked challenge');
    }

    const challenge = await this.insertWithUniqueCode(
      this.pendingChallenge(hostUserId, stakeAmount ?? null, invited?.id ?? null),
    );
    if (invited) await this.invite(challenge, invited.id, 'challenged you');

    return this.toSummary(challenge);
  }

  /**
   * Challenges the opponent of a finished head-to-head match again, at the
   * same stake. Either player may call it. The first call creates a challenge
   * addressed to the other; later calls return that same challenge, so the
   * opponent's "Rematch" finds it (and accepts it) instead of making a rival
   * one. Nothing is staked until the challenge is accepted.
   */
  async rematch(sessionId: string, userId: string): Promise<ChallengeSummary> {
    const session = await this.gameService.requireParticipant(sessionId, userId);
    if (session.mode !== GameMode.HEAD_TO_HEAD) {
      throw new BadRequestException('Only head-to-head matches can be rematched');
    }
    if (session.status !== GameSessionStatus.FINISHED) {
      throw new BadRequestException('Only a finished match can be rematched');
    }
    const opponentId = session.playerIds.find((id) => id !== userId);
    if (!opponentId) {
      throw new BadRequestException('This match had no opponent');
    }

    return withRematchLock(sessionId, async () => {
      const existing = await this.findLiveRematch(sessionId);
      if (existing) return this.toSummary(existing);

      const original = await this.challengesRepository.findOne({
        where: { gameSessionId: sessionId },
      });
      const stakeAmount = original?.stakeAmount ?? null;
      if (stakeAmount && !(await this.walletLinks.getAddress(userId))) {
        throw new BadRequestException('Link a wallet before creating a staked challenge');
      }

      let challenge: Challenge;
      try {
        challenge = await this.insertWithUniqueCode({
          ...this.pendingChallenge(userId, stakeAmount, opponentId),
          rematchOfSessionId: sessionId,
        });
      } catch (err) {
        if (!(err instanceof RematchTakenError)) throw err;
        const winner = await this.findLiveRematch(sessionId);
        if (!winner) throw new ConflictException('Could not start the rematch; try again');
        return this.toSummary(winner);
      }
      await this.invite(challenge, opponentId, 'wants a rematch');

      return this.toSummary(challenge);
    });
  }

  /**
   * The host's live outgoing invitations: still-pending challenges that have
   * not expired, plus accepted ones that already point at a match so the host
   * can resume it. Expired and cancelled challenges are left out.
   */
  async listOutgoing(hostUserId: string): Promise<ChallengeSummary[]> {
    const challenges = await this.challengesRepository.find({
      where: {
        hostUserId,
        status: In([ChallengeStatus.PENDING, ChallengeStatus.ACCEPTED]),
      },
      order: { createdAt: 'DESC' },
    });
    const live: ChallengeSummary[] = [];
    for (const challenge of challenges) {
      const current = await this.expireIfDue(challenge);
      if (current.status === ChallengeStatus.EXPIRED) continue;
      if (current.status === ChallengeStatus.ACCEPTED && !current.gameSessionId) continue;
      live.push(this.toSummary(current));
    }
    return live;
  }

  async getByCode(code: string): Promise<ChallengeSummary> {
    const challenge = await this.loadByCode(code);
    return this.toSummary(await this.expireIfDue(challenge));
  }

  /**
   * The joiner accepts the challenge — and, if it carries a stake, the wager
   * with it: the code shows the stake before they accept, and accepting is
   * their explicit agreement. Only then is the escrow pot opened and a stake
   * requested from either player.
   *
   * A staked session stays `waiting` until both stakes are confirmed; the
   * host discovers it by polling `getByCode`.
   */
  async accept(code: string, joinerUserId: string): Promise<AcceptChallengeResult> {
    const challenge = await this.loadByCode(code);

    // Avoid saving a stale pending row over a concurrent claim. The transaction
    // below checks the deadline again against the database clock.
    if (
      challenge.status === ChallengeStatus.EXPIRED ||
      (challenge.status === ChallengeStatus.PENDING && challenge.expiresAt <= new Date())
    ) {
      throw new BadRequestException('This challenge has expired');
    }
    if (challenge.status === ChallengeStatus.CANCELLED) {
      throw new BadRequestException('This challenge has been cancelled');
    }
    if (challenge.hostUserId === joinerUserId) {
      throw new BadRequestException("You can't accept your own challenge");
    }
    if (challenge.invitedUserId && challenge.invitedUserId !== joinerUserId) {
      throw new BadRequestException('This challenge was sent to someone else');
    }
    if (challenge.status === ChallengeStatus.ACCEPTED) {
      // The session and wager are already committed. If the pot was never
      // opened (the accept call failed after the commit), the same joiner can
      // resume here instead of being told the challenge is gone.
      if (!challenge.gameSessionId) {
        throw new BadRequestException('This challenge has already been accepted');
      }
      return this.resumeAccepted(challenge, joinerUserId);
    }
    if (challenge.stakeAmount && !(await this.walletLinks.getAddress(joinerUserId))) {
      throw new BadRequestException('Link a wallet before accepting a staked challenge');
    }

    // Database-only steps in one transaction: claim, session, join, wager,
    // ids. If any of them fails the whole thing rolls back, the challenge
    // stays pending and the same code can be retried. The host's poll sees
    // either `pending` or `accepted` with a session id, never in between.
    const staked = Boolean(challenge.stakeAmount);
    const { gameSessionId, wagerId } = await this.challengesRepository.manager.transaction(
      async (manager) => {
        // Claim the challenge first so two joiners can't both accept it, and so
        // an invitation that elapsed while this request was in flight cannot be
        // claimed: the expiry check is part of the same conditional update.
        const claimed = await manager
          .createQueryBuilder()
          .update(Challenge)
          .set({ status: ChallengeStatus.ACCEPTED })
          .where('id = :id AND status = :status AND "expiresAt" > NOW()', {
            id: challenge.id,
            status: ChallengeStatus.PENDING,
          })
          .execute();
        if (!claimed.affected) {
          const current = await manager.findOne(Challenge, { where: { id: challenge.id } });
          if (current?.status === ChallengeStatus.EXPIRED) {
            throw new BadRequestException('This challenge has expired');
          }
          if (current?.status === ChallengeStatus.CANCELLED) {
            throw new BadRequestException('This challenge has been cancelled');
          }
          if (current?.status === ChallengeStatus.PENDING) {
            throw new BadRequestException('This challenge has expired');
          }
          throw new BadRequestException('This challenge has already been accepted');
        }

        const session = await this.gameService.createSession(
          challenge.hostUserId,
          GameMode.HEAD_TO_HEAD,
          { waitForStakes: staked },
          manager,
        );
        await this.gameService.joinSession(session.id, joinerUserId, manager);

        let createdWagerId: string | null = null;
        if (staked) {
          const wager = await this.wagerService.create(
            {
              matchId: session.id,
              playerAId: challenge.hostUserId,
              playerBId: joinerUserId,
              stakeAmount: challenge.stakeAmount as string,
            },
            manager,
          );
          createdWagerId = wager.id;
        }

        await manager.update(
          Challenge,
          { id: challenge.id },
          { gameSessionId: session.id, wagerId: createdWagerId },
        );
        return { gameSessionId: session.id, wagerId: createdWagerId };
      },
    );

    // Opening the pot talks to the chain, so it runs only after the commit. If
    // it fails the wager is left in a state the reconciler retries, and the
    // committed ids go back to the joiner with `pending: true` so a retry of
    // the same code resumes the match instead of starting a second one.
    if (wagerId) {
      try {
        await this.wagerService.accept(wagerId, joinerUserId);
      } catch (err) {
        this.logger.error(
          `Challenge ${challenge.code}: accepting wager ${wagerId} failed after commit: ${
            (err as Error).message
          }`,
        );
        return { gameSessionId, wagerId, pending: true };
      }
    }

    return { gameSessionId, wagerId };
  }

  /**
   * A retry of `accept` on a challenge whose session and wager already
   * committed. Re-opens the pot if it never opened, and returns the same ids
   * so the joiner lands in the match that already exists.
   */
  private async resumeAccepted(
    challenge: Challenge,
    joinerUserId: string,
  ): Promise<AcceptChallengeResult> {
    const gameSessionId = challenge.gameSessionId as string;
    const wagerId = challenge.wagerId;
    if (!wagerId) return { gameSessionId, wagerId: null };

    try {
      await this.wagerService.accept(wagerId, joinerUserId);
    } catch (err) {
      this.logger.error(
        `Challenge ${challenge.code}: resuming wager ${wagerId} failed: ${(err as Error).message}`,
      );
      return { gameSessionId, wagerId, pending: true };
    }
    return { gameSessionId, wagerId };
  }

  /**
   * The host cancels a still-pending challenge. Only the host may cancel, and
   * only while the challenge is `pending` — an accepted or expired challenge is
   * left alone. The invited player (if any) is notified.
   */
  async cancel(code: string, hostUserId: string): Promise<ChallengeSummary> {
    const challenge = await this.expireIfDue(await this.loadByCode(code));

    if (challenge.hostUserId !== hostUserId) {
      throw new ForbiddenException('Only the host can cancel this challenge');
    }
    if (challenge.status === ChallengeStatus.ACCEPTED) {
      throw new BadRequestException('This challenge has already been accepted');
    }
    if (challenge.status === ChallengeStatus.EXPIRED) {
      throw new BadRequestException('This challenge has expired');
    }
    if (challenge.status === ChallengeStatus.CANCELLED) {
      throw new BadRequestException('This challenge has already been cancelled');
    }

    // Conditional update so a concurrent accept can't be overwritten.
    const cancelled = await this.challengesRepository.update(
      { id: challenge.id, status: ChallengeStatus.PENDING },
      { status: ChallengeStatus.CANCELLED },
    );
    if (!cancelled.affected) {
      throw new BadRequestException('This challenge can no longer be cancelled');
    }
    challenge.status = ChallengeStatus.CANCELLED;

    if (challenge.invitedUserId) {
      const host = await this.users.findById(hostUserId);
      await this.notifications.push(
        challenge.invitedUserId,
        'challenge.cancel',
        `${host.username} cancelled their challenge. Code ${challenge.code}.`,
        { url: deepLink.challenge(challenge.code), code: challenge.code },
      );
    }

    return this.toSummary(challenge);
  }

  /**
   * Normalises a stake (no leading zeros) and checks it is a positive i128
   * within `MIN_STAKE_STROOPS`..`MAX_STAKE_STROOPS`. Done at creation, so a bad
   * stake never reaches `accept`.
   */
  private validateStake(raw: string): string {
    let stake: string;
    try {
      stake = assertPositiveStroops(raw, 'stakeAmount');
    } catch (err) {
      if (err instanceof InvalidAmountError) throw new BadRequestException((err as Error).message);
      throw err;
    }
    const { minStroops, maxStroops } =
      this.config?.get<typeof DEFAULT_STAKE_LIMITS>('stakeLimits') ?? DEFAULT_STAKE_LIMITS;
    if (BigInt(stake) < BigInt(minStroops)) {
      throw new BadRequestException(`stakeAmount must be at least ${minStroops} stroops`);
    }
    if (BigInt(stake) > BigInt(maxStroops)) {
      throw new BadRequestException(`stakeAmount must be at most ${maxStroops} stroops`);
    }
    return stake;
  }

  /**
   * Inserts a row whose `code` is unique, letting the database decide.
   *
   * A "read to check the code is free, then insert" loop is not atomic: two
   * requests can both see the same code as free and both try to insert it, so
   * the check proves nothing about the insert. `UQ_challenges_code` is what
   * actually serialises them, so we generate a code, insert, and treat a
   * unique violation as "someone beat us to it, try once more".
   *
   * Anything that is not a unique violation is a real failure and propagates
   * untouched; two collisions in a row (vanishingly unlikely at 6 characters
   * over a 32-symbol alphabet) surface as a 500 rather than a plain `Error`.
   */
  private async insertWithUniqueCode(input: NewChallenge): Promise<Challenge> {
    for (let attempt = 0; attempt < CODE_INSERT_ATTEMPTS; attempt++) {
      const challenge = this.challengesRepository.create({
        ...input,
        code: this.randomCode(),
      });
      try {
        return await this.challengesRepository.save(challenge);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (isRematchTaken(err)) throw new RematchTakenError();
      }
    }
    throw new InternalServerErrorException('Could not generate a unique challenge code');
  }

  private pendingChallenge(
    hostUserId: string,
    stakeAmount: string | null,
    invitedUserId: string | null,
  ): NewChallenge {
    return {
      hostUserId,
      stakeAmount,
      invitedUserId,
      status: ChallengeStatus.PENDING,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    };
  }

  private async invite(challenge: Challenge, invitedUserId: string, verb: string): Promise<void> {
    const host = await this.users.findById(challenge.hostUserId);
    const stake = challenge.stakeAmount ? ` for ${fromStroops(challenge.stakeAmount)}` : '';
    await this.notifications.push(
      invitedUserId,
      'challenge.invite',
      `${host.username} ${verb}${stake}. Code ${challenge.code}.`,
      { url: deepLink.challenge(challenge.code), code: challenge.code },
    );
  }

  /** The match's rematch challenge, unless there is none or it has expired. */
  private async findLiveRematch(sessionId: string): Promise<Challenge | null> {
    const found = await this.challengesRepository.findOne({
      where: {
        rematchOfSessionId: sessionId,
        status: In([ChallengeStatus.PENDING, ChallengeStatus.ACCEPTED]),
      },
    });
    if (!found) return null;
    const current = await this.expireIfDue(found);
    return current.status === ChallengeStatus.EXPIRED ? null : current;
  }

  private randomCode(): string {
    return Array.from(
      { length: CODE_LENGTH },
      () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
    ).join('');
  }

  private async loadByCode(code: string): Promise<Challenge> {
    const challenge = await this.challengesRepository.findOne({
      where: { code: code.toUpperCase() },
    });
    if (!challenge) {
      throw new NotFoundException(`No challenge found for code ${code}`);
    }
    return challenge;
  }

  private async expireIfDue(challenge: Challenge): Promise<Challenge> {
    if (challenge.status === ChallengeStatus.PENDING && challenge.expiresAt < new Date()) {
      challenge.status = ChallengeStatus.EXPIRED;
      return this.challengesRepository.save(challenge);
    }
    return challenge;
  }

  private toSummary(challenge: Challenge): ChallengeSummary {
    return {
      code: challenge.code,
      status: challenge.status,
      hostUserId: challenge.hostUserId,
      stakeAmount: challenge.stakeAmount,
      gameSessionId: challenge.gameSessionId,
      wagerId: challenge.wagerId,
      expiresAt: challenge.expiresAt,
    };
  }
}
