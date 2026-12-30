/**
 * Applies migrations/*.sql to the Neon database in DATABASE_URL_UNPOOLED (preferred) or DATABASE_URL.
 * Usage: DATABASE_URL_UNPOOLED=postgresql://... node scripts/migrate.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL_UNPOOLED or DATABASE_URL is required (Neon Postgres connection string).');
  process.exit(1);
}

const sql = neon(url);
const dir = join(import.meta.dirname, '..', 'migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

for (const file of files) {
  const text = readFileSync(join(dir, file), 'utf8');
  const statements = text
    .split(/^-- @stmt\s*$/m)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.split('\n').every((line) => line.trim().startsWith('--') || line.trim() === ''));
  for (const statement of statements) {
    await sql.query(statement);
  }
  console.log(`Applied ${file} (${statements.length} statements)`);
}
console.log('Migrations complete.');
