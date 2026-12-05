// Stock quantity flow (migration 289) — DB checks. STAGING ONLY, one rolled-back transaction: nothing is kept.
// If 289 isn't applied on staging yet, it is applied INSIDE the transaction and rolled back with everything else.
// Every rule is shown FAILING, not just the happy path:
//  1. Ledgers: UPDATE / DELETE / TRUNCATE / INSERT on warehouse_stock_movements, warehouse_stock and wh_location_moves
//     are refused for service_role and authenticated (grants) and for the table owner (triggers). Direct UPDATE of
//     on_hand fails.
//  2. Receive 10 units of DS-000002-01 end to end: staff notice (no movement) → blind count sheet (no expected qty) →
//     count 10 → released lot + inbound movement → dashboard +10 and the dropship variant +10.
//  3. Variance: the same person can't recount; a blocked lot writes no stock; neither the pass-1 nor the pass-2
//     counter can approve (function AND database CHECK); a different supervisor can.
//  4. Putaway: blocked bin refused (function, wh_bin_stock trigger, wh_location_moves trigger); the move nets to zero.
//  5. Stock counts: reason required (function + NOT NULL); system qty server-side; one pending per item; merchants see 0
//     while pending; the submitter can't approve (function + CHECK); stale counts and bin shortfalls refused; approval
//     posts adjust_out.
//  6. Merchant payload (DS-007): labels only {stock_status, stock_tracked}, never sellable_qty; buffer applied for staff; private helper not callable.
// Run: node --env-file=.env.staging supabase/tests/stock-flow.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
  console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
  process.exit(1);
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid, aal = 'aal2', role = 'authenticated') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role, aal } : { role })]);
  await db.query(`set local role ${role}`);
};
const asService = () => as(null, 'aal1', 'service_role');
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const MIG = '20261101000289_stock_flow.sql';
const MIG_311 = '20261101000311_sec_definer_hardening.sql';

try {
  await db.query('begin');
  if (!(await one(`select to_regclass('public.wh_stock_counts') r`)).r) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log(`  (289 not applied on staging — applied inside this transaction; rolled back at the end)`);
  }
  if (!(await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_311])).n && fs.existsSync(`supabase/migrations/${MIG_311}`)) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG_311}`, 'utf8'));
  }

  const mkUser = async (tag, role = null) => {
    const e = `stockflow-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [e])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do update set email = excluded.email, full_name = excluded.full_name`, [id, `Stock ${tag}`, e]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const sup1 = await mkUser('sup1', 'warehouse');
  const admin = await mkUser('admin', 'admin');
  const sup2 = await mkUser('sup2', 'warehouse');
  const recv1 = await mkUser('recv1', 'warehouse');
  const recv2 = await mkUser('recv2', 'warehouse');
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, 'FS-01', 'supervisor'), ($2, 'FS-01', 'supervisor'),
    ($3, 'FS-01', 'receiver'), ($4, 'FS-01', 'receiver')`, [sup1, sup2, recv1, recv2]);
  const org = (await one(`insert into organizations(name, country, is_seed) values ('Stock-flow merchant', 'AE', true) returning id`)).id;
  const merchant = await mkUser('merchant');
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services(org_id, service, status, division_id) values ($1, 'dropship', 'on', division_id_of('DS')) on conflict (org_id, service) do update set status = 'on'`, [org]);

  const V1 = await one(`select v.id, v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id where v.model_no = 'DS-000002-01' and p.fulfilment_type = 'fast_ship'`);
  if (!V1) throw new Error('staging fixture DS-000002-01 (fast ship) missing');
  const today = (await one(`select (now() at time zone (select timezone from warehouses where code = 'FS-01'))::date::text d`)).d;
  const onHand = async (item) => Number((await one(`select coalesce((select on_hand_qty from warehouse_stock where warehouse_id = 'FS-01' and item_id = $1), 0) n`, [item])).n);
  const moves = async (item) => Number((await one(`select count(*) n from warehouse_stock_movements where item_id = $1`, [item])).n);

  // ── 1. ledgers ──
  const someMove = (await one(`select id from warehouse_stock_movements where item_id = $1 limit 1`, [V1.item_id])).id;
  await asService();
  const svcUpd = await tryq(`update warehouse_stock_movements set reason = 'x' where id = $1`, [someMove]);
  const svcDel = await tryq(`delete from warehouse_stock_movements where id = $1`, [someMove]);
  const svcTrunc = await tryq(`truncate warehouse_stock_movements`);
  const svcIns = await tryq(`insert into warehouse_stock_movements (warehouse_id, item_id, kind, qty, on_hand_delta, reserved_delta, reason) values ('FS-01', $1, 'inbound', 5, 5, 0, 'x')`, [V1.item_id]);
  const svcOnHand = await tryq(`update warehouse_stock set on_hand_qty = 999 where warehouse_id = 'FS-01' and item_id = $1`, [V1.item_id]);
  const svcMovesTrunc = await tryq(`truncate wh_location_moves`);
  const svcMovesUpd = await tryq(`update wh_location_moves set qty = 1`);
  await as(sup1);
  const staffOnHand = await tryq(`update warehouse_stock set on_hand_qty = 999 where warehouse_id = 'FS-01' and item_id = $1`, [V1.item_id]);
  await owner();
  const ownUpd = await tryq(`update warehouse_stock_movements set reason = 'x' where id = $1`, [someMove]);
  const ownTrunc = await tryq(`truncate warehouse_stock_movements`);
  const ownOnHand = await tryq(`update warehouse_stock set on_hand_qty = 999 where warehouse_id = 'FS-01' and item_id = $1`, [V1.item_id]);
  const ownStockTrunc = await tryq(`truncate warehouse_stock`);
  const ownMovesTrunc = await tryq(`truncate wh_location_moves`);
  const denied = (r) => /permission denied/.test(r.err ?? '');
  ok(denied(svcUpd) && denied(svcDel) && denied(svcTrunc) && denied(svcIns),
    `service_role can't UPDATE / DELETE / TRUNCATE / INSERT the movement ledger (${[svcUpd, svcDel, svcTrunc, svcIns].map((r) => r.err?.slice(0, 40)).join(' | ')})`);
  ok(denied(svcMovesTrunc) && denied(svcMovesUpd), 'service_role can\'t TRUNCATE / UPDATE wh_location_moves');
  ok(/STOCK_MOVEMENT_APPEND_ONLY/.test(ownUpd.err ?? '') && /STOCK_LEDGER_APPEND_ONLY|cannot truncate/.test(ownTrunc.err ?? '') && /STOCK_LEDGER_APPEND_ONLY|cannot truncate/.test(ownStockTrunc.err ?? '') &&
     /STOCK_LEDGER_APPEND_ONLY/.test(ownMovesTrunc.err ?? ''),
    `even the table owner can't UPDATE or TRUNCATE the ledgers / balance (${[ownTrunc, ownStockTrunc, ownMovesTrunc].map((r) => r.err?.slice(0, 50)).join(' | ')})`);
  ok(denied(svcOnHand) && denied(staffOnHand) && /DIRECT_STOCK_WRITE_BLOCKED/.test(ownOnHand.err ?? ''),
    'a direct UPDATE of on_hand fails at the database: service_role and staff (no grant), owner (DIRECT_STOCK_WRITE_BLOCKED)');

  // ── 2. receive 10 units end to end ──
  await as(sup1);
  const dashBefore = Number((await one(`select (wh_dashboard('FS-01') ->> 'units_on_hand')::int n`)).n);
  const varBefore = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await owner();
  const movesBefore = await moves(V1.item_id);
  await as(recv1);
  const n1 = (await one(`select wh_staff_create_asn('FS-01', null, 'PO-TEST-0001', $1::date, $2::jsonb) r`,
    [today, JSON.stringify([{ item_id: V1.item_id, qty: 10, cartons: 2 }])])).r;
  const noLines = await tryq(`select wh_staff_create_asn('FS-01', null, null, $1::date, '[]'::jsonb)`, [today]);
  const badCartons = await tryq(`select wh_staff_create_asn('FS-01', null, null, $1::date, $2::jsonb)`, [today, JSON.stringify([{ item_id: V1.item_id, qty: 1, cartons: 'two' }])]);
  await as(merchant);
  const merchantCreate = await tryq(`select wh_staff_create_asn('FS-01', null, null, $1::date, $2::jsonb)`, [today, JSON.stringify([{ item_id: V1.item_id, qty: 1, cartons: 1 }])]);
  await owner();
  const asn1 = await one(`select a.*, (select json_agg(l) from wh_asn_lines l where l.asn_id = a.id) lines from wh_asns a where a.id = $1`, [n1.id]);
  const movesAfterNotice = await moves(V1.item_id);
  if (process.env.DEBUG) console.log(JSON.stringify(asn1), movesBefore, movesAfterNotice);
  ok(asn1.status === 'submitted' && asn1.source === 'sourcing' && asn1.org_id === null && asn1.supplier_ref === 'PO-TEST-0001' && asn1.cartons === 2 &&
     asn1.lines.length === 1 && asn1.lines[0].expected_qty === 10 && asn1.lines[0].cartons === 2 && movesAfterNotice === movesBefore,
    `staff notice ${asn1.code}: status submitted (= coming in), Octopus stock, supplier ref + cartons kept, and NO movement written`);
  ok(/NO_LINES/.test(noLines.err ?? '') && /INVALID_CARTONS/.test(badCartons.err ?? '') && /FORBIDDEN/.test(merchantCreate.err ?? ''),
    'refused: a notice without lines, non-numeric cartons, a non-staff user');

  await db.query(`update wh_asns set status = 'arrived' where id = $1`, [n1.id]);
  await as(recv1);
  const sheet = (await one(`select wh_count_sheet($1) s`, [asn1.code])).s;
  const sheetText = JSON.stringify(sheet.lines);
  ok(sheet.lines.length === 1 && !/expected/i.test(sheetText) && !/"(good|damaged|qty|qty_good)"/.test(sheetText) && sheet.lines[0].needs === 'count' && sheet.asn.supplier_ref === 'PO-TEST-0001',
    `blind count sheet: no expected quantity (or any count figure) in the data — ${sheetText.slice(0, 160)}…`);
  const c1 = (await one(`select wh_count_line($1, 10, 0, null) r`, [asn1.lines[0].id])).r;
  await owner();
  const lot1 = await one(`select * from wh_lots where asn_line_id = $1`, [asn1.lines[0].id]);
  await as(sup1);
  const dashAfter = Number((await one(`select (wh_dashboard('FS-01') ->> 'units_on_hand')::int n`)).n);
  const varAfter = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await owner();
  const inbound = await one(`select kind, qty, actor_id from warehouse_stock_movements where item_id = $1 order by created_at desc limit 1`, [V1.item_id]);
  ok(c1.result === 'accepted' && lot1.status === 'released' && lot1.counted_by === recv1 && lot1.recounted_by === null && !!lot1.counted_at,
    `count 10 = expected → lot ${lot1.lot_code} released, counted_by = the counter, counted_at set`);
  ok(dashAfter === dashBefore + 10 && varAfter.on_hand_qty === varBefore.on_hand_qty + 10 && inbound.kind === 'inbound' && inbound.qty === 10 && inbound.actor_id === recv1,
    `received 10 units: dashboard ${dashBefore} → ${dashAfter}, DS-000002-01 on hand ${varBefore.on_hand_qty} → ${varAfter.on_hand_qty} (one inbound movement by the counter)`);

  // ── 3. variance, recount, two-person approval ──
  await as(recv1);
  const n2 = (await one(`select wh_staff_create_asn('FS-01', null, 'PO-TEST-0002', $1::date, $2::jsonb) r`, [today, JSON.stringify([{ item_id: V1.item_id, qty: 10, cartons: 1 }])])).r;
  await owner();
  await db.query(`update wh_asns set status = 'arrived' where id = $1`, [n2.id]);
  const line2 = (await one(`select id from wh_asn_lines where asn_id = $1`, [n2.id])).id;
  const movesMid = await moves(V1.item_id);
  await as(sup2);
  const p1 = (await one(`select wh_count_line($1, 8, 0, null) r`, [line2])).r;
  const sameAgain = await tryq(`select wh_count_line($1, 8, 0, null)`, [line2]);
  await as(recv1);
  const p2 = (await one(`select wh_count_line($1, 9, 0, null) r`, [line2])).r;
  await owner();
  const lot2 = await one(`select * from wh_lots where asn_line_id = $1`, [line2]);
  ok(p1.result === 'recount' && /SECOND_COUNTER_REQUIRED/.test(sameAgain.err ?? '') && p2.result === 'blocked' && lot2.status === 'blocked' &&
     lot2.counted_by === sup2 && lot2.recounted_by === recv1 && (await moves(V1.item_id)) === movesMid,
    'variance: 8 then 9 against 10 → blocked lot, no stock written; the same person can\'t recount; lot records both counters');
  await as(sup2);
  const pass1Approves = await tryq(`select wh_approve_lot($1, 9, 'recount agreed')`, [lot2.id]);
  await as(recv1);
  const receiverApproves = await tryq(`select wh_approve_lot($1, 9, 'recount agreed')`, [lot2.id]);
  await owner();
  const chkApprover = await tryq(`update wh_lots set approved_by = counted_by, approve_reason = 'x' where id = $1`, [lot2.id]);
  const chkApprover2 = await tryq(`update wh_lots set approved_by = recounted_by, approve_reason = 'x' where id = $1`, [lot2.id]);
  const chkRecount = await tryq(`update wh_lots set recounted_by = counted_by where id = $1`, [lot2.id]);
  ok(/TWO_PERSON_REQUIRED/.test(pass1Approves.err ?? '') && /FORBIDDEN/.test(receiverApproves.err ?? ''),
    'the PASS-1 counter can\'t approve the variance (was allowed before 289); a receiver can\'t approve at all');
  ok(/wh_lots_approver_independent/.test(chkApprover.err ?? '') && /wh_lots_approver_independent/.test(chkApprover2.err ?? '') && /wh_lots_recount_independent/.test(chkRecount.err ?? ''),
    'database CHECKs: approved_by can\'t be either counter; recounted_by can\'t equal counted_by');
  await as(sup1);
  const appr = (await one(`select wh_approve_lot($1, 9, 'recount agreed') r`, [lot2.id])).r;
  await owner();
  ok(appr.qty === 9 && (await onHand(V1.item_id)) === varBefore.on_hand_qty + 19, 'a supervisor who didn\'t count approves 9 → +9 on hand');

  // ── 4. putaway and blocked bins ──
  const tag = String(Math.floor(Math.random() * 90) + 10);
  const binOk = (await one(`insert into wh_bins (warehouse_code, code, status) values ('FS-01', $1, 'active') returning id`, [`SFA-${tag}-91`])).id;
  const binBlk = (await one(`insert into wh_bins (warehouse_code, code, status, block_reason) values ('FS-01', $1, 'blocked', 'Leaking roof') returning id`, [`SFB-${tag}-92`])).id;
  const ohBeforePut = await onHand(V1.item_id);
  await as(recv1);
  const putBlocked = await tryq(`select wh_putaway($1, $2, 1)`, [lot1.id, binBlk]);
  const put = (await one(`select wh_putaway($1, $2, 4) r`, [lot1.id, binOk])).r;
  await owner();
  const trgBinStock = await tryq(`insert into wh_bin_stock (warehouse_code, bin_id, item_id, lot_id, qty) values ('FS-01', $1, $2, $3, 1)`, [binBlk, V1.item_id, lot1.id]);
  const trgMove = await tryq(`insert into wh_location_moves (warehouse_code, kind, item_id, lot_id, to_bin, qty) values ('FS-01', 'putaway', $1, $2, $3, 1)`, [V1.item_id, lot1.id, binBlk]);
  const trgRebin = await tryq(`update wh_bin_stock set bin_id = $1 where bin_id = $2`, [binBlk, binOk]);
  await db.query(`update wh_bins set status = 'blocked', block_reason = 'Inspection' where id = $1`, [binOk]);
  const takeOut = await tryq(`update wh_bin_stock set qty = qty - 1 where bin_id = $1`, [binOk]);
  const moveRow = (await one(`select id from wh_location_moves where lot_id = $1`, [lot1.id])).id;
  const delMove = await tryq(`delete from wh_location_moves where id = $1`, [moveRow]);
  const updMove = await tryq(`update wh_location_moves set qty = 99 where id = $1`, [moveRow]);
  ok(/BIN_BLOCKED: .*Leaking roof/.test(putBlocked.err ?? '') && /BIN_BLOCKED: .*Leaking roof/.test(trgBinStock.err ?? '') &&
     /BIN_BLOCKED/.test(trgMove.err ?? '') && /BIN_BLOCKED/.test(trgRebin.err ?? ''),
    'blocked bin refused with its reason: by wh_putaway, and at the database for wh_bin_stock (new row / moved row) and wh_location_moves');
  ok(put.qty === 4 && (await onHand(V1.item_id)) === ohBeforePut && takeOut.err === null,
    'putaway moved 4 units into a bin and on hand did not change (the move nets to zero); taking units OUT of a blocked bin is allowed');
  // the one exception: wipe_demo_data() removes demo / test companies' placement history before their lots
  const seedLot = (await one(`insert into wh_lots (warehouse_code, item_id, org_id, qty, status) values ('FS-01', $1, $2, 1, 'released') returning id`, [V1.item_id, org])).id;
  const seedMove = (await one(`insert into wh_location_moves (warehouse_code, kind, item_id, lot_id, to_bin, qty) values ('FS-01', 'putaway', $1, $2, null, 1) returning id`, [V1.item_id, seedLot])).id;
  const delSeed = await tryq(`delete from wh_location_moves where id = $1`, [seedMove]);
  ok(/LOCATION_MOVE_APPEND_ONLY/.test(delMove.err ?? '') && /LOCATION_MOVE_APPEND_ONLY/.test(updMove.err ?? '') && delSeed.err === null,
    'placement history can\'t be updated or deleted — except a demo / test company\'s rows, which wipe_demo_data() deletes');

  // ── 5. stock counts ──
  const oh = await onHand(V1.item_id);
  const placed = Number((await one(`select coalesce(sum(qty), 0) n from wh_bin_stock where item_id = $1 and warehouse_code = 'FS-01'`, [V1.item_id])).n);
  const item2 = (await one(`select item_id from dropship_variants where model_no = 'DS-000002-02'`)).item_id;
  await as(recv1);
  const noReason = await tryq(`select wh_submit_stock_count('FS-01', $1, $2, null)`, [V1.item_id, oh - 2]);
  const badReason = await tryq(`select wh_submit_stock_count('FS-01', $1, $2, 'because')`, [V1.item_id, oh - 2]);
  const same = await tryq(`select wh_submit_stock_count('FS-01', $1, $2, 'miscount')`, [V1.item_id, oh]);
  const sc1 = (await one(`select wh_submit_stock_count('FS-01', $1, $2, 'damaged', 'two crushed') r`, [V1.item_id, oh - 2])).r;
  const dup = await tryq(`select wh_submit_stock_count('FS-01', $1, $2, 'lost')`, [V1.item_id, oh - 3]);
  await owner();
  const nullReason = await tryq(`insert into wh_stock_counts (warehouse_code, item_id, system_qty, counted_qty, reason_code, counted_by) values ('FS-01', $1, 1, 2, null, $2)`, [V1.item_id, recv1]);
  ok(/REASON_REQUIRED/.test(noReason.err ?? '') && /INVALID_REASON/.test(badReason.err ?? '') && /null value in column "reason_code"/.test(nullReason.err ?? ''),
    'a stock count without a reason is refused — by the function and by the NOT NULL column');
  ok(sc1.system_qty === oh && sc1.difference === -2 && /NO_DIFFERENCE/.test(same.err ?? '') && /COUNT_PENDING/.test(dup.err ?? ''),
    `${sc1.code}: system qty ${oh} read server-side, difference −2; a no-difference count and a second pending count are refused`);
  await as(merchant, 'aal1');
  const pendingView = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await as(sup1);
  const pendingStaff = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await as(recv1);
  const recvApproves = await tryq(`select wh_approve_stock_count($1, true)`, [sc1.id]);
  await as(sup1);
  const ownSub = (await one(`select wh_submit_stock_count('FS-01', $1, 1, 'found') r`, [item2])).r;
  const ownApprove = await tryq(`select wh_approve_stock_count($1, true)`, [ownSub.id]);
  await owner();
  const chkCount = await tryq(`update wh_stock_counts set status = 'rejected', rejected_by = counted_by, rejected_at = now() where id = $1`, [ownSub.id]);
  const chkCountA = await tryq(`update wh_stock_counts set approved_by = counted_by where id = $1`, [ownSub.id]);
  ok(!('sellable_qty' in pendingView) && pendingView.stock_status === 'out' && pendingStaff.sellable_qty === 0 && pendingStaff.count_pending === true,
    'while the count is pending, staff see sellable_qty = 0 and merchants see out of stock (no sellable_qty)');
  ok(/FORBIDDEN/.test(recvApproves.err ?? '') && /TWO_PERSON_REQUIRED/.test(ownApprove.err ?? '') &&
     /wh_stock_counts_rejecter_independent/.test(chkCount.err ?? '') && /wh_stock_counts_(approver_independent|decided)/.test(chkCountA.err ?? ''),
    'the submitter can\'t approve their own count — API (TWO_PERSON_REQUIRED) and database CHECK; a receiver can\'t approve at all');
  await as(sup1);
  const ap = (await one(`select wh_approve_stock_count($1, true, 'checked') r`, [sc1.id])).r;
  await owner();
  const adj = await one(`select kind, qty, on_hand_delta from warehouse_stock_movements where id = $1`, [ap.movement_id]);
  const scRow = await one(`select status, approved_by from wh_stock_counts where id = $1`, [sc1.id]);
  ok(adj.kind === 'adjust_out' && adj.qty === 2 && (await onHand(V1.item_id)) === oh - 2 && scRow.status === 'approved' && scRow.approved_by === sup1,
    `a different supervisor approves → adjust_out 2 appended, on hand ${oh} → ${oh - 2}`);

  await as(recv1);
  const short = (await one(`select wh_submit_stock_count('FS-01', $1, $2, 'lost') r`, [V1.item_id, placed - 1])).r;
  await as(sup1);
  const shortApprove = await tryq(`select wh_approve_stock_count($1, true)`, [short.id]);
  await as(sup2);
  const rej = (await one(`select wh_approve_stock_count($1, false, 'recount the bins') r`, [short.id])).r;
  await as(recv1);
  const stale = (await one(`select wh_submit_stock_count('FS-01', $1, $2, 'found') r`, [V1.item_id, oh + 5])).r;
  await owner();
  await db.query(`select set_config('octopus.wh_internal', '', true)`);
  await db.query(`select record_warehouse_stock_movement($1, 'adjust_in', 1, 'test: stock moved after the count', 'FS-01', null)`, [V1.item_id]);
  await as(sup1);
  const staleApprove = await tryq(`select wh_approve_stock_count($1, true)`, [stale.id]);
  ok(/PLACEMENT_EXCEEDS_ON_HAND/.test(shortApprove.err ?? '') && rej.status === 'rejected' && /STALE_COUNT/.test(staleApprove.err ?? ''),
    'refused: a correction below the units recorded in bins, and a count made before stock moved (stale); a rejection writes nothing');

  // ── 6. merchant payload (DS-007: labels only for merchants; staff still see exact buffer math) ──
  await owner();
  await db.query(`update wh_stock_counts set status = 'rejected', rejected_by = $2, rejected_at = now() where id = $1`, [stale.id, sup2]);
  const avail = Number((await one(`select on_hand_qty - reserved_qty n from warehouse_stock where warehouse_id = 'FS-01' and item_id = $1`, [V1.item_id])).n);
  const partnerVar = (await one(`select v.id from dropship_variants v join dropship_products p on p.id = v.product_id where p.fulfilment_type = 'extended_catalog' and p.status = 'active' and p.visible_to_org_id is null limit 1`))?.id;
  await as(merchant, 'aal1');
  const m0 = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await as(admin);
  const s0 = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await owner();
  await db.query(`update dropship_variants set buffer_qty = $2 where id = $1`, [V1.id, avail - 5]);
  await as(merchant, 'aal1');
  const m5 = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await as(admin);
  const s5 = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await owner();
  await db.query(`update dropship_variants set buffer_qty = $2 where id = $1`, [V1.id, avail]);
  await as(merchant, 'aal1');
  const mOut = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  const mPartner = partnerVar ? (await one(`select get_dropship_variant_stock($1) s`, [partnerVar])).s : null;
  const privateFn = await tryq(`select ds_variant_sellable_qty($1)`, [V1.id]);
  const viewRows = await all(`select * from variant_stock where variant_id = $1`, [V1.id]);
  await as(admin);
  const sOut = (await one(`select get_dropship_variant_stock($1) s`, [V1.id])).s;
  await as(null, 'aal1', 'anon');
  const anonView = await tryq(`select * from variant_stock limit 1`);
  await as(admin);
  const staffView = await all(`select * from variant_stock where variant_id = $1 and warehouse_code = 'FS-01'`, [V1.id]);
  await owner();
  const ALLOWED = ['stock_status', 'stock_tracked'];
  const FORBIDDEN = /mode|fulfil|supplier|warehouse|bin|lot|location|on_hand|reserved|available|buffer|stock_qty|sellable_qty/i;
  const clean = (o) => !!o && Object.keys(o).every((k) => ALLOWED.includes(k)) && !Object.keys(o).some((k) => FORBIDDEN.test(k));
  ok(clean(m0) && clean(m5) && clean(mOut) && (mPartner === null || clean(mPartner)) && !('sellable_qty' in m0),
    `merchant payload is label-only (no sellable_qty): ${JSON.stringify(m0)}${mPartner ? ` · partner ${JSON.stringify(mPartner)}` : ''}`);
  ok(s0.sellable_qty === avail && s5.sellable_qty === 5 && m5.stock_status === 'low' && sOut.sellable_qty === 0 && mOut.stock_status === 'out',
    `buffer applied: staff sees available ${avail} → buffer ${avail - 5} shows 5 (low) → ${sOut.sellable_qty} (out); merchant sees labels (${m0.stock_status} → ${m5.stock_status} → ${mOut.stock_status})`);
  ok(denied(privateFn) && viewRows.length === 0 && denied(anonView) && staffView.length === 1 && staffView[0].available === avail,
    `merchants can't call the private helper or read variant_stock; anon is refused; staff read the view (${[privateFn.err?.slice(0, 40), viewRows.length, anonView.err?.slice(0, 40), staffView.length, staffView[0]?.available].join(' | ')})`);

  await as(merchant, 'aal1');
  const supRefHidden = await tryq(`select supplier_ref from wh_asns limit 1`);
  await owner();
  ok(denied(supRefHidden), 'customers can\'t read wh_asns.supplier_ref (column-level grants)');
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
