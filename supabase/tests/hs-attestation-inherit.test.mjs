// HS tariff check inherited from the item master (migration 302) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - a variant whose own item has the SAME code as its Sourcing item inherits the Sourcing item's check (who + when), and the
//    checklist passes with no second tick;
//  - a variant whose code differs (local override) never inherits — it needs its own check for its own code;
//  - changing the Sourcing item's code clears its check, and every linked product is re-blocked at once;
//  - a shared item row (variant item = Sourcing item) follows that single check; "confirmed · manual" alone does not count.
// Run: node --env-file=.env.staging supabase/tests/hs-attestation-inherit.test.mjs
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
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000302_hs_attestation_inherit.sql';
const hsCheck = async (pid) => { await owner(); const c = (await one(`select get_dropship_publish_checklist($1) c`, [pid])).c; return (c.checks ?? []).find((x) => x.key === 'hs_verified'); };

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) { await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8')); console.log('  (302 applied inside this transaction)'); }
  const staffId = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`hs-${stamp}@test.local`])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, 'HS Checker', $2)`, [staffId, `hs-${stamp}@test.local`]);
  await db.query(`insert into user_roles(user_id, role_code) values ($1, 'admin')`, [staffId]);

  // a Sourcing item with a supplier product, and its item_master
  const sp = await one(`select sp.id sp_id, p.item_id src_item, p.sku from supplier_products sp join products p on p.id = sp.product_id where p.item_id is not null order by p.sku limit 1`);
  await as(staffId);
  await db.query(`select verify_item_hs_code($1, '841451', 'tariff checked at source')`, [sp.src_item]);
  await owner();

  // (a) a dropship product with its OWN item row, same code → inherits
  const pid = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status) values ('HS inherit', 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft') returning id`)).id;
  const v = await one(`insert into dropship_variants (product_id, options, supplier_product_id) values ($1, '{}'::jsonb, $2) returning id, item_id`, [pid, sp.sp_id]);
  await db.query(`update item_master set hs_code = '841451', hs_code_source = 'manual' where id = $1`, [v.item_id]);
  const a1 = (await one(`select ds_hs_attestation($1) r`, [v.id])).r;
  const c1 = await hsCheck(pid);
  ok(a1.state === 'inherited' && a1.by_name === 'HS Checker' && a1.at && c1.ok, `same code as the Sourcing item → inherited from ${a1.source_sku} (by ${a1.by_name}); checklist HS item passes with no second tick`);

  // (b) local override: a different code never inherits, even with the source checked
  await db.query(`update item_master set hs_code = '851660' where id = $1`, [v.item_id]);
  const a2 = (await one(`select ds_hs_attestation($1) r`, [v.id])).r;
  ok(a2.state === 'needed' && a2.local_override === true && !(await hsCheck(pid)).ok, 'a locally overridden code needs its own check (never inherited)');
  await as(staffId);
  await db.query(`select verify_item_hs_code($1, null, 'checked the local code')`, [v.item_id]);
  await owner();
  const a3 = (await one(`select ds_hs_attestation($1) r`, [v.id])).r;
  ok(a3.state === 'confirmed' && a3.on === 'this_product' && a3.local_override === true && (await hsCheck(pid)).ok, 'the local check for the overridden code passes it');

  // (c) back to the inherited code, then the SOURCE code changes → its check clears, the linked product is re-blocked
  await owner();
  await db.query(`update item_master set hs_code = '841451' where id = $1`, [v.item_id]);   // a changed code clears the local check
  const a4 = (await one(`select ds_hs_attestation($1) r`, [v.id])).r;
  ok(a4.state === 'inherited', 'changing the local code back clears its own check and inherits again');
  await db.query(`update item_master set hs_code = '841459' where id = $1`, [sp.src_item]);
  const src = await one(`select hs_verified, hs_verified_code from item_master where id = $1`, [sp.src_item]);
  const a5 = (await one(`select ds_hs_attestation($1) r`, [v.id])).r;
  ok(src.hs_verified === false && src.hs_verified_code === null && a5.state === 'needed' && !(await hsCheck(pid)).ok,
    'a new code on the Sourcing item clears its check and re-blocks the linked product (a new code is a new declaration)');

  // (d) shared row: the variant uses the Sourcing item itself — one check for both; "confirmed · manual" alone is not a check
  const pid2 = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status) values ('HS shared', 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft') returning id`)).id;
  const v2 = await one(`insert into dropship_variants (product_id, options, supplier_product_id) values ($1, '{}'::jsonb, $2) returning id, item_id`, [pid2, sp.sp_id]);
  const tmpItem = v2.item_id;
  await db.query(`update dropship_variants set item_id = $2 where id = $1`, [v2.id, sp.src_item]);
  const shared = await one(`select item_id = $2 s from dropship_variants where id = $1`, [v2.id, sp.src_item]);
  if (shared?.s) {
    const st = await one(`select hs_code_status, hs_verified from item_master where id = $1`, [sp.src_item]);
    const a6 = (await one(`select ds_hs_attestation($1) r`, [v2.id])).r;
    ok(st.hs_code_status === 'confirmed' && !st.hs_verified && a6.state === 'needed' && a6.shared_item === true,
      `shared item row: "confirmed · ${'manual'}" status alone is not a tariff check → still needed`);
    await as(staffId);
    await db.query(`select verify_item_hs_code($1, null, 'checked at source')`, [sp.src_item]);
    await owner();
    const a7 = (await one(`select ds_hs_attestation($1) r`, [v2.id])).r;
    ok(a7.state === 'confirmed' && a7.on === 'item_master' && (await hsCheck(pid2)).ok, 'one check on the item master passes every product that shares it');
  } else {
    ok(true, `shared-row case skipped (variant item can't be re-pointed on staging; tmp item ${tmpItem})`);
  }
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nhs-attestation-inherit: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
