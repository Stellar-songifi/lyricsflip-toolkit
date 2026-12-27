import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('notifications')
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('IDX_notifications_userId')
  @Column({ type: 'uuid' })
  userId: string;

  @Column()
  type: string;

  /**
   * Deterministic identity of the business event this row announces, e.g.
   * `wager.won:<userId>:<wagerId>`. Unique, so replaying the same event
   * (a retried push, a re-emitted settlement event) cannot insert a second row.
   * Null for notifications that are not replayable.
   */
  @Index('UQ_notifications_eventKey', { unique: true })
  @Column({ type: 'text', nullable: true })
  eventKey: string | null;

  @Column()
  message: string;

  /** Extra payload for the app, e.g. `{ url: 'lyricsflip://challenge/ABC123' }`. */
  @Column({ type: 'jsonb', nullable: true })
  data: Record<string, unknown> | null;

  @Column({ default: false })
  read: boolean;

  /** Push delivery state, decoupled from the inbox row. */
  @Column({ default: 'pending' })
  pushStatus: 'pending' | 'sent' | 'skipped' | 'failed';

  @Column({ default: 0 })
  pushAttempts: number;

  @Column({ type: 'text', nullable: true })
  pushError: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
