import { Repository } from 'typeorm';
import { Lyric } from '../../modules/lyrics/entities/lyric.entity';

/**
 * Inserts or updates each lyric by its natural key (title + artist + snippet),
 * so running it again never duplicates rows. A retired lyric stays retired.
 */
export async function upsertLyrics(
  repo: Repository<Lyric>,
  lyrics: Partial<Lyric>[],
): Promise<{ inserted: number; updated: number }> {
  let inserted = 0;
  let updated = 0;
  for (const lyric of lyrics) {
    const { title, artist, snippet } = lyric;
    const existing = await repo.findOne({ where: { title, artist, snippet }, withDeleted: true });
    if (existing) {
      await repo.save(repo.merge(existing, lyric));
      updated += 1;
    } else {
      await repo.save(repo.create(lyric));
      inserted += 1;
    }
  }
  return { inserted, updated };
}
