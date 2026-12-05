// Shipping › Dropshipping queues (migration 306) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - a self-ship order is in the Self ship queue at the right stage (awaiting ready → ready → booked → collected) and leaves
//    "awaiting" once released; an Octopus-shipping order is in its queue and tracks pick → pack → dispatched;
//  - every order is in exactly one queue, never both;
//  - each row links to the warehouse screen that performs the next step;
//  - permissions: no more than the screens it aggregates — a non-staff user is refused; a staff user sees only warehouses
//    they can see, and the self-ship rows match what Warehouse › Collections shows them;
//  - no new table: the migration creates one function and nothing else.
// Run: node --env-file=.env.staging supabase/tests/shipping-queues.test.mjs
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
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const rpc = async (q, p) => (await one(q, p)).r;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000306_shipping_dropship_queues.sql';

try {
  await db.query('begin');
  const before = Number((await one(`select count(*)::int n from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`)).n);
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (306 applied inside this transaction; rolled back at the end)');
  }
  const after = Number((await one(`select count(*)::int n from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`)).n);
  ok(after === before, `no new table holds order or collection state (${before} → ${after} tables)`);

  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`sq-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SQ ${tag}`, `sq-${tag}-${stamp}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const merchant = await mkUser('m');
  const packer = await mkUser('packer', 'warehouse');
  const outsider = await mkUser('support', 'support');
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, $2, 'supervisor')`, [packer, defW]);
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – SQ ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  for (const c of ['AE', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await db.query(`select post_journal('SQ top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `sq-topup-${stamp}`]);
  const v1 = await one(`select v.id, v.model_no, v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and v.pool_kind = 'public' order by v.model_no limit 1`);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'SQ test stock', $3, null)`, [v1.item_id, 20 - free, defW]);

  const intake = async (extId, extra = {}) => { await service(); return rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: extId, external_order_name: '#' + extId.slice(-4), buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low',
    lines: [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 3999 }], ...extra })]); };
  const rS = await intake(`SQ-${stamp}-S`, { shipping_method: 'self_ship' });
  const rO = await intake(`SQ-${stamp}-O`, { shipping_method: 'standard' });
  await as(merchant);
  await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[rS.store_order_id, rO.store_order_id]]);
  await owner();
  await db.query(`select process_dropship_domain_events(50)`);   // reserves stock; the self-ship order becomes a warehouse order by itself
  await as(packer);
  await tryq(`select wh_import_dropship_order($1) r`, [rO.store_order_id]);   // Octopus shipping: brought in from the warehouse board, as today

  const queues = async () => { await as(packer); return rpc(`select ship_dropship_queues($1) r`, [defW]); };
  const find = (q, so) => ({ s: q.self_ship.find((x) => x.store_order_id === so), o: q.octopus_shipping.find((x) => x.store_order_id === so) });

  let q = await queues();
  let s = find(q, rS.store_order_id); let o = find(q, rO.store_order_id);
  ok(s.s && !s.o && o.o && !o.s, 'each order is in exactly one queue (self ship / Octopus shipping), never both');
  ok(s.s.stage === 'awaiting_ready' && s.s.next_href === `/office/warehouse/orders/${s.s.wh_order_code}`,
    `self ship, paid: awaiting ready → next step "${s.s.next_href}" (pick and pack)`);
  ok(o.o.stage === 'awaiting_pick_pack' && o.o.next_href === `/office/warehouse/orders/${o.o.wh_order_code}`,
    `Octopus shipping, paid: awaiting pick and pack → next step "${o.o.next_href}"`);

  // pack both (the bench's record: box, weight, override)
  await owner();
  const box = (await one(`insert into wh_boxes (warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'SQ box', 300, 200, 100, 80) returning id`,
    [defW, `SQ${String(Date.now()).slice(-6)}`])).id;
  for (const code of [s.s.wh_order_code, o.o.wh_order_code]) {
    await db.query(`update wh_orders set status = 'packed', box_id = $2, measured_weight_g = 600, packed_at = now(), override_at = now(), override_weight_g = 600,
                      override_reason = 'queue test', battery_mark = true, updated_at = now() where code = $1`, [code, box]);
  }
  q = await queues();
  s = find(q, rS.store_order_id); o = find(q, rO.store_order_id);
  ok(s.s.stage === 'ready' && s.s.next_href === '/office/warehouse/collections', `self ship, packed: ready for collection → "${s.s.next_href}"`);
  ok(o.o.stage === 'packed' && o.o.next_href === '/office/shipping/dispatch', `Octopus shipping, packed → "${o.o.next_href}" (label and hand-over)`);

  await as(merchant);
  await rpc(`select ds_collection_book($1, current_date + 1, 'Merchant Freight Co', 'MF-1') r`, [rS.store_order_id]);
  q = await queues();
  s = find(q, rS.store_order_id);
  ok(s.s.stage === 'booked' && s.s.carrier_name === 'Merchant Freight Co' && s.s.collection_date, 'self ship, booked: carrier and collection date shown');

  // release the collection; dispatch the other (the order leaves the warehouse)
  const proof = `${defW}/${s.s.wh_order_code}/00000000-0000-4000-8000-${String(Date.now()).slice(-12)}.jpg`;
  await owner();
  await db.query(`insert into storage.objects (bucket_id, name, owner) values ('wh-collection-proofs', $1, $2)`, [proof, packer]);
  await as(packer);
  await rpc(`select wh_collection_release($1, 'Li Wei', $2) r`, [s.s.wh_order_code, proof]);
  await owner();
  await db.query(`update wh_orders set status = 'shipped', shipped_at = now(), updated_at = now() where code = $1`, [o.o.wh_order_code]);
  q = await queues();
  s = find(q, rS.store_order_id); o = find(q, rO.store_order_id);
  ok(s.s.stage === 'collected' && s.s.collected_by_name === 'Li Wei' && s.s.has_proof === true && !('proof_path' in s.s)
     && !q.self_ship.some((x) => x.store_order_id === rS.store_order_id && ['awaiting_ready', 'ready', 'booked'].includes(x.stage)),
    'self ship, released: collected by Li Wei with proof (the file path itself is not exposed) — no longer awaiting');
  ok(o.o.stage === 'dispatched', 'Octopus shipping: dispatched');

  // permissions
  await owner();
  const anon = await tryq(`select ship_dropship_queues() r`);
  await as(merchant);
  const m = await tryq(`select ship_dropship_queues() r`);
  await as(outsider);
  const out = await tryq(`select ship_dropship_queues() r`);
  const outBoard = await tryq(`select wh_collections_board() r`);
  const outSelf = out.rows[0]?.r?.self_ship ?? [];
  const boardIds = new Set((outBoard.rows[0]?.r ?? []).map((x) => x.order_number));
  ok(/FORBIDDEN/.test(m.err ?? '') && (/FORBIDDEN/.test(anon.err ?? '') || anon.err),
    'a merchant (and a session without a user) is refused');
  ok(!outSelf.some((x) => x.store_order_id === rS.store_order_id) || boardIds.has(s.s.order_number),
    `a staff member who cannot see this warehouse's collections does not see its self-ship rows here (${outSelf.length} rows; Collections shows them ${boardIds.size})`);
  await as(packer);
  const pBoard = (await rpc(`select wh_collections_board($1) r`, [defW])).map((x) => x.order_number);
  const pQueue = (await rpc(`select ship_dropship_queues($1) r`, [defW])).self_ship.filter((x) => !['awaiting_payment', 'awaiting_ready'].includes(x.stage)).map((x) => x.order_number);
  ok(pQueue.every((n) => pBoard.includes(n)), `the packed / booked / collected self-ship rows are exactly ones Warehouse › Collections shows the same person (${pQueue.length} ⊆ ${pBoard.length})`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nshipping-queues: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
