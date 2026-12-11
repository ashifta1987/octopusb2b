// Shopify order intake (migrations 358 + 359) — DB checks. STAGING ONLY, one rolled-back transaction; every fixture is created
// inside it and disappears with it. Acting as the service role through JWT claims (what PostgREST does).
//  0. Structure: new columns + FK (ON DELETE SET NULL) + partial unique index; RPCs security definer, search_path=public,
//     service_role only; store_orders policies unchanged and the new columns not readable by signed-in users.
//  1. Backfill (down → legacy orders → up, inside the transaction): only orgs with exactly one connection for the channel.
//  2. Two Shopify stores in one org, same order name + order GID, different fulfilment orders: two orders, no collision,
//     each tied to its own store; a store task goes to the order's own store (ds_order_channel_task patch).
//  3. Duplicate fulfilment request → one order, one charge journal, already: true; the unique index refuses a second row.
//  4. Refusals leave nothing behind: unmapped (incl. a variant linked only in the OTHER store), invalid address, truncated,
//     out of stock (existing stock rule; intake rolled back), unknown / disconnected shop → STORE_NOT_CONNECTED.
//  5. Insufficient balance → accepted on hold (INSUFFICIENT_BALANCE), no charge journal.
//  6. Cancellation: unknown → accepted; before packing → cancelled + wallet refund journal + store task done; repeat →
//     already; after packing → refused with the existing reason.
//  7. Audit rows hold ids / codes only (no buyer name, street or phone).
// Run: node supabase/tests/shopify-order-intake.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
// shared staging: never wait on (or hold up) other sessions for long
await db.query(`set lock_timeout = '3s'`);
await db.query(`set statement_timeout = '60s'`);
let failed = 0;
let passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const n = String(Date.now()).slice(-9);
const MIG = '20261101000358_shopify_order_intake.sql';
const MIG2 = '20261101000359_shopify_order_intake_store_at_insert.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace('.sql', '.down.sql')}`, 'utf8');
const UP2 = fs.readFileSync(`supabase/migrations/${MIG2}`, 'utf8');
const DOWN2 = fs.readFileSync(`supabase/migrations/down/${MIG2.replace('.sql', '.down.sql')}`, 'utf8');
const BUYER = { first: 'Fatima', last: 'Zahrani', street: '12 Marina Walk', phone: '+971501234567' };

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  const applied2 = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG2])).n > 0;
  // start from the pre-358 state so the backfill can be exercised (rolled back at the end either way)
  if (applied2) await db.query(DOWN2);
  if (applied) await db.query(DOWN);
  ok(!(await one(`select count(*)::int n from information_schema.columns where table_name = 'store_orders' and column_name = 'store_connection_id'`)).n,
    `pre-358 state ${applied ? '(358 is applied on staging: down ran inside this transaction)' : '(358 not applied yet)'}`);

  // ── fixtures ──
  await db.query(`insert into site_settings (key, value) values ('dropship_features', coalesce((select value from site_settings where key = 'dropship_features'), '{}'::jsonb) || '{"orders": true}'::jsonb)
                  on conflict (key) do update set value = excluded.value`);
  const mkUser = async (tag) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`soi-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SOI ${tag}`, `soi-${tag}-${stamp}@test.local`]);
    return id;
  };
  const mkOrg = async (tag, topUp) => {
    const uid = await mkUser(tag);
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – SOI ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
    await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [org]);
    if (topUp) {
      await db.query(`select post_journal('SOI top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', $3::bigint, 'credit', 0),
                       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', $3::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `soi-topup-${tag}-${stamp}`, topUp]);
    }
    return { uid, org };
  };
  const mkConn = async (org, tag, connectedAgo) => (await one(
    `insert into store_connections (org_id, platform, shop_domain, status, connected_at) values ($1, 'shopify', $2, 'active', now() - make_interval(mins => $3)) returning id`,
    [org, `soi-${tag}-${n}.myshopify.com`, connectedAgo])).id;
  const shopOf = async (conn) => (await one(`select shop_domain from store_connections where id = $1`, [conn])).shop_domain;
  const link = async (org, conn, v, gidNo) => {
    const pl = (await one(`insert into dropship_product_links (org_id, store_connection_id, product_id, product_gid, status) values ($1, $2, $3, $4, 'linked')
                           on conflict (store_connection_id, product_id) do update set status = 'linked' returning id`,
      [org, conn, v.product_id, `gid://shopify/Product/${gidNo}`])).id;
    await db.query(`insert into dropship_variant_links (product_link_id, org_id, variant_id, variant_gid, store_sku) values ($1, $2, $3, $4, $5)
                    on conflict (product_link_id, variant_id) do update set variant_gid = excluded.variant_gid`, [pl, org, v.id, `gid://shopify/ProductVariant/${gidNo}`, v.model_no]);
    return `gid://shopify/ProductVariant/${gidNo}`;
  };

  const defW = (await one(`select default_warehouse_code() c`)).c;
  // a priced own-warehouse variant (AE rate card exists on staging) with free stock, and one with none
  const variants = await all(`select v.id, v.model_no, v.item_id, p.id product_id from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 40`);
  const v1 = variants[0];
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 50) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'SOI test stock', $3, null)`, [v1.item_id, 50 - free, defW]);
  ok(Boolean(v1), `fixture: own-warehouse variant ${v1?.model_no} with free stock at ${defW}`);


  const A = await mkOrg('a', 500000);          // two Shopify stores, funded
  const C = await mkOrg('c', 0);               // one Shopify store, empty wallet
  const B = await mkOrg('b', 0);               // a reader from another org
  // staging carries the unmerged pricing-v2 billing layer, whose automatic wallet charge also needs an auto-debit mandate;
  // give the test orgs one there so the main-branch rules (charge / not enough funds) are what is exercised
  const mandates = Boolean((await one(`select to_regclass('public.wallet_mandates') t`)).t);
  if (mandates) {
    for (const o of [A, C]) await db.query(`insert into wallet_mandates (org_id, currency, service_code, status, accepted_by, terms_version) values ($1, 'USD', 'dropship', 'active', $2, 'soi-test')`, [o.org, o.uid]);
  }

  // ── 1. backfill: legacy Shopify orders recorded before 358 ──
  const s2 = await mkConn(A.org, 'a2', 120);   // older
  const s1 = await mkConn(A.org, 'a1', 5);     // newer → c1_active_connection(A) returns s1
  const sc = await mkConn(C.org, 'c1', 30);
  const legacy = async (org, ext) => { await service(); const r = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: ext, external_order_name: '#L1', currency: 'USD', buyer_name: 'Legacy Buyer',
    address: { name: 'Legacy Buyer', line1: '1 Legacy Road', city: 'Dubai', country: 'AE' }, risk: 'high',
    lines: [{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 2500 }] })])).r; await owner(); return r; };
  const la = await legacy(A.org, `LEG-A-${stamp}`);
  const lc = await legacy(C.org, `LEG-C-${stamp}`);
  ok(la.ok === true && lc.ok === true, `legacy orders recorded before 358 (${la.code ?? la.store_order_id}, ${lc.code ?? lc.store_order_id})`);
  await db.query(UP);
  await db.query(UP2);
  const bfA = await one(`select store_connection_id from store_orders where id = $1`, [la.store_order_id]);
  const bfC = await one(`select store_connection_id from store_orders where id = $1`, [lc.store_order_id]);
  ok(bfA.store_connection_id === null && bfC.store_connection_id === sc,
    'backfill: the org with ONE Shopify connection gets it; the org with two stays null (never guessed)');

  // ── 0. structure ──
  const col = await one(`select c.is_nullable, c.data_type, (select confdeltype from pg_constraint where conrelid = 'public.store_orders'::regclass and contype = 'f'
                           and conkey = array[(select attnum from pg_attribute where attrelid = 'public.store_orders'::regclass and attname = 'store_connection_id')]::int2[]) del
                           from information_schema.columns c where c.table_name = 'store_orders' and c.column_name = 'store_connection_id'`);
  ok(col?.is_nullable === 'YES' && col.data_type === 'uuid' && col.del === 'n', `store_orders.store_connection_id uuid NULL → store_connections ON DELETE SET NULL (${col?.del})`);
  const idx = await one(`select indexdef from pg_indexes where indexname = 'store_orders_connection_ext_uidx'`);
  const oldIdx = await one(`select indexdef from pg_indexes where indexname = 'store_orders_org_channel_ext_uidx'`);
  ok(/UNIQUE INDEX .*\(store_connection_id, external_order_id\) WHERE \(store_connection_id IS NOT NULL\)/.test(idx?.indexdef ?? '') && /UNIQUE/.test(oldIdx?.indexdef ?? ''),
    'partial unique (store_connection_id, external_order_id) added; the old (org, channel, external_order_id) key is untouched');
  const fns = await all(`select p.proname n, p.prosecdef d, array_to_string(p.proconfig, ',') c, array_to_string(p.proacl, ',') a from pg_proc p
                         where p.pronamespace = 'public'::regnamespace and p.proname in ('ds_shopify_fulfillment_request', 'ds_shopify_cancellation_request', 'ds_shopify_order_outcome')`);
  ok(fns.length === 3 && fns.every((f) => f.d && /search_path=public/.test(f.c ?? '') && /service_role=X/.test(f.a ?? '') && !/(^|,)(anon|authenticated)?=X/.test(f.a ?? '')),
    `the 3 new RPCs: security definer, search_path=public, service_role only (${fns.map((f) => `${f.n}: ${f.a}`).join(' | ')})`);
  const pol = await all(`select policyname, cmd, qual from pg_policies where tablename = 'store_orders' order by policyname`);
  ok(pol.length >= 1 && pol.every((p) => p.cmd === 'SELECT') && pol.some((p) => /my_org_ids\(\)/.test(p.qual ?? '')),
    `store_orders policies unchanged: ${pol.map((p) => `${p.policyname} (${p.cmd})`).join(', ')} — read only, scoped by my_org_ids()`);
  const priv = await one(`select has_column_privilege('authenticated', 'public.store_orders', 'store_connection_id', 'select') a,
                                 has_column_privilege('authenticated', 'public.store_orders', 'external_parent_order_id', 'select') b,
                                 has_table_privilege('authenticated', 'public.store_orders', 'update') u, has_table_privilege('anon', 'public.store_orders', 'select') an`);
  ok(!priv.a && !priv.b && !priv.u && !priv.an, 'new columns not granted to signed-in users; no update for authenticated, nothing for anon (no access widened)');
  await as(A.uid);
  const denied = await tryq(`select ds_shopify_fulfillment_request('x.myshopify.com', '{}'::jsonb) r`);
  await owner();
  ok(/permission denied/.test(denied.err ?? ''), 'a signed-in user cannot call the Shopify intake RPC');

  // ── helpers ──
  const shop1 = await shopOf(s1), shop2 = await shopOf(s2), shopC = await shopOf(sc);
  const gid1 = await link(A.org, s1, v1, `${n}1`);
  const gid2 = await link(A.org, s2, v1, `${n}2`);
  const gidC = await link(C.org, sc, v1, `${n}3`);
  const req = (fo, lines, over = {}) => ({
    fulfillment_order_id: `gid://shopify/FulfillmentOrder/${fo}`, external_order_id: `gid://shopify/Order/${n}55`, external_order_name: '#1001',
    buyer_currency: 'USD', buyer_phone: BUYER.phone, truncated: false,
    shipping_address: { first_name: BUYER.first, last_name: BUYER.last, address1: BUYER.street, city: 'Dubai', country_code: 'AE', phone: BUYER.phone },
    lines: lines.map((l, i) => ({ fulfillment_order_line_item_id: `gid://shopify/FulfillmentOrderLineItem/${n}${i}`, variant_gid: l.gid, quantity: l.qty ?? 1, buyer_unit_price_minor: 3399, buyer_price_currency: 'USD' })),
    ...over,
  });
  const fulfil = async (shop, r) => { await service(); const x = (await one(`select ds_shopify_fulfillment_request($1, $2::jsonb, 'wh-test') r`, [shop, JSON.stringify(r)])).r; await owner(); return x; };
  const cancelReq = async (shop, fo) => { await service(); const x = (await one(`select ds_shopify_cancellation_request($1, $2, 'wh-test') r`, [shop, `gid://shopify/FulfillmentOrder/${fo}`])).r; await owner(); return x; };
  const orders = async (fo) => all(`select * from store_orders where external_order_id = $1`, [`gid://shopify/FulfillmentOrder/${fo}`]);
  const charges = async (so) => Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [`ds-charge:${so}`]))?.n ?? 0);

  // ── 2. two stores, same order number, no collision ──
  const r1 = await fulfil(shop1, req(`${n}01`, [{ gid: gid1, qty: 2 }]));
  const r2 = await fulfil(shop2, req(`${n}02`, [{ gid: gid2, qty: 1 }]));
  const o1 = (await orders(`${n}01`))[0], o2 = (await orders(`${n}02`))[0];
  ok(r1.decision === 'accept' && r2.decision === 'accept' && o1 && o2 && o1.id !== o2.id,
    `store 1 and store 2 both send "#1001" (same Order GID): two orders (${r1.decision}/${r1.code ?? r1.hold_reason ?? '-'}, ${r2.decision}/${r2.code ?? r2.hold_reason ?? '-'})`);
  ok(o1?.store_connection_id === s1 && o2?.store_connection_id === s2 && o1.external_order_name === '#1001' && o2.external_order_name === '#1001'
     && o1.external_parent_order_id === `gid://shopify/Order/${n}55` && o1.channel === 'shopify' && o1.org_id === A.org,
    'each order is tied to its own store; order name and Order GID kept; org from shop_domain only');
  const x1 = o1 ? await one(`select last_charge_error, hold_code, payment_option from dropship_order_intake where store_order_id = $1`, [o1.id]) : null;
  const ev1 = o1 ? (await all(`select kind from dropship_order_events where store_order_id = $1 order by created_at`, [o1.id])).map((e) => e.kind).join(', ') : '';
  ok(r1.hold_reason === null && o1?.payment_state === 'paid' && (await charges(o1.id)) === 1,
    `funded org: charged once through the existing wallet rule (payment ${o1?.payment_state}, message "${r1.message}", last error ${x1?.last_charge_error}, events ${ev1})`);

  // ── 3. duplicates ──
  const r1b = await fulfil(shop1, req(`${n}01`, [{ gid: gid1, qty: 2 }]));
  ok(r1b.already === true && r1b.decision === 'accept' && r1b.store_order_id === o1.id && (await orders(`${n}01`)).length === 1 && (await charges(o1.id)) === 1,
    'duplicate fulfilment request: already true, the same order, still exactly one order and one charge');
  const dupRow = await tryq(`insert into store_orders (org_id, channel, external_order_id, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, store_connection_id)
                             values ($1, 'csv', $2, 'x', '{}'::jsonb, 'AE', 'USD', 'standard', $3)`, [A.org, `gid://shopify/FulfillmentOrder/${n}01`, s1]);
  ok(/store_orders_connection_ext_uidx/.test(dupRow.err ?? ''), 'the per-store unique index refuses a second row for the same store + fulfilment order (even on another channel)');

  // ── 4. refusals leave nothing ──
  const cntBefore = Number((await one(`select count(*)::int n from store_orders where org_id = $1`, [A.org])).n);
  const ru = await fulfil(shop1, req(`${n}03`, [{ gid: gid1 }, { gid: 'gid://shopify/ProductVariant/999999999' }]));
  const rx = await fulfil(shop1, req(`${n}04`, [{ gid: gid2 }]));   // linked only in store 2
  const ra = await fulfil(shop1, req(`${n}05`, [{ gid: gid1 }], { shipping_address: { first_name: BUYER.first, city: 'Dubai', country_code: 'AE' } }));
  const rt = await fulfil(shop1, req(`${n}06`, [{ gid: gid1 }], { truncated: true }));
  // out of stock: every free unit of the in-stock item reserved for a moment (the ds8 test technique), then restored
  const stockRows = await all(`select warehouse_id, reserved_qty from warehouse_stock where item_id = $1`, [v1.item_id]);
  const ownerRows = await all(`select warehouse_id, owner_id, reserved_qty from warehouse_stock_owners where item_id = $1`, [v1.item_id]);
  await db.query(`select set_config('octopus.allow_warehouse_stock_sync', 'true', true)`);
  await db.query(`update warehouse_stock set reserved_qty = on_hand_qty where item_id = $1`, [v1.item_id]);
  await db.query(`update warehouse_stock_owners set reserved_qty = on_hand_qty where item_id = $1`, [v1.item_id]);
  const ro = await fulfil(shop1, req(`${n}07`, [{ gid: gid1 }]));
  await db.query(`select set_config('octopus.allow_warehouse_stock_sync', 'true', true)`);
  for (const r of stockRows) await db.query(`update warehouse_stock set reserved_qty = $3 where item_id = $1 and warehouse_id = $2`, [v1.item_id, r.warehouse_id, r.reserved_qty]);
  for (const r of ownerRows) await db.query(`update warehouse_stock_owners set reserved_qty = $4 where item_id = $1 and warehouse_id = $2 and owner_id = $3`, [v1.item_id, r.warehouse_id, r.owner_id, r.reserved_qty]);
  await db.query(`select set_config('octopus.allow_warehouse_stock_sync', '', true)`);
  const cntAfter = Number((await one(`select count(*)::int n from store_orders where org_id = $1`, [A.org])).n);
  ok(ru.decision === 'reject' && ru.code === 'UNMAPPED_LINE' && ru.store_order_id === null, `unmapped line → reject UNMAPPED_LINE ("${ru.message}")`);
  ok(rx.decision === 'reject' && rx.code === 'UNMAPPED_LINE', 'a variant linked only in the other store of the same org is unmapped here (store-scoped mapping)');
  ok(ra.decision === 'reject' && ra.code === 'INVALID_ADDRESS', `missing street → reject INVALID_ADDRESS ("${ra.message}")`);
  ok(rt.decision === 'reject' && rt.code === 'TRUNCATED', 'truncated request → reject TRUNCATED');
  ok(ro.decision === 'reject' && ro.code === 'OUT_OF_STOCK' && ro.store_order_id === null && /Request fulfilment again/.test(ro.message ?? ''),
    `no free stock → explicit reject OUT_OF_STOCK, intake rolled back, recovery told ("${ro.message}")`);
  const oosAudit = await one(`select count(*)::int n from audit_log where action = 'ds_shopify.fulfillment_request' and entity_id = $1
                                and details ->> 'fulfillment_order_id' = $2 and details ->> 'code' = 'OUT_OF_STOCK' and details ->> 'decision' = 'reject'`, [s1, `gid://shopify/FulfillmentOrder/${n}07`]);
  ok(Number(oosAudit.n) === 1, 'the out-of-stock refusal is audited (connection, fulfilment order, code) — never silently dropped');
  const roAgain = await fulfil(shop1, req(`${n}07`, [{ gid: gid1 }]));
  const oRec = (await orders(`${n}07`))[0];
  ok(roAgain.decision === 'accept' && roAgain.already === false && oRec?.store_connection_id === s1,
    'recovery: stock back, the merchant requests fulfilment again for the same fulfilment order → accepted as a new order');
  ok(cntAfter === cntBefore, `nothing recorded for any refusal (orders ${cntBefore} → ${cntAfter})`);
  const unknown = await fulfil(`soi-nobody-${n}.myshopify.com`, req(`${n}08`, [{ gid: gid1 }]));
  await db.query(`update store_connections set status = 'disconnected', disconnected_at = now() where id = $1`, [sc]);
  const disc = await fulfil(shopC, req(`${n}09`, [{ gid: gidC }]));
  await db.query(`update store_connections set status = 'active', disconnected_at = null where id = $1`, [sc]);
  ok(unknown.ok === false && unknown.code === 'STORE_NOT_CONNECTED' && disc.ok === false && disc.code === 'STORE_NOT_CONNECTED',
    'unknown shop and disconnected shop → STORE_NOT_CONNECTED (route answers 409)');
  const bad = await (async () => { await service(); const e = await tryq(`select ds_shopify_fulfillment_request($1, $2::jsonb) r`, [shop1, JSON.stringify(req('abc', [{ gid: gid1 }]))]); await owner(); return e.err; })();
  ok(/INVALID_INPUT/.test(bad ?? ''), 'malformed fulfilment order id → INVALID_INPUT (route answers 400)');

  // ── 5. insufficient balance → hold, accepted, no charge ──
  const rc = await fulfil(shopC, req(`${n}10`, [{ gid: gidC }]));
  const oc = (await orders(`${n}10`))[0];
  ok(rc.decision === 'accept' && rc.hold_reason === 'INSUFFICIENT_BALANCE' && oc?.payment_state === 'unpaid' && (await charges(oc.id)) === 0 && oc.store_connection_id === sc,
    `empty wallet → accepted on hold INSUFFICIENT_BALANCE, unpaid, no charge journal ("${rc.message}")`);
  const rc2 = await fulfil(shopC, req(`${n}10`, [{ gid: gidC }]));
  ok(rc2.already === true && rc2.hold_reason === 'INSUFFICIENT_BALANCE' && (await orders(`${n}10`)).length === 1, 'its repeat: already, same hold, still one order');

  // ── 6. cancellation ──
  const cu = await cancelReq(shop1, `${n}99`);
  ok(cu.ok === true && cu.accepted === true && cu.store_order_id === null && cu.reason === null, 'unknown fulfilment order → accepted, nothing to cancel');
  const walletBefore = Number((await one(`select wallet_balance($1, 'USD') b`, [A.org])).b);
  const c2 = await cancelReq(shop2, `${n}02`);
  const o2c = await one(`select so.cancelled_at, so.payment_state, x.cancel_state, x.refunded_cents from store_orders so join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [o2.id]);
  const walletAfter = Number((await one(`select wallet_balance($1, 'USD') b`, [A.org])).b);
  const task = await one(`select status, store_connection_id from dropship_channel_tasks where store_order_id = $1 and action = 'accept_cancellation'`, [o2.id]);
  const refundJ = Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [`ds-refund:${o2.id}`])).n);
  ok(c2.accepted === true && c2.already === false && o2c.cancelled_at && o2c.cancel_state === 'accepted',
    `cancel before packing → accepted by the existing rules (payment ${o2c.payment_state}, refunded ${o2c.refunded_cents})`);
  ok(o2.payment_state !== 'paid' || (refundJ === 1 && walletAfter - walletBefore === Number(o2c.refunded_cents) && Number(o2c.refunded_cents) > 0),
    `paid order: one refund journal, wallet +${walletAfter - walletBefore}`);
  ok(task?.status === 'done' && task.store_connection_id === s2,
    `store task answered synchronously (done) and tied to store 2, not the org's newest store (${task?.status}, ${task?.store_connection_id === s2 ? 'store 2' : task?.store_connection_id})`);
  const mv = await one(`select coalesce(sum(qty) filter (where kind = 'reserve'), 0)::int res, coalesce(sum(qty) filter (where kind = 'release'), 0)::int rel
                          from warehouse_stock_movements where store_order_id = $1`, [o2.id]);
  ok(o2.payment_state !== 'paid' || (Number(mv.res) > 0 && Math.abs(Number(mv.rel)) === Math.abs(Number(mv.res))),
    `stock reserved at payment is released by the cancellation (reserved ${mv.res}, released ${mv.rel})`);
  const c2b = await cancelReq(shop2, `${n}02`);
  ok(c2b.already === true && c2b.accepted === true && refundJ === Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [`ds-refund:${o2.id}`])).n),
    'repeat cancellation → already, no second refund');
  await db.query(`update store_orders set staff_stage = 'handed_over' where id = $1`, [o1.id]);
  const c1 = await cancelReq(shop1, `${n}01`);
  ok(c1.accepted === false && /Packing has started/.test(c1.reason ?? '') && !(await one(`select cancelled_at from store_orders where id = $1`, [o1.id])).cancelled_at,
    `after packing → refused with the existing reason ("${c1.reason}")`);
  const c1b = await cancelReq(shop1, `${n}01`);
  ok(c1b.accepted === false && c1b.already === true, 'its repeat → already, still refused');

  // cross-org read: B cannot see A's Shopify orders
  await as(B.uid);
  const seen = await one(`select count(*)::int n from store_orders where id = any($1::uuid[])`, [[o1.id, o2.id]]);
  await as(A.uid);
  const own = await one(`select count(*)::int n from store_orders where id = any($1::uuid[])`, [[o1.id, o2.id]]);
  await owner();
  ok(Number(seen.n) === 0 && Number(own.n) === 2, `RLS: another org sees 0 of A's orders, A sees its ${own.n}`);

  // ── 6b. the order's store is on the row from INSERT (359), so a charge inside intake already sees it ──
  await owner();
  await db.query('savepoint ctx');
  await db.query(`select set_config('octopus.intake_store_connection', $1, true)`, [s2]);
  const ctxOwn = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [A.org, JSON.stringify({ external_order_id: `CTX-${stamp}`, currency: 'USD', buyer_name: 'Ctx Buyer', risk: 'high',
    address: { name: 'Ctx Buyer', line1: '1 Context Road', city: 'Dubai', country: 'AE' }, lines: [{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 2500 }] })])).r;
  await db.query(`select set_config('octopus.intake_store_connection', $1, true)`, [sc]);   // org C's store: must be ignored for org A
  const ctxForeign = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [A.org, JSON.stringify({ external_order_id: `CTX2-${stamp}`, currency: 'USD', buyer_name: 'Ctx Buyer', risk: 'high',
    address: { name: 'Ctx Buyer', line1: '1 Context Road', city: 'Dubai', country: 'AE' }, lines: [{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 2500 }] })])).r;
  const cOwn = await one(`select store_connection_id from store_orders where id = $1`, [ctxOwn.store_order_id]);
  const cForeign = await one(`select store_connection_id from store_orders where id = $1`, [ctxForeign.store_order_id]);
  await db.query('rollback to savepoint ctx');
  ok(cOwn?.store_connection_id === s2 && cForeign?.store_connection_id === null,
    'store at INSERT: the intake context sets the order\'s own store; a connection of another org is ignored');
  const xAudit = await one(`select details from audit_log where action = 'ds_order.received' and entity_id = $1`, [o2.id]);
  ok(Boolean(xAudit), 'intake audit still written for Shopify orders');

  // ── 6c. uniqueness across organisations ──
  const dupShop = await tryq(`insert into store_connections (org_id, platform, shop_domain, status, connected_at) values ($1, 'shopify', $2, 'active', now())`, [B.org, shop1]);
  ok(/store_connections_shop_uidx/.test(dupShop.err ?? ''), 'one shop can be live in only one organisation (store_connections_shop_uidx), so a fulfilment order can never reach two orgs');
  const sb2 = await mkConn(B.org, 'b1', 10);
  await db.query(`select post_journal('SOI top-up B', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [B.org, `soi-topup-b-${stamp}`]);
  if (mandates) await db.query(`insert into wallet_mandates (org_id, currency, service_code, status, accepted_by, terms_version) values ($1, 'USD', 'dropship', 'active', $2, 'soi-test')`, [B.org, B.uid]);
  const gidB = await link(B.org, sb2, v1, `${n}5`);
  const rB = await fulfil(await shopOf(sb2), req(`${n}01`, [{ gid: gidB }]));   // same FO number as org A's store 1 (cannot happen in Shopify; GIDs are global)
  const fos = await all(`select org_id, store_connection_id from store_orders where external_order_id = $1 order by created_at`, [`gid://shopify/FulfillmentOrder/${n}01`]);
  ok(rB.decision === 'accept' && fos.length === 2 && fos[0].org_id === A.org && fos[0].store_connection_id === s1 && fos[1].org_id === B.org && fos[1].store_connection_id === sb2,
    'even an identical fulfilment order GID in another org stays separate: each org gets its own order on its own store, nothing shared');
  const rB2 = await fulfil(await shopOf(sb2), req(`${n}01`, [{ gid: gidB }]));
  ok(rB2.already === true && rB2.store_order_id === rB.store_order_id, '…and its repeat resolves to org B\'s own order, never org A\'s');

  // ── 7. audit rows: ids and codes only ──
  const aud = await all(`select details::text d from audit_log where action like 'ds_shopify.%' and entity_id = any($1::text[])`, [[s1, s2, sc]]);
  const leak = aud.filter((a) => [BUYER.first, BUYER.last, BUYER.street, BUYER.phone, 'Marina'].some((v) => a.d.includes(v)));
  ok(aud.length >= 10 && leak.length === 0, `${aud.length} Shopify audit rows, none with a buyer name, street or phone`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nshopify-order-intake: ${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed (everything rolled back)`);
process.exit(failed ? 1 : 0);
