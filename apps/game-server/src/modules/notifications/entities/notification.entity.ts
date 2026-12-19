import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('notifications')
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  userId: string;

  @Column()
  type: string;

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
