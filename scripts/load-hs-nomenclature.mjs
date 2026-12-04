#!/usr/bin/env node
// Loads data/hs/hs-nomenclature.csv (HS 2022, UN Comtrade H6 reference) into public.hs_nomenclature. Idempotent upsert of
// reference data only — touches no product, item or HS code. Usage: node scripts/load-hs-nomenclature.mjs [--live]
import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';

const live = process.argv.includes('--live');
config({ path: live ? '.env.live' : '.env.staging', quiet: true, override: true });
if (!live && process.env.APP_ENVIRONMENT !== 'staging') { console.error('✘ refused: .env.staging must say APP_ENVIRONMENT=staging'); process.exit(1); }

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const [header, ...rows] = parseCsv(fs.readFileSync('data/hs/hs-nomenclature.csv', 'utf8')).filter((r) => r.length >= 4 && r[0]);
if (header.join(',') !== 'code,parent,level,description') throw new Error('unexpected CSV header');
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await db.query('begin');
for (let i = 0; i < rows.length; i += 500) {
  const chunk = rows.slice(i, i + 500);
  const vals = [];
  const params = [];
  chunk.forEach((r, j) => { vals.push(`($${j * 4 + 1}, nullif($${j * 4 + 2}, ''), $${j * 4 + 3}::smallint, $${j * 4 + 4})`); params.push(r[0], r[1], r[2], r[3]); });
  await db.query(`insert into hs_nomenclature (code, parent, level, description) values ${vals.join(',')}
    on conflict (code) do update set parent = excluded.parent, level = excluded.level, description = excluded.description`, params);
}
await db.query('commit');
const n = (await db.query(`select level, count(*)::int n from hs_nomenclature group by 1 order by 1`)).rows;
console.log(`${live ? 'LIVE' : 'staging'}: hs_nomenclature now has`, n.map((r) => `${r.n} × ${r.level}-digit`).join(', '));
await db.end();
