// Stock pools pass 3 (migration 299) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - a brand project reaching "production" creates an exclusive private pool with no manual step (once only);
//  - that pool can't be made non-exclusive, can't take an MOQ pool, and its variant can never become public;
//  - title for a brand pool needs a fully paid invoice of that merchant (refused before);
//  - MOQ allocation: units split in proportion to committed (paid) quantity, largest remainder, one pool per participant.
// Run: node --env-file=.env.staging supabase/tests/stock-pools-brand-moq.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

try {
  await db.query('begin');
  for (const m of ['20261101000297_stock_pools_owner.sql', '20261101000298_stock_pools_flow.sql', '20261101000299_stock_pools_brand_moq.sql']) {
    if (!(await one(`select count(*)::int n from _migrations where name = $1`, [m])).n) { await db.query(fs.readFileSync(`supabase/migrations/${m}`, 'utf8')); console.log(`  (${m} applied inside this transaction)`); }
  }
  const mkOrg = async (tag) => (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – PP3 ${tag} ${stamp}`])).id;
  const org = await mkOrg('brand');

  // ── brand project → production → exclusive pool, automatically ──
  const bp = await one(`insert into brand_projects (ref, org_id, quantity, status) values ($1, $2, 800, 'quoted') returning id, ref`, [`MB-T${String(Date.now()).slice(-6)}`, org]);
  await db.query(`update brand_projects set status = 'production' where id = $1`, [bp.id]);
  await db.query(`update brand_projects set status = 'quoted' where id = $1`, [bp.id]);
  await db.query(`update brand_projects set status = 'production' where id = $1`, [bp.id]);
  const pools = await all(`select * from private_pools where brand_project_id = $1`, [bp.id]);
  ok(pools.length === 1 && pools[0].exclusive === true && pools[0].merchant_id === org && pools[0].status === 'in_production' && pools[0].agreed_qty === 800,
    `"production" created exactly one exclusive private pool for the customer (${pools[0]?.code}, 800 units) — no manual step, not duplicated`);
  const pool = pools[0];
  const unEx = await tryq(`update private_pools set exclusive = false where id = $1`, [pool.id]);
  ok(/BRAND_EXCLUSIVE|brand_exclusive/.test(unEx.err ?? ''), 'a brand pool can never be made non-exclusive');
  const moqPool = await one(`select id from pools limit 1`);
  if (moqPool) {
    const share = await tryq(`update private_pools set moq_pool_id = $2 where id = $1`, [pool.id, moqPool.id]);
    ok(/brand_not_shared/.test(share.err ?? ''), 'a brand pool can’t share an MOQ pool with other merchants');
  }

  // ── title only against a fully paid invoice ──
  const unpaid = (await one(`insert into documents (org_id, division_id, doc_type, number, amount_cents, paid_cents, currency, status, data)
     values ($1, division_id_of('DS'), 'proforma_invoice', $2, 400000, 0, 'USD', 'awaiting_payment', '{}'::jsonb) returning id`, [org, `PF-T-${stamp}`])).id;
  const t1 = await tryq(`select pp_record_title($1, $2, null) r`, [pool.id, unpaid]);
  ok(/NOT_PAID/.test(t1.err ?? ''), 'title for the brand pool is refused while its invoice is unpaid');
  await db.query(`update documents set paid_cents = amount_cents, status = 'paid' where id = $1`, [unpaid]);
  const t2 = await tryq(`select pp_record_title($1, $2, null) r`, [pool.id, unpaid]);
  const ownerRow = await one(`select id from stock_owners where kind = 'merchant' and org_id = $1`, [org]);
  ok(!t2.err && ownerRow, `paid in full → title recorded and the customer owns the branded stock${t2.err ? ' — ' + t2.err : ''}`);

  // ── the brand pool's variant can never be public ──
  const p = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, visible_to_org_id) values ('Branded', 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft', $1) returning id`, [org])).id;
  const v = await one(`insert into dropship_variants (product_id, options, pool_kind, private_owner_id) values ($1, '{}'::jsonb, 'private', $2) returning id`, [p, ownerRow.id]);
  await db.query(`update private_pools set variant_id = $2 where id = $1`, [pool.id, v.id]);
  const linked = await one(`select brand_project_id from dropship_products where id = $1`, [p]);
  ok(linked.brand_project_id === bp.id, 'the dropship product made for the brand pool links to its brand project (artwork, logos, packaging stay on the project)');
  const pub = await tryq(`update dropship_variants set pool_kind = 'public', private_owner_id = null where id = $1`, [v.id]);
  ok(/BRAND_EXCLUSIVE/.test(pub.err ?? ''), 'its variant can never move to the public pool');

  // ── MOQ allocation ──
  const prod = await one(`select id, supplier_id from products where supplier_id is not null limit 1`);
  if (!prod) { ok(true, 'MOQ allocation (skipped: no sourcing product with a supplier on staging)'); } else {
    const mq = (await one(`insert into pools (product_id, supplier_id, target_qty, min_pledge, deadline_at, currency, final_price_minor) values ($1, $2, 1000, 10, now() + interval '7 days', 'USD', 350) returning id, code`, [prod.id, prod.supplier_id]));
    const o1 = await mkOrg('m1'), o2 = await mkOrg('m2'), o3 = await mkOrg('m3');
    const pledge = (o, q) => db.query(`insert into pool_pledges (pool_id, org_id, qty, currency, status) values ($1, $2, $3, 'USD', 'paid')`, [mq.id, o, q]);
    await pledge(o1, 500); await pledge(o2, 300);
    const early = await tryq(`select pp_allocate_moq($1, null) r`, [mq.id]);
    await pledge(o3, 200);
    const al = (await one(`select pp_allocate_moq($1, 997) r`, [mq.id])).r;
    const rows = await all(`select merchant_id, agreed_qty, exclusive, status from private_pools where moq_pool_id = $1`, [mq.id]);
    const got = Object.fromEntries(rows.map((r) => [r.merchant_id, r.agreed_qty]));
    ok(/NOT_FILLED/.test(early.err ?? ''), 'allocation refused until the MOQ pool is filled');
    ok(rows.length === 3 && got[o1] + got[o2] + got[o3] === 997 && got[o1] === 499 && got[o2] === 299 && got[o3] === 199 && rows.every((r) => r.exclusive),
      `997 produced units split 500:300:200 → ${got[o1]} / ${got[o2]} / ${got[o3]} (largest remainder), one exclusive private pool each`);
    const again = await tryq(`select pp_allocate_moq($1, null) r`, [mq.id]);
    ok(/ALREADY_ALLOCATED/.test(again.err ?? ''), 'an MOQ pool is allocated once');
  }
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nstock-pools-brand-moq: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
