import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type OperatorActionName = 'retry_settlement' | 'force_refund' | 'mark_resolved';

/** `applied`: the wager was changed. `refused`: nothing was changed. */
export type OperatorActionOutcome = 'applied' | 'refused';

/** One operator action on a wager: who, when, what and why. Never updated. */
@Entity('pvp_wager_audit')
@Index('IDX_pvp_wager_audit_wagerId_createdAt_id', ['wagerId', 'createdAt', 'id'])
export class WagerAudit {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  wagerId: string;

  @Column({ type: 'varchar', length: 128 })
  operatorId: string;

  @Column({ type: 'varchar', length: 32 })
  action: OperatorActionName;

  @Column({ type: 'varchar', length: 16 })
  outcome: OperatorActionOutcome;

  /** The operator's stated reason. */
  @Column({ type: 'text' })
  reason: string;

  /** The wager and pot as they were when the action was judged. */
  @Column({ type: 'jsonb' })
  details: Record<string, unknown>;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
