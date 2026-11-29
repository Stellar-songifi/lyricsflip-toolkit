import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { LEVEL_THRESHOLDS, PlayerLevel, User } from './entities/user.entity';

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

  async findOrCreateByWallet(walletAddress: string): Promise<User> {
    let user = await this.usersRepository.findOne({ where: { walletAddress } });
    if (!user) {
      user = this.usersRepository.create({
        walletAddress,
        username: `player_${walletAddress.slice(0, 6).toLowerCase()}`,
      });
      user = await this.usersRepository.save(user);
    }
    return user;
  }

  async getLeaderboard(limit = LEADERBOARD_DEFAULT_LIMIT): Promise<User[]> {
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), LEADERBOARD_MAX_LIMIT)
      : LEADERBOARD_DEFAULT_LIMIT;
    return this.usersRepository.find({
      order: { xp: 'DESC' },
      take: safeLimit,
    });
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

  /**
   * Awards XP/score for a guess and recomputes the player's level.
   *
   * The counters are incremented in the database, never read-then-saved, so
   * overlapping calls all land (issue #98). The UPDATE locks the row until
   * commit, so the level is derived from a total no other call can change.
   */
  async awardXp(userId: string, xpGained: number, wasCorrect: boolean): Promise<User> {
    return this.usersRepository.manager.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(User)
        .set({
          xp: () => '"xp" + :xpGained',
          score: () => '"score" + :xpGained',
          correctGuesses: () => '"correctGuesses" + :correct',
        })
        .where('id = :userId', { userId })
        .setParameters({ xpGained, correct: wasCorrect ? 1 : 0 })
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
