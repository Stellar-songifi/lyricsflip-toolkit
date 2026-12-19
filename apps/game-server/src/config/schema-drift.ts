import { DataSource, EntityMetadata } from 'typeorm';

/**
 * A single difference between the schema produced by the committed migrations
 * and the schema TypeORM would build from the runtime entities.
 */
export interface SchemaDrift {
  /** Table the difference belongs to, e.g. `game_sessions`. */
  table: string;
  /** Human-readable description of the pending DDL. */
  detail: string;
}

/**
 * Compares the runtime entities of `dataSource` against the schema currently in
 * the database and returns every pending DDL statement, grouped by table.
 *
 * `dataSource` must be initialized with `synchronize: false` and must already
 * have had its migrations run, so any difference reported here is drift between
 * the committed migrations and the entities.
 */
export async function detectSchemaDrift(dataSource: DataSource): Promise<SchemaDrift[]> {
  const sqlInMemory = await dataSource.driver.createSchemaBuilder().log();
  if (sqlInMemory.upQueries.length === 0) {
    return [];
  }

  return sqlInMemory.upQueries.map((query) => ({
    table: tableForQuery(query.query, dataSource.entityMetadatas),
    detail: query.query,
  }));
}

/**
 * Best-effort attribution of a DDL statement to the table it touches, so a
 * failure names the table the reviewer needs to look at.
 */
export function tableForQuery(query: string, metadatas: EntityMetadata[]): string {
  const normalized = query.replace(/"/g, '');
  for (const metadata of metadatas) {
    const table = metadata.tableName;
    if (new RegExp(`\\b${escapeRegExp(table)}\\b`, 'i').test(normalized)) {
      return table;
    }
  }
  const match = /\b(?:TABLE|INDEX|ON)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?([A-Za-z0-9_."]+)/i.exec(
    normalized,
  );
  return match ? match[1].replace(/"/g, '') : 'unknown';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Formats drift for a CI log or an assertion message. */
export function formatSchemaDrift(drift: SchemaDrift[]): string {
  const tables = [...new Set(drift.map((entry) => entry.table))];
  const lines = drift.map((entry) => `  [${entry.table}] ${entry.detail}`);
  return [
    `Schema drift detected in ${tables.length} table(s): ${tables.join(', ')}`,
    ...lines,
  ].join('\n');
}
