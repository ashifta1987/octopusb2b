// Stock flow PR 2 (migration 290) — blind counting on the existing screens + Receive stock helpers.
// STAGING ONLY, one rolled-back transaction. 289 / 290 are applied inside the transaction if staging doesn't have them.
//  1. wh_asn_detail: a receiver never gets the expected quantity, the count figures or the count notes; a supervisor gets
//     them only once the line is finished (blocked / accepted); received quantities of an accepted line stay visible.
//  2. wh_counts_board: the recount list has no expected and no first-count figure; blocked lots show figures only to a
//     supervisor.
//  3. wh_count_sheet: blind (no expected anywhere) and names the dropship product being counted.
//  4. wh_stock_item_search / wh_stock_notice_owners: receivers yes, packers and customers no; Octopus = Fast ship
//     variants only; a client = its own SKUs only.
// Run: node --env-file=.env.staging supabase/tests/stock-flow-receive.test.mjs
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
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid, aal = 'aal2', role = 'authenticated') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role, aal } : { role })]);
  await db.query(`set local role ${role}`);
};
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const applied = async (name) => Number((await one(`select count(*) n from _migrations where name = $1`, [name])).n) === 1;

try {
  await db.query('begin');
  for (const m of ['20261101000289_stock_flow.sql', '20261101000290_stock_flow_receive.sql']) {
    if (!(await applied(m))) {
      await db.query(fs.readFileSync(`supabase/migrations/${m}`, 'utf8'));
      console.log(`  (${m} not applied on staging — applied inside this transaction; rolled back at the end)`);
    }
  }
  const mkUser = async (tag, role = null) => {
    const e = `sfr-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [e])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do update set email = excluded.email, full_name = excluded.full_name`, [id, `SFR ${tag}`, e]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const sup = await mkUser('sup', 'warehouse');
  const recv1 = await mkUser('recv1', 'warehouse');
  const recv2 = await mkUser('recv2', 'warehouse');
  const packer = await mkUser('packer', 'warehouse');
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, 'FS-01', 'supervisor'), ($2, 'FS-01', 'receiver'), ($3, 'FS-01', 'receiver'), ($4, 'FS-01', 'packer')`, [sup, recv1, recv2, packer]);
  const org = (await one(`insert into organizations(name, country, is_seed) values ('SFR client', 'AE', true) returning id`)).id;
  const cust = await mkUser('cust');
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, cust]);
  await db.query(`insert into wh_clients(org_id, plan_code, preferred_warehouse) values ($1, 'standard', 'FS-01')`, [org]);
  await as(cust, 'aal1');
  const sku = (await one(`select wh_save_client_sku($1, null, 'SFR-LAMP', 'Test lamp', '6900000000017', 450, false, false) id`, [org])).id;
  await owner();
  const V1 = await one(`select v.item_id, v.model_no from dropship_variants v where v.model_no = 'DS-000002-01'`);
  const today = (await one(`select (now() at time zone 'Asia/Shanghai')::date::text d`)).d;

  // a notice with two lines: line A will match (accepted), line B will differ twice (blocked)
  await as(recv1);
  const n = (await one(`select wh_staff_create_asn('FS-01', null, 'PO-SFR-1', $1::date, $2::jsonb) r`, [today, JSON.stringify([{ item_id: V1.item_id, qty: 10, cartons: 1 }])])).r;
  await owner();
  const V2 = await one(`select item_id from dropship_variants where model_no = 'DS-000002-02'`);
  await db.query(`insert into wh_asn_lines (asn_id, item_id, expected_qty) values ($1, $2, 7)`, [n.id, V2.item_id]);
  await db.query(`update wh_asns set status = 'arrived' where id = $1`, [n.id]);
  const lineA = (await one(`select id from wh_asn_lines where asn_id = $1 and item_id = $2`, [n.id, V1.item_id])).id;
  const lineB = (await one(`select id from wh_asn_lines where asn_id = $1 and item_id = $2`, [n.id, V2.item_id])).id;

  const detailAs = async (uid) => { await as(uid); const d = (await one(`select wh_asn_detail($1) d`, [n.code])).d; await owner(); return d; };
  const lineOf = (d, id) => d.lines.find((l) => l.id === id);

  // before any count: nobody sees expected
  const d0r = await detailAs(recv2);
  const d0s = await detailAs(sup);
  ok(d0r.lines.every((l) => l.expected === null) && d0s.lines.every((l) => l.expected === null),
    'before counting: neither a receiver nor a supervisor gets the expected quantity from wh_asn_detail');

  // pass 1 on both lines by recv1 (A matches, B differs)
  await as(recv1);
  await db.query(`select wh_count_line($1, 10, 0, 'all fine')`, [lineA]);
  await db.query(`select wh_count_line($1, 5, 0, 'short by 2 I think')`, [lineB]);
  await owner();
  const d1r = await detailAs(recv2);
  const bR = lineOf(d1r, lineB);
  ok(bR.expected === null && bR.counts[0].good === null && bR.counts[0].damaged === null && bR.counts[0].note === null && bR.counts[0].by === recv1 && !!bR.counts[0].at,
    'recount pending: the recounter gets no expected, no first-count figure and no note — only who counted and when');
  const aR = lineOf(d1r, lineA);
  ok(aR.status === 'accepted' && aR.good === 10 && aR.lot?.qty === 10 && aR.expected === null,
    'an accepted line shows the received quantity and lot quantity (stock on hand), still not "expected"');
  await as(recv2);
  const board = (await one(`select wh_counts_board('FS-01') b`)).b;
  const sheet = (await one(`select wh_count_sheet($1) s`, [n.code])).s;
  await owner();
  const rc = board.recount.find((r) => r.line_id === lineB);
  ok(rc && rc.expected === null && rc.pass1.good === null && rc.pass1.damaged === null && rc.pass1.by === recv1,
    'counts board recount list: no expected, no first-count figure');
  const sheetLine = sheet.lines.find((l) => l.id === lineA);
  ok(!/expected/i.test(JSON.stringify(sheet.lines)) && sheetLine.product?.model_no === 'DS-000002-01',
    `blind count sheet has no expected anywhere and names the product (${sheetLine.product?.model_no} · ${sheetLine.product?.title})`);

  // pass 2 on B by recv2 → blocked
  await as(recv2);
  await db.query(`select wh_count_line($1, 6, 0, null)`, [lineB]);
  await owner();
  const d2r = await detailAs(recv1);
  const d2s = await detailAs(sup);
  const bS = lineOf(d2s, lineB);
  ok(lineOf(d2r, lineB).expected === null && lineOf(d2r, lineB).counts.every((c) => c.good === null),
    'blocked line: a receiver still sees no figures');
  ok(bS.expected === 7 && bS.figures_visible === true && bS.counts.map((c) => c.good).join(',') === '5,6' && bS.counts[0].note === 'short by 2 I think',
    'blocked line: the supervisor sees expected 7 and both counts (5, 6) with notes — after both counts are in');
  await as(sup);
  const bSup = (await one(`select wh_counts_board('FS-01') b`)).b.blocked.find((b) => b.asn_code === n.code);
  await as(recv1);
  const bRecv = (await one(`select wh_counts_board('FS-01') b`)).b.blocked.find((b) => b.asn_code === n.code);
  await owner();
  ok(bSup?.expected === 7 && bSup.qty === 6 && bSup.can_approve && bRecv?.expected === null && bRecv.qty === null && bRecv.counts.every((c) => c.good === null),
    'counts board blocked lots: figures for the supervisor, none for a receiver');

  // search + owners
  await as(recv1);
  const octo = (await one(`select wh_stock_item_search(null, 'DS-000002') r`)).r;
  const client = (await one(`select wh_stock_item_search($1, 'lamp') r`, [org])).r;
  const byBarcode = (await one(`select wh_stock_item_search($1, '6900000000017') r`, [org])).r;
  const short = (await one(`select wh_stock_item_search(null, 'D') r`)).r;
  const owners = (await one(`select wh_stock_notice_owners() r`)).r;
  const notClient = await tryq(`select wh_stock_item_search($1, 'x1')`, ['00000000-0000-0000-0000-000000000000']);
  await as(packer);
  const packerSearch = await tryq(`select wh_stock_item_search(null, 'DS-000002')`);
  await as(cust, 'aal1');
  const custSearch = await tryq(`select wh_stock_item_search(null, 'DS-000002')`);
  const custOwners = await tryq(`select wh_stock_notice_owners()`);
  await owner();
  const fastOnly = (await one(`select bool_and(p.fulfilment_type = 'fast_ship') ok from dropship_variants v join dropship_products p on p.id = v.product_id where v.item_id = any($1::uuid[])`,
    [octo.map((h) => h.item_id)])).ok;
  ok(octo.length >= 2 && octo.some((h) => h.model_no === 'DS-000002-01') && fastOnly && octo.every((h) => h.sku_id === null),
    `Octopus search returns Fast ship variants only (${octo.map((h) => h.model_no).join(', ')})`);
  ok(client.length === 1 && client[0].sku_id === sku && byBarcode.length === 1 && short.length === 0 && /NOT_A_CLIENT/.test(notClient.err ?? ''),
    'client search returns only that client\'s SKUs (by name or exact barcode); 1-letter searches return nothing; a non-client is refused');
  ok(owners.some((o) => o.org_id === org) && /FORBIDDEN/.test(packerSearch.err ?? '') && /FORBIDDEN/.test(custSearch.err ?? '') && /FORBIDDEN/.test(custOwners.err ?? ''),
    'receivers get the search and the client list; packers and customers are refused');
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
