// T7 · Dropshipping > Import products: Sourcing candidate picker pagination & escaped server-side search.
// STAGING ONLY, everything inside a rolled-back transaction.
// Pass --no-migration to prove the test fails before migration 320 is applied.
// Run: node supabase/tests/ds-sourcing-picker.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const MIGRATION_NAME = '20261101000320_dropship_sourcing_picker_page.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_NAME}`;
const SKIP_MIGRATION = process.argv.includes('--no-migration');

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })]);
  await db.query('set local role authenticated');
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
  await db.query('savepoint s');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint s');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint s');
    return { err: e.message, rows: [] };
  }
};
const mkUser = async (email, role) => {
  const id = (await one(
    `insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
    [email],
  )).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

try {
  await db.query('begin');

  const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIGRATION_NAME])).n;
  if (!applied && !SKIP_MIGRATION) {
    await db.query(fs.readFileSync(MIGRATION_PATH, 'utf8'));
  }

  // ── 1. Grants (Migration 278 rule)
  const privRes = await tryq(`
    select has_function_privilege('anon', 'public.list_sourcing_candidates_for_dropship_page(text,integer,integer)'::regprocedure, 'execute') a,
           has_function_privilege('authenticated', 'public.list_sourcing_candidates_for_dropship_page(text,integer,integer)'::regprocedure, 'execute') u,
           has_function_privilege('service_role', 'public.list_sourcing_candidates_for_dropship_page(text,integer,integer)'::regprocedure, 'execute') s
  `);
  const priv = privRes.rows[0];
  ok(!privRes.err && priv && !priv.a && priv.u && priv.s,
    `grants: anon=${priv?.a}, authenticated=${priv?.u}, service_role=${priv?.s} (${privRes.err ?? 'ok'})`);

  // ── 2. Seed synthetic supplier + 35 candidates (including ILIKE wildcard literals %, _, \)
  const tag = `T7SP-${Date.now().toString(36).toUpperCase()}`;
  const supId = (await one(
    `insert into public.suppliers(code, legal_name, country, verified) values ($1, $2, 'CN', true) returning id`,
    [`SUP-${tag}`, `${tag} Test Supplier`],
  )).id;
  const catId = (await one(`select id from public.categories where active and level = 1 limit 1`)).id;

  const seededSpIds = [];
  for (let i = 1; i <= 35; i++) {
    const sku = i === 33
      ? `${tag}-PCT-50`
      : i === 34
        ? `${tag}-UND_99`
        : i === 35
          ? `${tag}-BSL-01`
          : `${tag}-SKU-${String(i).padStart(2, '0')}`;
    const title = i === 33
      ? `${tag} 100% Cotton Apron`
      : i === 34
        ? `${tag} Eco_Friendly Bottle`
        : i === 35
          ? `${tag} Path\\Check Tray`
          : `${tag} Synthetic Picker Item ${String(i).padStart(2, '0')}`;
    const pr = await one(
      `insert into public.products(external_id, slug, title, supplier_id, category_id, status, unit, moq, currency, min_price_cents, is_seed)
       values ($1, $2, $3, $4, $5, 'draft', 'pcs', 1, 'USD', 500, true) returning id`,
      [sku, `${tag.toLowerCase()}-${i}`, title, supId, catId],
    );
    const sp = await one(
      `insert into public.supplier_products(supplier_id, product_id, status, is_preferred) values ($1, $2, 'quoted', true) returning id`,
      [supId, pr.id],
    );
    seededSpIds.push(sp.id);
  }

  // Link one seeded item to a synthetic dropship product to test DS model_no search too
  const dsProd = await one(
    `insert into public.dropship_products(model_no, title, weight_g, min_order_qty, source_type, status)
     values ($1, $2, 200, 1, 'partner_supplier', 'draft') returning id, model_no`,
    [`DS-99${Date.now().toString().slice(-4)}`, `${tag} Linked Dropship Draft`],
  );
  const pr1 = await one(`select product_id from public.supplier_products where id = $1`, [seededSpIds[0]]);
  const im1 = await one(`select item_id from public.products where id = $1`, [pr1.product_id]);
  await db.query(
    `insert into public.dropship_variants(product_id, item_id, supplier_product_id, options, price_adjust_cents, sort)
     values ($1, $2, $3, '{}'::jsonb, 0, 0)`,
    [dsProd.id, im1.item_id, seededSpIds[0]],
  );

  // ── 3. Auth guards (DS ops allowed; Support / customer / non-DS blocked; aal1 blocked)
  const dsDivId = (await one(`select division_id_of('DS') id`)).id;
  const dsStaff = await mkUser(`t7-ds-${Date.now()}@example.com`, 'operations');
  await db.query(`insert into division_members(user_id, division_id, role) values ($1, $2, 'staff')`, [dsStaff, dsDivId]);
  const supportStaff = await mkUser(`t7-sup-${Date.now()}@example.com`, 'support');
  const buyerUser = await mkUser(`t7-buyer-${Date.now()}@example.com`, null);

  await as(supportStaff, 'aal2');
  const rSup = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 0)`);
  ok(rSup.err && /FORBIDDEN/i.test(rSup.err), `Support (!canSeeCosts) blocked (${rSup.err ?? 'SUCCEEDED'})`);

  await as(buyerUser, 'aal2');
  const rBuyer = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 0)`);
  ok(rBuyer.err && /FORBIDDEN/i.test(rBuyer.err), `Customer blocked (${rBuyer.err ?? 'SUCCEEDED'})`);

  await as(dsStaff, 'aal1');
  const rAal1 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 0)`);
  ok(rAal1.err && /FORBIDDEN/i.test(rAal1.err), `DS staff without aal2 blocked (${rAal1.err ?? 'SUCCEEDED'})`);

  // ── 4. DS staff pagination & search tests
  await as(dsStaff, 'aal2');
  await owner();
  const rawTotal = (await one(`
    select count(*)::int n from public.supplier_products sp
     join public.products pr on pr.id = sp.product_id and pr.archived_at is null
     join public.suppliers s on s.id = sp.supplier_id and s.archived_at is null
  `)).n;

  await as(dsStaff, 'aal2');
  const p1 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 0)`);
  const p2 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 25)`);
  const p3 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page(null, 25, 50)`);
  ok(!p1.err && p1.rows.length === 25 && Number(p1.rows[0]?.total_count) === rawTotal,
    `page 1 returns 25 rows with total_count=${rawTotal} (got ${p1.rows.length}, total_count=${p1.rows[0]?.total_count}, err=${p1.err})`);
  ok(!p2.err && p2.rows.length === 25 && Number(p2.rows[0]?.total_count) === rawTotal,
    `page 2 returns 25 rows with total_count=${rawTotal} (got ${p2.rows.length})`);

  const p1Ids = new Set(p1.rows.map((r) => r.supplier_product_id));
  const p2Ids = new Set(p2.rows.map((r) => r.supplier_product_id));
  const overlap = [...p2Ids].filter((id) => p1Ids.has(id));
  ok(overlap.length === 0 && !p3.err && p3.rows.length === 25,
    `page 1/2 have zero overlap and page 3 works (overlap=${overlap.length}, p3=${p3.rows.length})`);

  // Search by tag -> total_count = 35, page 1 = 25, page 2 = 10
  const sAll1 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [tag]);
  const sAll2 = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 25)`, [tag]);
  ok(!sAll1.err && sAll1.rows.length === 25 && Number(sAll1.rows[0]?.total_count) === 35,
    `filtered search "${tag}" page 1: 25 rows, total_count=35 (got ${sAll1.rows.length}, total=${sAll1.rows[0]?.total_count})`);
  ok(!sAll2.err && sAll2.rows.length === 10 && Number(sAll2.rows[0]?.total_count) === 35,
    `filtered search "${tag}" page 2: 10 rows, total_count=35 (got ${sAll2.rows.length}, total=${sAll2.rows[0]?.total_count})`);

  // Search by Sourcing model number (SKU)
  const sSku = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`${tag}-SKU-29`]);
  ok(!sSku.err && sSku.rows.length === 1 && sSku.rows[0].sourcing_sku === `${tag}-SKU-29`,
    `search by Sourcing model no. returns exact item (got ${sSku.rows.length}, sku=${sSku.rows[0]?.sourcing_sku})`);

  // Search by existing DS model_no
  const sDs = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [dsProd.model_no]);
  ok(!sDs.err && sDs.rows.length === 1 && sDs.rows[0].existing_dropship_model_no === dsProd.model_no,
    `search by DS model_no returns linked item (got ${sDs.rows.length}, model=${sDs.rows[0]?.existing_dropship_model_no})`);

  // ILIKE wildcard escaping: %, _, \
  const sPct = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`${tag} 100%`]);
  const sUnd = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`${tag}-UND_`]);
  const sBsl = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`${tag} Path\\`]);
  const sRawPct = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`%`]);
  ok(!sPct.err && sPct.rows.length === 1 && sPct.rows[0].sourcing_sku === `${tag}-PCT-50`,
    `escaped '%' matches literal '%' only (got ${sPct.rows.length}, sku=${sPct.rows[0]?.sourcing_sku})`);
  ok(!sUnd.err && sUnd.rows.length === 1 && sUnd.rows[0].sourcing_sku === `${tag}-UND_99`,
    `escaped '_' matches literal '_' only (got ${sUnd.rows.length}, sku=${sUnd.rows[0]?.sourcing_sku})`);
  ok(!sBsl.err && sBsl.rows.length === 1 && sBsl.rows[0].sourcing_sku === `${tag}-BSL-01`,
    `escaped '\\' matches literal '\\' only (got ${sBsl.rows.length}, sku=${sBsl.rows[0]?.sourcing_sku})`);
  ok(!sRawPct.err && sRawPct.rows.every((r) => `${r.sourcing_title} ${r.sourcing_sku ?? ''} ${r.existing_dropship_model_no ?? ''}`.includes('%')),
    `bare '%' search does NOT act as wildcard across all rows (matched ${sRawPct.rows.length})`);

  // Existing list_sourcing_candidates_for_dropship(integer) still works unchanged
  const legacyRes = await tryq(`select * from public.list_sourcing_candidates_for_dropship(10)`);
  ok(!legacyRes.err && legacyRes.rows.length === 10, `legacy list_sourcing_candidates_for_dropship(10) preserved (rows=${legacyRes.rows.length})`);

  await owner();
  // Verify supplier identity is NOT searchable (never leaked via search filter inference)
  await as(dsStaff, 'aal2');
  const sSupName = await tryq(`select * from public.list_sourcing_candidates_for_dropship_page($1, 25, 0)`, [`${tag} Test Supplier`]);
  ok(!sSupName.err && sSupName.rows.length === 0,
    `searching supplier legal_name returns 0 (only title & model no. matched, got ${sSupName.rows.length})`);
  await owner();
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
