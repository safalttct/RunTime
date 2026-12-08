/**
 * Apply local SQL migrations via Supabase Management API.
 * Requires SUPABASE_ACCESS_TOKEN (dashboard access token) and optional SUPABASE_PROJECT_REF.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRef = process.env.SUPABASE_PROJECT_REF || 'zqoxnpsyylpwsxdpusuj';
const token = process.env.SUPABASE_ACCESS_TOKEN || '';

if (!token) {
  console.error('SUPABASE_ACCESS_TOKEN is required');
  process.exit(1);
}

const migrationsDir = path.join(root, 'supabase/migrations');
const files = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

async function runQuery(query, label) {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query }),
    },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${label}: HTTP ${res.status} ${text.slice(0, 500)}`);
  }
  console.log(`OK ${label} (${text.length} bytes response)`);
  return text;
}

for (const file of files) {
  const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
  console.log(`Applying ${file}…`);
  await runQuery(sql, file);
}

const verify = await runQuery(
  `select tablename from pg_tables where schemaname = 'public' order by 1;`,
  'verify-tables',
);
console.log(verify);
