/**
 * Writes the committed `openapi.json` consumed by the mobile client's generated
 * types (`npm run openapi:types`).
 *
 * The document is built with the same factory the running server uses
 * (`buildOpenApiDocument` in `src/main.ts`), so the committed spec matches what
 * `/api/docs-json` serves. The Nest application context is created without
 * listening on a port and closed before the process exits.
 *
 * Output is deterministic: keys are sorted recursively and the file ends with a
 * single newline, so two exports are byte-identical.
 */
import { writeFileSync } from 'fs';
import { join } from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { buildOpenApiDocument } from '../src/main';

/** Recursively sorts object keys so serialization is stable across runs. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortKeys(source[key]);
    }
    return sorted;
  }
  return value;
}

async function main(): Promise<void> {
  // Inspect route metadata without starting database connections or scheduled jobs.
  const app = await NestFactory.create(AppModule, { preview: true, abortOnError: false, logger: false });
  try {
    const document = buildOpenApiDocument(app);
    const json = `${JSON.stringify(sortKeys(document), null, 2)}\n`;
    const outPath = join(__dirname, '..', 'openapi.json');
    writeFileSync(outPath, json, 'utf8');
    // eslint-disable-next-line no-console
    console.log(`Wrote ${outPath}`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exitCode = 1;
});
