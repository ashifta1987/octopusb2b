#!/usr/bin/env node
// Report (writes nothing): every item whose HS code is shorter than 6 digits — not declarable, needs reclassifying.
// Same rule as the ds_hs_short_codes_report() function. Usage: node scripts/hs-short-codes-report.mjs [--live] [--out f.md]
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
  select im.hs_code, length(regexp_replace(coalesce(im.hs_code, ''), '[^0-9]', '', 'g')) digits, im.hs_verified,
         (select string_agg(distinct dp.model_no, ', ') from dropship_variants dv join dropship_products dp on dp.id = dv.product_id where dv.item_id = im.id) dropship,
         pr.sku, pr.title
    from item_master im left join products pr on pr.id = im.sourcing_product_id
   where length(regexp_replace(coalesce(im.hs_code, ''), '[^0-9]', '', 'g')) between 1 and 5
   order by (select string_agg(distinct dp.model_no, ', ') from dropship_variants dv join dropship_products dp on dp.id = dv.product_id where dv.item_id = im.id) nulls last, pr.sku`)).rows;
const total = (await db.query(`select count(*)::int n, count(*) filter (where hs_code is not null)::int with_code from item_master`)).rows[0];
await db.query('rollback');
await db.end();
const byDigits = rows.reduce((m, r) => ({ ...m, [r.digits]: (m[r.digits] ?? 0) + 1 }), {});
const lines = [
  `# HS codes shorter than 6 digits — ${live ? 'LIVE' : 'staging'} (${new Date().toISOString()})`, '',
  `Report only — nothing was changed. ${rows.length} of ${total.with_code} items with an HS code (${total.n} items in total) are not declarable as they stand: ${Object.entries(byDigits).map(([d, n]) => `${n} × ${d}-digit`).join(', ')}.`,
  `${rows.filter((r) => r.hs_verified).length} of them are marked "checked against the tariff" — that tick should be redone once a 6-digit code is chosen.`, '',
  '| Dropship | Sourcing SKU | HS code | Checked | Title |', '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.dropship ?? '—'} | ${r.sku ?? '—'} | ${r.hs_code} | ${r.hs_verified ? 'yes' : 'no'} | ${(r.title ?? '').replace(/\|/g, '/').slice(0, 70)} |`),
];
const out = lines.join('\n');
if (outIdx > 0) { fs.writeFileSync(process.argv[outIdx + 1], out); console.log(`report written to ${process.argv[outIdx + 1]}`); } else console.log(out);
