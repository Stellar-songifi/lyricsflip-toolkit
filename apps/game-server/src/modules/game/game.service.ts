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
import { primaryRepository } from '@lyricsflip-toolkit/server';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ArrayContains, EntityManager, In, LessThan, Raw, Repository } from 'typeorm';
import { GameSession, GameSessionStatus, GameMode } from './entities/game-session.entity';
import { describeFilters, LyricsService } from '../lyrics/lyrics.service';
import { Lyric } from '../lyrics/entities/lyric.entity';
import {
  DEFAULT_ROOM_MAX_PLAYERS,
  GameMode,
  GameSession,
  GameSessionStatus,
  MAX_ROOM_MAX_PLAYERS,
  MIN_ROOM_MAX_PLAYERS,
} from './entities/game-session.entity';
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
  /** XP actually credited after any solo cap; may be less than `pointsAwarded`. */
  xpAwarded: number;
  /** True when the solo XP cap reduced (or zeroed) this guess's XP. */
  capHit: boolean;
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

/** Most rooms one discovery request returns. */
export const OPEN_ROOMS_DEFAULT_LIMIT = 50;
export const OPEN_ROOMS_MAX_LIMIT = 100;

/** Opaque continuation token for room discovery: `createdAt|id`. */
export interface OpenRoomsCursor {
  createdAt: Date;
  id: string;
}

export function encodeOpenRoomsCursor(cursor: OpenRoomsCursor): string {
  return `${cursor.createdAt.toISOString()}|${cursor.id}`;
}

export function decodeOpenRoomsCursor(raw: string): OpenRoomsCursor {
  const separator = raw.lastIndexOf('|');
  if (separator <= 0) {
    throw new BadRequestException('Invalid cursor');
  }
  const createdAt = new Date(raw.slice(0, separator));
  const id = raw.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) {
    throw new BadRequestException('Invalid cursor');
  }
  return { createdAt, id };
}

/** One page of open rooms plus the cursor for the next page, if any. */
export interface OpenRoomsPage {
  rooms: OpenRoom[];
  nextCursor: string | null;
}

/** Most due sessions one round-expiry scan closes. */
export const DUE_ROUNDS_SCAN_LIMIT = 100;

/** A room waiting in its lobby with a free seat. */
export interface OpenRoom {
  id: string;
  hostUserId: string;
  hostUsername: string;
  playerCount: number;
  maxPlayers: number;
  createdAt: Date;
  /** When an empty lobby is closed if nobody joins (issue #298). */
  expiresAt: Date;
}
export type MatchResult = 'win' | 'loss' | 'draw' | 'completed' | 'cancelled';

/** A past session, with the outcome from the requesting player's side. */
export type MatchHistoryEntry = GameSession & { result: MatchResult; score: number };

export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 100;

/**
 * Opaque keyset cursor for match history: the `(createdAt, id)` of the last
 * row a page returned. Encoded as base64url JSON so clients treat it as a
 * token. `createdAt` is an ISO-8601 string (millisecond precision).
 */
export interface HistoryCursor {
  createdAt: string;
  id: string;
}

export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/** Returns `null` when the token is not a cursor this server issued. */
export function decodeHistoryCursor(token: string): HistoryCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as HistoryCursor).createdAt === 'string' &&
      typeof (parsed as HistoryCursor).id === 'string' &&
      !Number.isNaN(Date.parse((parsed as HistoryCursor).createdAt))
    ) {
      return { createdAt: (parsed as HistoryCursor).createdAt, id: (parsed as HistoryCursor).id };
    }
  } catch {
    // fall through: malformed token
  }
  return null;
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
  /** Seats in a room, host included. Rooms only; defaults to {@link DEFAULT_ROOM_MAX_PLAYERS}. */
  maxPlayers?: number;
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
  ) {
    this.primarySessions = primaryRepository(sessionsRepository);
  }

  /**
   * Session reads that drive gameplay and settlement must see this server's
   * own writes, so they go to the primary. Only lag-tolerant listings
   * (`listOpenRooms`, `historyForUser`) use `sessionsRepository`, which may
   * read a replica.
   */
  private readonly primarySessions: Repository<GameSession>;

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
   * Active lyric counts grouped by genre and decade, plus the round count a
   * default session needs, so the setup UI can grey out combinations that
   * session creation would refuse (issue #306).
   */
  async lyricAvailability(): Promise<{
    byGenre: Record<string, number>;
    byDecade: Record<number, number>;
    requiredRounds: number;
  }> {
    const availability = await this.lyricsService.availability();
    const requiredRounds: number = this.configService.get('roundsPerSession', { infer: true });
    return { ...availability, requiredRounds };
  }

  /**
   * Starts a session. With `waitForStakes`, it stays `waiting` until
   * {@link activate} is called, so a staked match can't be played before
   * both stakes are confirmed. A room always starts `waiting`: it is a lobby
   * until its host calls {@link startRoom}.
   *
   * The session's length comes from `ROUNDS_PER_SESSION` unless `options.rounds`
   * overrides it. It is stored on the session, so changing the environment
   * variable never moves the finishing line of a session already in progress.
   */
  async createSession(
    hostUserId: string,
    mode: GameMode,
    options: CreateSessionOptions = {},
    manager?: EntityManager,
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
    const isRoom = mode === GameMode.ROOM;
    if (options.maxPlayers !== undefined) {
      if (!isRoom) {
        throw new BadRequestException('maxPlayers only applies to rooms');
      }
      if (
        !Number.isInteger(options.maxPlayers) ||
        options.maxPlayers < MIN_ROOM_MAX_PLAYERS ||
        options.maxPlayers > MAX_ROOM_MAX_PLAYERS
      ) {
        throw new BadRequestException(
          `maxPlayers must be an integer from ${MIN_ROOM_MAX_PLAYERS} to ${MAX_ROOM_MAX_PLAYERS}`,
        );
      }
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
      status:
        isRoom || options.waitForStakes ? GameSessionStatus.WAITING : GameSessionStatus.ACTIVE,
      playerIds: [hostUserId],
      maxPlayers: isRoom ? (options.maxPlayers ?? DEFAULT_ROOM_MAX_PLAYERS) : null,
      currentLyricId: lyric.id,
      currentRound: 1,
      totalRounds,
      roundSeconds,
      // A room's first deadline starts when the host starts the game.
      roundStartedAt: isRoom ? null : shownAt,
      currentLyricShownAt: shownAt,
      genre: options.genre ?? null,
      decade: options.decade ?? null,
      scores: { [hostUserId]: 0 },
      xpAwarded: { [hostUserId]: 0 },
      currentStreak: {},
      seenLyricIds: [lyric.id],
      roundAnswers: {},
    });
    return manager ? manager.save(GameSession, session) : this.sessionsRepository.save(session);
  }

  /**
   * Adds a player. The row is locked so simultaneous joins can't take more
   * seats than there are. Re-joining a session you're already in is a no-op.
   */
  async joinSession(
    sessionId: string,
    userId: string,
    outer?: EntityManager,
  ): Promise<GameSession> {
    // Inside a caller's transaction, join as part of it.
    const run = <R>(fn: (m: EntityManager) => Promise<R>) =>
      outer ? fn(outer) : this.sessionsRepository.manager.transaction(fn);
    return run(async (manager) => {
      const session = await this.lockSession(manager, sessionId);
      if (
        session.status === GameSessionStatus.FINISHED ||
        session.status === GameSessionStatus.CANCELLED
      ) {
        throw new BadRequestException('This session is over');
      }
      if (session.playerIds.includes(userId)) return session;

      if (session.mode === GameMode.SOLO) {
        throw new BadRequestException('Solo sessions only take one player');
      }
      if (session.mode === GameMode.HEAD_TO_HEAD && session.playerIds.length >= 2) {
        throw new BadRequestException('Head-to-head sessions only take two players');
      }
      if (session.mode === GameMode.ROOM) {
        if (session.status !== GameSessionStatus.WAITING) {
          throw new BadRequestException('This room has already started');
        }
        if (this.isLobbyExpired(session)) {
          throw new BadRequestException('This room has expired');
        }
        if (session.playerIds.length >= (session.maxPlayers ?? DEFAULT_ROOM_MAX_PLAYERS)) {
          throw new BadRequestException('This room is full');
        }
      }

      session.playerIds = [...session.playerIds, userId];
      session.scores[userId] = 0;
      session.xpAwarded = { ...(session.xpAwarded ?? {}), [userId]: 0 };
      session.currentStreak[userId] = 0;
      return manager.save(GameSession, session);
    });
  }

  /** Closes a room's lobby and starts the first round. Only the host may. */
  async startRoom(sessionId: string, userId: string): Promise<GameSession> {
    return this.sessionsRepository.manager.transaction(async (manager) => {
      const session = await this.lockSession(manager, sessionId);
      if (session.mode !== GameMode.ROOM) {
        throw new BadRequestException('Only rooms are started by a host');
      }
      if (session.playerIds[0] !== userId) {
        throw new ForbiddenException('Only the host can start the room');
      }
      if (session.status !== GameSessionStatus.WAITING) {
        throw new BadRequestException('This room is not waiting to start');
      }
      const shownAt = new Date(this.now());
      session.status = GameSessionStatus.ACTIVE;
      session.roundStartedAt = shownAt;
      session.currentLyricShownAt = shownAt;
      return manager.save(GameSession, session);
    });
  }

  /**
   * Rooms still in their lobby with a free seat, newest first.
   *
   * The host's username is joined in the same statement (issue #297): the
   * listing is one read regardless of how many rooms share a host, instead of
   * one `users` lookup per room.
   */
  async listOpenRooms(
    { cursor, limit = OPEN_ROOMS_DEFAULT_LIMIT }: { cursor?: string; limit?: number } = {},
  ): Promise<OpenRoomsPage> {
    const take = Math.min(Math.max(limit, 1), OPEN_ROOMS_MAX_LIMIT);
    const query = this.sessionsRepository
      .createQueryBuilder('session')
      .leftJoin('users', 'host', 'host.id = session.playerIds[1]')
      .select('session.id', 'id')
      .addSelect('session.playerIds[1]', 'hostUserId')
      .addSelect('host.username', 'hostUsername')
      .addSelect('cardinality(session.playerIds)::int', 'playerCount')
      .addSelect('COALESCE(session.maxPlayers, :seats)::int', 'maxPlayers')
      .addSelect('session.createdAt', 'createdAt')
      .where('session.mode = :mode', { mode: GameMode.ROOM })
      .andWhere('session.status = :status', { status: GameSessionStatus.WAITING })
      .andWhere('cardinality(session.playerIds) < COALESCE(session.maxPlayers, :seats)', {
        seats: DEFAULT_ROOM_MAX_PLAYERS,
      })
      // An empty lobby past its TTL is closed, so it never shows up here (#298).
      .andWhere(
        '(cardinality(session.playerIds) > 1 OR session.createdAt > :lobbyCutoff)',
        { lobbyCutoff: this.lobbyCutoff() },
      );

    if (cursor) {
      const { createdAt, id } = decodeOpenRoomsCursor(cursor);
      // Keyset pagination: `id` breaks ties so equal timestamps never repeat or skip.
      query.andWhere('(session.createdAt, session.id) < (:cursorCreatedAt, :cursorId)', {
        cursorCreatedAt: createdAt,
        cursorId: id,
      });
    }

    const rows = await query
      .orderBy('session.createdAt', 'DESC')
      .addOrderBy('session.id', 'DESC')
      .limit(take + 1)
      .getRawMany<{
        id: string;
        hostUserId: string;
        hostUsername: string | null;
        playerCount: number;
        maxPlayers: number;
        createdAt: Date;
      }>();

    const hasMore = rows.length > take;
    const page = hasMore ? rows.slice(0, take) : rows;
    const rooms = page.map((row) => ({
      id: row.id,
      hostUserId: row.hostUserId,
      hostUsername: row.hostUsername ?? '',
      playerCount: Number(row.playerCount),
      maxPlayers: Number(row.maxPlayers),
      createdAt: row.createdAt,
      expiresAt: this.lobbyExpiresAt(row.createdAt),
    }));
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last ? encodeOpenRoomsCursor({ createdAt: last.createdAt, id: last.id }) : null;

    return { rooms, nextCursor };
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

  /**
   * Closes empty waiting room lobbies older than the configured TTL (#298).
   * Only rows still `waiting` with just the host seated are touched, so a room
   * that started (or filled) before the sweep is left playable.
   */
  async closeExpiredLobbies(): Promise<number> {
    const result = await this.primarySessions
      .createQueryBuilder()
      .update(GameSession)
      .set({ status: GameSessionStatus.CANCELLED })
      .where('mode = :mode', { mode: GameMode.ROOM })
      .andWhere('status = :status', { status: GameSessionStatus.WAITING })
      .andWhere('cardinality("playerIds") = 1')
      .andWhere('"createdAt" <= :cutoff', { cutoff: this.lobbyCutoff() })
      .execute();
    const closed = result.affected ?? 0;
    if (closed > 0) {
      this.logger.log(`Closed ${closed} expired room lobby(ies)`);
    }
    return closed;
  }

  /** Cancels a session that hasn't started. A played session is left alone. */
  async cancel(sessionId: string): Promise<void> {
    await this.sessionsRepository.update(
      { id: sessionId, status: GameSessionStatus.WAITING },
      { status: GameSessionStatus.CANCELLED },
    );
  }

  async getSession(sessionId: string): Promise<GameSession> {
    const session = await this.primarySessions.findOne({ where: { id: sessionId } });
    if (!session) {
      throw new NotFoundException(`Game session ${sessionId} not found`);
    }
    return session;
  }

  /**
   * One page of the finished/cancelled sessions the player took part in,
   * newest first. `ArrayContains` (`@>`) is what lets Postgres use the GIN
   * index on `playerIds`; `= ANY(...)` would not.
   *
   * Pass `cursor` (from a previous page's `nextCursor`) for a keyset read that
   * stays stable while new sessions finish: rows are ordered by
   * `(createdAt DESC, id DESC)` and the cursor resumes strictly after the last
   * row returned, so a newer finish can't shift or duplicate rows. `page` is
   * the legacy offset path and is ignored when `cursor` is given.
   */
  async historyForUser(
    userId: string,
    {
      page = 1,
      limit = HISTORY_DEFAULT_LIMIT,
      cursor,
    }: { page?: number; limit?: number; cursor?: string } = {},
  ): Promise<MatchHistoryEntry[]> {
    const take = Math.min(limit, HISTORY_MAX_LIMIT);
    const baseWhere = {
      playerIds: ArrayContains([userId]),
      status: In([GameSessionStatus.FINISHED, GameSessionStatus.CANCELLED]),
    };

    let where: Record<string, unknown> = baseWhere;
    let skip: number | undefined = (page - 1) * take;

    if (cursor !== undefined) {
      const decoded = decodeHistoryCursor(cursor);
      if (!decoded) {
        throw new BadRequestException('Invalid history cursor');
      }
      const at = new Date(decoded.createdAt);
      // Keyset predicate: strictly older than the cursor row, or the same
      // timestamp with a smaller id (the tie-breaker in the ORDER BY).
      where = [
        { ...baseWhere, createdAt: LessThan(at) },
        { ...baseWhere, createdAt: at, id: LessThan(decoded.id) },
      ];
      skip = undefined;
    }

    const sessions = await this.sessionsRepository.find({
      where: where as never,
      // `id` breaks ties so a row can't appear on two pages.
      order: { createdAt: 'DESC', id: 'DESC' },
      skip,
      take,
    });

    return sessions.map((session) => ({
      ...session,
      result: matchResultFor(session, userId),
      score: session.scores[userId] ?? 0,
    }));
  }

  /**
   * Cursor page of {@link historyForUser}: the entries plus the token for the
   * next page, or `null` when this was the last one.
   */
  async historyPageForUser(
    userId: string,
    { limit = HISTORY_DEFAULT_LIMIT, cursor }: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: MatchHistoryEntry[]; nextCursor: string | null }> {
    const take = Math.min(limit, HISTORY_MAX_LIMIT);
    // Ask for one extra row to learn whether another page exists.
    const rows = await this.historyForUser(userId, { limit: take + 1, cursor });
    const items = rows.slice(0, take);
    const last = items[items.length - 1];
    const nextCursor =
      rows.length > take && last
        ? encodeHistoryCursor({ createdAt: new Date(last.createdAt).toISOString(), id: last.id })
        : null;
    return { items, nextCursor };
  }

  /** The session, only if the user is one of its players. */
  async requireParticipant(sessionId: string, userId: string): Promise<GameSession> {
    const session = await this.getSession(sessionId);
    if (!session.playerIds.includes(userId)) {
      throw new ForbiddenException('You are not a player in this session');
    }
    return session;
  }

  /**
   * True when this player has already answered the current round but the
   * round has not advanced yet because other players still owe an answer.
   * Derived from persisted `roundAnswers`, so it survives a client refresh.
   */
  hasAnsweredCurrentRound(session: GameSession, userId: string): boolean {
    if (session.status !== GameSessionStatus.ACTIVE) return false;
    const answers = session.roundAnswers?.[String(session.currentRound)] ?? {};
    return Boolean(answers[userId]);
  }

  async getCurrentLyric(sessionId: string): Promise<PublicLyric> {
    const session = await this.getSession(sessionId);
    // Showing the card in the lobby would hand early joiners a head start.
    if (session.mode === GameMode.ROOM && session.status === GameSessionStatus.WAITING) {
      throw new BadRequestException("This room hasn't started yet");
    }
    if (!session.currentLyricId) {
      throw new BadRequestException('Session has no active card');
    }
    return this.toPublicLyric(await this.lyricsService.findById(session.currentLyricId), session);
  }

  /**
   * Closes a round whose deadline has passed without all answers being
   * submitted. Scores absent players 0 for the round and advances (or
   * finishes) the session exactly as a normal guess would.
   *
   * Safe to call repeatedly: it is a no-op if the session is not active or
   * the deadline has not yet passed.
   * Returns `true` when it advanced the round, `false` otherwise.
   */
  async closeExpiredRound(sessionId: string): Promise<boolean> {
    const locked = await this.sessionsRepository.manager.transaction(async (manager) => {
      const session = await manager.findOne(GameSession, {
        where: { id: sessionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) return null;
      // Waiting rooms (and finished/cancelled sessions) are never touched.
      if (session.status !== GameSessionStatus.ACTIVE) return null;
      // Re-check the deadline under the row lock: a second worker that waited
      // on the lock sees the round already advanced and its fresh deadline.
      if (!session.roundStartedAt || this.now() < deadlineOf(session)) return null;

      const advance = await this.advanceRound(manager, session);
      return { session, ...advance };
    });

    if (!locked) return false;

    const { session, justFinished, nextLyric } = locked;

    if (justFinished) {
      this.emitFinished(session);
    } else if (nextLyric) {
      this.eventEmitter.emit('round.advanced', { sessionId, lyric: nextLyric });
    }
    return true;
  }

  /**
   * Bounded scan of active sessions whose round deadline has passed. Each
   * candidate is closed through {@link closeExpiredRound}, which re-checks the
   * deadline under a row lock, so simultaneous workers advance a round once.
   */
  async closeDueRounds(limit = DUE_ROUNDS_SCAN_LIMIT): Promise<number> {
    const now = this.now();
    const due = await this.primarySessions
      .createQueryBuilder('session')
      .where('session.status = :status', { status: GameSessionStatus.ACTIVE })
      .andWhere('session.roundStartedAt IS NOT NULL')
      .andWhere(
        "session.roundStartedAt + (session.roundSeconds * interval '1 second') <= :now",
        { now: new Date(now) },
      )
      .orderBy('session.roundStartedAt', 'ASC')
      .take(limit)
      .getMany();

    let closed = 0;
    for (const session of due) {
      try {
        if (await this.closeExpiredRound(session.id)) closed += 1;
      } catch (err) {
        this.logger.warn(
          `Failed to close expired round for session ${session.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return closed;
  }

  /**
   * Scores a guess and advances the session. Runs inside a transaction that
   * takes a pessimistic write lock on the session row, so two guesses that
   * arrive together (two players, or a double-tap over HTTP and the socket)
   * can no longer both read the same row and race to `save()` (issue #27).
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
  async submitGuess(
    sessionId: string,
    userId: string,
    guessText: string,
    expectedRound?: number,
  ): Promise<GuessResult> {
    const locked = await this.sessionsRepository.manager.transaction(async (manager) => {
      const session = await this.lockSession(manager, sessionId);
      if (session.status !== GameSessionStatus.ACTIVE) {
        throw new BadRequestException('Session is not active');
      }
      if (!session.currentLyricId) {
        throw new BadRequestException('Session has no active card');
      }
      if (!session.playerIds.includes(userId)) {
        throw new BadRequestException('Player is not part of this session');
      }
      // A guess is bound to the round the client was showing. A stale request
      // (the round already advanced) is rejected without touching the current
      // round, and the client is told which round to reload (issue #294).
      if (expectedRound !== undefined && expectedRound !== session.currentRound) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: 'Round has already advanced; reload the current card',
          code: 'STALE_ROUND',
          currentRound: session.currentRound,
        });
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
        // A guess can name either the title or the artist; `scoreLyricGuess`
        // scores both, honours aliases and featured-artist credits, and only
        // adds the speed bonus where the mode enables it.
        ({ outcome, points } = scoreLyricGuess(guessText, lyric, streak, timing));
      }

      if (outcome === GuessOutcome.CORRECT) {
        session.currentStreak[userId] = streak + 1;
      } else if (outcome === GuessOutcome.MISS) {
        session.currentStreak[userId] = 0;
      }

      // Solo play is capped per session so grinding a single-player loop can't
      // run away with the leaderboard. Head-to-head is uncapped. The game score
      // still reflects the full points; only the XP credited is capped.
      const alreadyAwarded = session.scores[userId] ?? 0;
      const isSolo = session.mode === GameMode.SOLO;
      const cap = this.configService.get('soloXpCap', { infer: true });
      const xpAwardedSoFar = session.xpAwarded?.[userId] ?? 0;
      const remaining = isSolo ? Math.max(0, cap - xpAwardedSoFar) : points;
      const xpAward = isSolo ? Math.min(points, remaining) : points;
      const capHit = isSolo && xpAward < points;

      session.scores[userId] = alreadyAwarded + points;
      session.xpAwarded = { ...(session.xpAwarded ?? {}), [userId]: xpAwardedSoFar + xpAward };

      // Record this player's answer for the current round.
      answersThisRound[userId] = { outcome, points };
      roundAnswers[roundKey] = answersThisRound;
      session.roundAnswers = roundAnswers;

      // The round closes on a late guess, or once every player has answered.
      const roundOver =
        isExpired || session.playerIds.every((id) => Boolean(answersThisRound[id]));
      const advance: RoundAdvance = roundOver
        ? await this.advanceRound(manager, session)
        : { justFinished: false, nextLyric: null };

      await manager.save(GameSession, session);

      return {
        session,
        outcome,
        points,
        xpAward,
        capHit,
        nextLyric: advance.nextLyric,
        justFinished: advance.justFinished,
        waitingForOpponent: !roundOver,
      };
    });

    const { session, outcome, points, xpAward, capHit, nextLyric, justFinished, waitingForOpponent } =
      locked;

    // Post-commit phase: credit XP and emit events only after the save landed.
    await this.usersService.awardXp(userId, xpAward, outcome);

    if (justFinished) {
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
      xpAwarded: xpAward,
      capHit,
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
        xpAwarded: session.xpAwarded,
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
  private async lockSession(manager: EntityManager, sessionId: string): Promise<GameSession> {
    const session = await manager.findOne(GameSession, {
      where: { id: sessionId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!session) {
      throw new NotFoundException(`Game session ${sessionId} not found`);
    }
    return session;
  }

  /**
   * Ends the current round of a locked, active session: deals the next card,
   * or finishes the session after the last round. A shrinking pool with no
   * unseen lyric left also finishes it, rather than failing mid-game (#37).
   */
  private async advanceRound(manager: EntityManager, session: GameSession): Promise<RoundAdvance> {
    let next: Awaited<ReturnType<LyricsService['getRandom']>> | null = null;
    if (session.currentRound < session.totalRounds) {
      try {
        next = await this.lyricsService.getRandom(session.seenLyricIds);
      } catch (err) {
        if (!(err instanceof NotFoundException)) throw err;
      }
    }

    if (next) {
      session.seenLyricIds = [...session.seenLyricIds, next.id];
      session.currentLyricId = next.id;
      session.currentRound += 1;
      session.roundStartedAt = new Date(this.now());
      await manager.save(GameSession, session);
      return { justFinished: false, nextLyric: this.toPublicLyric(next, session) };
    }

  /** A lyric the session hasn't shown yet, or `null` when none is left. */
  private async nextUnseenLyric(seenLyricIds: string[]): Promise<Lyric | null> {
    try {
      return await this.lyricsService.getRandom(seenLyricIds);
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  private advanceRound(session: GameSession, next: Lyric): void {
    session.seenLyricIds = [...session.seenLyricIds, next.id];
    session.currentLyricId = next.id;
    session.currentRound += 1;
    session.roundStartedAt = new Date(this.now());
  }

  /**
   * The single `active` → `finished` transition. The update is conditional, so
   * it succeeds once per session, and every player's `gamesPlayed` is counted
   * in the same transaction (issue #97).
   */
  private async finishSession(manager: EntityManager, session: GameSession): Promise<void> {
    const finished = {
      status: GameSessionStatus.FINISHED,
      currentLyricId: null,
      roundStartedAt: null,
    };
    // A conditional update, not an unconditional save(), so a session can only
    // finish once.
    const result = await manager.update(
      GameSession,
      { id: session.id, status: GameSessionStatus.ACTIVE },
      {
        ...finished,
        scores: session.scores,
        xpAwarded: session.xpAwarded,
        currentStreak: session.currentStreak,
        roundAnswers: session.roundAnswers,
      },
    );
    if (!result.affected) {
      throw new ConflictException('Session was already finished');
    }
    Object.assign(session, finished);
    return { justFinished: true, nextLyric: null };
  }

  private emitFinished(session: GameSession): void {
    const event: SessionFinishedEvent = {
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
    this.eventEmitter.emit('game.session.finished', event);
  }

  private toPublicLyric(
    lyric: { id: string; snippet: string; genre: string; decade: number },
    session: Pick<GameSession, 'roundStartedAt' | 'roundSeconds'>,
  ): PublicLyric {
    return {
      id: lyric.id,
      snippet: lyric.snippet,
      genre: lyric.genre,
      decade: lyric.decade,
      roundEndsAt: session.roundStartedAt ? deadlineOf(session) : this.now() + session.roundSeconds * 1000,
    };
  }
}

interface RoundAdvance {
  justFinished: boolean;
  nextLyric: PublicLyric | null;
}

/** When the current round closes, in ms. A round that hasn't started never does. */
function deadlineOf(session: Pick<GameSession, 'roundStartedAt' | 'roundSeconds'>): number {
  return session.roundStartedAt
    ? new Date(session.roundStartedAt).getTime() + session.roundSeconds * 1000
    : Infinity;
}
    await this.usersService.recordGamePlayed(session.playerIds, manager);
  }
}

function matchResultFor(session: GameSession, userId: string): MatchResult {
  if (session.status === GameSessionStatus.CANCELLED) return 'cancelled';
  const others = session.playerIds.filter((id) => id !== userId);
  if (others.length === 0) return 'completed';
  const mine = session.scores[userId] ?? 0;
  const best = Math.max(...others.map((id) => session.scores[id] ?? 0));
  if (mine === best) return 'draw';
  return mine > best ? 'win' : 'loss';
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
