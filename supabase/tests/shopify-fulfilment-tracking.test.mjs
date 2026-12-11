// Shopify fulfilment tracking (357 claim/result + 358/359 intake + 363) — DB checks. STAGING ONLY, ONE transaction that is
// ROLLED BACK at the end; every fixture (test org, wallet top-up, stores, orders, warehouse rows) is created inside it.
// lock_timeout 3s / statement_timeout 60s. No carrier is called: the shipment is simulated by writing handed-over warehouse
// shipments and then running the EXISTING ship step (wh_order_maybe_ship), whose trigger queues the store task.
//  0. 363 present (applied on staging, or applied inside this transaction only); claim stays service_role only.
//  1. Two Shopify stores in one funded org: fulfilment request accepted in each store (existing intake + wallet charge).
//  2. Store 1's order ships → trg_c1_wh_order_shipped → ONE send_tracking task on store 1's connection (not store 2's).
//  3. Store 2 claims nothing of it; store 1 claims it: FulfillmentOrder GID, line items by variant GID (no SKU), our WS-
//     references + /t/ token, location; second claim while leased → nothing.
//  4. Result ok with a Fulfillment GID → done (external_ref kept); a repeat is a duplicate no-op; nothing more to claim.
//  5. Store 2's order ships → its task goes to store 2 only.
//  6. update_tracking (a reship): not handed out before the reship ships; after it ships → claimed with the original
//     fulfilment GID and the reship's references; result → done.
//  7. Cancellation: a cancelled order gets no tracking task (ds_order_channel_task guard); a tracking task that existed before
//     the cancellation is never handed out and is closed as not_needed (ORDER_CANCELLED); cancellation tasks are never claimed.
// Run: node supabase/tests/shopify-fulfilment-tracking.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
await db.query(`set lock_timeout = '3s'`);
await db.query(`set statement_timeout = '60s'`);
let failed = 0;
let passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const n = String(Date.now()).slice(-9);
const MIG = '20261101000363_shopify_fulfilment_tracking.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');

try {
  await db.query('begin');
  const tx = (await one(`select txid_current() t`)).t;
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  const prereq = (await one(`select count(*)::int n from _migrations where name in ('20261101000357_shopify_tracking_claim.sql', '20261101000358_shopify_order_intake.sql', '20261101000359_shopify_order_intake_store_at_insert.sql')`)).n;
  ok(prereq === 3, `357, 358, 359 are applied on staging (${prereq}/3)`);
  if (!applied) await db.query(UP); // function-only; rolled back with everything else
  ok(true, `363 ${applied ? 'already applied on staging' : 'applied INSIDE this transaction only (not recorded, rolled back at the end)'} — txid ${tx}`);
  const acl = await one(`select has_function_privilege('anon', 'public.c1_shopify_task_claim(text,text,integer)', 'execute') a,
                                has_function_privilege('authenticated', 'public.c1_shopify_task_claim(text,text,integer)', 'execute') b,
                                has_function_privilege('service_role', 'public.c1_shopify_task_claim(text,text,integer)', 'execute') s`);
  ok(!acl.a && !acl.b && acl.s, 'c1_shopify_task_claim: service_role only (anon / authenticated cannot execute)');

  // ── fixtures (all inside the transaction) ──
  const feat = await one(`select value from site_settings where key = 'dropship_features'`);
  if (!(feat?.value?.orders === true)) {
    await db.query(`insert into site_settings (key, value) values ('dropship_features', coalesce((select value from site_settings where key = 'dropship_features'), '{}'::jsonb) || '{"orders": true}'::jsonb)
                    on conflict (key) do update set value = excluded.value`);
  }
  const uid = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
    [`sft-${stamp}@test.local`])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, 'SFT owner', $2) on conflict (id) do nothing`, [uid, `sft-${stamp}@test.local`]);
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – SFT ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [org]);
  // the test org's own wallet, funded inside this transaction only
  await db.query(`select post_journal('SFT top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `sft-topup-${stamp}`]);
  if ((await one(`select to_regclass('public.wallet_mandates') t`)).t) {
    await db.query(`insert into wallet_mandates (org_id, currency, service_code, status, accepted_by, terms_version) values ($1, 'USD', 'dropship', 'active', $2, 'sft-test')`, [org, uid]);
  }
  const mkConn = async (tag, ago) => (await one(
    `insert into store_connections (org_id, platform, shop_domain, status, connected_at, octopus_location_id, fulfillment_service_id)
     values ($1, 'shopify', $2, 'active', now() - make_interval(mins => $3), $4, $5) returning id, shop_domain`,
    [org, `sft-${tag}-${n}.myshopify.com`, ago, `gid://shopify/Location/${n}${ago}`, `gid://shopify/FulfillmentService/${n}${ago}`]));
  const S2 = await mkConn('b', 120);  // older store
  const S1 = await mkConn('a', 5);    // newer store → c1_active_connection(org) would pick S1 for everything
  const defW = (await one(`select default_warehouse_code() c`)).c;
  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 1`);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 50) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'SFT test stock', $3, null)`, [v1.item_id, 50 - free, defW]);
  const link = async (conn, gidNo) => {
    const pl = (await one(`insert into dropship_product_links (org_id, store_connection_id, product_id, product_gid, status) values ($1, $2, $3, $4, 'linked')
                           on conflict (store_connection_id, product_id) do update set status = 'linked' returning id`, [org, conn, v1.product_id, `gid://shopify/Product/${gidNo}`])).id;
    await db.query(`insert into dropship_variant_links (product_link_id, org_id, variant_id, variant_gid, store_sku) values ($1, $2, $3, $4, $5)
                    on conflict (product_link_id, variant_id) do update set variant_gid = excluded.variant_gid`, [pl, org, v1.id, `gid://shopify/ProductVariant/${gidNo}`, v1.model_no]);
    return `gid://shopify/ProductVariant/${gidNo}`;
  };
  const gid1 = await link(S1.id, `${n}1`);
  const gid2 = await link(S2.id, `${n}2`);
  ok(Boolean(v1), `fixture: test org + funded wallet, two Shopify stores, variant ${v1?.model_no} linked in each store with its own variant GID`);

  const req = (fo, gid, qty) => ({
    fulfillment_order_id: `gid://shopify/FulfillmentOrder/${fo}`, external_order_id: `gid://shopify/Order/${fo}9`, external_order_name: '#1001',
    buyer_currency: 'USD', truncated: false,
    shipping_address: { first_name: 'Test', last_name: 'Buyer', address1: '1 Test Street', city: 'Dubai', country_code: 'AE' },
    lines: [{ fulfillment_order_line_item_id: `gid://shopify/FulfillmentOrderLineItem/${fo}1`, variant_gid: gid, quantity: qty, buyer_unit_price_minor: 3399, buyer_price_currency: 'USD' }],
  });
  const fulfil = async (shop, r) => { await service(); const x = (await one(`select ds_shopify_fulfillment_request($1, $2::jsonb, 'sft-test') r`, [shop, JSON.stringify(r)])).r; await owner(); return x; };
  const cancelReq = async (shop, fo) => { await service(); const x = (await one(`select ds_shopify_cancellation_request($1, $2, 'sft-test') r`, [shop, `gid://shopify/FulfillmentOrder/${fo}`])).r; await owner(); return x; };
  const claim = async (shop) => { await service(); const x = await all(`select * from c1_shopify_task_claim('sft', $1, 50)`, [shop]); await owner(); return x; };
  const result = async (task, shop, lease, okFlag, ref, err) => { await service(); const x = (await one(`select c1_shopify_task_result($1, $2, $3, $4, $5, $6) r`, [task, shop, lease, okFlag, ref, err])).r; await owner(); return x; };
  const lines = (x) => JSON.stringify((x ?? []).map((l) => [l.variant_gid, l.quantity]));
  const tasksOf = async (so) => all(`select id, action, status, store_connection_id, detail, external_ref, last_error from dropship_channel_tasks where store_order_id = $1 order by created_at`, [so]);

  // simulated shipment through the existing ship step: packed + labelled, every parcel's label handed over, then
  // wh_order_maybe_ship (what wh_dispatch_close / wh_freight_dispatch call). No carrier API is called.
  const acc = (await one(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ($1, '4px', $2, 'sandbox') returning id`, [defW, `SFT ${stamp}`])).id;
  const svc = (await one(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, $2, 'SFT', 'SFT') returning id`, [acc, defW])).id;
  const box = (await one(`insert into wh_boxes (warehouse_code, code, name, tare_g) values ($1, $2, 'SFT box', 50) returning id`, [defW, `SFT${n.slice(-6)}`])).id;
  let carrierNo = 0;
  const ship = async (so) => {
    let wo = await one(`select id, status from wh_orders where store_order_id = $1`, [so]);
    const proof = `box_id = $2, expected_weight_g = 500, tolerance_g = 50, measured_weight_g = 500, packed_at = now()`;
    if (!wo) {
      wo = await one(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, packed_at)
                      values ($1, 'dropship', $2, 'Test Buyer', '{"line1":"1 Test Street"}', 'AE', 'labelled', $3, 500, 50, 500, now()) returning id, status`, [defW, so, box]);
    } else {
      await db.query(`update wh_orders set status = 'labelled', ${proof} where id = $1`, [wo.id, box]);
    }
    let parcels = await all(`select id from wh_parcels where order_id = $1`, [wo.id]);
    if (!parcels.length) parcels = await all(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, $2, 1) returning id`, [wo.id, defW]);
    for (const p of parcels) {
      carrierNo++;
      await db.query(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
                      values ($1, $2, $3, $4, $5, '4px', 'SFT', 'SFT', $6, 'sft.pdf', false, 'handed_over', now(), now())`, [wo.id, p.id, defW, acc, svc, `4PX9${n}${carrierNo}CN`]);
    }
    const shipped = (await one(`select wh_order_maybe_ship($1) s`, [wo.id])).s;
    return { wo: wo.id, shipped, wh: await one(`select code, status, tracking_token from wh_orders where id = $1`, [wo.id]) };
  };

  // ── 1. accept in two stores ──
  const r1 = await fulfil(S1.shop_domain, req(`${n}01`, gid1, 2));
  const r2 = await fulfil(S2.shop_domain, req(`${n}02`, gid2, 1));
  const o1 = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  const o2 = await one(`select * from store_orders where id = $1`, [r2.store_order_id]);
  ok(r1.decision === 'accept' && r2.decision === 'accept' && o1?.store_connection_id === S1.id && o2?.store_connection_id === S2.id && o1.payment_state === 'paid',
    `accept: store 1 → order ${o1?.order_number} on store 1, store 2 → order ${o2?.order_number} on store 2 (payment ${o1?.payment_state}/${o2?.payment_state})`);
  ok((await tasksOf(o1.id)).every((t) => t.action !== 'send_tracking'), 'no tracking task before the order ships');

  // ── 2. ship store 1's order ──
  const sh1 = await ship(o1.id);
  const t1 = (await tasksOf(o1.id)).filter((t) => t.action === 'send_tracking');
  const nums1 = t1[0]?.detail?.tracking_numbers ?? [];
  ok(sh1.shipped === true && sh1.wh.status === 'shipped' && /^[0-9a-f]{20,}$/.test(sh1.wh.tracking_token ?? ''),
    `simulated shipment: existing ship step marked ${sh1.wh.code} shipped and minted the /t/ token`);
  ok(t1.length === 1 && t1[0].status === 'waiting_store' && t1[0].store_connection_id === S1.id,
    `the shipped trigger queued ONE send_tracking task on store 1's own connection (${t1[0]?.store_connection_id === S1.id ? 'store 1' : t1[0]?.store_connection_id === S2.id ? 'STORE 2' : 'none'})`);
  ok(nums1.length >= 1 && nums1.every((x) => /^WS-\d{6,}$/.test(x)) && !JSON.stringify(t1[0]?.detail ?? {}).includes(`4PX9${n}`),
    `task carries our WS- reference(s) ${nums1.join(', ')}, never the carrier's number`);

  // ── 3. claim ──
  const c2none = await claim(S2.shop_domain);
  ok(!c2none.some((r) => r.store_order_id === o1.id), 'store 2 claims nothing of store 1\'s order');
  const c1 = await claim(S1.shop_domain);
  const k1 = c1.find((r) => r.store_order_id === o1.id);
  ok(c1.length === 1 && k1 && k1.action === 'send_tracking' && k1.attempts === 1 && /^[0-9a-f-]{36}$/.test(k1.lease_id),
    `store 1 claims its task under a lease (attempts ${k1?.attempts})`);
  ok(k1?.external_order_id === `gid://shopify/FulfillmentOrder/${n}01` && k1?.octopus_location_id === `gid://shopify/Location/${n}5`,
    `claim row: FulfillmentOrder GID ${k1?.external_order_id}, our location ${k1?.octopus_location_id}`);
  ok(Array.isArray(k1?.lines) && lines(k1.lines) === lines([{ variant_gid: gid1, quantity: 2 }]),
    `claim row: line items by THIS store's variant GID ${JSON.stringify(k1?.lines)} (no SKU)`);
  ok(k1?.fulfillment_id === null && JSON.stringify(k1?.detail?.tracking_numbers) === JSON.stringify(nums1) && k1?.detail?.tracking_token === sh1.wh.tracking_token,
    'claim row: tracking numbers + /t/ token from the shipment; no fulfillment_id for a create');
  ok((await claim(S1.shop_domain)).length === 0, 'a second claim while leased gets nothing');

  // ── 4. result ──
  const fGid = `gid://shopify/Fulfillment/${n}77`;
  const res1 = await result(k1.id, S1.shop_domain, k1.lease_id, true, fGid, null);
  const res1b = await result(k1.id, S1.shop_domain, k1.lease_id, true, `gid://shopify/Fulfillment/${n}78`, null);
  const after1 = (await tasksOf(o1.id)).find((t) => t.action === 'send_tracking');
  ok(res1.status === 'done' && res1.duplicate === false && res1b.duplicate === true && after1.status === 'done' && after1.external_ref === fGid,
    `result ok → done with the Fulfillment GID; a repeat is a duplicate no-op (kept ${after1.external_ref === fGid ? 'the first GID' : after1.external_ref})`);
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 minute' where id = $1`, [k1.id]);
  ok((await claim(S1.shop_domain)).length === 0, 'a done task is never claimed again');

  // ── 5. store 2's order ships → store 2 only ──
  await ship(o2.id);
  const t2 = (await tasksOf(o2.id)).filter((t) => t.action === 'send_tracking');
  const c1b = await claim(S1.shop_domain);
  const c2 = await claim(S2.shop_domain);
  ok(t2.length === 1 && t2[0].store_connection_id === S2.id && c1b.length === 0 && c2.length === 1 && c2[0].store_order_id === o2.id
     && Array.isArray(c2[0].lines) && lines(c2[0].lines) === lines([{ variant_gid: gid2, quantity: 1 }]),
    'store 2\'s shipped order: task on store 2, claimed only by store 2, with store 2\'s variant GID');
  const res2 = await result(c2[0].id, S2.shop_domain, c2[0].lease_id, true, `gid://shopify/Fulfillment/${n}88`, null);
  ok(res2.status === 'done', 'store 2 result → done');

  // ── 6. update_tracking for a reship ──
  const reship = (await one(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, payment_state)
                             values ($1, 'manual', 'Test Buyer', '{"line1":"1 Test Street"}', 'AE', 'USD', 'standard', 'paid') returning id`, [org])).id;
  await db.query(`select ds_order_channel_task($1, $2, 'shopify', 'update_tracking', jsonb_build_object('reship_store_order_id', $3::text, 'case', 'SFT-CASE'))`, [o1.id, org, reship]);
  ok((await claim(S1.shop_domain)).length === 0, 'update_tracking is not handed out before the reship ships');
  const shR = await ship(reship);
  const cu = await claim(S1.shop_domain);
  const ku = cu.find((r) => r.action === 'update_tracking');
  const rnums = ku?.detail?.tracking_numbers ?? [];
  ok(shR.shipped && ku && ku.store_order_id === o1.id && ku.fulfillment_id === fGid && ku.lines === null && ku.external_order_id === `gid://shopify/FulfillmentOrder/${n}01`,
    `reship shipped → update_tracking claimed for the original order with its Fulfillment GID ${ku?.fulfillment_id}`);
  ok(rnums.length >= 1 && rnums.every((x) => /^WS-\d{6,}$/.test(x)) && !rnums.some((x) => nums1.includes(x)) && ku?.detail?.tracking_token === shR.wh.tracking_token,
    `update carries the reship's own references ${rnums.join(', ')} and /t/ token (white-label)`);
  const resU = await result(ku.id, S1.shop_domain, ku.lease_id, true, fGid, null);
  ok(resU.status === 'done', 'update result → done');

  // ── 7. cancellation ──
  const r3 = await fulfil(S1.shop_domain, req(`${n}03`, gid1, 1));
  const r4 = await fulfil(S1.shop_domain, req(`${n}04`, gid1, 1));
  // a tracking task that existed before the cancellation (defence in depth: it must never be sent)
  await db.query(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, detail)
                  values ($1, $2, 'shopify', 'send_tracking', 'waiting_store', $3, jsonb_build_object('tracking_numbers', jsonb_build_array('WS-999999'), 'tracking_token', 'ff'))`, [r4.store_order_id, org, S1.id]);
  const x3 = await cancelReq(S1.shop_domain, `${n}03`);
  const x4 = await cancelReq(S1.shop_domain, `${n}04`);
  const o3 = await one(`select cancelled_at from store_orders where id = $1`, [r3.store_order_id]);
  ok(x3.accepted === true && x4.accepted === true && o3.cancelled_at !== null, `cancellation accepted before packing (existing rule): order cancelled`);
  await db.query(`select ds_order_channel_task($1, $2, 'shopify', 'send_tracking', jsonb_build_object('tracking_numbers', jsonb_build_array('WS-888888')))`, [r3.store_order_id, org]);
  ok(!(await tasksOf(r3.store_order_id)).some((t) => t.action === 'send_tracking'), 'a cancelled order gets no tracking task (ds_order_channel_task guard)');
  const cc = await claim(S1.shop_domain);
  const t4 = (await tasksOf(r4.store_order_id)).find((t) => t.action === 'send_tracking');
  ok(cc.length === 0 && t4.status === 'not_needed' && /^ORDER_CANCELLED/.test(t4.last_error ?? ''),
    `a tracking task of a cancelled order is never handed out; closed as ${t4.status} (${(t4.last_error ?? '').split(':')[0]})`);
  const cancTasks = (await all(`select action, status from dropship_channel_tasks where store_order_id = any($1::uuid[]) and action in ('accept_cancellation', 'reject_cancellation')`, [[r3.store_order_id, r4.store_order_id]]));
  ok(cancTasks.every((t) => t.status !== 'waiting_store'), `cancellation tasks are not left for the tracking claim (${cancTasks.map((t) => `${t.action}:${t.status}`).join(', ') || 'none queued'})`);

  // ── logs: the tasks hold ids / references only ──
  const leak = (await all(`select detail::text d from dropship_channel_tasks where org_id = $1`, [org])).filter((r) => /Test Buyer|1 Test Street|4PX9/.test(r.d));
  ok(leak.length === 0, 'no buyer name, street or carrier number in any task detail');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback').catch(() => {});
  const left = await db.query(`select count(*)::int n from organizations where name like $1`, [`TEST – SFT ${stamp}`]).then((r) => r.rows[0].n).catch(() => -1);
  console.log(`rolled back: test org rows remaining after rollback = ${left}`);
  await db.end();
}
console.log(failed ? `\nshopify-fulfilment-tracking: ${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed (everything rolled back)`);
process.exit(failed ? 1 : 0);
