// Publish checklist respects the fulfilment options (migration 303) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - collection-only: publishes without any route, rate card or duty entry; the route check reads "Not required — buyer collects";
//  - switching delivery on re-blocks it until routes exist (draft: checklist; live: refused without an active route);
//  - neither delivery nor collection: the checklist says why and a live product can never be in that state;
//  - collection only for own-warehouse stock (also via offers_collection);
//  - an all-collection-only order is priced product + processing and arrives as a collection order; mixing with a delivery-only
//    product in one order is refused.
// Run: node --env-file=.env.staging supabase/tests/fulfilment-options.test.mjs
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
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000303_fulfilment_options.sql';
const checklist = async (pid) => { await owner(); return (await one(`select get_dropship_publish_checklist($1) c`, [pid])).c; };

// 304 supersedes this file: shipping is no longer a product property (no per-product delivery / collection switches, shipping
// never blocks publishing, and Self ship is chosen per order). The current rules are covered by supabase/tests/self-ship.test.mjs.
if ((await one(`select count(*)::int n from _migrations where name = '20261101000304_dropship_self_ship.sql'`)).n) {
  console.log('– superseded by migration 304 (self ship); see supabase/tests/self-ship.test.mjs');
  await db.end();
  process.exit(0);
}

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) { await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8')); console.log('  (303 applied inside this transaction)'); }
  const admin = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`fo-${stamp}@test.local`])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, 'FO Admin', $2)`, [admin, `fo-${stamp}@test.local`]);
  await db.query(`insert into user_roles(user_id, role_code) values ($1, 'admin')`, [admin]);

  // a complete own-warehouse product, cloned without routes
  const src = await one(`select p.*, v.item_id src_item from dropship_products p join dropship_variants v on v.product_id = p.id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and coalesce(cardinality(p.images), 0) > 0 order by p.model_no limit 1`);
  const pid = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, images, specs, weight_g, dimensions_cm, min_order_qty, product_price_cents, origin_country, offers_delivery, offers_collection)
     select title || ' (collect)', description, category, source_type, fulfilment_type, 'draft', images, specs, weight_g, dimensions_cm, min_order_qty, coalesce(product_price_cents, 1500), origin_country, false, true
       from dropship_products where id = $1 returning id`, [src.id])).id;
  const v = await one(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning id, item_id`, [pid]);
  await db.query(`update item_master t set weight_g = s.weight_g, box_l_cm = s.box_l_cm, box_w_cm = s.box_w_cm, box_h_cm = s.box_h_cm, hs_code = coalesce(s.hs_code, '841451'),
                    origin_country = coalesce(s.origin_country, 'CN') from item_master s where s.id = $2 and t.id = $1`, [v.item_id, src.src_item]);
  await as(admin);
  await db.query(`select verify_item_hs_code($1, null, 'test')`, [v.item_id]);
  const c1 = await checklist(pid);
  const r1 = (c1.checks ?? []).find((x) => x.key === 'routes_ready');
  const routeBlockers = (c1.blockers ?? []).filter((b) => /route|rate|duty/i.test(b));
  ok(routeBlockers.length === 0 && r1?.ok && /Not required — buyer collects/.test(r1.label), `collection-only: no route / rate / duty blockers; route check "${r1?.label}"`);
  ok(c1.ready === true, `collection-only product is ready to publish without any rate card or duty entry${c1.ready ? '' : ' — blockers: ' + (c1.blockers ?? []).join(' · ')}`);
  await as(admin);
  const pub = await tryq(`select publish_dropship_product($1) r`, [pid]);
  await owner();
  ok(!pub.err && (await one(`select status from dropship_products where id = $1`, [pid])).status === 'active', `published${pub.err ? ' — ' + pub.err : ''}`);

  // delivery on a live product without routes: refused; on a draft: re-blocks the checklist
  const liveDelivery = await tryq(`update dropship_products set offers_delivery = true where id = $1`, [pid]);
  ok(/DELIVERY_NEEDS_ROUTES/.test(liveDelivery.err ?? ''), 'offering delivery on the live product without a route is refused');
  await db.query(`select set_config('octopus.publishing_dropship_product', 'true', true)`);
  await db.query(`update dropship_products set status = 'paused' where id = $1`, [pid]);
  await db.query(`select set_config('octopus.publishing_dropship_product', '', true)`);
  await db.query(`update dropship_products set offers_delivery = true where id = $1`, [pid]);
  const c2 = await checklist(pid);
  ok(c2.ready === false && (c2.blockers ?? []).some((b) => /Add at least 1 active shipping route/.test(b)), 'with delivery offered it is blocked again until routes (and their rate and duty) exist');

  // neither
  await db.query(`update dropship_products set offers_delivery = false, offers_collection = false where id = $1`, [pid]);
  const c3 = await checklist(pid);
  ok((c3.blockers ?? []).some((b) => /offers neither delivery nor buyer collection/.test(b)), 'neither delivery nor collection: the checklist says why');
  await db.query(`select set_config('octopus.publishing_dropship_product', 'true', true)`);
  const activeNeither = await tryq(`update dropship_products set status = 'active' where id = $1`, [pid]);
  ok(/offers_something|PUBLISH|blocked/i.test(activeNeither.err ?? ''), `a live product can never offer neither ("${(activeNeither.err ?? '').slice(0, 80)}")`);
  await db.query(`update dropship_products set offers_collection = true where id = $1`, [pid]);
  await db.query(`update dropship_products set status = 'active' where id = $1`, [pid]);
  await db.query(`select set_config('octopus.publishing_dropship_product', '', true)`);

  // collection only for own-warehouse products, through the new flag too
  const ext = await one(`select id from dropship_products where fulfilment_type = 'extended_catalog' limit 1`);
  if (ext) {
    const e = await tryq(`update dropship_products set offers_collection = true where id = $1`, [ext.id]);
    ok(/SELF_COLLECT_OWN_STOCK_ONLY/.test(e.err ?? ''), 'offers_collection on a supplier-catalogue product is refused');
  }

  // an order for the collection-only product: priced product + processing, arrives as a collection order
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – FO ${stamp}`])).id;
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on'`, [org]);
  for (const cc of ['AE', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, cc]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await service();
  const intake = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({ external_order_id: `FO-${stamp}`, external_order_name: '#FO', buyer_name: 'Omar Saleh',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines: [{ variant_id: v.id, qty: 2, buyer_unit_price_cents: 3999 }] })])).r;
  await owner();
  const so = intake.store_order_id ? await one(`select fulfilment_mode, incoterm, shipping_cents, duties_cents, product_cents, processing_cents, subtotal_cents, total_cents, vat_cents from store_orders where id = $1`, [intake.store_order_id]) : null;
  const col = so ? await one(`select status from ds_collections where store_order_id = $1`, [intake.store_order_id]) : null;
  ok(so && so.fulfilment_mode === 'buyer_collects' && so.incoterm === 'FCA' && so.shipping_cents === null && so.duties_cents === null
     && Number(so.total_cents) === Number(so.product_cents) + Number(so.processing_cents) + Number(so.vat_cents ?? 0) && col?.status === 'awaiting_payment',
    `collection-only order: FCA, no shipping / duty, total = product + processing, collection waiting for payment (${JSON.stringify(so ?? intake).slice(0, 160)})`);
  const delOnly = await one(`select v.id from dropship_variants v join dropship_products p on p.id = v.product_id where p.status = 'active' and p.offers_delivery and not p.offers_collection and p.visible_to_org_id is null limit 1`);
  await service();
  const mixed = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({ external_order_id: `FO-${stamp}-2`, external_order_name: '#FO2', buyer_name: 'Omar Saleh',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low',
    lines: [{ variant_id: v.id, qty: 1, buyer_unit_price_cents: 3999 }, { variant_id: delOnly.id, qty: 1, buyer_unit_price_cents: 2999 }] })])).r;
  await owner();
  const mixedText = JSON.stringify(mixed);
  ok(/MIXED_FULFILMENT|can.t be one shipment/.test(mixedText), `mixing collection-only and delivery-only products is refused (${mixedText.slice(0, 160)})`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nfulfilment-options: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
