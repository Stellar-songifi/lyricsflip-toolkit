import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * One row per XP credit, written in the same transaction as the user's
 * lifetime `xp` total (issue #281). Weekly rankings sum these rows from the
 * start of the UTC week, so the ledger is the source of truth for "XP earned
 * this week" while `users.xp` stays the lifetime total.
 *
 * History cutoff: rows only exist for awards made after this table shipped.
 * XP earned before the migration is not backfilled — the ledger starts empty
 * and weekly rankings only count awards recorded from that point on.
 */
@Entity('xp_event')
@Index('IDX_xp_event_user_created', ['userId', 'createdAt'])
export class XpEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  /** XP credited by this award (the delta added to `users.xp`). */
  @Column({ type: 'int' })
  xp: number;

  /** Where the award came from, e.g. `guess`, `daily`. */
  @Column({ type: 'varchar', length: 32 })
  source: string;

  @CreateDateColumn()
  createdAt: Date;
}
