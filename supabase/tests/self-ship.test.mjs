// Self ship — the customer's own courier collects from the Octopus warehouse (migration 304). DB checks. STAGING ONLY,
// one rolled-back transaction. Every rule is shown failing as well as passing:
//  - publish: no routes / rate cards / duty → ready and publishes; missing image (or HS check) → still blocked; the checklist and
//    the publish-gate trigger agree in every case;
//  - quote: Self ship with zero active rate cards (and no duty entries) succeeds — shipping zero, labelled as the customer's own
//    collection, no duty; no active fee version → NO_FEE_VERSION; Octopus shipping with no rate card → NO_RATE_SET as today;
//    the options offer Self ship only when Octopus shipping can't be priced, never a price built on a missing rate;
//  - orders: an order whose Octopus shipping can't be priced arrives as Self ship, held (never charged on its own) until the
//    merchant confirms; switching to Octopus shipping is refused until it can be priced, then priced fresh; a product not stocked
//    in our warehouse can't be self shipped;
//  - warehouse: paying makes the warehouse order by itself (no staff import) and the board shows it as Self ship; courier details
//    given at order time make it 'booked' when packed; the release records who collected and the proof, and completes the order.
// Run: node --env-file=.env.staging supabase/tests/self-ship.test.mjs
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
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
// try a statement and undo it whatever happens
const probe = async (q, p) => {
  await db.query('savepoint pr');
  try { await db.query(q, p); return null; } catch (e) { return e.message; } finally { await db.query('rollback to savepoint pr'); }
};
const rpc = async (q, p) => (await one(q, p)).r;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000304_dropship_self_ship.sql';

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (304 applied inside this transaction; rolled back at the end)');
  }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`ss-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SS ${tag}`, `ss-${tag}-${stamp}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const admin = await mkUser('admin', 'admin');

  // ═════ A. publish gate ═════
  const src = await one(`select p.*, v.item_id src_item from dropship_products p join dropship_variants v on v.product_id = p.id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and coalesce(cardinality(p.images), 0) > 0 order by p.model_no limit 1`);
  const pid = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, images, specs, weight_g, dimensions_cm, min_order_qty, product_price_cents, origin_country)
     select title || ' (self ship)', description, category, source_type, fulfilment_type, 'draft', images, specs, weight_g, dimensions_cm, min_order_qty, coalesce(product_price_cents, 1500), origin_country
       from dropship_products where id = $1 returning id`, [src.id])).id;
  const pv = await one(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning id, item_id`, [pid]);
  await db.query(`update item_master t set weight_g = s.weight_g, box_l_cm = s.box_l_cm, box_w_cm = s.box_w_cm, box_h_cm = s.box_h_cm, hs_code = coalesce(s.hs_code, '841451'),
                    origin_country = coalesce(s.origin_country, 'CN') from item_master s where s.id = $2 and t.id = $1`, [pv.item_id, src.src_item]);
  await as(admin);
  await db.query(`select verify_item_hs_code($1, null, 'test')`, [pv.item_id]);
  const checklist = async () => { await owner(); return (await one(`select get_dropship_publish_checklist($1) c`, [pid])).c; };
  const gate = async () => { await as(admin); const e = await probe(`update dropship_products set status = 'active' where id = $1`, [pid]); await owner(); return e; };
  const routes = Number((await one(`select count(*)::int n from dropship_routes where product_id = $1`, [pid])).n);

  const c0 = await checklist();
  const rr = (c0.checks ?? []).find((x) => x.key === 'routes_ready');
  ok(routes === 0 && c0.ready === true && !(c0.blockers ?? []).some((b) => /route|rate|duty|weight|restricted/i.test(b)),
    `no routes, no rate cards, no duty: ready (blockers: ${JSON.stringify(c0.blockers)})`);
  // 307: routes, rate cards and duty are no longer on the product checklist at all (Shipping › Shipping rates shows coverage)
  ok(!rr && !JSON.stringify([c0.checks, c0.warnings]).match(/route|rate card|duty/i),
    'routes / rate cards / duty are not on the product checklist (307: shown in Shipping by destination and method)');

  // checklist and gate agree in every case
  const cases = [
    ['complete, no routes', async () => {}],
    ['no image', async () => db.query(`update dropship_products set images = '{}' where id = $1`, [pid])],
    ['no description', async () => db.query(`update dropship_products set description = '' where id = $1`, [pid])],
    ['HS code not checked', async () => db.query(`update item_master set hs_verified = false, hs_verified_code = null where id = $1`, [pv.item_id])],
    ['weight missing', async () => db.query(`update item_master set weight_g = null where id = $1`, [pv.item_id])],
    ['no price anywhere', async () => db.query(`update dropship_products set product_price_cents = null where id = $1`, [pid])],
  ];
  for (const [name, mutate] of cases) {
    await owner();
    await db.query('savepoint cs');
    await mutate();
    const c = await checklist();
    const g = await gate();
    const agree = c.ready === (g === null) && (c.ready || (g ?? '').includes((c.blockers ?? [])[0] ?? '§'));
    ok(agree, `${name}: checklist ready=${c.ready}${c.ready ? '' : ` (${(c.blockers ?? []).join(' · ')})`}; gate ${g === null ? 'allows' : 'refuses'}`);
    if (name === 'no image') ok(!c.ready && (c.blockers ?? []).includes('Add at least 1 product image') && /Add at least 1 product image/.test(g ?? ''), 'a product missing an image is still blocked');
    await db.query('rollback to savepoint cs');
  }
  await as(admin);
  const pub = await tryq(`select publish_dropship_product($1) r`, [pid]);
  await owner();
  ok(!pub.err && (await one(`select status from dropship_products where id = $1`, [pid])).status === 'active', `the product with no routes publishes${pub.err ? ' — ' + pub.err : ''}`);
  const offersOff = await tryq(`update dropship_products set offers_delivery = false, offers_collection = false where id = $1`, [pid]);
  ok(!offersOff.err, 'the old per-product delivery switches no longer constrain a live product');

  // ═════ B. quote ═════
  const merchant = await mkUser('m');
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – SS ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  for (const c of ['AE', 'US', 'GB']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
  await db.query(`select post_journal('SS top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `ss-topup-${stamp}`]);
  const packer = await mkUser('packer', 'warehouse');
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, $2, 'supervisor')`, [packer, defW]);

  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id, p.title from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and p.id <> $1 order by v.model_no limit 1`, [pid]);
  const vx = await one(`select v.id, v.model_no, p.title from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'extended_catalog' and p.visible_to_org_id is null order by v.model_no limit 1`);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'SS test stock', $3, null)`, [v1.item_id, 20 - free, defW]);
  ok(Boolean(v1 && vx), `fixtures: own-warehouse ${v1?.model_no}; supplier-catalogue ${vx?.model_no}`);

  const lines1 = JSON.stringify([{ variant_id: v1.id, qty: 2, buyer_unit_price_cents: 3999 }]);
  // zero active rate cards, and no duty entries for the destination
  // (test setup only: rate cards are immutable outside their RPCs, so the guard is paused inside this rolled-back transaction)
  const setCards = async (sql) => { await owner(); await db.query(`alter table shipping_rate_cards disable trigger user`); await db.query(sql); await db.query(`alter table shipping_rate_cards enable trigger user`); };
  const aeCards = await all(`select id from shipping_rate_cards where country = 'AE' and active`);
  await setCards(`update shipping_rate_cards set active = false where active`);
  const dutyGone = await tryq(`delete from duty_rate_entries where country = 'AE'`);
  await as(merchant);
  const qs = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'self_ship', 'DDP') r`, [lines1]);
  ok(qs.ok === true && qs.option === 'self_ship' && Number(qs.shipping_cents) === 0 && /own collection/i.test(qs.shipping_label) && !/free/i.test(qs.shipping_label)
     && qs.duties_cents === null && qs.duties_status === 'not_applicable' && Number(qs.total_cents) === Number(qs.product_cents) + Number(qs.processing_cents)
     && qs.version_ids.shipping_rate_card_id === null && qs.version_ids.duty_rate_version_id === null,
    `Self ship with zero rate cards${dutyGone.err ? '' : ' and zero AE duty entries'}: shipping ${qs.shipping_cents} ("${qs.shipping_label}"), duty ${qs.duties_cents}, total ${qs.total_cents} = product ${qs.product_cents} + processing ${qs.processing_cents}`);
  const qo = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [lines1]);
  ok(qo.ok === false && qo.code === 'NO_RATE_SET' && qo.message === 'No rate set', `Octopus shipping with no rate card: refused exactly as today (${qo.code}: "${qo.message}")`);
  const opts0 = await rpc(`select ds_delivery_options($1::jsonb, 'AE') r`, [lines1]);
  ok(opts0.self_ship.available === true && opts0.octopus_shipping.available === false && !('quote' in opts0.octopus_shipping),
    `options: Self ship offered, Octopus shipping withheld with no price ("${opts0.octopus_shipping.reason}")`);
  const qx = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'self_ship', 'DDP') r`, [JSON.stringify([{ variant_id: vx.id, qty: 1, buyer_unit_price_cents: 2999 }])]);
  ok(qx.ok === false && qx.code === 'SELF_SHIP_UNAVAILABLE' && qx.message.includes(vx.title), `a product not stocked in our warehouse can't be self shipped ("${qx.message}")`);
  // no active fee version
  await owner();
  await db.query('savepoint fee');
  await db.query(`alter table fee_versions disable trigger user`);
  await db.query(`update fee_versions set status = 'superseded' where status = 'active'`);
  await as(merchant);
  const qnf = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'self_ship', 'DDP') r`, [lines1]);
  await owner();
  await db.query('rollback to savepoint fee');
  ok(qnf.ok === false && qnf.code === 'NO_FEE_VERSION', `Self ship with no active fee version: still refused (${qnf.code})`);
  const qsRe = await (async () => { await as(merchant); return rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'self_ship', 'DDP') r`, [lines1]); })();
  ok(qsRe.ok === true, 'fee version back: Self ship quotes again');

  // ═════ C. orders ═════
  const intake = async (extId, lines, extra = {}) => { await service(); return rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: extId, external_order_name: '#' + extId.slice(-4), buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines, ...extra })]); };
  // Octopus shipping can't be priced (no rate card) → arrives as Self ship, held, NOT charged (auto-pay is on for this merchant)
  const rf = await intake(`SS-${stamp}-1`, [{ model_no: v1.model_no, qty: 2, buyer_unit_price_cents: 3999 }]);
  await owner();
  const of = await one(`select so.*, x.hold_code, x.hold_message from store_orders so join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [rf.store_order_id]);
  const cf = await one(`select status, ship_snapshot from ds_collections where store_order_id = $1`, [rf.store_order_id]);
  ok(rf.ok === true && of.fulfilment_mode === 'buyer_collects' && of.incoterm === 'FCA' && of.shipping_cents === null && of.shipping_method === null && cf?.status === 'awaiting_payment',
    `no rate card: the order arrives as Self ship (FCA, no shipping value) with its collection record (${cf?.status})`);
  ok(of.payment_state === 'unpaid' && of.hold_code === 'delivery_choice' && /Octopus shipping isn't available/.test(of.hold_message),
    `…held until the merchant confirms, never charged on its own: "${of.hold_message}"`);
  const rx = await intake(`SS-${stamp}-x`, [{ model_no: vx.model_no, qty: 1, buyer_unit_price_cents: 2999 }]);
  ok(rx.ok === false && rx.code === 'NO_RATE_SET', `a supplier-catalogue order with no rate card is refused as today (${rx.code})`);

  await as(merchant);
  const co = await rpc(`select ds_order_collect_options($1::uuid[]) r`, [[rf.store_order_id]]);
  const coo = co.orders[0];
  ok(coo.eligible === true && coo.octopus.available === false && /No rate set/.test(coo.octopus.reason ?? ''), `orders list: Self ship offered; Octopus shipping withheld ("${coo.octopus.reason}")`);
  const toOct = await rpc(`select ds_order_set_fulfilment($1, 'octopus_ships') r`, [rf.store_order_id]);
  ok(toOct.ok === false && toOct.code === 'OCTOPUS_SHIPPING_UNAVAILABLE', `switching to Octopus shipping is refused while it can't be priced ("${toOct.message}")`);
  const conf = await rpc(`select ds_order_set_fulfilment($1, 'buyer_collects') r`, [rf.store_order_id]);
  await owner();
  ok(conf.confirmed === true && (await one(`select hold_code from dropship_order_intake where store_order_id = $1`, [rf.store_order_id])).hold_code === null,
    'choosing Self ship confirms it (hold cleared)');

  // rate cards back: Octopus shipping is offered and priced fresh (the order had no earlier Octopus price)
  await setCards(`update shipping_rate_cards set active = true where id = any('{${aeCards.map((c) => c.id).join(',')}}'::uuid[])`);
  await as(merchant);
  const co2 = (await rpc(`select ds_order_collect_options($1::uuid[]) r`, [[rf.store_order_id]])).orders[0];
  const toOct2 = await rpc(`select ds_order_set_fulfilment($1, 'octopus_ships') r`, [rf.store_order_id]);
  await owner();
  const of2 = await one(`select * from store_orders where id = $1`, [rf.store_order_id]);
  ok(co2.octopus.available === true && toOct2.ok === true && of2.fulfilment_mode === 'octopus_ships' && Number(of2.shipping_cents) > 0 && of2.shipping_method
     && !(await one(`select count(*)::int n from ds_collections where store_order_id = $1`, [rf.store_order_id])).n,
    `with a rate card Octopus shipping is offered and priced fresh (shipping ${of2.shipping_cents}, ${of2.shipping_method}, total ${of2.total_cents})`);

  // the customer chooses Self ship when ordering, with courier details
  const r1 = await intake(`SS-${stamp}-2`, [{ model_no: v1.model_no, qty: 2, buyer_unit_price_cents: 3999 }], { shipping_method: 'self_ship' });
  await owner();
  const o1 = await one(`select so.*, x.hold_code from store_orders so join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [r1.store_order_id]);
  const items = await all(`select unit_product_cents, line_product_cents from store_order_items where store_order_id = $1`, [r1.store_order_id]);
  ok(o1.fulfilment_mode === 'buyer_collects' && Number(o1.subtotal_cents) === Number(o1.product_cents) + Number(o1.processing_cents)
     && items.reduce((s, i) => s + Number(i.line_product_cents), 0) === Number(o1.product_cents),
    `Self ship chosen at order: product ${o1.product_cents} + processing ${o1.processing_cents} = ${o1.subtotal_cents}; lines add up; payment ${o1.payment_state}`);
  await as(merchant);
  const early = await rpc(`select ds_collection_book($1, current_date + 2, 'Merchant Freight Co', 'MF-778812') r`, [r1.store_order_id]);
  ok(early.ok === true && early.status === 'awaiting_payment', 'courier name, reference and date can be given at order time');
  if (o1.payment_state === 'unpaid') await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r1.store_order_id]]);
  await owner();
  ok((await one(`select payment_state from store_orders where id = $1`, [r1.store_order_id])).payment_state === 'paid', 'paid');

  // ═════ D. warehouse ═════
  await db.query(`select process_dropship_domain_events(50)`);
  const wo = await one(`select id, code, status, warehouse_code, created_by from wh_orders where store_order_id = $1 and status <> 'cancelled'`, [r1.store_order_id]);
  ok(Boolean(wo) && wo.created_by === null, `paying made the warehouse order by itself — no staff import (${wo?.code}, ${wo?.status})`);
  if (!wo) throw new Error('no warehouse order');
  await as(packer);
  const board = await rpc(`select wh_orders_board(null, null, 'dropship', null) r`);
  const row = board.orders.find((o) => o.code === wo.code);
  ok(row && row.delivery === 'self_ship' && row.collection?.carrier_name === 'Merchant Freight Co' && !board.dropship_ready.some((d) => d.id === r1.store_order_id),
    `the warehouse board shows it as Self ship (${row?.delivery}, collection ${row?.collection?.status}, courier ${row?.collection?.carrier_name})`);
  await owner();
  const box = (await one(`insert into wh_boxes (warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'SS test box', 300, 200, 100, 80) returning id`,
    [wo.warehouse_code, `SS${String(Date.now()).slice(-6)}`])).id;
  await db.query(`update wh_orders set status = 'packed', box_id = '${box}', measured_weight_g = 600, packed_at = now(),
                    override_at = now(), override_weight_g = 600, override_reason = 'self-ship test', battery_mark = true, updated_at = now() where id = $1`, [wo.id]);
  const booked = await one(`select status, ready_at, collection_date, carrier_name from ds_collections where store_order_id = $1`, [r1.store_order_id]);
  ok(booked.status === 'booked' && booked.ready_at, `packed: the collection is booked straight away (courier given at order time, ${booked.collection_date?.toISOString?.().slice(0, 10)})`);

  await as(packer);
  const noProof = await tryq(`select wh_collection_release($1, 'Li Wei', '') r`, [wo.code]);
  const noName = await tryq(`select wh_collection_release($1, ' ', 'x') r`, [wo.code]);
  ok(/PROOF_REQUIRED/.test(noProof.err ?? '') && /COLLECTOR_REQUIRED/.test(noName.err ?? ''), 'release refused without proof or without the collector\'s name');
  const proofPath = `${wo.warehouse_code}/${wo.code}/${'00000000-0000-4000-8000-' + String(Date.now()).slice(-12)}.jpg`;
  await owner();
  await db.query(`insert into storage.objects (bucket_id, name, owner) values ('wh-collection-proofs', $1, $2)`, [proofPath, packer]);
  await as(packer);
  const rel = await rpc(`select wh_collection_release($1, 'Li Wei', $2) r`, [wo.code, proofPath]);
  await owner();
  const after = await one(`select so.staff_stage, so.merchant_status, so.delivered_at, o.status wh_status, c.status, c.collected_by_name, c.proof_path, c.released_by
     from store_orders so join wh_orders o on o.store_order_id = so.id join ds_collections c on c.store_order_id = so.id where so.id = $1 and o.id = $2`, [r1.store_order_id, wo.id]);
  const hs = await all(`select status from dropship_handoffs where store_order_id = $1`, [r1.store_order_id]);
  ok(rel.ok === true && after.status === 'collected' && after.collected_by_name === 'Li Wei' && after.proof_path === proofPath && after.released_by === packer,
    `release records who collected (${after.collected_by_name}), the proof and who released it`);
  ok(after.staff_stage === 'delivered' && after.merchant_status === 'delivered' && after.delivered_at && after.wh_status === 'shipped' && hs.every((h) => h.status === 'shipped'),
    `…and completes the dropship order (staff ${after.staff_stage}, merchant ${after.merchant_status}, warehouse ${after.wh_status}, hand-offs ${[...new Set(hs.map((h) => h.status))].join('/')})`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nself-ship: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
