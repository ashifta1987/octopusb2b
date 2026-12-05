// Phase 0A · WH-001 — direct inbound / adjust_in / adjust_out via record_warehouse_stock_movement must be refused
// for authenticated callers (including admin and 3PL staff), preserving wh_* internal flows and service_role.
// STAGING ONLY, one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-wh001-direct-stock.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const now = () => Math.floor(Date.now() / 1000);
const as = async (uid, aal = 'aal2', role = 'authenticated') => {
  await db.query('reset role');
  const claims = uid
    ? { sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: now() }] }
    : { role };
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
  await db.query(`set local role ${role}`);
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const mkUser = async (tag, role = null) => {
  const email = `sec0a-wh001-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `WH001 ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

const MIG_BASENAME = fs.readdirSync('supabase/migrations').find((f) => /^20261101000315_.*\.sql$/.test(f));

try {
  await db.query('begin');
  if (MIG_BASENAME && !process.env.SKIP_W5_MIGRATION) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
    if (!applied) {
      await db.query(fs.readFileSync(`supabase/migrations/${MIG_BASENAME}`, 'utf8'));
    }
  }

  const admin = await mkUser('adm', 'admin');
  const tplStaff = await mkUser('tpl', 'warehouse');
  const sup1 = await mkUser('sup1', 'warehouse');
  const sup2 = await mkUser('sup2', 'warehouse');
  const tplDiv = (await one(`select division_id_of('3PL') id`)).id;
  await db.query(`insert into division_members(user_id, division_id, role) values ($1, $2, 'staff')`, [tplStaff, tplDiv]);
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, 'FS-01', 'receiver'), ($2, 'FS-01', 'supervisor'), ($3, 'FS-01', 'supervisor')`, [tplStaff, sup1, sup2]);

  const item = (await one(`select v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id where p.fulfilment_type = 'fast_ship' and v.pool_kind = 'public' limit 1`)).item_id;
  const onHand = async () => Number((await one(`select coalesce((select on_hand_qty from warehouse_stock where warehouse_id = 'FS-01' and item_id = $1), 0) n`, [item])).n);
  const startQty = await onHand();

  // Seed 5 units via service_role so adjust_out has available stock to try
  await as(null, 'aal1', 'service_role');
  const svcSeed = await tryq(`select record_warehouse_stock_movement($1, 'inbound', 5, 'WH001 seed', 'FS-01', null)`, [item]);
  ok(!svcSeed.err, `service_role setup works (${svcSeed.err ?? 'ok'})`);

  // ── 1. Exploit attempts as authenticated admin and 3PL staff ──
  for (const [label, uid] of [['admin', admin], ['3PL staff', tplStaff]]) {
    await as(uid, 'aal2');
    for (const kind of ['inbound', 'adjust_in', 'adjust_out']) {
      const r = await tryq(`select record_warehouse_stock_movement($1, $2, 1, 'direct bypass', 'FS-01', null)`, [item, kind]);
      ok(r.err && /FORBIDDEN/i.test(r.err), `authenticated ${label} direct ${kind} refused (${r.err ?? 'SUCCEEDED'})`);
    }
  }
  await owner();
  ok((await onHand()) === startQty + 5, `on_hand unchanged after direct bypass attempts (${await onHand()} === ${startQty + 5})`);

  // ── 2. Legitimate Warehouse OS flows still work: ASN -> blind count -> stock count + two-person approve ──
  await as(tplStaff, 'aal2');
  const today = (await one(`select (now() at time zone (select timezone from warehouses where code = 'FS-01'))::date::text d`)).d;
  const asn = (await one(`select wh_staff_create_asn('FS-01', null, 'WH001-PO', $1::date, $2::jsonb) r`, [today, JSON.stringify([{ item_id: item, qty: 4, cartons: 1 }])])).r;
  await owner();
  await db.query(`update wh_asns set status = 'arrived' where id = $1`, [asn.id]);
  const lineId = (await one(`select id from wh_asn_lines where asn_id = $1`, [asn.id])).id;
  await as(tplStaff, 'aal2');
  const cnt = (await one(`select wh_count_line($1, 4, 0, null) r`, [lineId])).r;
  ok(cnt.result === 'accepted', `count-in via wh_count_line still works (${cnt.result})`);
  await owner();
  const midHand = await onHand();
  await as(tplStaff, 'aal2');
  const sc = (await one(`select wh_submit_stock_count('FS-01', $1, $2, 'found') r`, [item, midHand + 2])).r;
  await as(sup2, 'aal2');
  const app = (await one(`select wh_approve_stock_count($1, true, 'verified') r`, [sc.id])).r;
  ok(app.status === 'approved', `two-person stock count approval still works (${app.status})`);
  await owner();
  ok((await onHand()) === midHand + 2, `final on_hand matches legitimate count-in + stock count (${await onHand()} === ${midHand + 2})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-wh001-direct-stock: ${failed} check(s) failed` : '\nsec0a-wh001-direct-stock: all checks passed');
process.exit(failed ? 1 : 0);
