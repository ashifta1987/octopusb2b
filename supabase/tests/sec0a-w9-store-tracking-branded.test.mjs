// Phase 0A · W9 (DS-006) — Store tracking updates must use our branded /t/<token> link + our internal reference,
// never raw carrier tracking numbers or carrier display names, for both DS14 partner-shipped orders and DS10 reships.
// STAGING ONLY, everything in one rolled-back transaction (sequences restored in finally).
// Run:
//   node supabase/tests/sec0a-w9-store-tracking-branded.test.mjs                (loads migration 319 inside rolled-back tx if unapplied)
//   node supabase/tests/sec0a-w9-store-tracking-branded.test.mjs --no-migration (runs against current DB state; proves failures before fix)
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
import { snapshotSequences, restoreSequences } from './lib-seq-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_BASENAME = '20261101000319_store_tracking_branded_link.sql';
const MIG_PATH = `supabase/migrations/${MIG_BASENAME}`;
const NO_MIG = process.argv.includes('--no-migration') || process.env.SEC0A_NO_MIGRATION === '1';

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp');
    return { err: e.message, rows: [] };
  }
};
const rpc = async (q, p) => {
  const r = await tryq(q, p);
  if (r.err) throw new Error(r.err);
  return r.rows[0]?.r;
};
const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  const now = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: 'totp', timestamp: now }] }),
  ]);
  await db.query('set local role authenticated');
};
const asAnon = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
  await db.query('set local role anon');
};
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  await db.query('set local role service_role');
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const mkUser = async (email, role = null) => {
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

const TOUCHED_SEQS = [
  'seq_store_order', 'seq_shipment', 'seq_dropship_case', 'seq_wh_order', 'seq_wh_shipment',
  'seq_wh_dispatch', 'seq_ticket', 'seq_ds_model_no', 'seq_supplier_code',
  'audit_log_id_seq', 'dropship_order_events_seq_seq',
];
const seqSnap = await snapshotSequences(db);
const exactSeqSnap = [];
for (const s of TOUCHED_SEQS) {
  const r = await one(`select last_value, is_called from public.${s}`);
  exactSeqSnap.push({ sequencename: s, last_value: r.last_value, is_called: r.is_called });
}

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
  if (!NO_MIG && !applied && fs.existsSync(MIG_PATH)) {
    await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
  }

  // ── 0. Privileges check (Migration 278 rule) ──
  const privPartner = await one(`select has_function_privilege('anon', 'public.ds_sup_order_ship(uuid,text,text,text)', 'execute') a,
    has_function_privilege('authenticated', 'public.ds_sup_order_ship(uuid,text,text,text)', 'execute') u,
    has_function_privilege('service_role', 'public.ds_sup_order_ship(uuid,text,text,text)', 'execute') s`);
  const privReship = await one(`select has_function_privilege('anon', 'public.ds10_reship_create(uuid,jsonb)', 'execute') a,
    has_function_privilege('authenticated', 'public.ds10_reship_create(uuid,jsonb)', 'execute') u,
    has_function_privilege('service_role', 'public.ds10_reship_create(uuid,jsonb)', 'execute') s`);
  const privTrigger = await one(`select has_function_privilege('anon', 'public.c1_wh_order_shipped()', 'execute') a,
    has_function_privilege('authenticated', 'public.c1_wh_order_shipped()', 'execute') u,
    has_function_privilege('service_role', 'public.c1_wh_order_shipped()', 'execute') s`);
  ok(!privPartner.a && privPartner.u && privPartner.s, `ds_sup_order_ship ACLs preserved: anon=${privPartner.a} auth=${privPartner.u} service=${privPartner.s}`);
  ok(!privReship.a && !privReship.u && privReship.s, `ds10_reship_create ACLs preserved: anon=${privReship.a} auth=${privReship.u} service=${privReship.s}`);
  ok(!privTrigger.a && !privTrigger.u && privTrigger.s, `c1_wh_order_shipped ACLs preserved: anon=${privTrigger.a} auth=${privTrigger.u} service=${privTrigger.s}`);

  // ── Fixtures ──
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const admin = await mkUser(`w9-adm-${stamp}@test.local`, 'admin');
  const merchUid = await mkUser(`w9-m-${stamp}@test.local`);
  const sup1Uid = await mkUser(`w9-s1-${stamp}@test.local`, 'supplier');
  const sup2Uid = await mkUser(`w9-s2-${stamp}@test.local`, 'supplier');

  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`TEST W9 ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchUid]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = excluded.started_at`, [org]);
  await db.query(`insert into dropship_seller_profiles (org_id, brand_name, return_name, return_line1, return_city, return_country, status)
    values ($1, 'Acme Brand Co', 'Acme Brand Co', '1 Brand Way', 'Dubai', 'AE', 'approved')
    on conflict (org_id) do update set brand_name = 'Acme Brand Co', status = 'approved'`, [org]);
  const connId = (await one(`insert into store_connections (org_id, platform, shop_domain, store_url, status, connected_at)
    values ($1, 'woocommerce', $2, $3, 'active', now()) returning id`, [org, `w9-${stamp}.example.com`, `https://w9-${stamp}.example.com`])).id;

  const feats = (await one(`select value from site_settings where key = 'dropship_features'`))?.value ?? {};
  await db.query(`insert into site_settings (key, value, is_public) values ('dropship_features', $1::jsonb, false) on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ ...(typeof feats === 'object' && feats ? feats : {}), stores: true, orders: true })]);

  const s1 = await one(`insert into suppliers (legal_name, country, verified, user_id) values ($1, 'CN', true, $2) returning id, code`, [`W9 Sup One ${stamp}`, sup1Uid]);
  const s2 = await one(`insert into suppliers (legal_name, country, verified, user_id) values ($1, 'CN', true, $2) returning id, code`, [`W9 Sup Two ${stamp}`, sup2Uid]);
  await db.query(`insert into supplier_switches (supplier_id, portal_login) values ($1, true), ($2, true) on conflict (supplier_id) do update set portal_login = true`, [s1.id, s2.id]);

  const baseProd = (await one(`select id from products order by created_at limit 1`)).id;
  const sp1 = (await one(`insert into supplier_products (supplier_id, product_id, supplier_model, stock_qty) values ($1, $2, $3, 10) returning id`, [s1.id, baseProd, `W9-M1-${stamp}`])).id;
  const sp2 = (await one(`insert into supplier_products (supplier_id, product_id, supplier_model, stock_qty) values ($1, $2, $3, 10) returning id`, [s2.id, baseProd, `W9-M2-${stamp}`])).id;
  const mkPartnerDs = async (spId, title) => {
    const p = await one(`insert into dropship_products (title, description, category, weight_g, dimensions_cm, source_type, origin_country, status, is_test)
      values ($1, 'W9 partner test', 'Pets', 400, '{"l":20,"w":10,"h":8}'::jsonb, 'partner_supplier', 'CN', 'active', true) returning id, model_no`, [title]);
    const v = await one(`insert into dropship_variants (product_id, options, cost_cents, supplier_product_id) values ($1, '{"Colour":"Black"}'::jsonb, 0, $2) returning id, item_id, model_no`, [p.id, spId]);
    return { product_id: p.id, variant_id: v.id, item_id: v.item_id, model_no: v.model_no };
  };
  const dp1 = await mkPartnerDs(sp1, `W9 Partner 1 ${stamp}`);
  const dp2 = await mkPartnerDs(sp2, `W9 Partner 2 ${stamp}`);

  const mkPartnerOrder = async (extId, extName, items) => {
    const soId = (await one(`insert into store_orders (org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address, destination_country, buyer_currency,
        shipping_method, incoterm, product_cents, processing_cents, shipping_cents, total_cents, payment_state, staff_stage, merchant_status)
      values ($1, 'woocommerce', $2, $3, 'Nadia Ali', '+971500000001', '{"line1":"10 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD',
        'standard', 'DDP', 2000, 100, 200, 2300, 'paid', 'paid_to_assign', 'processing') returning id`,
      [org, extId, extName])).id;
    for (const it of items) {
      await db.query(`insert into store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
        values ($1, $2, $3, $4, $5, 'W9 Partner', 'Black', 'extended_catalog', 1, 1000, 1000, 2000, 2000)`,
        [soId, it.product_id, it.variant_id, it.item_id, it.model_no]);
    }
    return soId;
  };

  // ── 1. Partner-shipped (single supplier, 4px, raw number 4PX3000123456CN) ──
  const soP1 = await mkPartnerOrder(`9001-${stamp}`, `#9001`, [dp1]);
  await as(admin, 'aal2');
  await rpc(`select ds_partner_assign($1) r`, [soP1]);
  await as(sup1Uid);
  const po1 = (await rpc(`select ds_sup_orders() r`)).orders[0];
  await rpc(`select ds_sup_slip($1) r`, [po1.id]);
  const shipRes1 = await rpc(`select ds_sup_order_ship($1, '4px', null, '4PX3000123456CN') r`, [po1.id]);
  await owner();

  const sh1 = await one(`select id, code, tracking_no, tracking_token from shipments where store_order_id = $1`, [soP1]);
  const task1 = await one(`select status, store_connection_id, detail from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soP1]);
  const ev1 = await one(`select kind, title, body from dropship_order_events where store_order_id = $1 and kind = 'shipped'`, [soP1]);

  console.log('   [partner-shipped 1] task.detail =', JSON.stringify(task1?.detail));
  console.log('   [partner-shipped 1] event =', JSON.stringify(ev1));

  ok(shipRes1?.all_shipped === true && sh1 && /^SHP-\d+$/.test(sh1.code) && /^[0-9a-f]{32,64}$/.test(sh1.tracking_token ?? ''),
    `partner 1 shipped: ${sh1?.code}, token present`);
  ok(task1?.status === 'waiting_store' && task1?.store_connection_id === connId,
    `partner 1 task is waiting_store on active connection (${task1?.status})`);
  ok(task1?.detail?.tracking_token === sh1?.tracking_token
    && Array.isArray(task1?.detail?.tracking_numbers)
    && task1.detail.tracking_numbers.length === 1
    && task1.detail.tracking_numbers[0] === sh1?.code
    && task1.detail.carrier === '4px'
    && typeof task1.detail.shipped_at === 'string'
    && !('tracking' in (task1?.detail ?? {}))
    && !JSON.stringify(task1?.detail ?? {}).includes('4PX3000123456CN'),
    `partner 1 task payload has tracking_token + [SHP-...] + internal carrier lookup code, no raw carrier tracking number or legacy tracking array`);
  ok(ev1 && ev1.body.includes(sh1?.code) && !/4PX3000123456CN|4PX|Local Express/i.test(ev1.body) && !ev1.body.includes(s1.code),
    `partner 1 merchant event shows ${sh1?.code} and no carrier tracking number or supplier (${ev1?.body})`);

  // Claim as service_role & resolve /t/<token> as anon
  await asService();
  const claimed1 = (await all(`select * from c1_task_claim(50) where store_order_id = $1`, [soP1]))[0];
  ok(claimed1 && claimed1.external_order_id === `9001-${stamp}` && claimed1.detail?.tracking_token === sh1?.tracking_token,
    `c1_task_claim returns partner task with external_order_id and tracking_token`);

  await asAnon();
  const whNull1 = (await one(`select public.wh_public_tracking($1) r`, [task1?.detail?.tracking_token])).r;
  const pub1 = (await one(`select public.get_public_dropship_tracking($1) r`, [task1?.detail?.tracking_token])).r;
  await owner();
  const brand1 = (await one(`select public.ds_public_brand($1) r`, [task1?.detail?.tracking_token])).r;
  ok(whNull1 === null && pub1 && pub1.order_ref === '#9001' && pub1.seller_name === 'Acme Brand Co'
    && pub1.tracking_no === sh1?.code && !/4PX3000123456CN|4PX/i.test(JSON.stringify(pub1))
    && brand1?.brand_name === 'Acme Brand Co',
    `anon get_public_dropship_tracking renders /t/<token> for partner shipment (${pub1?.tracking_no}, brand=${brand1?.brand_name}), zero carrier number`);

  // ── 2. Partner-shipped (two suppliers: 'other'/'Local Express'/'LE-998877' + 'yunexpress'/'YT8889990001') ──
  const soP2 = await mkPartnerOrder(`9002-${stamp}`, `#9002`, [dp1, dp2]);
  await as(admin, 'aal2');
  await rpc(`select ds_partner_assign($1) r`, [soP2]);
  await as(sup1Uid);
  const po2a = (await rpc(`select ds_sup_orders() r`)).orders.find((x) => x.status === 'to_ship');
  await rpc(`select ds_sup_slip($1) r`, [po2a.id]);
  const r2a = await rpc(`select ds_sup_order_ship($1, 'other', 'Local Express', 'LE-998877') r`, [po2a.id]);
  ok(r2a.all_shipped === false, 'two suppliers: first ship does not complete order');
  await as(sup2Uid);
  const po2b = (await rpc(`select ds_sup_orders() r`)).orders.find((x) => x.status === 'to_ship');
  await rpc(`select ds_sup_slip($1) r`, [po2b.id]);
  const r2b = await rpc(`select ds_sup_order_ship($1, 'yunexpress', null, 'YT8889990001') r`, [po2b.id]);
  await owner();

  const shs2 = await all(`select s.code, s.tracking_token, s.carrier_code from dropship_partner_orders x join shipments s on s.id = x.shipment_id where x.store_order_id = $1 order by x.shipped_at, x.id`, [soP2]);
  const task2 = await one(`select status, detail from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soP2]);
  const ev2 = await one(`select body from dropship_order_events where store_order_id = $1 and kind = 'shipped'`, [soP2]);
  console.log('   [partner-shipped 2] task.detail =', JSON.stringify(task2?.detail));
  ok(r2b.all_shipped === true && shs2.length === 2
    && task2?.detail?.tracking_token === shs2[0]?.tracking_token
    && JSON.stringify(task2?.detail?.tracking_numbers) === JSON.stringify(shs2.map((s) => s.code))
    && task2?.detail?.carrier === 'other'
    && !/LE-998877|Local Express|YT8889990001|YunExpress/i.test(JSON.stringify(task2?.detail ?? {}))
    && ev2 && shs2.every((s) => ev2.body.includes(s.code))
    && !/LE-998877|Local Express|YT8889990001|YunExpress/i.test(ev2.body),
    `two-supplier partner order: one token + both SHP- codes, internal carrier 'other' (no 'Local Express' / carrier numbers)`);

  await asAnon();
  const pub2 = (await one(`select public.get_public_dropship_tracking($1) r`, [task2?.detail?.tracking_token])).r;
  await owner();
  ok(pub2 && pub2.tracking_no === shs2[0]?.code && !/LE-998877|Local Express|YT8889990001/i.test(JSON.stringify(pub2)),
    `anon /t/<token> resolves primary partner shipment (${pub2?.tracking_no})`);

  // ── 3. Reship (ds10_reship_create -> wh_order_maybe_ship -> c1_wh_order_shipped) ──
  const defW = (await one(`select public.default_warehouse_code() c`)).c;
  const vFast = await one(`select v.id, v.product_id, v.item_id, v.model_no from dropship_variants v join dropship_products p on p.id = v.product_id
    where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 1`);
  ok(Boolean(vFast), `fixture fast_ship variant (${vFast?.model_no})`);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [vFast.item_id]);
  const freeStock = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [vFast.item_id, defW])).m);
  if (freeStock < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'W9 reship stock', $3, null)`, [vFast.item_id, 20 - freeStock, defW]);

  const soOrig = (await one(`insert into store_orders (org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address, destination_country, buyer_currency,
      shipping_method, incoterm, product_cents, processing_cents, shipping_cents, total_cents, payment_state, staff_stage, merchant_status)
    values ($1, 'woocommerce', $2, '#9003', 'Nadia Ali', '+971500000001', '{"line1":"10 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD',
      'standard', 'DDP', 2000, 100, 200, 2300, 'paid', 'handed_over', 'shipped') returning id`,
    [org, `9003-${stamp}`])).id;
  await db.query(`insert into store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
    values ($1, $2, $3, $4, $5, 'W9 Fast', 'Std', 'fast_ship', 1, 1000, 1000, 2000, 2000)`,
    [soOrig, vFast.product_id, vFast.id, vFast.item_id, vFast.model_no]);
  // Prior send_tracking task already completed for the original shipment
  await db.query(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, detail, done_at)
    values ($1, $2, 'woocommerce', 'send_tracking', 'done', $3, '{"tracking_numbers":["WS-000001"],"tracking_token":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'::jsonb, now())`,
    [soOrig, org, connId]);

  await as(merchUid, 'aal1');
  const claim = await rpc(`select ds10_claim_open($1, 'lost', 'reship', 'Parcel lost in transit, buyer never received it.', '{}') r`, [soOrig]);
  await as(admin, 'aal2');
  const reshipResp = await rpc(`select ds10_case_reship($1, 'Sending a replacement right away.', null) r`, [claim.id]);
  await owner();

  const soReshipId = reshipResp.reship_store_order_id;
  const prematureOrigTask = await one(`select * from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soOrig]);
  const prematureReshipTask = await one(`select * from dropship_channel_tasks where store_order_id = $1`, [soReshipId]);
  console.log('   [reship create] premature task on orig =', JSON.stringify(prematureOrigTask));
  ok(!prematureOrigTask && !prematureReshipTask,
    'reship create does NOT enqueue a premature update_tracking task before shipping');

  // Pack & ship the reship warehouse order via real wh_order_maybe_ship()
  const woReship = await one(`select * from wh_orders where store_order_id = $1`, [soReshipId]);
  ok(Boolean(woReship), `reship warehouse order created (${woReship?.code})`);
  const boxCode = `W9B-${Date.now().toString(36).toUpperCase().slice(-8)}`;
  const boxId = (await one(`insert into wh_boxes (warehouse_code, code, name, tare_g) values ($1, $2, 'W9 Box', 50) returning id`, [woReship.warehouse_code, boxCode])).id;
  const accId = (await one(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ($1, '4px', $2, 'sandbox') returning id`, [woReship.warehouse_code, `W9-${stamp}`])).id;
  const svcId = (await one(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, $2, 'W9PX', 'W9 PX') returning id`, [accId, woReship.warehouse_code])).id;
  await db.query(`update wh_orders set box_id = $2, expected_weight_g = 500, tolerance_g = 50, measured_weight_g = 500, battery_mark = has_dangerous_goods, packed_at = now(), status = 'labelled' where id = $1`, [woReship.id, boxId]);
  const parId = (await one(`insert into wh_parcels (order_id, warehouse_code, seq, source, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, closed_at)
    values ($1, $2, 1, 'single', 'closed', $3, 500, 50, 500, now()) returning id`, [woReship.id, woReship.warehouse_code, boxId])).id;
  const wsCode = (await one(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
    values ($1, $2, $3, $4, $5, '4px', 'W9PX', 'W9 PX', '4PX777888999CN', 'w9.pdf', false, 'handed_over', now(), now()) returning code`,
    [woReship.id, parId, woReship.warehouse_code, accId, svcId])).code;

  const didShip = (await one(`select public.wh_order_maybe_ship($1) r`, [woReship.id])).r;
  const woAfter = await one(`select status, tracking_token from wh_orders where id = $1`, [woReship.id]);
  const reshipTaskOnOrig = await one(`select status, channel, store_connection_id, detail from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soOrig]);
  const reshipTaskOnManual = await one(`select * from dropship_channel_tasks where store_order_id = $1`, [soReshipId]);

  console.log('   [reship shipped] task on orig =', JSON.stringify(reshipTaskOnOrig));
  ok(didShip === true && woAfter.status === 'shipped' && /^[0-9a-f]{32,64}$/.test(woAfter.tracking_token ?? ''),
    `reship warehouse order shipped via wh_order_maybe_ship (${wsCode}, token present)`);
  ok(!reshipTaskOnManual, 'no dead manual channel task created on the reship store order');
  ok(reshipTaskOnOrig && reshipTaskOnOrig.status === 'waiting_store' && reshipTaskOnOrig.channel === 'woocommerce' && reshipTaskOnOrig.store_connection_id === connId,
    `shipping reship creates update_tracking on ORIGINAL store order (status=${reshipTaskOnOrig?.status}, channel=${reshipTaskOnOrig?.channel})`);
  ok(reshipTaskOnOrig?.detail?.tracking_token === woAfter.tracking_token
    && Array.isArray(reshipTaskOnOrig?.detail?.tracking_numbers)
    && reshipTaskOnOrig.detail.tracking_numbers.length === 1
    && reshipTaskOnOrig.detail.tracking_numbers[0] === wsCode
    && reshipTaskOnOrig.detail.carrier === '4px'
    && typeof reshipTaskOnOrig.detail.shipped_at === 'string'
    && reshipTaskOnOrig.detail.reship_store_order_id === soReshipId
    && !JSON.stringify(reshipTaskOnOrig?.detail ?? {}).includes('4PX777888999CN'),
    `reship task payload has reship tracking_token + [${wsCode}] + internal carrier '4px', no carrier tracking number`);

  await asService();
  const claimedReship = (await all(`select * from c1_task_claim(50) where store_order_id = $1 and action = 'update_tracking'`, [soOrig]))[0];
  ok(claimedReship && claimedReship.external_order_id === `9003-${stamp}` && claimedReship.detail?.tracking_token === woAfter.tracking_token,
    `c1_task_claim returns reship update_tracking linked to original external_order_id (${claimedReship?.external_order_id})`);

  await asAnon();
  const reshipWhPub = (await one(`select public.wh_public_tracking($1) r`, [reshipTaskOnOrig?.detail?.tracking_token])).r;
  const reshipDsPub = (await one(`select public.get_public_dropship_tracking($1) r`, [reshipTaskOnOrig?.detail?.tracking_token])).r;
  await owner();
  const reshipBrand = (await one(`select public.ds_public_brand($1) r`, [reshipTaskOnOrig?.detail?.tracking_token])).r;

  ok(reshipWhPub && /#9003/.test(reshipWhPub.order_ref) && /reship/i.test(reshipWhPub.order_ref)
    && reshipWhPub.parcels?.[0]?.tracking_no === wsCode
    && !/4PX777888999CN|4PX/i.test(JSON.stringify(reshipWhPub)),
    `anon wh_public_tracking renders reship /t/<token> (${reshipWhPub?.order_ref}, ${wsCode}), zero carrier info`);
  ok(reshipDsPub && /#9003/.test(reshipDsPub.order_ref) && reshipDsPub.seller_name === 'Acme Brand Co'
    && /^SHP-\d+$/.test(reshipDsPub.tracking_no ?? '')
    && !/4PX777888999CN|4PX/i.test(JSON.stringify(reshipDsPub))
    && reshipBrand?.brand_name === 'Acme Brand Co',
    `anon get_public_dropship_tracking also renders reship /t/<token> (${reshipDsPub?.tracking_no}, brand=${reshipBrand?.brand_name}), zero carrier info`);

  // ── 4. Reship of an already-partner-shipped order (existing 'done' update_tracking row is refreshed) ──
  await db.query(`update dropship_channel_tasks set status = 'done', done_at = now() where store_order_id = $1 and action = 'update_tracking'`, [soP1]);
  await db.query(`update dropship_partner_orders set shipped_at = now() - interval '16 days' where store_order_id = $1`, [soP1]);
  await db.query(`update shipments set last_event_at = now() - interval '16 days' where store_order_id = $1`, [soP1]);
  await as(merchUid, 'aal1');
  const claimP1Lost = await rpc(`select ds10_claim_open($1, 'lost', 'reship', 'Partner parcel lost after handover.', '{}') r`, [soP1]);
  await as(admin, 'aal2');
  const reshipP1 = await rpc(`select ds10_case_reship($1, 'Reshipping from warehouse.', null) r`, [claimP1Lost.id]);
  await owner();
  const taskP1BeforeShip = await one(`select status, detail from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soP1]);
  ok(taskP1BeforeShip?.status === 'done', 'partner-shipped order keeps its old done update_tracking until the reship actually ships');
  const woP1Reship = await one(`select * from wh_orders where store_order_id = $1`, [reshipP1.reship_store_order_id]);
  await db.query(`update wh_orders set box_id = $2, expected_weight_g = 500, tolerance_g = 50, measured_weight_g = 500, battery_mark = has_dangerous_goods, packed_at = now(), status = 'labelled' where id = $1`, [woP1Reship.id, boxId]);
  const parP1Id = (await one(`insert into wh_parcels (order_id, warehouse_code, seq, source, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, closed_at)
    values ($1, $2, 1, 'single', 'closed', $3, 500, 50, 500, now()) returning id`, [woP1Reship.id, woP1Reship.warehouse_code, boxId])).id;
  const wsCodeP1 = (await one(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
    values ($1, $2, $3, $4, $5, '4px', 'W9PX', 'W9 PX', '4PX000111222CN', 'w9p1.pdf', false, 'handed_over', now(), now()) returning code`,
    [woP1Reship.id, parP1Id, woP1Reship.warehouse_code, accId, svcId])).code;
  await db.query(`select public.wh_order_maybe_ship($1)`, [woP1Reship.id]);
  const taskP1AfterShip = await one(`select status, detail from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soP1]);
  ok(taskP1AfterShip?.status === 'waiting_store'
    && taskP1AfterShip?.detail?.tracking_numbers?.[0] === wsCodeP1
    && taskP1AfterShip?.detail?.reship_store_order_id === reshipP1.reship_store_order_id,
    `reship of partner-shipped order refreshes done update_tracking -> waiting_store with ${wsCodeP1}`);

  // ── 5. Channel setting send_tracking = false disables partner-shipped and reship store push ──
  await db.query(`insert into dropship_channel_settings (org_id, channel, send_tracking) values ($1, 'woocommerce', false)
    on conflict (org_id, channel) do update set send_tracking = false`, [org]);
  const soOff = await mkPartnerOrder(`9004-${stamp}`, '#9004', [dp1]);
  await as(admin, 'aal2');
  await rpc(`select ds_partner_assign($1) r`, [soOff]);
  await as(sup1Uid);
  const poOff = (await rpc(`select ds_sup_orders() r`)).orders.find((x) => x.status === 'to_ship');
  await rpc(`select ds_sup_slip($1) r`, [poOff.id]);
  await rpc(`select ds_sup_order_ship($1, 'yunexpress', null, 'YT9990001112') r`, [poOff.id]);
  await owner();
  const taskOff = await one(`select * from dropship_channel_tasks where store_order_id = $1 and action = 'update_tracking'`, [soOff]);
  ok(!taskOff, 'send_tracking = false: partner ship does not enqueue update_tracking');
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
  await restoreSequences(seqSnap).catch((e) => console.error('restoreSequences failed:', e.message));
  const fix = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await fix.connect();
  try {
    await assertStagingDatabase(fix);
    for (const s of exactSeqSnap) {
      await fix.query(`select setval($1, $2, $3)`, [s.sequencename, s.last_value, s.is_called]);
    }
  } finally {
    await fix.end();
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
