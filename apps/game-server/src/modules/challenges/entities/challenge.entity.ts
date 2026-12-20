import { Column, CreateDateColumn, Entity, Index, Unique, PrimaryGeneratedColumn } from 'typeorm';

export enum ChallengeStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  EXPIRED = 'expired',
  CANCELLED = 'cancelled',
}

export const REMATCH_CONSTRAINT = 'UQ_challenges_live_rematch';

/**
 * A short-lived invite code for a head-to-head match. Carries the intended
 * stake (if any) so the joiner doesn't need to negotiate it separately —
 * accepting the code creates the game session and, when a stake was set,
 * the wager in one step. See README.md#wagers-and-settlement.
 */
@Entity('challenges')
// One open or accepted rematch per finished match, even if both players tap at once.
@Index(REMATCH_CONSTRAINT, ['rematchOfSessionId'], {
  unique: true,
  where: `"status" IN ('pending', 'accepted')`,
})
@Unique('UQ_challenges_code', ['code'])
export class Challenge {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 8 })
  code: string;

  @Index('IDX_challenges_hostUserId')
  @Column({ type: 'uuid' })
  hostUserId: string;

  /** If set, only this user may accept (they were invited directly). */
  @Index('IDX_challenges_invitedUserId')
  @Column({ type: 'uuid', nullable: true })
  invitedUserId: string | null;

  /** Stroops, as a string. Null means an unstaked match. */
  @Column({ type: 'varchar', nullable: true })
  stakeAmount: string | null;

  @Column({ type: 'enum', enum: ChallengeStatus, default: ChallengeStatus.PENDING })
  status: ChallengeStatus;

  @Column({ type: 'uuid', nullable: true })
  gameSessionId: string | null;

  @Column({ type: 'uuid', nullable: true })
  wagerId: string | null;

  /** The finished session this challenge is a rematch of, if it is one. */
  @Column({ type: 'uuid', nullable: true })
  rematchOfSessionId: string | null;

  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}