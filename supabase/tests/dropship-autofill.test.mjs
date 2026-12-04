// Dropship ← Sourcing auto-fill — DB checks against STAGING data (read-only transaction; nothing is written).
//  1. Category: CN-GD-BWJ-F8 resolves to Electronics through products.category_id → categories (the same lookup the
//     save path uses), and the alphabetically first category ("Adhesives & sealants") is NOT it.
// Run: node --env-file=.env.staging supabase/tests/dropship-autofill.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
  console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
  process.exit(1);
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];

try {
  await db.query('begin read only');
  // the same three steps as linkedSourcingCategory(): supplier_products → products.category_id → categories.id
  const sp = await one(`select sp.id from supplier_products sp join products p on p.id = sp.product_id where p.sku = 'CN-GD-BWJ-F8' limit 1`);
  ok(Boolean(sp), 'CN-GD-BWJ-F8 has a supplier_products link on staging');
  const prod = await one(`select p.category_id from supplier_products sp join products p on p.id = sp.product_id where sp.id = $1`, [sp.id]);
  const cat = await one(`select name from categories where id = $1`, [prod.category_id]);
  const first = await one(`select name from categories order by name limit 1`);
  ok(cat?.name === 'Electronics' && first.name !== cat.name,
    `F8 resolves by category_id to "${cat?.name}" (the old default would have been "${first.name}")`);
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
