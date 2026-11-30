import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EntityManager, In, Raw, Repository } from 'typeorm';
import { GameSession, GameSessionStatus, GameMode } from './entities/game-session.entity';
import { describeFilters, LyricsService } from '../lyrics/lyrics.service';
import { Lyric } from '../lyrics/entities/lyric.entity';
import { UsersService } from '../users/users.service';
import { GuessOutcome, scoreLyricGuess, SPEED_BONUS_ENABLED } from './scoring';
import type { AppConfig } from '../../config/configuration';
import { RequestContext } from '../../config/request-context';

export interface PublicLyric {
  id: string;
  snippet: string;
  genre: string;
  decade: number;
  /** Unix timestamp (ms) when this round's deadline expires. */
  roundEndsAt: number;
}

export interface GuessResult {
  outcome: GuessOutcome;
  pointsAwarded: number;
  streak: number;
  nextLyric: PublicLyric | null;
  sessionStatus: GameSessionStatus;
  /** Rounds this session runs for; `currentRound` reaches it on the last guess. */
  totalRounds: number;
  /**
   * True when this player has answered the current round but the round has
   * not advanced yet because other players in the session are still to
   * answer (head-to-head and rooms). Solo sessions never set this.
   */
  waitingForOpponent: boolean;
}

/** Emitted once, by the server, when a session's last round is scored. */
export interface SessionFinishedEvent {
  requestId?: string;
  sessionId: string;
  mode: GameMode;
  playerIds: string[];
  scores: Record<string, number>;
}

/** Options for {@link GameService.createSession}. */
export interface CreateSessionOptions {
  /** Stay `waiting` until {@link GameService.activate}, for a staked match. */
  waitForStakes?: boolean;
  /**
   * Rounds this session runs for, overriding `ROUNDS_PER_SESSION`. Lets a game
   * mode pick its own length (a coin flip wants 1, trivia might want 20).
   */
  rounds?: number;
  /**
   * Per-round time budget in seconds, overriding `ROUND_SECONDS`. Useful for
   * test modes or time-attack variants.
   */
  roundSeconds?: number;
  /** Only serve lyrics of this genre (case-insensitive). */
  genre?: string;
  /** Only serve lyrics from this decade. */
  decade?: number;
}

/**
 * Game session lifecycle. All per-session state lives on the `game_sessions`
 * row (streaks, seen lyric ids, scores) rather than in process-local Maps,
 * so a restart, rolling deploy or crash mid-session does not lose it
 * (issue #2).
 */
@Injectable()
export class GameService {
  /**
   * Replaceable clock; tests swap this out to avoid sleeping.
   * Always call `this.now()` rather than `Date.now()` inside this class.
   */
  now: () => number = Date.now;
  private readonly logger = new Logger(GameService.name);

  constructor(
    @InjectRepository(GameSession)
    private readonly sessionsRepository: Repository<GameSession>,
    private readonly lyricsService: LyricsService,
    private readonly usersService: UsersService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService<AppConfig, true>,
    @Optional() private readonly requestContext?: RequestContext,
  ) {}

  /**
   * Warns at boot when the lyric pool is smaller than a default session, so a
   * fresh install with a handful of seeded lyrics is visible in the logs
   * before a game crashes mid-round (issue #37).
   */
  async onModuleInit(): Promise<void> {
    const roundsPerSession = this.configService.get('roundsPerSession', { infer: true });
    const available = await this.lyricsService.count();
    if (available < roundsPerSession) {
      this.logger.warn(
        `Lyric pool has ${available} lyrics but ROUNDS_PER_SESSION is ${roundsPerSession}; ` +
          'sessions may finish early or be refused.',
      );
    }
  }

  /**
   * Starts a session. With `waitForStakes`, it stays `waiting` until
   * {@link activate} is called, so a staked match can't be played before
   * both stakes are confirmed.
   *
   * The session's length comes from `ROUNDS_PER_SESSION` unless `options.rounds`
   * overrides it. It is stored on the session, so changing the environment
   * variable never moves the finishing line of a session already in progress.
   */
  async createSession(
    hostUserId: string,
    mode: GameMode,
    options: CreateSessionOptions = {},
  ): Promise<GameSession> {
    if (
      options.rounds !== undefined &&
      (!Number.isInteger(options.rounds) || options.rounds < 1)
    ) {
      throw new BadRequestException('rounds must be a positive integer');
    }
    if (
      options.roundSeconds !== undefined &&
      (!Number.isInteger(options.roundSeconds) || options.roundSeconds < 1)
    ) {
      throw new BadRequestException('roundSeconds must be a positive integer');
    }
    const totalRounds: number =
      options.rounds ?? this.configService.get('roundsPerSession', { infer: true });
    const roundSeconds: number =
      options.roundSeconds ?? this.configService.get('roundSeconds', { infer: true });

    const filters = { genre: options.genre, decade: options.decade };
    const described = describeFilters(filters);
    const available = await this.lyricsService.count(filters);
    if (available === 0 && described) {
      throw new BadRequestException(`No lyrics match ${described}; try different filters`);
    }
    if (available < totalRounds) {
      const matching = described ? ` matching ${described}` : '';
      throw new BadRequestException(
        `Not enough lyrics${matching} for a ${totalRounds}-round session (only ${available} available)`,
      );
    }

    const lyric = await this.lyricsService.getRandom([], filters);
    const shownAt = new Date(this.now());

    const session = this.sessionsRepository.create({
      mode,
      status: options.waitForStakes ? GameSessionStatus.WAITING : GameSessionStatus.ACTIVE,
      playerIds: [hostUserId],
      currentLyricId: lyric.id,
      currentRound: 1,
      totalRounds,
      roundSeconds,
      roundStartedAt: shownAt,
      currentLyricShownAt: shownAt,
      genre: options.genre ?? null,
      decade: options.decade ?? null,
      scores: { [hostUserId]: 0 },
      currentStreak: {},
      seenLyricIds: [lyric.id],
      roundAnswers: {},
    });
    return this.sessionsRepository.save(session);
  }

  async joinSession(sessionId: string, userId: string): Promise<GameSession> {
    const session = await this.getSession(sessionId);
    if (session.status === GameSessionStatus.FINISHED || session.status === GameSessionStatus.CANCELLED) {
      throw new BadRequestException('This session is over');
    }
    if (session.mode === GameMode.SOLO && !session.playerIds.includes(userId)) {
      throw new BadRequestException('Solo sessions only take one player');
    }
    if (session.mode === GameMode.HEAD_TO_HEAD && session.playerIds.length >= 2) {
      throw new BadRequestException('Head-to-head sessions only take two players');
    }
    if (!session.playerIds.includes(userId)) {
      session.playerIds.push(userId);
      session.scores[userId] = 0;
      session.currentStreak[userId] = 0;
      await this.sessionsRepository.save(session);
    }
    return session;
  }

  /**
   * Makes a waiting session playable. No-op if it's already active. The first
   * card is only now being served, so the round and speed-bonus clocks restart.
   */
  async activate(sessionId: string): Promise<GameSession> {
    const shownAt = new Date(this.now());
    await this.sessionsRepository.update(
      { id: sessionId, status: GameSessionStatus.WAITING },
      { status: GameSessionStatus.ACTIVE, roundStartedAt: shownAt, currentLyricShownAt: shownAt },
    );
    return this.getSession(sessionId);
  }

  /** Cancels a session that hasn't started. A played session is left alone. */
  async cancel(sessionId: string): Promise<void> {
    await this.sessionsRepository.update(
      { id: sessionId, status: GameSessionStatus.CANCELLED },
      { status: GameSessionStatus.CANCELLED },
    );
  }

  async getSession(sessionId: string): Promise<GameSession> {
    const session = await this.sessionsRepository.findOne({ where: { id: sessionId } });
    if (!session) {
      throw new NotFoundException(`Game session ${sessionId} not found`);
    }
    return session;
  }

  /** Finished/cancelled sessions the player took part in, newest first. */
  async historyForUser(userId: string, limit = 50): Promise<GameSession[]> {
    return this.sessionsRepository.find({
      where: {
        playerIds: Raw((alias) => `:userId = ANY(${alias})`, { userId }),
        status: In([GameSessionStatus.FINISHED, GameSessionStatus.CANCELLED]),
      },
      order: { createdAt: 'DESC' },
      take: Math.min(limit, 100),
    });
  }

  async requireParticipant(sessionId: string, userId: string): Promise<GameSession> {
    const session = await this.getSession(sessionId);
    if (!session.playerIds.includes(userId)) {
      throw new ForbiddenException('You are not a player in this session');
    }
    return session;
  }

  async getCurrentLyric(sessionId: string): Promise<PublicLyric> {
    const session = await this.getSession(sessionId);
    if (!session.currentLyricId) {
      throw new BadRequestException('Session has no active card');
    }
    return toPublicLyric(await this.lyricsService.findById(session.currentLyricId), session);
  }

  /**
   * Closes a round whose deadline has passed without all answers being
   * submitted. Scores absent players 0 for the round and advances (or
   * finishes) the session exactly as a normal guess would.
   *
   * Safe to call repeatedly: it is a no-op if the session is not active, if
   * the deadline has not yet passed, or if all players already answered.
   * Returns `true` when it advanced the round, `false` otherwise.
   */
  async closeExpiredRound(sessionId: string): Promise<boolean> {
    const locked = await this.sessionsRepository.manager.transaction(async (manager) => {
      const session = await manager.findOne(GameSession, {
        where: { id: sessionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) return null;
      if (session.status !== GameSessionStatus.ACTIVE) return null;
      if (!session.roundStartedAt) return null;
      if (this.now() < deadlineOf(session)) return null;

      const nextLyric = await this.advanceRound(manager, session);
      return { session, nextLyric };
    });

    if (!locked) return false;

    const { session, nextLyric } = locked;

    if (nextLyric) {
      this.eventEmitter.emit('round.advanced', { sessionId, lyric: nextLyric });
    } else {
      this.emitFinished(session);
    }

    return true;
  }

  /**
   * Scores a guess and advances the session. Runs inside a transaction that
   * takes a pessimistic write lock on the session row, so two guesses that
   * arrive together (two players, or a double-tap over HTTP and the socket)
   * can no longer both read the same row and race to `save()` (issue #27).
   * Only the lyric lookup and the session write happen inside the lock;
   * `awardXp` and the emitted events happen after commit.
   *
   * A guess submitted after the round deadline scores 0 and is treated as a
   * miss for streak purposes, but it still advances the round so the session
   * never stalls.
   *
   * In head-to-head and room sessions every player answers the same card:
   * the round only advances once all players have answered (issue #26). A
   * player who has already answered the current round is rejected with
   * `400 Already answered` until the round advances.
   */
  async submitGuess(sessionId: string, userId: string, guessText: string): Promise<GuessResult> {
    const locked = await this.sessionsRepository.manager.transaction(async (manager) => {
      const session = await manager.findOne(GameSession, {
        where: { id: sessionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) {
        throw new NotFoundException(`Game session ${sessionId} not found`);
      }
      if (session.status !== GameSessionStatus.ACTIVE) {
        throw new BadRequestException('Session is not active');
      }
      if (!session.currentLyricId) {
        throw new BadRequestException('Session has no active card');
      }
      if (!session.playerIds.includes(userId)) {
        throw new BadRequestException('Player is not part of this session');
      }

      const roundAnswers = session.roundAnswers ?? {};
      const roundKey = String(session.currentRound);
      const answersThisRound = roundAnswers[roundKey] ?? {};
      if (answersThisRound[userId]) {
        throw new BadRequestException('Already answered');
      }

      const now = this.now();
      const isExpired = now > deadlineOf(session);
      const lyric = await this.lyricsService.findById(session.currentLyricId);
      const streak = session.currentStreak[userId] ?? 0;

      // A late guess counts as a miss and scores 0.
      let outcome = GuessOutcome.MISS;
      let points = 0;
      if (!isExpired) {
        const timing =
          SPEED_BONUS_ENABLED[session.mode] && session.currentLyricShownAt
            ? {
                elapsedMs: now - new Date(session.currentLyricShownAt).getTime(),
                windowMs: session.roundSeconds * 1000,
              }
            : undefined;
        ({ outcome, points } = scoreLyricGuess(guessText, lyric, streak, timing));
      }

      if (outcome === GuessOutcome.CORRECT) {
        session.currentStreak[userId] = streak + 1;
      } else if (outcome === GuessOutcome.MISS) {
        session.currentStreak[userId] = 0;
      }

      session.scores[userId] = (session.scores[userId] ?? 0) + points;

      // Record this player's answer for the current round.
      answersThisRound[userId] = { outcome, points };
      roundAnswers[roundKey] = answersThisRound;
      session.roundAnswers = roundAnswers;

      const roundClosed =
        isExpired || session.playerIds.every((id) => Boolean(answersThisRound[id]));

      let nextLyric: PublicLyric | null = null;
      if (roundClosed) {
        nextLyric = await this.advanceRound(manager, session);
      } else {
        await manager.save(GameSession, session);
      }

      return { session, outcome, points, nextLyric, waitingForOpponent: !roundClosed };
    });

    const { session, outcome, points, nextLyric, waitingForOpponent } = locked;

    await this.usersService.awardXp(userId, points, outcome !== GuessOutcome.MISS);

    if (session.status === GameSessionStatus.FINISHED) {
      // Reload after commit so settlement uses the canonical finished scores.
      this.emitFinished(await this.getSession(sessionId));
    }

    this.eventEmitter.emit('guess.submitted', {
      requestId: this.requestContext?.requestId,
      sessionId,
      userId,
      outcome,
      points,
    });

    return {
      outcome,
      pointsAwarded: points,
      streak: session.currentStreak[userId] ?? 0,
      nextLyric,
      sessionStatus: session.status,
      totalRounds: session.totalRounds,
      waitingForOpponent,
    };
  }

  /**
   * Deals the next card, or finishes the session when the last round is over or
   * the (possibly filtered) pool has no unseen lyric left (issue #37). Mutates
   * and persists `session`; call it only while holding the row lock. Returns
   * `null` when the session finished.
   */
  private async advanceRound(
    manager: EntityManager,
    session: GameSession,
  ): Promise<PublicLyric | null> {
    const next =
      session.currentRound >= session.totalRounds ? null : await this.nextLyricFor(session);

    if (!next) {
      const finished = {
        status: GameSessionStatus.FINISHED,
        currentLyricId: null,
        roundStartedAt: null,
        currentLyricShownAt: null,
        scores: session.scores,
        currentStreak: session.currentStreak,
        roundAnswers: session.roundAnswers,
      };
      // A conditional update, not an unconditional save(): the finish event
      // (and the settlement it triggers) must fire from the transition that
      // actually closed the session (issue #28).
      const result = await manager.update(
        GameSession,
        { id: session.id, status: GameSessionStatus.ACTIVE },
        finished,
      );
      if (!result.affected) {
        throw new ConflictException('Session was already finished');
      }
      Object.assign(session, finished);
      return null;
    }

    const shownAt = new Date(this.now());
    session.seenLyricIds = [...session.seenLyricIds, next.id];
    session.currentLyricId = next.id;
    session.currentRound += 1;
    session.roundStartedAt = shownAt;
    session.currentLyricShownAt = shownAt;
    await manager.save(GameSession, session);
    return toPublicLyric(next, session);
  }

  /** An unseen lyric matching the session's filters, or `null` if none is left. */
  private async nextLyricFor(session: GameSession): Promise<Lyric | null> {
    try {
      return await this.lyricsService.getRandom(session.seenLyricIds, {
        genre: session.genre,
        decade: session.decade,
      });
    } catch (err) {
      if (err instanceof NotFoundException) return null;
      throw err;
    }
  }

  private emitFinished(session: GameSession): void {
    const finished: SessionFinishedEvent = {
      requestId: this.requestContext?.requestId,
      sessionId: session.id,
      mode: session.mode,
      playerIds: [...session.playerIds],
      scores: { ...session.scores },
    };
    this.eventEmitter.emit('game.session.finished', finished);
  }
}

/** When the current round closes, as a Unix timestamp in ms. */
function deadlineOf(session: { roundStartedAt: Date | null; roundSeconds: number }): number {
  return session.roundStartedAt
    ? new Date(session.roundStartedAt).getTime() + session.roundSeconds * 1000
    : Infinity;
}

function toPublicLyric(
  lyric: { id: string; snippet: string; genre: string; decade: number },
  session: { roundStartedAt: Date | null; roundSeconds: number },
): PublicLyric {
  const startedAt = session.roundStartedAt ? new Date(session.roundStartedAt).getTime() : Date.now();
  return {
    id: lyric.id,
    snippet: lyric.snippet,
    genre: lyric.genre,
    decade: lyric.decade,
    roundEndsAt: startedAt + session.roundSeconds * 1000,
  };
}
