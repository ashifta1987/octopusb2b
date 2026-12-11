// Pricing v2 · auto-debit mandate checked against the ORDER's store (migration 360) — DB checks. STAGING ONLY, one rolled-back
// transaction, every fixture created inside it. Needs octopusb2b 358 + 359 on the database (Shopify order intake).
//  0. Before 360 (contrast): an org with two Shopify stores and a mandate limited to its OLDER store — an order from that store
//     is NOT charged (338 checked the newest store). After 360 it is.
//  1. Sufficient balance + the order store's mandate → charged once: one ds-charge journal, wallet down by exactly the total.
//  2. Duplicate fulfilment request and a second explicit charge → no second journal, wallet unchanged (idempotent).
//  3. Missing authorisation: an order from the store without a mandate → accepted, AWAITING_PAYMENT, last error
//     AUTOPAY_MANDATE_REQUIRED, no journal.
//  4. Insufficient balance (mandate present) → INSUFFICIENT_BALANCE, no journal, wallet unchanged.
//  5. Cancellation: paid → refunded once (ds-refund journal, wallet back to where it was); unpaid → nothing to refund.
//  6. Orders without a store (CSV / manual) keep the old fallback (org's newest active store).
//  7. down → up of 360: function bodies identical (checked by scripts/check-migration-roundtrip.mjs separately).
// Run: node supabase/tests/pv2-mandate-order-store.test.mjs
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
let passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const n = String(Date.now()).slice(-9);
const MIG = '20261101000360_pv2_mandate_order_store.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace('.sql', '.down.sql')}`, 'utf8');

try {
  await db.query('begin');
  const need = await one(`select (select count(*)::int from _migrations where name in ('20261101000358_shopify_order_intake.sql', '20261101000359_shopify_order_intake_store_at_insert.sql')) m,
                                 to_regclass('public.wallet_mandates') is not null wm`);
  if (need.m !== 2 || !need.wm) throw new Error(`needs octopusb2b 358 + 359 and pricing-v2 338 on this database (358/359: ${need.m}/2, wallet_mandates: ${need.wm})`);
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  if (applied) await db.query(DOWN);   // start from 338 for the contrast check; re-applied below

  // ── fixtures ──
  await db.query(`insert into site_settings (key, value) values ('dropship_features', coalesce((select value from site_settings where key = 'dropship_features'), '{}'::jsonb) || '{"orders": true}'::jsonb)
                  on conflict (key) do update set value = excluded.value`);
  const mkUser = async (tag) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pmo-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PMO ${tag}`, `pmo-${tag}-${stamp}@test.local`]);
    return id;
  };
  const mkOrg = async (tag, topUp) => {
    const uid = await mkUser(tag);
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – PMO ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
    await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [org]);
    await db.query(`insert into dropship_order_settings (org_id, payment_mode, auto_pay) values ($1, 'wallet', true) on conflict (org_id) do update set payment_mode = 'wallet', auto_pay = true`, [org]);
    if (topUp) await db.query(`select post_journal('PMO top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', $3::bigint, 'credit', 0),
                     jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', $3::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `pmo-topup-${tag}-${stamp}`, topUp]);
    return { uid, org };
  };
  const mkConn = async (org, tag, ago) => (await one(`insert into store_connections (org_id, platform, shop_domain, status, connected_at) values ($1, 'shopify', $2, 'active', now() - make_interval(mins => $3)) returning id`, [org, `pmo-${tag}-${n}.myshopify.com`, ago])).id;
  const mandate = async (o, conn) => db.query(`insert into wallet_mandates (org_id, currency, service_code, store_connection_id, status, accepted_by, terms_version) values ($1, 'USD', 'dropship', $2, 'active', $3, 'pmo-test')`, [o.org, conn, o.uid]);
  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id from dropship_variants v join dropship_products p on p.id = v.product_id
                         where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 1`);
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 50) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'PMO test stock', $3, null)`, [v1.item_id, 50 - free, defW]);
  const link = async (org, conn, gidNo) => {
    const pl = (await one(`insert into dropship_product_links (org_id, store_connection_id, product_id, product_gid, status) values ($1, $2, $3, $4, 'linked') returning id`, [org, conn, v1.product_id, `gid://shopify/Product/${gidNo}`])).id;
    await db.query(`insert into dropship_variant_links (product_link_id, org_id, variant_id, variant_gid) values ($1, $2, $3, $4)`, [pl, org, v1.id, `gid://shopify/ProductVariant/${gidNo}`]);
    return `gid://shopify/ProductVariant/${gidNo}`;
  };
  const A = await mkOrg('a', 500000);
  const C = await mkOrg('c', 0);
  const sOld = await mkConn(A.org, 'old', 120);
  const sNew = await mkConn(A.org, 'new', 5);       // the org's newest store: what 338 used
  const sC = await mkConn(C.org, 'c', 30);
  await mandate(A, sOld);                            // authorisation for the OLDER store only
  await mandate(C, sC);
  const gOld = await link(A.org, sOld, `${n}1`), gNew = await link(A.org, sNew, `${n}2`), gC = await link(C.org, sC, `${n}3`);
  const shop = async (c) => (await one(`select shop_domain from store_connections where id = $1`, [c])).shop_domain;
  const req = (fo, gid) => ({ fulfillment_order_id: `gid://shopify/FulfillmentOrder/${fo}`, external_order_id: `gid://shopify/Order/${fo}`, external_order_name: '#2001',
    buyer_currency: 'USD', truncated: false, shipping_address: { first_name: 'Test', last_name: 'Buyer', address1: '1 Test Road', city: 'Dubai', country_code: 'AE' },
    lines: [{ fulfillment_order_line_item_id: `gid://shopify/FulfillmentOrderLineItem/${fo}`, variant_gid: gid, quantity: 1, buyer_unit_price_minor: 3399, buyer_price_currency: 'USD' }] });
  const fulfil = async (conn, fo, gid) => { await service(); const r = (await one(`select ds_shopify_fulfillment_request($1, $2::jsonb) r`, [await shop(conn), JSON.stringify(req(fo, gid))])).r; await owner(); return r; };
  const so = async (id) => one(`select so.*, x.last_charge_error from store_orders so join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [id]);
  const journals = async (key) => Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [key])).n);
  const wallet = async (org) => Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);

  // ── 0. contrast: 338 behaviour ──
  await db.query('savepoint before360');
  const r0 = await fulfil(sOld, `${n}00`, gOld);
  const o0 = await so(r0.store_order_id);
  await db.query('rollback to savepoint before360');
  ok(r0.decision === 'accept' && o0.store_connection_id === sOld && o0.payment_state === 'unpaid' && o0.last_charge_error === 'AUTOPAY_MANDATE_REQUIRED',
    `before 360: an order from the older store with that store's mandate is NOT charged (338 checked the newest store) — ${o0.payment_state}/${o0.last_charge_error}`);

  await db.query(UP);

  // ── 1. sufficient balance + the order store's mandate ──
  const w0 = await wallet(A.org);
  const r1 = await fulfil(sOld, `${n}01`, gOld);
  const o1 = await so(r1.store_order_id);
  const w1 = await wallet(A.org);
  ok(r1.decision === 'accept' && r1.hold_reason === null && o1.payment_state === 'paid' && o1.store_connection_id === sOld && (await journals(`ds-charge:${o1.id}`)) === 1 && w0 - w1 === Number(o1.total_cents),
    `after 360: same order is charged once from the wallet (−${w0 - w1} = total ${o1.total_cents}, one ds-charge journal)`);

  // ── 2. idempotent ──
  const r1b = await fulfil(sOld, `${n}01`, gOld);
  await service();
  const again = (await one(`select ds_order_charge_core($1, null, 'auto') r`, [o1.id])).r;
  await owner();
  ok(r1b.already === true && again.already_paid === true && (await journals(`ds-charge:${o1.id}`)) === 1 && (await wallet(A.org)) === w1,
    'duplicate fulfilment request + a second charge call: already / already_paid, still one journal, wallet unchanged');

  // ── 3. missing authorisation ──
  const r3 = await fulfil(sNew, `${n}03`, gNew);
  const o3 = await so(r3.store_order_id);
  ok(r3.decision === 'accept' && r3.hold_reason === 'AWAITING_PAYMENT' && o3.payment_state === 'unpaid' && o3.last_charge_error === 'AUTOPAY_MANDATE_REQUIRED'
     && (await journals(`ds-charge:${o3.id}`)) === 0 && (await wallet(A.org)) === w1,
    `missing authorisation: the order from the store without a mandate is accepted on hold (${r3.hold_reason}), nothing debited — even though the org has another store's mandate`);

  // ── 4. insufficient balance ──
  const wc0 = await wallet(C.org);
  const r4 = await fulfil(sC, `${n}04`, gC);
  const o4 = await so(r4.store_order_id);
  ok(r4.decision === 'accept' && r4.hold_reason === 'INSUFFICIENT_BALANCE' && o4.payment_state === 'unpaid' && (await journals(`ds-charge:${o4.id}`)) === 0 && (await wallet(C.org)) === wc0,
    `insufficient balance with a valid mandate: accepted on hold INSUFFICIENT_BALANCE, nothing debited (wallet ${wc0})`);

  // ── 5. cancellation ──
  await service();
  const c1 = (await one(`select ds_shopify_cancellation_request($1, $2) r`, [await shop(sOld), `gid://shopify/FulfillmentOrder/${n}01`])).r;
  const c1b = (await one(`select ds_shopify_cancellation_request($1, $2) r`, [await shop(sOld), `gid://shopify/FulfillmentOrder/${n}01`])).r;
  const c3 = (await one(`select ds_shopify_cancellation_request($1, $2) r`, [await shop(sNew), `gid://shopify/FulfillmentOrder/${n}03`])).r;
  await owner();
  ok(c1.accepted === true && c1b.already === true && (await journals(`ds-refund:${o1.id}`)) === 1 && (await wallet(A.org)) === w0,
    `cancel the paid order: refunded once (one ds-refund journal, wallet back to ${w0}); repeat is already`);
  ok(c3.accepted === true && (await journals(`ds-refund:${o3.id}`)) === 0 && (await wallet(A.org)) === w0, 'cancel the unpaid (no mandate) order: cancelled, nothing to refund');

  // ── 6. an order without a store keeps the old fallback ──
  await service();
  const csv = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [A.org, JSON.stringify({ external_order_id: `PMO-CSV-${stamp}`, currency: 'USD', buyer_name: 'Csv Buyer',
    address: { name: 'Csv Buyer', line1: '1 Test Road', city: 'Dubai', country: 'AE' }, lines: [{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 2500 }] })])).r;
  await owner();
  const o6 = await so(csv.store_order_id);
  ok(o6.store_connection_id === null && o6.payment_state === 'unpaid' && o6.last_charge_error === 'AUTOPAY_MANDATE_REQUIRED',
    'an order with no store falls back to the org\'s newest store (no mandate there) — unchanged 338 behaviour');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\npv2-mandate-order-store: ${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed (everything rolled back)`);
process.exit(failed ? 1 : 0);
