import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('push_receipts')
export class PushReceipt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('push_receipts_receiptId_idx')
  @Column({ type: 'varchar', length: 255 })
  receiptId: string;

  @Index('push_receipts_token_idx')
  @Column({ type: 'varchar', length: 255 })
  token: string;

  @CreateDateColumn()
  createdAt: Date;
}
