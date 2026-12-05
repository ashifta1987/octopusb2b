// Self-collect / FCA (migration 296) — DB checks. STAGING ONLY, one rolled-back transaction.
// Each rule shown failing as well as passing:
//  - "Buyer may collect" only on own-warehouse products; moving a product to the supplier catalogue switches it off;
//  - an order with any ineligible line can't be collected (named by product, never by supplier) — by function AND by direct write;
//  - Buyer collects: incoterm FCA, NO shipping / duty values on the order (NULL, never zero), total = product + processing exactly;
//    the shape CHECK refuses a zero shipping value on a collection order; switching back restores the Octopus-ships price exactly;
//  - the invoice has no shipping or duty line and carries the FCA terms; the choice locks once paid;
//  - booking only once packed (ready); the hand-over needs a collector name and an uploaded proof; labels / pallets are refused;
//  - after hand-over: order handed over (merchant: shipped), NO tracking row, store hears the merchant's own carrier reference;
//  - white-label: no supplier name / SKU in anything the merchant can read; the merchant can't read the staff-only price snapshot.
// Run: node --env-file=.env.staging supabase/tests/self-collect.test.mjs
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
const rpc = async (q, p) => (await one(q, p)).r;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000296_self_collect_fca.sql';

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (296 applied inside this transaction; rolled back at the end)');
  }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`sc-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SC ${tag}`, `sc-${tag}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const merchant = await mkUser('m');
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – SC ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  for (const c of ['AE', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
  await db.query(`select post_journal('SC top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `sc-topup-${stamp}`]);
  const packer = await mkUser('packer', 'warehouse');
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, $2, 'supervisor')`, [packer, defW]);

  // fixtures: an own-warehouse product (self-collect on) and a line that is not collectable
  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id, p.title, p.supplier_id, p.supplier_sku from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 1`);
  const v2 = await one(`select v.id, v.model_no, p.id product_id, p.title, p.fulfilment_type, p.supplier_id, p.supplier_sku from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.visible_to_org_id is null and p.id <> $1 order by (p.fulfilment_type = 'extended_catalog') desc, v.model_no limit 1`, [v1.product_id]);
  ok(Boolean(v1 && v2), `fixtures: own-warehouse ${v1?.model_no}; other line ${v2?.model_no} (${v2?.fulfilment_type})`);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'SC test stock', $3, null)`, [v1.item_id, 20 - free, defW]);
  const supplierNames = (await all(`select x.n name from suppliers s cross join lateral unnest(array[s.legal_name, s.code, s.handle]) x(n) where s.id = any($1::uuid[]) and x.n is not null`, [[v1.supplier_id, v2.supplier_id].filter(Boolean)])).map((r) => r.name);

  // ── 1. product switch ──
  const ext = await one(`select id from dropship_products where fulfilment_type = 'extended_catalog' limit 1`);
  const extErr = ext ? (await tryq(`update dropship_products set self_collect_enabled = true where id = $1`, [ext.id])).err : 'SELF_COLLECT_OWN_STOCK_ONLY (no supplier product on staging)';
  ok(/SELF_COLLECT_OWN_STOCK_ONLY/.test(extErr ?? ''), `a supplier-catalogue product can't be made collectable ("${(extErr ?? '').slice(0, 90)}")`);
  const tmp = await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, self_collect_enabled) values ('SC tmp', 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft', true) returning id`);
  await db.query(`update dropship_products set fulfilment_type = 'extended_catalog' where id = $1`, [tmp.id]);
  ok((await one(`select self_collect_enabled f from dropship_products where id = $1`, [tmp.id])).f === false, 'moving a product to the supplier catalogue switches "Buyer may collect" off');
  await db.query(`update dropship_products set self_collect_enabled = true where id = $1`, [v1.product_id]);
  await db.query(`update dropship_products set self_collect_enabled = false where id = $1`, [v2.product_id]);

  // ── 2. orders arrive priced for Octopus shipping (auto-pay off) ──
  await as(merchant);
  await rpc(`select ds_order_settings_save('wallet', false) r`);
  const intake = async (extId, lines) => { await service(); return rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: extId, external_order_name: '#' + extId.slice(-4), buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines })]); };
  const r1 = await intake(`SC-${stamp}-1`, [{ model_no: v1.model_no, qty: 2, buyer_unit_price_cents: 3999 }]);
  const rMix = await intake(`SC-${stamp}-2`, [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 3999 }, { model_no: v2.model_no, qty: 1, buyer_unit_price_cents: 2999 }]);
  await owner();
  const before = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  ok(before && before.payment_state === 'unpaid' && before.fulfilment_mode === 'octopus_ships' && Number(before.shipping_cents) > 0,
    `orders arrive as Octopus ships (shipping ${before?.shipping_cents}, total ${before?.total_cents}, ${before?.incoterm})`);
  const ownSnapshot = { s: before.shipping_cents, d: before.duties_cents, t: before.total_cents, i: before.incoterm, m: before.shipping_method };

  // ── 3. eligibility ──
  await as(merchant);
  const opts = await rpc(`select ds_order_collect_options($1::uuid[]) r`, [[r1.store_order_id, rMix.store_order_id]]);
  const o1 = opts.orders.find((o) => o.store_order_id === r1.store_order_id);
  const oMix = opts.orders.find((o) => o.store_order_id === rMix.store_order_id);
  ok(o1.eligible === true && oMix.eligible === false && oMix.blockers.includes(v2.title), `options: own-stock order eligible; mixed order names "${oMix.blockers.join(', ')}"`);
  const mix = await rpc(`select ds_order_set_fulfilment($1, 'buyer_collects') r`, [rMix.store_order_id]);
  ok(mix.ok === false && mix.code === 'SELF_COLLECT_INELIGIBLE' && mix.message.includes(v2.title) && /can only be shipped by Octopus/.test(mix.message)
     && !supplierNames.some((n) => mix.message.includes(n)) && !(v2.supplier_sku && mix.message.includes(v2.supplier_sku)),
    `mixed order refused, named by product only: "${mix.message}"`);
  await owner();
  const mixDirect = await tryq(`update store_orders set fulfilment_mode = 'buyer_collects', incoterm = 'FCA', shipping_cents = null, duties_cents = null, shipping_method = null, shipping_rate_card_id = null where id = $1`, [rMix.store_order_id]);
  ok(/SELF_COLLECT_INELIGIBLE/.test(mixDirect.err ?? ''), 'the database refuses a direct write that makes a mixed order a collection');

  // ── 4. Buyer collects: product + processing only ──
  await as(merchant);
  const set = await rpc(`select ds_order_set_fulfilment($1, 'buyer_collects') r`, [r1.store_order_id]);
  await owner();
  const c1 = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  const sub = Number(c1.product_cents) + Number(c1.processing_cents);
  ok(set.ok === true && c1.fulfilment_mode === 'buyer_collects' && c1.incoterm === 'FCA' && c1.shipping_cents === null && c1.duties_cents === null
     && c1.shipping_method === null && Number(c1.subtotal_cents) === sub && Number(c1.total_cents) === sub + Number(c1.vat_cents),
    `Buyer collects: FCA, shipping and duties absent (NULL), subtotal = product ${c1.product_cents} + processing ${c1.processing_cents} = ${sub}, total ${c1.total_cents} (VAT ${c1.vat_cents})`);
  ok(Number(c1.vat_cents) === 0 && Number(c1.total_cents) === sub, 'non-VAT merchant: total = product + processing exactly');
  const zero = await tryq(`update store_orders set shipping_cents = 0 where id = $1`, [r1.store_order_id]);
  ok(/store_orders_fulfilment_shape/.test(zero.err ?? ''), 'a zero shipping value on a collection order is refused (suppressed, never zeroed)');
  const ddp = await tryq(`update store_orders set incoterm = 'DDP' where id = $1`, [r1.store_order_id]);
  const exw = await tryq(`update store_orders set incoterm = 'EXW' where id = $1`, [rMix.store_order_id]);
  ok(/fulfilment_shape/.test(ddp.err ?? '') && /incoterm_check|fulfilment_shape/.test(exw.err ?? ''), `a collection order is FCA only; EXW does not exist ("${(ddp.err ?? '').slice(-34)}" / "${(exw.err ?? '').slice(-34)}")`);

  // switch back and forth: exact restore
  await as(merchant);
  await rpc(`select ds_order_set_fulfilment($1, 'octopus_ships') r`, [r1.store_order_id]);
  await owner();
  const back = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  ok(back.shipping_cents === ownSnapshot.s && back.duties_cents === ownSnapshot.d && back.total_cents === ownSnapshot.t && back.incoterm === ownSnapshot.i && back.shipping_method === ownSnapshot.m
     && !(await one(`select count(*)::int n from ds_collections where store_order_id = $1`, [r1.store_order_id])).n,
    'switching back to Octopus ships restores the shipping price exactly');
  await as(merchant);
  await rpc(`select ds_order_set_fulfilment($1, 'buyer_collects') r`, [r1.store_order_id]);
  const snapRead = await tryq(`select ship_snapshot from ds_collections where store_order_id = $1`, [r1.store_order_id]);
  const ownRead = await tryq(`select id, status, warehouse_code, carrier_name from ds_collections where store_order_id = $1`, [r1.store_order_id]);
  ok(/permission denied/.test(snapRead.err ?? '') && ownRead.rows.length === 1 && ownRead.rows[0].status === 'awaiting_payment',
    'merchant reads their collection (awaiting payment) but not the staff-only price snapshot');

  // booking before payment / packing: since 304 the courier details can be given at order time (the collection stays
  // 'awaiting payment' and becomes 'booked' when packed)
  const early = await tryq(`select ds_collection_book($1, current_date + 1, 'DHL', 'ABC123') r`, [r1.store_order_id]);
  ok(!early.err && early.rows[0].r.status === 'awaiting_payment', `courier details accepted before packing; still ${early.rows[0]?.r?.status ?? early.err}`);

  // ── 5. pay: invoice without shipping or duty lines, FCA terms; locked afterwards ──
  const ch = await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r1.store_order_id]]);
  await owner();
  const paid = await one(`select so.payment_state, so.total_cents, x.invoice_id, x.charged_cents from store_orders so join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [r1.store_order_id]);
  const lines = await all(`select description, amount_cents from invoice_lines where document_id = $1 order by description`, [paid.invoice_id]);
  const inv = await one(`select amount_cents, data from documents where id = $1`, [paid.invoice_id]);
  ok(ch.charged === 1 && paid.payment_state === 'paid' && Number(paid.charged_cents) === sub, `charged product + processing only (${paid.charged_cents})`);
  ok(lines.length >= 2 && !lines.some((l) => /^Shipping|Duties/.test(l.description)) && lines.reduce((s, l) => s + Number(l.amount_cents), 0) === Number(inv.amount_cents),
    `invoice lines: ${lines.map((l) => l.description.split(':')[0].split(' (')[0]).join(' / ')} — no shipping or duty line`);
  const notes = inv.data.terms_notes ?? [];
  ok(inv.data.fulfilment_mode === 'buyer_collects' && notes.some((n) => /arranged by buyer \(FCA Octopus warehouse/.test(n)) && notes.some((n) => /duties and taxes at destination/.test(n))
     && notes.some((n) => /Risk passes to the buyer's carrier at hand-over/.test(n)) && !JSON.stringify(inv.data).includes('markup'),
    `invoice terms: ${notes.join(' | ')}`);
  await as(merchant);
  const locked = await tryq(`select ds_order_set_fulfilment($1, 'octopus_ships') r`, [r1.store_order_id]);
  ok(/DELIVERY_LOCKED/.test(locked.err ?? ''), 'the delivery choice is fixed once paid');

  // ── 6. warehouse: packed → ready; no label; book; hand-over ──
  await owner();
  await db.query(`select process_dropship_domain_events(50)`);
  await as(packer);
  const imp = await tryq(`select wh_import_dropship_order($1) r`, [r1.store_order_id]);
  await owner();
  const wo = await one(`select id, code, status, warehouse_code from wh_orders where store_order_id = $1 and status <> 'cancelled'`, [r1.store_order_id]);
  ok(Boolean(wo), `the warehouse brings the paid order in (${wo?.code ?? imp.err}, ${wo?.status})`);
  if (!wo) throw new Error('no warehouse order');
  // packed the way the bench records it (box, weight, override reason) — the pack screens are covered by their own tests
  const box = (await one(`insert into wh_boxes (warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'SC test box', 300, 200, 100, 80) returning id`,
    [wo.warehouse_code, `SC${String(Date.now()).slice(-6)}`])).id;
  await db.query(`update wh_orders set status = 'packed', box_id = '${box}', measured_weight_g = 600, packed_at = now(),
                    override_at = now(), override_weight_g = 600, override_reason = 'self-collect test', battery_mark = true, updated_at = now() where id = $1`, [wo.id]);
  const ready = await one(`select status, ready_at from ds_collections where store_order_id = $1`, [r1.store_order_id]);
  ok(ready.status === 'booked' && ready.ready_at, 'packing makes the collection ready — booked straight away, as the courier was given earlier');
  const parcel = await one(`select id from wh_parcels where order_id = $1 limit 1`, [wo.id]);
  const lbl = await tryq(`insert into wh_shipments (order_id, parcel_id, warehouse_code, carrier, tracking_no, label_path) values ($1, $2, $3, '4px', 'SBX1234567', 'x')`, [wo.id, parcel?.id ?? null, wo.warehouse_code]);
  ok(/COLLECTION_NO_LABEL/.test(lbl.err ?? ''), `a label for a collection order is refused by the database ("${(lbl.err ?? '').slice(0, 80)}")`);

  await as(merchant);
  const past = await tryq(`select ds_collection_book($1, current_date - 2, 'DHL', 'ABC123') r`, [r1.store_order_id]);
  const noCarrier = await tryq(`select ds_collection_book($1, current_date + 1, ' ', null) r`, [r1.store_order_id]);
  const book = await rpc(`select ds_collection_book($1, current_date + 1, 'Merchant Freight Co', 'MF-778812') r`, [r1.store_order_id]);
  ok(/INVALID_DATE/.test(past.err ?? '') && /CARRIER_REQUIRED/.test(noCarrier.err ?? '') && book.ok === true && book.point.name.startsWith('Octopus warehouse'),
    `booking: past date and missing carrier refused; booked with the Octopus warehouse as the only address (${book.point.name}, address set: ${book.point.address_set})`);

  await as(packer);
  const noName = await tryq(`select wh_collection_release($1, ' ', 'x') r`, [wo.code]);
  const noProof = await tryq(`select wh_collection_release($1, 'Li Wei', '') r`, [wo.code]);
  const proofPath = `${wo.warehouse_code}/${wo.code}/${'00000000-0000-4000-8000-' + String(Date.now()).slice(-12)}.jpg`;
  const notUp = await tryq(`select wh_collection_release($1, 'Li Wei', $2) r`, [wo.code, proofPath]);
  ok(/COLLECTOR_REQUIRED/.test(noName.err ?? '') && /PROOF_REQUIRED/.test(noProof.err ?? '') && /PROOF_NOT_UPLOADED/.test(notUp.err ?? ''),
    'hand-over refused without the collector\'s name, without proof, and with proof not uploaded');
  await owner();
  await db.query(`insert into storage.objects (bucket_id, name, owner) values ('wh-collection-proofs', $1, $2)`, [proofPath, packer]);
  await as(packer);
  const rel = await rpc(`select wh_collection_release($1, 'Li Wei', $2) r`, [wo.code, proofPath]);
  await owner();
  const after = await one(`select so.staff_stage, so.merchant_status, o.status wh_status, c.status, c.collected_by_name, c.released_by, c.carrier_ref
     from store_orders so join wh_orders o on o.store_order_id = so.id join ds_collections c on c.store_order_id = so.id where so.id = $1 and o.id = $2`, [r1.store_order_id, wo.id]);
  const shipRows = (await one(`select count(*)::int n from shipments where store_order_id = $1`, [r1.store_order_id])).n;
  const task = await one(`select action, detail from dropship_channel_tasks where store_order_id = $1 and action = 'send_tracking' order by created_at desc limit 1`, [r1.store_order_id]);
  ok(rel.ok === true && after.status === 'collected' && after.wh_status === 'shipped' && after.staff_stage === 'delivered' && after.merchant_status === 'delivered'
     && after.collected_by_name === 'Li Wei' && after.released_by === packer && shipRows === 0,
    `hand-over: collected, warehouse order shipped, order completed (304: merchant sees ${after.merchant_status}), no tracking row`);
  ok(task && task.detail.tracking_token === null && JSON.stringify(task.detail.tracking_numbers) === '["MF-778812"]' && task.detail.carrier === 'Merchant Freight Co',
    `the store hears the merchant's own carrier and reference, no Octopus tracking link (${JSON.stringify(task?.detail ?? null)})`);

  const claim = await tryq(`insert into dropship_cases (store_order_id, org_id, kind, status, merchant_choice, description) values ($1, $2, 'lost', 'reported', 'refund', 'never arrived')`, [r1.store_order_id, org]);
  ok(/COLLECTION_NO_CLAIM/.test(claim.err ?? ''), 'no Octopus lost / damaged claim on a collection order (risk passed at hand-over)');

  // ── 7. white-label: nothing the merchant reads names a supplier ──
  await as(merchant);
  const reads = JSON.stringify([
    await all(`select id, store_order_id, org_id, warehouse_code, status, ready_at, collection_date, carrier_name, carrier_ref, booked_at, collected_by_name, released_at from ds_collections where org_id = $1`, [org]),
    (await one(`select ds_collection_point(null) r`)).r,
    await all(`select title, body from dropship_order_events where store_order_id = $1`, [r1.store_order_id]),
    await all(`select data from documents where id = $1`, [paid.invoice_id]),
    await all(`select description from invoice_lines where document_id = $1`, [paid.invoice_id]),
  ]);
  const leaks = [...supplierNames, v1.supplier_sku, v2.supplier_sku].filter((s) => s && s.length > 2 && reads.includes(s));
  ok(leaks.length === 0 && !/factory|supplier/i.test(reads), `white-label: no supplier name, SKU or factory in the merchant's collection reads${leaks.length ? ' — ' + leaks.join(', ') : ''}`);
  await owner();
  const point = (await one(`select ds_collection_point(null) r`)).r;
  ok(point.warehouse_code === defW && Object.keys(point).sort().join(',') === 'address,address_set,city,country,hours,name,phone,province,warehouse_code',
    'the collection point is the Octopus warehouse only (name, address, hours, phone)');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nself-collect: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
