import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, ILike, Raw, Repository, SelectQueryBuilder } from 'typeorm';
import { Lyric } from './entities/lyric.entity';
import { CreateLyricDto } from './dto/create-lyric.dto';
import { UpdateLyricDto } from './dto/update-lyric.dto';
import { ListLyricsQueryDto } from './dto/list-lyrics-query.dto';
import type { AppConfig } from '../../config/configuration';

/** Lyrics a daily challenge needs; mirrors `DAILY_LYRIC_COUNT` in the daily module. */
export const DAILY_LYRIC_REQUIREMENT = 5;
/** Fallback when no ConfigService is injected (unit tests). */
const DEFAULT_ROUNDS_PER_SESSION = 10;

/** The pool size a healthy catalog must reach, and the two minimums behind it. */
export interface CatalogReadiness {
  available: number;
  roundsPerSession: number;
  dailyLyrics: number;
  /** Largest minimum the pool must satisfy. */
  required: number;
  ready: boolean;
}

/** Narrows which lyrics a session can be served. */
export interface LyricFilters {
  genre?: string | null;
  decade?: number | null;
}

/** Active lyric counts grouped by genre and by decade. */
export interface LyricAvailability {
  byGenre: Record<string, number>;
  byDecade: Record<number, number>;
}

/** Human-readable form of the active filters, e.g. `genre "pop" and decade 2010`. */
export function describeFilters(filters: LyricFilters): string {
  const parts: string[] = [];
  if (filters.genre) parts.push(`genre "${filters.genre}"`);
  if (filters.decade) parts.push(`decade ${filters.decade}`);
  return parts.join(' and ');
}

@Injectable()
export class LyricsService implements OnModuleInit {
  private readonly logger = new Logger(LyricsService.name);

  constructor(
    @InjectRepository(Lyric)
    private readonly lyricsRepository: Repository<Lyric>,
    @Optional() private readonly config?: ConfigService<AppConfig, true>,
  ) {}

  /** The configured session rounds, falling back to the default when unconfigured. */
  private roundsPerSession(): number {
    return this.config?.get('roundsPerSession', { infer: true }) ?? DEFAULT_ROUNDS_PER_SESSION;
  }

  /**
   * The single catalog readiness threshold: a pool is ready when it covers both
   * a full session and a daily challenge.
   */
  async readiness(): Promise<CatalogReadiness> {
    const available = await this.count();
    const roundsPerSession = this.roundsPerSession();
    const dailyLyrics = DAILY_LYRIC_REQUIREMENT;
    const required = Math.max(roundsPerSession, dailyLyrics);
    return { available, roundsPerSession, dailyLyrics, required, ready: available >= required };
  }

  async onModuleInit(): Promise<void> {
    const { available, roundsPerSession, dailyLyrics, required, ready } = await this.readiness();
    if (!ready) {
      this.logger.warn(
        `Lyric pool has ${available} entries, below the readiness threshold of ${required} ` +
          `(solo capacity: ${roundsPerSession} rounds per session, daily availability: ` +
          `${dailyLyrics} lyrics per day). Sessions may finish early or be refused.`,
      );
    }
  }

  /** Number of lyrics available in the pool, optionally narrowed by filters. */
  async count(filters: LyricFilters = {}): Promise<number> {
    const qb = this.lyricsRepository.createQueryBuilder('lyric');
    applyFilters(qb, filters);
    return qb.getCount();
  }

  /**
   * Active (non-retired) lyric counts grouped by genre and by decade, using the
   * same predicates as session creation. Carries no answer text, so it is safe
   * to expose to players previewing a session setup (issue #306).
   */
  async availability(): Promise<LyricAvailability> {
    const byGenreRows = await this.lyricsRepository
      .createQueryBuilder('lyric')
      .select('lyric.genre', 'genre')
      .addSelect('COUNT(*)', 'count')
      .groupBy('lyric.genre')
      .getRawMany<{ genre: string; count: string }>();
    const byDecadeRows = await this.lyricsRepository
      .createQueryBuilder('lyric')
      .select('lyric.decade', 'decade')
      .addSelect('COUNT(*)', 'count')
      .groupBy('lyric.decade')
      .getRawMany<{ decade: string; count: string }>();

    const byGenre: Record<string, number> = {};
    for (const row of byGenreRows) {
      byGenre[row.genre] = Number(row.count);
    }
    const byDecade: Record<number, number> = {};
    for (const row of byDecadeRows) {
      byDecade[Number(row.decade)] = Number(row.count);
    }
    return { byGenre, byDecade };
  }

  /** Looks a lyric up by id, retired ones included: an in-progress round still needs it. */
  async findById(id: string): Promise<Lyric> {
    const lyric = await this.lyricsRepository.findOne({ where: { id }, withDeleted: true });
    if (!lyric) {
      throw new NotFoundException(`Lyric ${id} not found`);
    }
    return lyric;
  }

  /**
   * Picks one random lyric matching the filters, optionally excluding recently-seen ids.
   *
   * Counts the candidates, then walks the primary-key index to a random offset
   * and fetches only that row, so Postgres never sorts the table (issue #95).
   * Benchmark: `docs/random-lyric-benchmark.md`.
   */
  async getRandom(excludeIds: string[] = [], filters: LyricFilters = {}): Promise<Lyric> {
    const candidates = () => {
      const qb = this.lyricsRepository.createQueryBuilder('lyric');
      applyFilters(qb, filters);
      if (excludeIds.length > 0) {
        qb.andWhere('lyric.id NOT IN (:...excludeIds)', { excludeIds });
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
    const described = describeFilters(filters);
    throw new NotFoundException(
      described ? `No lyrics available for ${described}` : 'No lyrics available',
    );
  }

  /** The admin catalog listing: newest first, optionally searched and filtered. */
  async list(query: ListLyricsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const filters: FindOptionsWhere<Lyric> = {};
    if (query.genre) {
      filters.genre = Raw((alias) => `LOWER(${alias}) = LOWER(:genre)`, { genre: query.genre });
    }
    if (query.decade) {
      filters.decade = query.decade;
    }

    let where: FindOptionsWhere<Lyric> | FindOptionsWhere<Lyric>[] = filters;
    if (query.search) {
      const term = ILike(`%${query.search.replace(/[\\%_]/g, '\\$&')}%`);
      where = [
        { ...filters, title: term },
        { ...filters, artist: term },
        { ...filters, snippet: term },
      ];
    }

    const [items, total] = await this.lyricsRepository.findAndCount({
      where,
      withDeleted: query.includeRetired ?? false,
      order: { createdAt: 'DESC', id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { items, total, page, limit };
  }

  async create(dto: CreateLyricDto): Promise<Lyric> {
    await this.assertUnique(dto);
    return this.lyricsRepository.save(this.lyricsRepository.create(dto));
  }

  async update(id: string, dto: UpdateLyricDto): Promise<Lyric> {
    const lyric = await this.findById(id);
    const updated = Object.assign(lyric, dto);
    await this.assertUnique(updated, id);
    return this.lyricsRepository.save(updated);
  }

  /** Soft-deletes the lyric so it stops being served. */
  async retire(id: string): Promise<void> {
    const result = await this.lyricsRepository.softDelete({ id });
    if (!result.affected) {
      throw new NotFoundException(`Lyric ${id} not found`);
    }
  }

  /** title + artist + snippet is a lyric's natural key; retired rows still hold theirs. */
  private async assertUnique(
    { title, artist, snippet }: Pick<Lyric, 'title' | 'artist' | 'snippet'>,
    ownId?: string,
  ): Promise<void> {
    const existing = await this.lyricsRepository.findOne({
      where: { title, artist, snippet },
      withDeleted: true,
    });
    if (existing && existing.id !== ownId) {
      throw new ConflictException(`This lyric already exists (id ${existing.id})`);
    }
  }
}

function applyFilters(qb: SelectQueryBuilder<Lyric>, { genre, decade }: LyricFilters): void {
  if (genre) {
    qb.andWhere('LOWER(lyric.genre) = LOWER(:genre)', { genre });
  }
  if (decade) {
    qb.andWhere('lyric.decade = :decade', { decade });
  }
}
