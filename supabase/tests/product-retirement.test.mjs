// Product retirement lifecycle (migration 295) — DB checks. STAGING ONLY, one rolled-back transaction.
// Each rule shown failing as well as passing:
//  - archive with reserved stock → refused (also for the service role), message names orders + quantity;
//  - archive with on-hand stock → needs a typed reason; after archiving, on hand / reserved are exactly as before;
//  - archived → active refused; unarchive → draft + the checklist re-run, nothing published;
//  - pause / resume: paused sells 0, resume goes through the publish gate;
//  - bulk archive: archives the others, names the blocked one and why;
//  - delete: refused once the product has history, allowed for a product with none;
//  - return to supplier: needs an RMA, reduces on hand through ONE movement row, catalogue state untouched;
//  - write-off: needs a reason, waits for a second person, the raiser cannot approve it.
// Run: node --env-file=.env.staging supabase/tests/product-retirement.test.mjs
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

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = '20261101000295_product_retirement.sql'`)).n) {
    await db.query(fs.readFileSync('supabase/migrations/20261101000295_product_retirement.sql', 'utf8'));
    console.log('  (295 applied inside this transaction; rolled back at the end)');
  }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`ret-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `Ret ${tag}`, `${tag}@test.local`]);
    await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const admin = await mkUser('admin', 'admin');
  const sup1 = await mkUser('sup1', 'warehouse');
  const sup2 = await mkUser('sup2', 'warehouse');
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, 'FS-01', 'supervisor'), ($2, 'FS-01', 'supervisor')`, [sup1, sup2]);

  const mkProduct = async (title) => {
    const p = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status) values ($1, 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft') returning id, model_no`, [title]));
    const v = await one(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning id, item_id`, [p.id]);
    return { ...p, item: v.item_id, variant: v.id };
  };
  const stock = async (item) => one(`select on_hand_qty, reserved_qty from warehouse_stock where warehouse_id = 'FS-01' and item_id = $1`, [item]);
  const move = async (item, kind, qty, wo = null) => {
    await db.query(`select set_config('octopus.wh_internal', 'true', true), set_config('octopus.wh_order_id', $1, true)`, [wo ?? '']);
    await db.query(`select record_warehouse_stock_movement($1, $2, $3, 'retirement test', 'FS-01', null)`, [item, kind, qty]);
    await db.query(`select set_config('octopus.wh_internal', '', true), set_config('octopus.wh_order_id', '', true)`);
  };

  // A: 5 on hand, 2 reserved
  const A = await mkProduct('Retire A');
  await move(A.item, 'inbound', 5);
  const wo = '00000000-0000-4000-8000-' + String(Date.now()).slice(-12);
  await move(A.item, 'reserve', 2, wo);
  await as(admin);
  const blocked = await tryq(`update dropship_products set status = 'archived', archive_reason = 'x' where id = $1`, [A.id]);
  await owner();
  const blockedSvc = await tryq(`update dropship_products set status = 'archived', archive_reason = 'x' where id = $1`, [A.id]);
  ok(/ARCHIVE_BLOCKED: 2 unit\(s\) are reserved for 1 open order/.test(blocked.err ?? '') && /ARCHIVE_BLOCKED/.test(blockedSvc.err ?? ''),
    `archive with reserved stock is refused by the database, for staff and the service role alike ("${(blocked.err ?? '').slice(0, 110)}")`);

  await move(A.item, 'release', 2, wo);
  const before = await stock(A.item);
  await as(admin);
  const noReason = await tryq(`update dropship_products set status = 'archived' where id = $1`, [A.id]);
  const withReason = await tryq(`update dropship_products set status = 'archived', archive_reason = 'Discontinued by supplier' where id = $1`, [A.id]);
  await owner();
  const after = await stock(A.item);
  const row = await one(`select status, archive_reason, archived_by, archived_at from dropship_products where id = $1`, [A.id]);
  ok(/ARCHIVE_REASON_REQUIRED: 5 unit\(s\) are on hand/.test(noReason.err ?? '') && withReason.err === null && row.status === 'archived' && row.archive_reason === 'Discontinued by supplier' && row.archived_by === admin,
    'archive with on-hand stock needs a typed reason, which is stored with who and when');
  ok(after.on_hand_qty === before.on_hand_qty && after.reserved_qty === before.reserved_qty && after.on_hand_qty === 5,
    `after archiving, the stock is exactly as before: on hand ${before.on_hand_qty} → ${after.on_hand_qty} (still in Warehouse OS)`);

  await as(admin);
  const toActive = await tryq(`update dropship_products set status = 'active' where id = $1`, [A.id]);
  const unarch = await tryq(`select ds_unarchive_product($1) r`, [A.id]);
  await owner();
  ok(/UNARCHIVE_TO_DRAFT/.test(toActive.err ?? '') && unarch.rows[0]?.r.status === 'draft' && Array.isArray(unarch.rows[0]?.r.checklist?.blockers)
     && (await one(`select status from dropship_products where id = $1`, [A.id])).status === 'draft',
    `archived → active is refused; unarchive returns to draft with the checklist re-run (blockers: ${(unarch.rows[0]?.r.checklist?.blockers ?? []).length}), nothing published`);

  // pause / resume
  await db.query(`update dropship_products set status = 'active' where id = $1`, [A.id]);  // service role (gate is for signed-in staff)
  await as(admin);
  const pause = await tryq(`select ds_set_product_paused($1, true) r`, [A.id]);
  await owner();
  const sellPaused = (await one(`select ds_variant_sellable_qty($1) n`, [A.variant])).n;
  await as(admin);
  const resume = await tryq(`select ds_set_product_paused($1, false) r`, [A.id]);
  await owner();
  ok(pause.err === null && sellPaused === 0 && (pause.rows[0].r.status === 'paused'),
    'pause is one call with no reason; a paused product sells 0 (store listings go out of stock)');
  ok(/PUBLISH_BLOCKED/.test(resume.err ?? '') || resume.rows[0]?.r.status === 'active',
    `resume goes back through the publish gate (this test product is not publishable: "${(resume.err ?? 'resumed').slice(0, 70)}")`);

  // bulk: B reserved (blocked), C clean
  const B = await mkProduct('Retire B');
  await move(B.item, 'inbound', 1);
  const wo2 = '00000000-0000-4000-8000-' + String(Date.now() + 1).slice(-12);
  await move(B.item, 'reserve', 1, wo2);
  const C = await mkProduct('Retire C');
  await as(admin);
  const bulk = (await one(`select ds_archive_products($1::uuid[], 'bulk test') r`, [[B.id, C.id]])).r;
  await owner();
  const rb = bulk.find((x) => x.id === B.id);
  const rc = bulk.find((x) => x.id === C.id);
  ok(rb.result === 'skipped' && /reserved/.test(rb.reason) && rc.result === 'archived',
    `bulk archive archives the others and names the skipped one: ${rb.model_no} — "${rb.reason.slice(0, 80)}"`);

  // delete
  const delA = await tryq(`delete from dropship_products where id = $1`, [A.id]);
  const D = await mkProduct('Retire D');
  const delD = await tryq(`delete from dropship_products where id = $1`, [D.id]);
  ok(/DELETE_BLOCKED: .*stock movements/.test(delA.err ?? '') && delD.err === null,
    'hard delete is refused once a product has history (stock movements), allowed for a product with none');

  // disposal: return to supplier
  const statusBefore = (await one(`select status from dropship_products where id = $1`, [A.id])).status;
  const movBefore = Number((await one(`select count(*) n from warehouse_stock_movements where item_id = $1`, [A.item])).n);
  await as(sup1);
  const noRma = await tryq(`select wh_raise_disposal('returned_to_supplier', 'FS-01', $1, 1)`, [A.item]);
  const rts = await tryq(`select wh_raise_disposal('returned_to_supplier', 'FS-01', $1, 2, null, 'RMA-778', null, null, 'SF Express', 'SF123') r`, [A.item]);
  await owner();
  const sRts = await stock(A.item);
  const movAfter = Number((await one(`select count(*) n from warehouse_stock_movements where item_id = $1`, [A.item])).n);
  const rtsRow = await one(`select status, supplier_ref, carrier_name, tracking_ref, shipped_at, movement_id from wh_stock_disposals where id = $1`, [rts.rows[0]?.r.id]);
  const lastMov = await one(`select kind, qty, reason from warehouse_stock_movements where id = $1`, [rtsRow.movement_id]);
  ok(/RMA_REQUIRED/.test(noRma.err ?? '') && sRts.on_hand_qty === 3 && movAfter === movBefore + 1 && lastMov.kind === 'adjust_out' && lastMov.qty === 2
     && rtsRow.status === 'done' && rtsRow.supplier_ref === 'RMA-778' && rtsRow.tracking_ref === 'SF123' && !!rtsRow.shipped_at
     && (await one(`select status from dropship_products where id = $1`, [A.id])).status === statusBefore,
    `return to supplier needs an RMA; 2 units leave via ONE adjust_out movement (5 → 3) with the outbound record; catalogue state unchanged (${statusBefore})`);

  // disposal: write-off with two people
  await as(sup1);
  const noCode = await tryq(`select wh_raise_disposal('written_off', 'FS-01', $1, 1)`, [A.item]);
  const wo3 = (await one(`select wh_raise_disposal('written_off', 'FS-01', $1, 1, 'damaged', null, 'crushed carton') r`, [A.item])).r;
  const selfApprove = await tryq(`select wh_decide_disposal($1, true)`, [wo3.id]);
  await owner();
  const sPending = await stock(A.item);
  await as(sup2);
  const approve = await tryq(`select wh_decide_disposal($1, true) r`, [wo3.id]);
  await owner();
  const sDone = await stock(A.item);
  const woRow = await one(`select status, raised_by, approved_by, movement_id from wh_stock_disposals where id = $1`, [wo3.id]);
  const direct = await tryq(`update wh_stock_disposals set approved_by = raised_by where id = $1`, [wo3.id]);
  ok(/REASON_REQUIRED/.test(noCode.err ?? '') && wo3.status === 'pending' && sPending.on_hand_qty === 3 && /TWO_PERSON_REQUIRED/.test(selfApprove.err ?? ''),
    'a write-off needs a reason code, waits for approval with no stock change, and the raiser cannot approve it');
  ok(approve.err === null && sDone.on_hand_qty === 2 && woRow.status === 'done' && woRow.approved_by === sup2 && woRow.raised_by === sup1 && !!woRow.movement_id
     && /wh_disposals_two_person/.test(direct.err ?? ''),
    'a second supervisor approves → adjust_out 1 (3 → 2); the database refuses approver = raiser even by direct write');
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
