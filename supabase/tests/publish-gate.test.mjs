// Publish gate = product facts only (migration 307). DB checks. STAGING ONLY, one rolled-back transaction.
//  - a product passing the product checks publishes with NO active fee version, no routes, no rate cards and no duty;
//  - a product missing any one of them is still blocked — the checklist and the publish-gate trigger agree every time;
//  - the checklist returns exactly five items (title/description/images, branding review, supplier, weight/box/origin, HS),
//    no duplicates, and no fee / route / duty item anywhere (checks, blockers or warnings);
//  - an order quote with no active fee version still returns NO_FEE_VERSION;
//  - staff see "orders cannot be quoted" (ds_quote_readiness) while no fee version is active and products are live;
//  - Shipping sees route coverage by destination and method (ship_route_coverage); a merchant gets neither.
// Run: node --env-file=.env.staging supabase/tests/publish-gate.test.mjs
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
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const probe = async (q, p) => { await db.query('savepoint pr'); try { await db.query(q, p); return null; } catch (e) { return e.message; } finally { await db.query('rollback to savepoint pr'); } };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000307_publish_gate_product_checks.sql';

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (307 applied inside this transaction; rolled back at the end)');
  }
  const mk = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pg-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PG ${tag}`, `pg-${tag}-${stamp}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const admin = await mk('admin', 'admin');
  const merchant = await mk('m');

  // no active fee version, no rate cards, no duty (test setup only; the guards are paused inside this rolled-back transaction)
  await db.query(`alter table fee_versions disable trigger user`);
  await db.query(`update fee_versions set status = 'superseded' where status = 'active'`);
  await db.query(`alter table fee_versions enable trigger user`);
  await db.query(`alter table shipping_rate_cards disable trigger user`);
  await db.query(`update shipping_rate_cards set active = false where active`);
  await db.query(`alter table shipping_rate_cards enable trigger user`);
  await tryq(`delete from duty_rate_entries`);

  // a complete own-warehouse product, cloned without routes
  const src = await one(`select p.*, v.item_id src_item from dropship_products p join dropship_variants v on v.product_id = p.id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and coalesce(cardinality(p.images), 0) > 0 order by p.model_no limit 1`);
  const pid = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, images, specs, weight_g, dimensions_cm, min_order_qty, product_price_cents, origin_country)
     select title || ' (gate)', description, category, source_type, fulfilment_type, 'draft', images, specs, weight_g, dimensions_cm, min_order_qty, coalesce(product_price_cents, 1500), origin_country
       from dropship_products where id = $1 returning id`, [src.id])).id;
  const pv = await one(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning id, item_id`, [pid]);
  await db.query(`update item_master t set weight_g = s.weight_g, box_l_cm = s.box_l_cm, box_w_cm = s.box_w_cm, box_h_cm = s.box_h_cm, hs_code = coalesce(s.hs_code, '841451'),
                    origin_country = coalesce(s.origin_country, 'CN') from item_master s where s.id = $2 and t.id = $1`, [pv.item_id, src.src_item]);
  await as(admin);
  await db.query(`select verify_item_hs_code($1, null, 'test')`, [pv.item_id]);
  const checklist = async () => { await owner(); return (await one(`select get_dropship_publish_checklist($1) c`, [pid])).c; };
  const gate = async () => { await as(admin); const e = await probe(`update dropship_products set status = 'active' where id = $1`, [pid]); await owner(); return e; };

  const c0 = await checklist();
  const keys = (c0.checks ?? []).map((c) => c.key);
  ok(JSON.stringify(keys) === JSON.stringify(['content_images', 'brand_review', 'supplier_verified', 'physical_data', 'hs_verified']) && new Set(keys).size === keys.length,
    `the checklist returns exactly five items, no duplicates: ${keys.join(', ')}`);
  const all = JSON.stringify([c0.checks, c0.blockers, c0.warnings]);
  ok(!/fee|route|rate card|duty|duties/i.test(all), 'no fee, route, rate-card or duty item anywhere (checks, blockers, warnings)');
  ok(c0.ready === true && (await one(`select count(*)::int n from dropship_routes where product_id = $1`, [pid])).n === 0,
    `no active fee version, no routes, no rate cards, no duty: ready (${JSON.stringify(c0.blockers)})`);

  // each check, missing on its own: blocked, and the trigger agrees
  const cases = [
    ['no image', `update dropship_products set images = '{}' where id = $1`, pid, 'content_images'],
    ['no description', `update dropship_products set description = '' where id = $1`, pid, 'content_images'],
    ['no variant', `delete from dropship_variants where id = $1`, pv.id, 'content_images'],
    ['unreviewed copied image', `with o as (insert into dropship_image_objects (storage_key, public_url, content_hash, bytes, content_type, source_bucket, source_path)
         select 'gate-test/' || gen_random_uuid(), images[1], encode(sha256(random()::text::bytea), 'hex'), 1000, 'image/jpeg', 'product-media', 'products/x.jpg' from dropship_products where id = $1
         returning storage_key, public_url, content_hash, source_bucket, source_path)
       insert into dropship_image_copies (product_id, storage_key, public_url, source_bucket, source_path, content_hash, entry_point, needs_brand_review)
       select $1, storage_key, public_url, source_bucket, source_path, content_hash, 'on_demand', true from o`, pid, 'brand_review'],
    ['supplier not verified', `update dropship_products set source_type = 'partner_supplier' where id = $1`, pid, 'supplier_verified'],
    ['weight missing', `update item_master set weight_g = null where id = $1`, pv.item_id, 'physical_data'],
    ['no price anywhere', `update dropship_products set product_price_cents = null where id = $1`, pid, 'physical_data'],
    ['HS code not checked', `update item_master set hs_verified = false, hs_verified_code = null where id = $1`, pv.item_id, 'hs_verified'],
  ];
  for (const [name, sql, arg, key] of cases) {
    await owner();
    await db.query('savepoint cs');
    const setupErr = await tryq(sql, [arg]);
    const c = await checklist();
    const g = await gate();
    const failing = (c.checks ?? []).filter((x) => !x.ok).map((x) => x.key);
    ok(!setupErr.err && c.ready === false && g !== null && /PUBLISH_BLOCKED/.test(g) && failing.includes(key) && (g ?? '').includes(c.blockers[0]),
      `${name}: blocked (${failing.join(', ')}; "${(c.blockers ?? []).join(' · ')}"), the trigger agrees${setupErr.err ? ' — setup: ' + setupErr.err : ''}`);
    await db.query('rollback to savepoint cs');
  }
  await as(admin);
  const pub = await tryq(`select publish_dropship_product($1) r`, [pid]);
  await owner();
  ok(!pub.err && (await one(`select status from dropship_products where id = $1`, [pid])).status === 'active',
    `published with no active fee version, no routes, rate cards or duty${pub.err ? ' — ' + pub.err : ''}`);

  // the order still refuses without a fee version
  await as(admin);
  const q = (await one(`select get_dropship_order_quote($1::jsonb, 'AE', 'self_ship', 'DDP') r`, [JSON.stringify([{ variant_id: pv.id, qty: 1, buyer_unit_price_cents: 3999 }])])).r;
  const q2 = (await one(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [JSON.stringify([{ variant_id: pv.id, qty: 1, buyer_unit_price_cents: 3999 }])])).r;
  ok(q.ok === false && q.code === 'NO_FEE_VERSION', `an order quote with no active fee version still returns NO_FEE_VERSION (${q.code}; Octopus shipping: ${q2.code})`);

  // staff state on the catalogue
  const rd = (await one(`select ds_quote_readiness() r`)).r;
  ok(rd.can_quote === false && rd.fee_version_active === false && Number(rd.active_products) > 0,
    `staff: orders cannot be quoted — no active fee version, ${rd.active_products} live product(s) (${rd.pending_fee_versions} proposal(s) waiting)`);
  const cov = (await one(`select ship_route_coverage() r`)).r;
  ok(Array.isArray(cov) && cov.every((x) => x.country && x.method && 'rate_card' in x) && cov.some((x) => x.rate_card === false),
    `Shipping: route coverage by destination and method (${cov.length} lanes; e.g. ${cov[0] ? `${cov[0].country} ${cov[0].method}: ${cov[0].products} products, rate card ${cov[0].rate_card}` : '—'})`);
  await as(merchant);
  const mr = await tryq(`select ds_quote_readiness() r`);
  const mc = await tryq(`select ship_route_coverage() r`);
  ok(/FORBIDDEN/.test(mr.err ?? '') && /FORBIDDEN/.test(mc.err ?? ''), 'a merchant gets neither');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\npublish-gate: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
