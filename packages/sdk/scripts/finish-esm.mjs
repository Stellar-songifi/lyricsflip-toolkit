// Makes tsc's ES module output loadable by Node: marks dist/esm as ESM and adds
// the file extensions Node requires on relative imports. The sources stay
// extensionless, so Jest configs that map the SDK to `src` keep working.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const dir = fileURLToPath(new URL('../dist/esm', import.meta.url));

for (const file of readdirSync(dir)) {
  if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
  const path = join(dir, file);
  const output = readFileSync(path, 'utf8').replace(
    /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.\.?\/[^'"]+?)\2/g,
    (whole, keyword, quote, specifier) => {
      if (specifier.endsWith('.js')) return whole;
      if (!existsSync(resolve(dir, `${specifier}.js`))) {
        throw new Error(`${file}: cannot resolve "${specifier}" to a file in dist/esm`);
      }
      return `${keyword}${quote}${specifier}.js${quote}`;
    },
  );
  writeFileSync(path, output);
}

writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ type: 'module' })}\n`);
