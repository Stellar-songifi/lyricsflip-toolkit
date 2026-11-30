import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Lyric } from './entities/lyric.entity';

const ROUNDS_PER_SESSION = 5;

@Injectable()
export class LyricsService implements OnModuleInit {
  private readonly logger = new Logger(LyricsService.name);

  constructor(
    @InjectRepository(Lyric)
    private readonly lyricsRepository: Repository<Lyric>,
  ) {}

  async onModuleInit(): Promise<void> {
    const count = await this.count();
    if (count < ROUNDS_PER_SESSION) {
      this.logger.warn(
        `Lyric pool has ${count} entries, fewer than ROUNDS_PER_SESSION (${ROUNDS_PER_SESSION}). Sessions may finish early.`,
      );
    }
  }

  /** Total number of lyrics available in the pool. */
  async count(): Promise<number> {
    return this.lyricsRepository.count();
  }

  async findById(id: string): Promise<Lyric> {
    const lyric = await this.lyricsRepository.findOne({ where: { id } });
    if (!lyric) {
      throw new NotFoundException(`Lyric ${id} not found`);
    }
    return lyric;
  }

  /**
   * Picks one random lyric, optionally excluding recently-seen ids.
   *
   * Counts the candidates, then walks the primary-key index to a random offset
   * and fetches only that row, so Postgres never sorts the table (issue #95).
   * Benchmark: `docs/random-lyric-benchmark.md`.
   */
  async getRandom(excludeIds: string[] = []): Promise<Lyric> {
    const candidates = () => {
      const qb = this.lyricsRepository.createQueryBuilder('lyric');
      if (excludeIds.length > 0) {
        qb.where('lyric.id NOT IN (:...excludeIds)', { excludeIds });
      }
      return qb;
    };
    const at = (offset: number) => {
      const id = candidates().select('lyric.id').orderBy('lyric.id', 'ASC').offset(offset).limit(1);
      return this.lyricsRepository
        .createQueryBuilder('picked')
        .where(`picked.id = (${id.getQuery()})`)
        .setParameters(id.getParameters())
        .getOne();
    };

    const counted = await candidates().select('COUNT(*)', 'total').getRawOne<{ total: string }>();
    const total = Number(counted?.total ?? 0);
    if (total > 0) {
      // The pool can shrink between the two queries; fall back to the first row.
      const lyric = (await at(Math.floor(Math.random() * total))) ?? (await at(0));
      if (lyric) {
        return lyric;
      }
    }
    throw new NotFoundException('No lyrics available');
  }
}
