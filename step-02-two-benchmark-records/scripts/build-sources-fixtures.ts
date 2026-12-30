/**
 * Builds the sandbox sources Worker's frozen fixture bundle from the exported fixtures.
 * The sources Worker reads this JSON only; it never reads the raw fixture files at runtime.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BUILT_FIXTURES } from '../src/sources/fixture-data.generated.ts';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'sources', 'src', 'fixtures.json');

const payload = {
  generatedAt: BUILT_FIXTURES.generatedAt,
  scenarios: BUILT_FIXTURES.scenarios,
};

mkdirSync(join(ROOT, 'sources', 'src'), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(
  `Built sources bundle -> ${relative(ROOT, OUT)} (${Object.keys(payload.scenarios).length} scenarios: ${Object.keys(payload.scenarios).join(', ')})`,
);
