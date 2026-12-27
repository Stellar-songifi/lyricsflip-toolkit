import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { Wager } from './wager.entity';

/**
 * One persisted wager transition. Rows are inserted by `WagerService.emit`
 * and read back by `listWagerEvents` with a composite cursor
 * (`createdAt`, `id`) so consumers can resume after a crash.
 */
@Entity('pvp_wager_events')
@Index('IDX_pvp_wager_events_deliveredAt_createdAt', ['deliveredAt', 'createdAt'])
export class WagerEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  wagerId: string;

  @ManyToOne(() => Wager, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'wagerId' })
  wager: Wager;

  @Column({ length: 64 })
  type: string;

  @Column('jsonb')
  payload: Record<string, unknown>;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  deliveredAt: Date | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;
}
