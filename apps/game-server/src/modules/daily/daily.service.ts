import {
  ConflictException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, EntityManager, LessThan, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { DailyChallenge } from './entities/daily-challenge.entity';
import { DailyAttempt } from './entities/daily-attempt.entity';
import { Lyric } from '../lyrics/entities/lyric.entity';
import { LyricsService } from '../lyrics/lyrics.service';
import { UsersService } from '../users/users.service';
import { GuessOutcome, scoreLyricGuess } from '../game/scoring';
import { pickDeterministic, utcDay } from './daily-seed';

export const DAILY_LYRIC_COUNT = 5;
/** Default and maximum page size for the daily standings leaderboard. */
export const DAILY_LEADERBOARD_DEFAULT_LIMIT = 20;
export const DAILY_LEADERBOARD_MAX_LIMIT = 100;
/** How many previous days' picks to keep out of today's pool. */
export const DAILY_RECENT_DAYS = 7;

/**
 * Thrown when the catalog cannot fill a day. Carries the counts so operators
 * can see how short the catalog is; the HTTP layer turns it into a 503.
 */
export class DailyCapacityError extends ServiceUnavailableException {
  constructor(
    readonly available: number,
    readonly required: number = DAILY_LYRIC_COUNT,
  ) {
    super(
      `Not enough lyrics to build a daily challenge: need ${required}, have ${available}`,
    );
    this.name = 'DailyCapacityError';
  }
}
/** Normalizes a `date` column value (string or Date) to `YYYY-MM-DD`. */
function toDateString(value: string | Date): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

/** True when `next` is the UTC day immediately after `prev`. */
function isNextUtcDay(prev: string, next: string): boolean {
  const d = new Date(prev + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10) === next;
}

export interface DailyView {
  date: string;
  lyrics: Array<{
    id: string;
    snippet: string;
    genre: string;
    decade: number;
    /** The player's attempt, if they've made one. Answers are revealed only after it. */
    attempt: { outcome: string; points: number; title: string; artist: string } | null;
  }>;
  totalPoints: number;
  complete: boolean;
}

/**
 * The daily challenge: the same five lyrics for every player on a UTC day,
 * one guess each. Ported and simplified from Lyricsflip_server.
 */
@Injectable()
export class DailyService {
  constructor(
    @InjectRepository(DailyChallenge) private readonly days: Repository<DailyChallenge>,
    @InjectRepository(DailyAttempt) private readonly attempts: Repository<DailyAttempt>,
    @InjectRepository(Lyric) private readonly lyricsRepo: Repository<Lyric>,
    private readonly lyrics: LyricsService,
    private readonly users: UsersService,
  ) {}

  /** Today's lyric ids, chosen once per day and then fixed. */
  async lyricIdsFor(date = utcDay()): Promise<string[]> {
    const existing = await this.days.findOne({ where: { date } });
    if (existing) return existing.lyricIds;

    const all = await this.lyricsRepo.find({ select: { id: true } });
    const allIds = all.map((l) => l.id);
    if (allIds.length < DAILY_LYRIC_COUNT) {
      // A too-small catalog can't fill a day; surface it loudly instead of
      // shipping a "complete" day with fewer than DAILY_LYRIC_COUNT lyrics.
      // Nothing is inserted, so the day stays uninitialized until the catalog
      // grows and the next request can build it.
      throw new DailyCapacityError(allIds.length);
    }

    // Keep the last DAILY_RECENT_DAYS of picks out of today's pool so the same
    // lyric doesn't reappear day after day.
    const recent = await this.days.find({
      where: { date: LessThan(date) },
      order: { date: 'DESC' },
      take: DAILY_RECENT_DAYS,
    });
    const exclude = recent.flatMap((d) => d.lyricIds);

    const lyricIds = pickDeterministic(allIds, DAILY_LYRIC_COUNT, date, exclude);
    // Another request may have fixed the day first; keep whichever landed.
    await this.days.createQueryBuilder().insert().values({ date, lyricIds }).orIgnore().execute();
    return (await this.days.findOneOrFail({ where: { date } })).lyricIds;
  }

  async view(userId: string, date = utcDay()): Promise<DailyView> {
    const ids = await this.lyricIdsFor(date);
    const mine = await this.attempts.find({ where: { userId, challengeDate: date } });
    const lyrics = await this.lyricsRepo.find({ where: { id: In(ids) }, withDeleted: true });
    const byId = new Map(lyrics.map((lyric) => [lyric.id, lyric]));
    const view = ids.map((id) => {
      const lyric = byId.get(id);
      if (!lyric) {
        throw new NotFoundException(`Lyric ${id} not found`);
      }
      const attempt = mine.find((a) => a.lyricId === lyric.id);
      return {
        id: lyric.id,
        snippet: lyric.snippet,
        genre: lyric.genre,
        decade: lyric.decade,
        attempt: attempt
          ? { outcome: attempt.outcome, points: attempt.points, title: lyric.title, artist: lyric.artist }
          : null,
      };
    });
    return {
      date,
      lyrics: view,
      totalPoints: mine.reduce((sum, a) => sum + a.points, 0),
      complete: mine.length >= ids.length,
    };
  }

  async guess(userId: string, lyricId: string, guessText: string, date = utcDay()) {
    // A submission for a day that has already rolled over must not create an
    // attempt today; tell the client to refresh instead.
    const today = utcDay();
    if (date !== today) {
      throw new ConflictException({
        code: 'DAY_CHANGED',
        message: 'The daily challenge has rolled over to a new day',
        date: today,
      });
    }
    const ids = await this.lyricIdsFor(date);
    if (!ids.includes(lyricId)) {
      throw new BadRequestException("That lyric isn't in today's challenge");
    }
    const lyric = await this.lyrics.findById(lyricId);
    // No timing: the daily challenge never pays a speed bonus.
    const best = scoreLyricGuess(guessText, lyric, 0);

    // The attempt and its XP award share one transaction (issue #307): if the
    // award fails, the attempt rolls back so a retry can still land, and the
    // reveal is only returned once both have committed.
    await this.attempts.manager.transaction(async (manager) => {
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(DailyAttempt)
        .values({ userId, challengeDate: date, lyricId, outcome: best.outcome, points: best.points })
        .orIgnore()
        .returning(['id'])
        .execute();
      if (!inserted.raw.length) {
        throw new BadRequestException("You've already answered this one today");
      }
      await this.users.awardXp(userId, best.points, best.outcome !== GuessOutcome.MISS, manager, 'daily');
    });

    const answered = await this.attempts.count({ where: { userId, challengeDate: date } });
    if (answered >= ids.length) {
      await this.updateDailyStreak(userId, date);
    }
    return { outcome: best.outcome, points: best.points, title: lyric.title, artist: lyric.artist };
  }

  /**
   * Recomputes the player's streak from committed daily completions.
   *
   * Runs inside a transaction that locks the user's row, so concurrent final
   * attempts serialize and only one of them observes the new completion. The
   * streak is derived from the set of completed UTC dates rather than from the
   * previous counter, which makes it idempotent per date and correct when a
   * prior day's completion commits late (out of order).
   */
  private async updateDailyStreak(userId: string, date: string): Promise<void> {
    await this.users.withLockedUser(userId, async (manager, user) => {
      const completed = await this.completedDates(manager, userId);
      if (!completed.includes(date)) completed.push(date);
      completed.sort();

      const latest = completed[completed.length - 1];
      let current = 1;
      for (let i = completed.length - 1; i > 0; i--) {
        if (isNextUtcDay(completed[i - 1], completed[i])) {
          current++;
        } else {
          break;
        }
      }

      let longest = 1;
      let run = 1;
      for (let i = 1; i < completed.length; i++) {
        run = isNextUtcDay(completed[i - 1], completed[i]) ? run + 1 : 1;
        if (run > longest) longest = run;
      }

      await manager.update(
        User,
        { id: userId },
        {
          dailyStreak: current,
          longestDailyStreak: Math.max(user.longestDailyStreak, longest),
          lastDailyCompletedDate: latest,
        },
      );
    });
  }

  /** UTC dates on which the player finished the whole daily challenge. */
  private async completedDates(manager: EntityManager, userId: string): Promise<string[]> {
    const rows = await manager
      .createQueryBuilder(DailyAttempt, 'a')
      .select('a.challengeDate', 'date')
      .addSelect('COUNT(*)::int', 'answered')
      .where('a.userId = :userId', { userId })
      .groupBy('a.challengeDate')
      .having('COUNT(*) >= :needed', { needed: DAILY_LYRIC_COUNT })
      .getRawMany<{ date: string }>();
    return rows.map((r) => toDateString(r.date));
  }

  /**
   * Today's standings, ordered deterministically: summed points descending,
   * then username ascending, then userId ascending. The username/userId
   * tie-breaks make repeated reads return the same ordered users even when a
   * tied group spans the final visible place.
   *
   * `limit` is clamped to [1, DAILY_LEADERBOARD_MAX_LIMIT]; non-finite or
   * non-numeric values fall back to DAILY_LEADERBOARD_DEFAULT_LIMIT.
   */
  async leaderboard(date = utcDay(), limit: number = DAILY_LEADERBOARD_DEFAULT_LIMIT) {
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), DAILY_LEADERBOARD_MAX_LIMIT)
      : DAILY_LEADERBOARD_DEFAULT_LIMIT;
    return this.attempts
      .createQueryBuilder('a')
      .select('a.userId', 'userId')
      .addSelect('u.username', 'username')
      .addSelect('SUM(a.points)::int', 'points')
      .innerJoin('users', 'u', 'u.id = a.userId')
      .where('a.challengeDate = :date', { date })
      .groupBy('a.userId')
      .addGroupBy('u.username')
      .orderBy('points', 'DESC')
      .addOrderBy('u.username', 'ASC')
      .addOrderBy('a.userId', 'ASC')
      .limit(safeLimit)
      .getRawMany<{ userId: string; username: string; points: number }>();
  }
}
