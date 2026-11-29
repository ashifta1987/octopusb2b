// Product & supplier divisions (migration 268). Runs against staging (when invoked directly with node) or
// exports runProductDivisionsChecks(db, opts) for the offline PGlite harness. Everything runs inside a rolled-back
// transaction when executed directly against staging.
// Run: node supabase/tests/product-divisions.test.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function runProductDivisionsChecks(db, opts = {}) {
  let failed = 0;
  const ok = (c, m) => {
    console.log(`${c ? '✔' : '✘'} ${m}`);
    if (!c) failed++;
  };
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const all = async (q, p) => (await db.query(q, p)).rows;
  const tryq = async (q, p) => {
    await db.query('savepoint sp_pd');
    try {
      const r = await db.query(q, p);
      await db.query('release savepoint sp_pd');
      return { err: null, rows: r.rows };
    } catch (e) {
      await db.query('rollback to savepoint sp_pd');
      return { err: e.message, rows: [] };
    }
  };
  const asUser = async (uid, aal = 'aal2') => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })]);
    await db.query('set local role authenticated');
  };
  const asAnon = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'anon' })]);
    await db.query('set local role anon');
  };
  const asService = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
  };

  // ── 1. Schema, FKs, indexes, defaults, NOT NULL ──
  const divMap = new Map((await all(`select code, id from public.divisions`)).map((d) => [d.code, d.id]));
  const srcId = divMap.get('SRC');
  const dsId = divMap.get('DS');
  ok(Boolean(srcId && dsId), 'divisions SRC and DS exist');

  for (const t of ['suppliers', 'products']) {
    const col = await one(
      `select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'division_id'`,
      [t],
    );
    const fk = await one(
      `select 1 x from pg_constraint where conrelid = $1::regclass and contype = 'f' and pg_get_constraintdef(oid) like '%REFERENCES divisions(id)%'`,
      [t],
    );
    const ix = await one(`select 1 x from pg_indexes where schemaname = 'public' and tablename = $1 and indexdef like '%(division_id)%'`, [t]);
    const nulls = Number((await one(`select count(*) n from public.${t} where division_id is null`)).n);
    ok(Boolean(col && col.data_type === 'uuid' && col.is_nullable === 'NO' && fk && ix && nulls === 0), `${t}.division_id: uuid NOT NULL + FK + index + 0 nulls`);
  }

  const supCol = await one(`select column_default from information_schema.columns where table_schema = 'public' and table_name = 'suppliers' and column_name = 'division_id'`);
  ok(Boolean(supCol?.column_default && /division_id_of\('SRC'/i.test(supCol.column_default)), `suppliers.division_id defaults to SRC (${supCol?.column_default})`);

  // ── 2. Backfill + audit checks on existing rows ──
  const mismatchCount = Number((await one(`select count(*) n from public.products p join public.suppliers s on s.id = p.supplier_id where p.division_id is distinct from s.division_id`)).n);
  ok(mismatchCount === 0, `all existing products match their supplier division_id (${mismatchCount} mismatches)`);

  if (opts.expectBackfillAudit) {
    const audits = await all(`select entity, details from public.audit_log where action = 'division.backfill' order by id desc limit 10`);
    const entities = new Set(audits.map((a) => a.entity));
    ok(entities.has('suppliers') && entities.has('products'), `backfill wrote audit_log rows for suppliers and products`);
  }

  // ── 3. Triggers on suppliers & products + import flows ──
  const supSrc = (await one(`insert into public.suppliers(legal_name, country, verified) values ('PD Test Sourcing Co', 'CN', true) returning id, division_id`)).id;
  const supSrcRow = await one(`select division_id from public.suppliers where id = $1`, [supSrc]);
  ok(supSrcRow.division_id === srcId, 'new supplier without division_id gets SRC');

  const supNull = (await one(`insert into public.suppliers(legal_name, country, division_id) values ('PD Null Div Co', 'CN', null) returning id, division_id`));
  ok(supNull.division_id === srcId, 'supplier inserted with explicit null division_id gets SRC via trigger');

  const supDs = (await one(`insert into public.suppliers(legal_name, country, division_id) values ('PD Test DS Co', 'CN', $1) returning id`, [dsId])).id;

  const catId = (await one(`select id from public.categories limit 1`))?.id ?? null;
  const p1 = (await one(
    `insert into public.products(external_id, slug, title, supplier_id, category_id, status) values ('PD-TEST-0001', 'pd-test-1', 'PD Test 1', $1, $2, 'draft') returning id, division_id`,
    [supSrc, catId],
  ));
  ok(p1.division_id === srcId, 'product inserted under SRC supplier gets SRC');

  const pForced = (await one(
    `insert into public.products(external_id, slug, title, supplier_id, category_id, status, division_id) values ('PD-TEST-0002', 'pd-test-forced', 'PD Test Forced', $1, $2, 'live', $3) returning id, division_id`,
    [supSrc, catId, dsId],
  ));
  ok(pForced.division_id === srcId, 'product inserted with mismatched division_id is forced by trigger to its supplier division (SRC)');

  const pDs = (await one(
    `insert into public.products(external_id, slug, title, supplier_id, category_id, status) values ('PD-TEST-0003', 'pd-test-ds', 'PD Test DS', $1, $2, 'submitted') returning id, division_id`,
    [supDs, catId],
  ));
  ok(pDs.division_id === dsId, 'product inserted under DS supplier gets DS');

  // UPDATE supplier_id moves product's division_id
  await db.query(`update public.products set supplier_id = $1 where id = $2`, [supDs, p1.id]);
  ok((await one(`select division_id from public.products where id = $1`, [p1.id])).division_id === dsId, 'updating product supplier_id updates division_id via trigger');
  await db.query(`update public.products set supplier_id = $1 where id = $2`, [supSrc, p1.id]);
  ok((await one(`select division_id from public.products where id = $1`, [p1.id])).division_id === srcId, 'moving product back to SRC supplier restores division_id to SRC');

  // Direct mismatched division update snaps back to supplier division
  await db.query(`update public.products set division_id = $1 where id = $2`, [dsId, p1.id]);
  ok((await one(`select division_id from public.products where id = $1`, [p1.id])).division_id === srcId, 'direct division_id update cannot drift from supplier division');

  // Supplier division change cascades to existing products
  await db.query(`update public.suppliers set division_id = $1 where id = $2`, [dsId, supSrc]);
  ok((await one(`select division_id from public.products where id = $1`, [p1.id])).division_id === dsId, 'changing supplier.division_id cascades to its products');
  await db.query(`update public.suppliers set division_id = $1 where id = $2`, [srcId, supSrc]);
  ok((await one(`select division_id from public.products where id = $1`, [p1.id])).division_id === srcId, 'restoring supplier.division_id restores its products');

  // Bulk/distributor import path: import_product_row inherits division_id via trigger
  const impId = (await one(`select public.import_product_row($1::jsonb) id`, [
    JSON.stringify({
      mode: 'create',
      supplier_id: supSrc,
      sku: 'PD-IMP-0001',
      slug: 'pd-imp-0001',
      title: 'PD Imported Product',
      category_id: catId,
      unit: 'pcs',
      moq: 10,
      tiers: [{ min_qty: 10, unit_price_cents: 500 }],
    }),
  ])).id;
  ok((await one(`select division_id from public.products where id = $1`, [impId])).division_id === srcId, 'import_product_row inherits SRC division from supplier');

  await db.query(`update public.products set status = 'submitted' where id = $1`, [impId]);
  ok((await one(`select division_id from public.products where id = $1`, [impId])).division_id === srcId, 'submitting product keeps SRC division_id');

  // Dropship product stays DS & never leaks into SRC (omit model_no so DS model trigger assigns DS-######)
  const dsProdId = (await one(`insert into public.dropship_products(title, category, status) values ('DS Only Test Item', 'Tools', 'active') returning id`)).id;
  ok((await one(`select division_id from public.dropship_products where id = $1`, [dsProdId])).division_id === dsId, 'dropship_products stays DS');
  const srcCountFromProducts = Number((await one(`select count(*) n from public.products where division_id = $1 and status <> 'archived' and archived_at is null`, [srcId])).n);
  const srcDropshipLeak = Number((await one(`select count(*) n from public.dropship_products where division_id = $1`, [srcId])).n);
  ok(srcDropshipLeak === 0 && srcCountFromProducts >= 3, `dropship_products never appear in SRC (leak=${srcDropshipLeak}, src_products=${srcCountFromProducts})`);

  // ── 4. moderation_tab_counts + RLS + white-label column grants ──
  const srcCounts = (await one(`select public.moderation_tab_counts($1, null) c`, [srcId])).c;
  const expectedSrcAll = Number((await one(`select count(*) n from public.products where division_id = $1 and status <> 'archived' and archived_at is null`, [srcId])).n);
  const expectedSrcLive = Number((await one(`select count(*) n from public.products where division_id = $1 and status = 'live' and not moderation_hold and archived_at is null`, [srcId])).n);
  const expectedSrcArch = Number((await one(`select count(*) n from public.products where division_id = $1 and (status = 'archived' or archived_at is not null)`, [srcId])).n);
  ok(
    Number(srcCounts.all) === expectedSrcAll &&
      Number(srcCounts.live) === expectedSrcLive &&
      Number(srcCounts.archived) === expectedSrcArch &&
      Number(srcCounts.all) === Number(srcCounts.submitted) + Number(srcCounts.in_review) + Number(srcCounts.hold) + Number(srcCounts.live) + Number(srcCounts.draft) + Number(srcCounts.rejected) + Number(srcCounts.paused),
    `moderation_tab_counts(SRC) exact: all=${srcCounts.all}, live=${srcCounts.live}, draft=${srcCounts.draft}, archived=${srcCounts.archived}`,
  );

  // Filter by supplier in moderation_tab_counts
  const supCounts = (await one(`select public.moderation_tab_counts($1, $2) c`, [srcId, supSrc])).c;
  ok(Number(supCounts.all) === 3, `moderation_tab_counts(SRC, supSrc) counts only that supplier's non-archived products (${supCounts.all})`);

  // Filter by DS shows 0 SRC products
  const dsCounts = (await one(`select public.moderation_tab_counts($1, null) c`, [dsId])).c;
  ok(Number(dsCounts.all) === 1 && Number(dsCounts.submitted) === 1, `moderation_tab_counts(DS) excludes all SRC products (all=${dsCounts.all}, submitted=${dsCounts.submitted})`);

  // Security: customer, anon, and staff users verify grants & RPCs
  await asAnon();
  const anonRead = await tryq(`select id, division_id from public.products where status = 'live' limit 1`);
  ok(!anonRead.err && anonRead.rows.length > 0, 'anon: division_id is readable on live storefront products');
  const anonHidden = await tryq(`select supplier_id from public.products limit 1`);
  ok(/permission denied/.test(anonHidden.err ?? ''), 'anon: hidden supplier_id still refused on products');
  const anonPortal = await tryq(`select 1 from public.portal_products() limit 1`);
  ok(/permission denied/.test(anonPortal.err ?? ''), 'anon: portal_products() refused');
  const anonMod = await tryq(`select public.moderation_tab_counts(null, null)`);
  ok(/permission denied/.test(anonMod.err ?? ''), 'anon: moderation_tab_counts() refused');

  await db.query('reset role');
  const custId = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), 'pd-cust@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`)).id;
  await db.query(`insert into public.profiles(id, full_name, email) values ($1, 'PD Customer', 'pd-cust@example.test') on conflict (id) do nothing`, [custId]);
  await asUser(custId, 'aal1');
  const custMod = await tryq(`select public.moderation_tab_counts(null, null)`);
  ok(/FORBIDDEN/i.test(custMod.err ?? ''), 'customer: moderation_tab_counts() raises FORBIDDEN');
  const custSups = await tryq(`select count(*)::int n from public.suppliers`);
  ok(!custSups.err && custSups.rows[0].n === 0, 'customer: suppliers RLS returns 0 rows (white-label preserved)');
  const custHidden = await tryq(`select supplier_id from public.products limit 1`);
  ok(/permission denied/.test(custHidden.err ?? ''), 'customer: hidden supplier_id still refused');

  await db.query('reset role');
  const staffId = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), 'pd-staff@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`)).id;
  await db.query(`insert into public.profiles(id, full_name, email) values ($1, 'PD Staff', 'pd-staff@example.test') on conflict (id) do nothing`, [staffId]);
  await db.query(`insert into public.user_roles(user_id, role_code) values ($1, 'admin') on conflict do nothing`, [staffId]);
  await asUser(staffId, 'aal2');
  const staffPortal = await tryq(`select count(*)::int n from public.portal_products() where division_id = $1`, [srcId]);
  ok(!staffPortal.err && staffPortal.rows[0].n >= 3, `staff (aal2): portal_products() includes division_id and filters by SRC (${staffPortal.rows[0]?.n})`);
  const staffCounts = await tryq(`select public.moderation_tab_counts($1, null) c`, [srcId]);
  ok(!staffCounts.err && Number(staffCounts.rows[0].c.all) === expectedSrcAll, `staff (aal2): moderation_tab_counts() returns exact SRC counts (${staffCounts.rows[0]?.c?.all})`);

  await asService();
  return failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { config } = await import('dotenv');
  const pg = (await import('pg')).default;
  config({ path: '.env.staging', quiet: true, override: true });
  if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
    console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
    process.exit(1);
  }
  const { assertStagingDatabase } = await import('../../scripts/lib-staging-guard.mjs');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  const UP = fs.readFileSync('supabase/migrations/20261101000268_product_divisions.sql', 'utf8');
  const DOWN = fs.readFileSync('supabase/migrations/down/20261101000268_product_divisions.down.sql', 'utf8');
  let failed = 0;
  try {
    await db.query('begin');
    await db.query(UP);
    failed += await runProductDivisionsChecks(db, { expectBackfillAudit: true });
    await db.query('rollback');
    await db.query('begin');
    await db.query(DOWN);
    await db.query(UP);
    await db.query('rollback');
  } finally {
    await db.end();
  }
  console.log(failed ? `\n✘ ${failed} check(s) failed` : '\n✔ product-divisions checks passed');
  process.exit(failed ? 1 : 0);
}
