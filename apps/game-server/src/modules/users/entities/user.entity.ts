import { Exclude } from 'class-transformer';
import { Column, CreateDateColumn, Entity, Index, Unique, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export enum PlayerLevel {
  GOSSIP_ROOKIE = 'Gossip Rookie',
  GOSSIP_REGULAR = 'Gossip Regular',
  GOSSIP_INSIDER = 'Gossip Insider',
  GOSSIP_VIRTUOSO = 'Gossip Virtuoso',
  GOSSIP_GURU = 'Gossip Guru',
}

/** XP thresholds a player must reach to hold each level. */
export const LEVEL_THRESHOLDS: { level: PlayerLevel; minXp: number }[] = [
  { level: PlayerLevel.GOSSIP_ROOKIE, minXp: 0 },
  { level: PlayerLevel.GOSSIP_REGULAR, minXp: 500 },
  { level: PlayerLevel.GOSSIP_INSIDER, minXp: 1500 },
  { level: PlayerLevel.GOSSIP_VIRTUOSO, minXp: 3500 },
  { level: PlayerLevel.GOSSIP_GURU, minXp: 7500 },
];

export enum UserRole {
  PLAYER = 'player',
  OPERATOR = 'operator',
  ADMIN = 'admin',
}

@Entity('users')
@Unique('UQ_users_walletAddress', ['walletAddress'])
@Unique('UQ_users_username', ['username'])
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Exclude()
  @Column({ type: 'varchar', nullable: true })
  walletAddress: string | null;

  @Column()
  username: string;

  @Column({ default: 0 })
  @Index('IDX_users_xp')
  xp: number;

  @Column({ default: 0 })
  score: number;

  @Column({ default: 0 })
  correctGuesses: number;

  /**
   * Near-miss guesses, counted separately from `correctGuesses` (issue #319).
   * Rows written before this column existed keep their mixed total in
   * `correctGuesses`; see docs/issues/319-partial-guess-counters.md.
   */
  @Column({ default: 0 })
  partialGuesses: number;

  @Column({ default: 0 })
  gamesPlayed: number;

  @Column({ type: 'enum', enum: PlayerLevel, default: PlayerLevel.GOSSIP_ROOKIE })
  level: PlayerLevel;

  @Column({ type: 'enum', enum: UserRole, default: UserRole.PLAYER })
  role: UserRole;

  /** Bumped to revoke every access token issued before it. */
  @Exclude()
  @Column({ default: 0 })
  tokenVersion: number;
  @Column({ default: 0 })
  dailyStreak: number;

  @Column({ default: 0 })
  longestDailyStreak: number;

  @Column({ type: 'date', nullable: true })
  lastDailyCompletedDate: string | null;

  @Exclude()
  @Column({ type: 'timestamp', nullable: true })
  walletVerifiedAt: Date | null;

  @Exclude()
  @CreateDateColumn()
  createdAt: Date;

  @Exclude()
  @UpdateDateColumn()
  updatedAt: Date;
}
