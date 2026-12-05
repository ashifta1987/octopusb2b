#!/usr/bin/env node
// Report (writes nothing): archived or paused dropship products that still have units on a shelf.
// Catalogue state and stock state are independent — these units must stay visible and counted in Warehouse OS.
// Usage: node scripts/archived-with-stock-report.mjs [--live] [--out f.md]
import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';
const live = process.argv.includes('--live');
const outIdx = process.argv.indexOf('--out');
config({ path: live ? '.env.live' : '.env.staging', quiet: true, override: true });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await db.query('begin read only');
const rows = (await db.query(`
  select dp.model_no, dp.title, dp.status, s.warehouse_id::text warehouse,
         sum(s.on_hand_qty)::int on_hand, sum(s.reserved_qty)::int reserved
    from dropship_products dp
    join dropship_variants dv on dv.product_id = dp.id
    join warehouse_stock s on s.item_id = dv.item_id
   where dp.status::text in ('archived', 'paused')
   group by dp.model_no, dp.title, dp.status, s.warehouse_id
  having sum(s.on_hand_qty) > 0 or sum(s.reserved_qty) > 0
   order by dp.model_no`)).rows;
const counts = (await db.query(`select status::text, count(*)::int n from dropship_products group by 1 order by 1`)).rows;
await db.query('rollback');
await db.end();
const lines = [
  `# Archived or paused products still holding stock — ${live ? 'LIVE' : 'staging'} (${new Date().toISOString()})`, '',
  `Report only — nothing was changed. Products by status: ${counts.map((c) => `${c.status} ${c.n}`).join(', ')}.`, '',
  rows.length === 0
    ? 'No archived or paused product has units on hand or reserved.'
    : `${rows.length} product/warehouse row(s) hold stock. Each needs a decision in Warehouse OS → Stock disposal (sell through, return to supplier, write off, or transfer).`,
  '',
  ...(rows.length ? ['| Product | Status | Warehouse | On hand | Reserved | Title |', '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.model_no} | ${r.status} | ${r.warehouse} | ${r.on_hand} | ${r.reserved} | ${(r.title ?? '').replace(/\|/g, '/').slice(0, 60)} |`)] : []),
];
const out = lines.join('\n');
if (outIdx > 0) { fs.writeFileSync(process.argv[outIdx + 1], out); console.log(`report written to ${process.argv[outIdx + 1]}`); } else console.log(out);
