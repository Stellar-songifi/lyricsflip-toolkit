import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, MoreThan, Repository } from 'typeorm';
import { LEVEL_THRESHOLDS, PlayerLevel, User } from './entities/user.entity';
import { isUniqueViolation } from '../../common/db-errors';
import { GuessOutcome } from '../game/scoring';

export const LEADERBOARD_DEFAULT_LIMIT = 20;
export const LEADERBOARD_MAX_LIMIT = 100;

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async findById(id: string): Promise<User> {
    const user = await this.usersRepository.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  async findByUsername(username: string): Promise<User> {
    const user = await this.usersRepository.findOne({ where: { username } });
    if (!user) {
      throw new NotFoundException(`No player called ${username}`);
    }
    return user;
  }

  async rename(id: string, username: string): Promise<User> {
    const taken = await this.usersRepository.findOne({ where: { username } });
    if (taken && taken.id !== id) {
      throw new ConflictException('That username is taken');
    }
    await this.usersRepository.update({ id }, { username });
    return this.findById(id);
  }

  /**
   * Finds the user for a wallet, creating one on first sign-in.
   *
   * The username is derived deterministically from the wallet. Two different
   * wallets can share a short prefix, so a plain `player_<first 6>` is not
   * guaranteed unique; on a unique-constraint violation we retry with a longer,
   * still-deterministic slice of the same wallet until one is free.
   */
  async findOrCreateByWallet(walletAddress: string): Promise<User> {
    const existing = await this.usersRepository.findOne({ where: { walletAddress } });
    if (existing) {
      return existing;
    }

    const candidates = this.usernameCandidates(walletAddress);
    let lastError: unknown;
    for (const username of candidates) {
      const user = this.usersRepository.create({ walletAddress, username });
      try {
        return await this.usersRepository.save(user);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        lastError = err;
      }
    }
    // Every deterministic candidate collided (e.g. a concurrent sign-in for the
    // same wallet); surface the last violation rather than a plain Error.
    throw lastError;
  }

  /** Deterministic usernames to try, shortest (most collision-prone) first. */
  private usernameCandidates(walletAddress: string): string[] {
    const lower = walletAddress.toLowerCase();
    return [
      `player_${lower.slice(0, 6)}`,
      `player_${lower.slice(0, 10)}`,
      `player_${lower.slice(0, 14)}`,
      `player_${lower}`,
    ];
  }

  /**
   * Top players by XP.
   *
   * Tie policy: players with equal XP share a rank (standard competition
   * ranking, 1, 2, 2, 4). Ranks are computed from the number of players with
   * strictly more XP, so the same XP always yields the same rank. Within a tie
   * the list is ordered by username ascending, then id, so paging is stable.
   */
  async getLeaderboard(limit = LEADERBOARD_DEFAULT_LIMIT): Promise<User[]> {
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), LEADERBOARD_MAX_LIMIT)
      : LEADERBOARD_DEFAULT_LIMIT;
    return this.usersRepository.find({
      order: { xp: 'DESC', username: 'ASC', id: 'ASC' },
      take: safeLimit,
    });
  }

  /**
   * The signed-in player's own placement, using the same tie policy as
   * {@link getLeaderboard}: rank = 1 + count of players with strictly more XP,
   * so equal XP always produces equal ranks.
   */
  async getPersonalRank(userId: string): Promise<{ rank: number; user: User }> {
    const user = await this.findById(userId);
    const higher = await this.usersRepository.count({ where: { xp: MoreThan(user.xp) } });
    return { rank: higher + 1, user };
  }

  /** Returns the top `limit` players ranked by XP earned in the current UTC week (Mon 00:00 → Sun 23:59). */
  async getWeeklyLeaderboard(limit = 20): Promise<{ userId: string; displayName: string | null; xpThisWeek: number }[]> {
    const now = new Date();
    const dayOfWeek = now.getUTCDay(); // 0 = Sun
    const daysFromMonday = (dayOfWeek + 6) % 7;
    const weekStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysFromMonday));

    return this.usersRepository
      .createQueryBuilder('u')
      .select('u.id', 'userId')
      .addSelect('u.displayName', 'displayName')
      .addSelect('COALESCE(SUM(xe.xp), 0)::int', 'xpThisWeek')
      .leftJoin('xp_event', 'xe', 'xe.userId = u.id AND xe.createdAt >= :weekStart', { weekStart })
      .groupBy('u.id')
      .orderBy('"xpThisWeek"', 'DESC')
      .limit(limit)
      .getRawMany();
  }

  async updateDailyStreak(userId: string, newStreak: number, date: string): Promise<void> {
    const user = await this.findById(userId);
    const longestDailyStreak = Math.max(user.longestDailyStreak, newStreak);
    await this.usersRepository.update(
      { id: userId },
      { dailyStreak: newStreak, longestDailyStreak, lastDailyCompletedDate: date },
    );
  }

  /**
   * Awards XP/score for a guess and recomputes the player's level.
   *
   * The counters are incremented in the database, never read-then-saved, so
   * overlapping calls all land (issue #98). The UPDATE locks the row until
   * commit, so the level is derived from a total no other call can change.
   *
   * `outcome` separates exact from partial guesses (issue #319): a correct
   * guess bumps `correctGuesses`, a partial one bumps `partialGuesses`, and a
   * miss bumps neither. Point values are unaffected.
   */
  async awardXp(userId: string, xpGained: number, outcome: GuessOutcome): Promise<User> {
    return this.usersRepository.manager.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(User)
        .set({
          xp: () => '"xp" + :xpGained',
          score: () => '"score" + :xpGained',
          correctGuesses: () => '"correctGuesses" + :correct',
          partialGuesses: () => '"partialGuesses" + :partial',
        })
        .where('id = :userId', { userId })
        .setParameters({
          xpGained,
          correct: outcome === GuessOutcome.CORRECT ? 1 : 0,
          partial: outcome === GuessOutcome.PARTIAL ? 1 : 0,
        })
        .execute();

      const user = await manager.findOne(User, { where: { id: userId } });
      if (!user) {
        throw new NotFoundException(`User ${userId} not found`);
      }
      const level = levelForXp(user.xp);
      if (user.level !== level) {
        await manager.update(User, { id: userId }, { level });
        user.level = level;
      }
      return user;
    });
  }

  /** Counts one finished session for each player (issue #97). */
  async recordGamePlayed(
    userIds: string[],
    manager: EntityManager = this.usersRepository.manager,
  ): Promise<void> {
    await manager.increment(User, { id: In(userIds) }, 'gamesPlayed', 1);
  }

  /** Records that the player has just proven control of their wallet (issue #97). */
  async markWalletVerified(userId: string): Promise<Date> {
    const walletVerifiedAt = new Date();
    await this.usersRepository.update({ id: userId }, { walletVerifiedAt });
    return walletVerifiedAt;
  }
}

export function levelForXp(xp: number): PlayerLevel {
  let level = PlayerLevel.GOSSIP_ROOKIE;
  for (const threshold of LEVEL_THRESHOLDS) {
    if (xp >= threshold.minXp) {
      level = threshold.level;
    }
  }
  return level;
}
