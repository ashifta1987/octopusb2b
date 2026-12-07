// Phase 0A · W4 (FIN-007, DS-008) — wallet_available() ignores legacy wallet_credit_limits & create_dropship_sample_order checks stock before debit.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-w4-wallet-sample-stock.test.mjs
// Optional (before fix): SKIP_MIGRATION=1 node supabase/tests/sec0a-w4-wallet-sample-stock.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const as = async (uid, aal = 'aal2', fresh = true) => {
  await db.query('reset role');
  const ts = Math.floor(Date.now() / 1000) - (fresh ? 0 : 7200);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: uid,
      role: 'authenticated',
      aal,
      amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: ts }],
    }),
  ]);
  await db.query('set local role authenticated');
};
const tryq = async (q, p = []) => {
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

const MIG_FILE = '20261101000314_w4_refunds_escrow_wallet.sql';
const MIG_PATH = `supabase/migrations/${MIG_FILE}`;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const mkUser = async (tag, role = null) => {
  const email = `w4-ws-${tag}-${stamp}@example.com`;
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
       returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `W4 ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

try {
  await db.query('begin');
  if (!process.env.SKIP_MIGRATION && fs.existsSync(MIG_PATH)) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_FILE])).n;
    if (applied === 0) {
      await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
    }
  }

  const cust = await mkUser('cust');
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  const admin = await mkUser('adm', 'admin');
  const fin1 = await mkUser('fin1', 'finance');
  const fin2 = await mkUser('fin2', 'finance');

  // ── 1. FIN-007: Legacy wallet_credit_limits & wallet_credit_default must NOT allow negative wallets ──
  const orgNoCred = (await one(`insert into organizations(name, country, kyc_status, credit_eligible, is_seed) values ('W4 No Credit Co', 'US', 'verified', false, true) returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgNoCred, cust]);

  // Inject legacy wallet_credit_limits row AND wallet_credit_default directly (simulating pre-existing staging/legacy state)
  await db.query(`insert into wallet_credit_limits(org_id, limit_minor, currency, note) values ($1, 200000, 'USD', 'Legacy test')`, [orgNoCred]);
  await db.query(`update site_settings set value = '{"amount_minor":100000,"currency":"USD","verified_only":true}'::jsonb where key = 'wallet_credit_default'`);

  const availZero = Number((await one(`select wallet_available($1, 'USD') a`, [orgNoCred])).a);
  const limZero = Number((await one(`select wallet_credit_limit($1, 'USD') l`, [orgNoCred])).l);
  ok(
    availZero === 0 && limZero === 0,
    `FIN-007(a) wallet_available ignores legacy wallet_credit_limits and returns 0 (avail=${availZero}, lim=${limZero})`,
  );

  const chargeFail = await tryq(`select wallet_charge($1, 5000, 'Legacy overdraft test', 'service_fees', $2, null, null, 'USD')`, [orgNoCred, `w4-wc-${stamp}`]);
  ok(/WALLET_INSUFFICIENT/.test(chargeFail.err ?? ''), `FIN-007(b) wallet_charge rejects negative spend despite legacy limit (${chargeFail.err ?? 'SUCCEEDED'})`);

  // Check staging seed orgs also have avail = max(0, bal) (no $2,000 fake availability on staging seed buyer)
  const stagingSeed = await one(`select id, wallet_balance(id, 'USD') bal, wallet_available(id, 'USD') avail from organizations where name = 'TEST DATA · Staging buyer (fixtures)' limit 1`);
  if (stagingSeed) {
    ok(
      Number(stagingSeed.avail) === Math.max(0, Number(stagingSeed.bal)),
      `FIN-007(c) staging seed buyer avail equals max(0, bal) (bal=${stagingSeed.bal}, avail=${stagingSeed.avail})`,
    );
  }

  // Admin RPCs must refuse setting new positive overdraft limits
  await as(admin, 'aal2', true);
  const setOver = await tryq(`select admin_set_wallet_credit($1, 300000, 'USD', 'Single admin bypass')`, [orgNoCred]);
  const setDef = await tryq(`select admin_set_wallet_credit_default(100000, 'USD', true)`);
  ok(
    /DEPRECATED/.test(setOver.err ?? '') && /DEPRECATED/.test(setDef.err ?? ''),
    `FIN-007(d) admin_set_wallet_credit and admin_set_wallet_credit_default refuse positive limits (err1=${setOver.err}, err2=${setDef.err})`,
  );
  await owner();

  // Real positive balance works as expected
  await db.query(
    `select post_journal('W4 real funds', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 50000::bigint, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 50000::bigint, 'org', $1::text)
     ), $2, 'topup', 'organization', $1)`,
    [orgNoCred, `w4-real-${stamp}`],
  );
  const availPos = Number((await one(`select wallet_available($1, 'USD') a`, [orgNoCred])).a);
  ok(availPos === 50000, `FIN-007(e) real positive balance reflected in wallet_available (avail=${availPos})`);

  // ── 2. DS-008: create_dropship_sample_order checks stock BEFORE debiting wallet or inserting paid store_order ──
  await db.query(`insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`, [orgNoCred]);
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'US') on conflict do nothing`, [orgNoCred]);
  await db.query(`insert into carriers(code, name, active) values ('yunexpress', 'YunExpress', true) on conflict (code) do nothing`);
  await db.query(`select publish_shipping_rate_card('yunexpress', 'standard', 'W4-US-S', 'US', 400, 50, 5, 8, 30000, 5000, 100, true, false, false, false, 'W4 US Std')`);
  await as(fin1, 'aal2', true);
  const fvId = (await one(`select propose_fee_version(120, 40, 0, 100, 250, 'W4 ds008 fee') id`)).id;
  await as(fin2, 'aal2', true);
  await db.query(`select activate_fee_version($1, 'W4 ds008 active')`, [fvId]);
  await owner();

  const oosProd = await one(
    `insert into dropship_products(title, weight_g, dimensions_cm, min_order_qty, source_type, fulfilment_type, product_price_cents, origin_country, status)
     values ('W4 Zero-Stock Sample', 300, '{"l":15,"w":10,"h":10}'::jsonb, 1, 'own_warehouse', 'fast_ship', 1500, 'CN', 'active') returning id`,
  );
  const oosVar = await one(
    `insert into dropship_variants(product_id, options, price_adjust_cents, sort)
     values ($1, '{"Size":"S"}'::jsonb, 0, 0) returning id, item_id`,
    [oosProd.id],
  );
  await db.query(`update item_master set hs_code = '851679', hs_code_source = 'manual' where id = $1`, [oosVar.item_id]);
  await db.query(`insert into dropship_routes(product_id, destination_country, shipping_method, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active) values ($1, 'US', 'standard', 2500, 500, 5, 8, true)`, [oosProd.id]);
  // Intentionally ZERO warehouse stock for oosVar.item_id!

  const walBeforeSmp = Number((await one(`select wallet_balance($1, 'USD') b`, [orgNoCred])).b);
  await as(cust, 'aal1');
  const oosRes = (await one(
    `select create_dropship_sample_order($1, 1, 'US', 'standard', 'No Stock Buyer', '+1555', '{"line1":"1 St","city":"Austin"}'::jsonb, $2, 'DDP', true) r`,
    [oosVar.id, `w4-oos-${stamp}`],
  )).r;
  await owner();
  const walAfterSmp = Number((await one(`select wallet_balance($1, 'USD') b`, [orgNoCred])).b);
  const soCount = Number((await one(`select count(*)::int n from store_orders where org_id = $1 and external_order_id = $2`, [orgNoCred, `w4-oos-${stamp}`])).n);

  ok(
    oosRes.ok === false && oosRes.code === 'STOCK_SHORT' && walAfterSmp === walBeforeSmp && soCount === 0,
    `DS-008 out-of-stock sample refused with STOCK_SHORT, 0 wallet debit, 0 store_orders (ok=${oosRes.ok}, code=${oosRes.code}, walDelta=${walAfterSmp - walBeforeSmp}, orders=${soCount})`,
  );

  // Now add 1 unit of stock and verify sample succeeds (and requesting 2 units fails STOCK_SHORT)
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 1, 'W4 1 unit stock', default_warehouse_code(), null)`, [oosVar.item_id]);
  await as(cust, 'aal1');
  const oos2 = (await one(
    `select create_dropship_sample_order($1, 2, 'US', 'standard', 'Qty2 Buyer', '+1555', '{"line1":"1 St","city":"Austin"}'::jsonb, $2, 'DDP', true) r`,
    [oosVar.id, `w4-oos2-${stamp}`],
  )).r;
  ok(oos2.ok === false && oos2.code === 'STOCK_SHORT', `DS-008 qty=2 when stock=1 refused with STOCK_SHORT (ok=${oos2.ok}, code=${oos2.code})`);
  const ok1 = (await one(
    `select create_dropship_sample_order($1, 1, 'US', 'standard', 'Qty1 Buyer', '+1555', '{"line1":"1 St","city":"Austin"}'::jsonb, $2, 'DDP', true) r`,
    [oosVar.id, `w4-ok1-${stamp}`],
  )).r;
  await owner();
  ok(ok1.ok === true && ok1.payment_state === 'paid', `DS-008 qty=1 when stock=1 succeeds and marks paid (ok=${ok1.ok}, state=${ok1.payment_state})`);

  const ledger = await one(`select coalesce(sum(debit_cents - credit_cents), 0)::bigint diff from ledger_entries`);
  ok(Number(ledger.diff) === 0, `Double-entry ledger balanced to 0 cents (diff=${ledger.diff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
