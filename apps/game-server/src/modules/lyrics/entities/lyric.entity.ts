import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum Difficulty {
  EASY = 'easy',
  MEDIUM = 'medium',
  HARD = 'hard',
}

@Entity('lyrics')
export class Lyric {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  snippet: string;

  @Column()
  artist: string;

  @Column()
  title: string;

  @Column()
  genre: string;

  @Column()
  decade: number;

  @Column({ type: 'enum', enum: Difficulty, default: Difficulty.MEDIUM })
  difficulty: Difficulty;

  /**
   * Curator-recorded alternate names for this lyric's title or artist (e.g.
   * "Weeknd", "Tupac"). A guess matching one scores like the canonical name.
   */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  aliases: string[];

  @CreateDateColumn()
  createdAt: Date;

  /**
   * Set when an admin retires the lyric. Retired lyrics are never served again,
   * but sessions and daily challenges that already hold the id still resolve it.
   */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  retiredAt: Date | null;
}
