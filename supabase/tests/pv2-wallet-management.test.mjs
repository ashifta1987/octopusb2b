// Pricing v2 · PV2-B (Migration 323) — Wallet Management: Mandates, Holds, Recovery, Alerts, Statements, Reconciliation, Adjustments & Emergency Stop
// STAGING ONLY, one rolled-back transaction, synthetic tenants & ephemeral non-commercial test amounts only.
// Run (after / in-tx loading 322 + 323): node supabase/tests/pv2-wallet-management.test.mjs
// Run (fail before 323 proof):             SKIP_323=1 node supabase/tests/pv2-wallet-management.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();

const MIG_322 = '20261101000322_pv2_wallet_gateway_controls.sql';
const MIG_323 = '20261101000323_pv2_wallet_management.sql';
const PATHS_322 = [`supabase/migrations/${MIG_322}`, `docs/pricing-v2/wip/${MIG_322}`];
const PATHS_323 = [`supabase/migrations/${MIG_323}`, `docs/pricing-v2/wip/${MIG_323}`];

const findPath = (paths, name) => {
  const p = paths.find((x) => fs.existsSync(x));
  if (!p) throw new Error(`Missing migration file ${name}`);
  return p;
};

let db;
let failed = 0;
let outputLines = [];
const ok = (c, m) => {
  const line = `${c ? '✔' : '✘'} ${m}`;
  outputLines.push(line);
  console.log(line);
  if (!c) failed++;
};

async function runSuiteOnce() {
  failed = 0;
  outputLines = [];
  db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  await db.query('begin');

  const one = async (q, p = []) => (await db.query(q, p)).rows[0];
  const all = async (q, p = []) => (await db.query(q, p)).rows;

  try {
    const app322 = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_322])).n;
    if (app322 === 0) {
      await db.query(fs.readFileSync(findPath(PATHS_322, MIG_322), 'utf8'));
    }
    if (!process.env.SKIP_323) {
      const app323 = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_323])).n;
      if (app323 === 0) {
        await db.query(fs.readFileSync(findPath(PATHS_323, MIG_323), 'utf8'));
      }
    }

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
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  await db.query('set local role service_role');
};
const asAnon = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
  await db.query('set local role anon');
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

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const mkUser = async (tag, role = null, divs = []) => {
  const email = `pv2b-${tag}-${stamp}@example.com`;
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now())
       returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PV2B ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  for (const [d, r] of divs) {
    await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), $3) on conflict do nothing`, [id, d, r]);
  }
  return id;
};

  // Deterministic flags inside rolled-back tx (only update if changed to avoid unnecessary row locks)
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb where site_settings.value is distinct from 'true'::jsonb`);
  await db.query(`insert into site_settings(key, value, is_public) values ('platform_currency', '"USD"'::jsonb, true) on conflict (key) do update set value = '"USD"'::jsonb where site_settings.value is distinct from '"USD"'::jsonb`);
  await db.query(`update public.billing_controls set new_debits_enabled = true, emergency_stop_reason = null where id = 1 and (new_debits_enabled is distinct from true or emergency_stop_reason is not null)`);

  const ownerA = await mkUser('ownA');
  const buyerA = await mkUser('buyA');
  const ownerB = await mkUser('ownB');
  const admin = await mkUser('adm', 'admin');
  const fin1 = await mkUser('fin1', 'finance');
  const fin2 = await mkUser('fin2', 'finance');
  const support = await mkUser('sup', 'support', [['SRC', 'staff']]);

  const orgA = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'US', 'verified', true) returning id`, [`TEST PV2B Org A ${stamp}`])).id;
  const orgB = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'US', 'verified', true) returning id`, [`TEST PV2B Org B ${stamp}`])).id;
  await db.query(
    `insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($1, $3, 'buyer'), ($4, $5, 'owner')`,
    [orgA, ownerA, buyerA, orgB, ownerB],
  );

  const fundOrg = async (org, amt, tag, cur = 'USD') => {
    await owner();
    await db.query(
      `select post_journal($1, jsonb_build_array(
         jsonb_build_object('account', cash_account($4), 'debit', $2::bigint, 'credit', 0),
         jsonb_build_object('account', wallet_account($3, $4), 'debit', 0, 'credit', $2::bigint, 'org', $3::text)
       ), $5, 'topup', 'organization', $3)`,
      [`PV2B topup ${tag}`, amt, org, cur, `pv2b-topup-${tag}-${cur}-${stamp}`],
    );
  };

  // ── 1. Default-OFF & Function Grants & RLS ──
  const privFns = [
    'wallet_mandate_ok(uuid,text,text,bigint)',
    'wallet_mandate_for_store_ok(uuid,text,text,bigint,uuid)',
    'reserve_wallet_hold(uuid,bigint,text,text,text,text,timestamptz,uuid)',
    'capture_wallet_hold(uuid,text,bigint)',
    'cancel_wallet_holds(uuid,text,text,text,text)',
    'wallet_charge_billable_event(text,uuid,text,text,bigint,text,text,uuid,text,text,text,uuid)',
    'refund_wallet_billable_event(text,bigint,text,text)',
    'expire_holds()',
    'expire_wallet_mandates()',
  ];
  for (const sig of privFns) {
    const g = await tryq(
      `select has_function_privilege('anon', $1::regprocedure, 'execute') a,
              has_function_privilege('authenticated', $1::regprocedure, 'execute') u,
              has_function_privilege('service_role', $1::regprocedure, 'execute') s`,
      [`public.${sig}`],
    );
    ok(!g.err && g.rows[0] && !g.rows[0].a && !g.rows[0].u && g.rows[0].s, `grants: ${sig} is service_role only`);
  }

  const userFns = [
    'create_mandate(text,text,text,boolean,bigint,bigint,text,timestamptz,uuid,text,uuid)',
    'revoke_mandate(uuid,text)',
    'list_my_mandates(text,text,uuid)',
    'my_wallet_balances()',
    'my_wallet_statement(text,timestamptz,timestamptz,text,integer,integer)',
    'my_wallet_statement_summary(text,timestamptz,timestamptz)',
    'my_wallet_payment_options(text,bigint)',
    'set_wallet_low_balance_threshold(text,bigint,uuid)',
    'get_my_wallet_alert_settings(uuid)',
    'retry_failed_charge(uuid,boolean)',
    'list_my_failed_charges(text)',
  ];
  for (const sig of userFns) {
    const g = await tryq(
      `select has_function_privilege('anon', $1::regprocedure, 'execute') a,
              has_function_privilege('authenticated', $1::regprocedure, 'execute') u`,
      [`public.${sig}`],
    );
    ok(!g.err && g.rows[0] && !g.rows[0].a && g.rows[0].u, `grants: ${sig} revoked from anon, granted to authenticated`);
  }

  // Zero seeded mandates or low-balance thresholds
  const seedCounts = await one(
    `select (select count(*)::int from public.wallet_mandates) m,
            (select count(*)::int from public.wallet_alert_settings) a,
            (select count(*)::int from public.wallet_mandate_terms) t`,
  );
  ok(seedCounts.m === 0 && seedCounts.a === 0 && seedCounts.t === 0, 'all mandate, alert threshold, and policy tables start empty (default OFF)');

  await asAnon();
  ok(/permission denied/i.test((await tryq(`select * from public.my_wallet_balances()`)).err ?? ''), 'anon cannot call my_wallet_balances');

  // ── 2. Mandates: role checks, cross-org refusal, autopay gating, per-txn & period limits, rollover, expiry, revoke, renewed consent ──
  await fundOrg(orgA, 5000, 'a1');
  await fundOrg(orgB, 2000, 'b1');

  // Autopay without mandate refused
  await asService();
  const noMandatePay = await tryq(
    `select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 200, 'autopay', 'test', null, 'no mandate') r`,
    [`pv2b-nomandate-${stamp}`, orgA],
  );
  ok(
    !noMandatePay.err && noMandatePay.rows[0]?.r?.ok === false && noMandatePay.rows[0]?.r?.code === 'AUTOPAY_MANDATE_REQUIRED',
    `autopay without mandate refused (${noMandatePay.rows[0]?.r?.code})`,
  );

  // Buyer (non-owner) & Cross-org owner B refused from creating mandate for Org A
  await as(buyerA);
  ok(/FORBIDDEN/.test((await tryq(`select public.create_mandate('dropship', 'USD', 'v1.0', true, 400, 700, 'daily', null, null, null, $1)`, [orgA])).err ?? ''), 'org buyer role cannot create mandate');
  await as(ownerB);
  ok(/FORBIDDEN/.test((await tryq(`select public.create_mandate('dropship', 'USD', 'v1.0', true, 400, 700, 'daily', null, null, null, $1)`, [orgA])).err ?? ''), 'cross-org create_mandate refused');

  // Owner A must explicitly accept terms
  await as(ownerA);
  ok(/TERMS_ACCEPTANCE_REQUIRED/.test((await tryq(`select public.create_mandate('dropship', 'USD', 'v1.0', false)`)).err ?? ''), 'create_mandate requires explicit terms acceptance');

  // Create active mandate with per_txn = 400, daily period = 700, approved price version = pv-1
  const m1 = (
    await one(
      `select public.create_mandate('dropship', 'USD', 'v1.0', true, 400, 700, 'daily', now() + interval '30 days', null, 'pv-1', null) r`,
    )
  ).r;
  ok(m1.ok === true && m1.status === 'active' && m1.mandate_version === 1 && m1.approved_price_version === 'pv-1', 'owner A creates mandate v1 (per_txn=400, daily=700)');

  // Cross-org list_my_mandates & revoke_mandate refused
  await as(ownerB);
  ok(/FORBIDDEN/.test((await tryq(`select * from public.list_my_mandates(null, null, $1)`, [orgA])).err ?? ''), 'cross-org list_my_mandates refused');
  ok(/FORBIDDEN/.test((await tryq(`select public.revoke_mandate($1, 'cross org')`, [m1.id])).err ?? ''), 'cross-org revoke_mandate refused');

  // Autopay within limits: 300 (below), 400 (at per-txn & at daily period=700), 1 (above daily period=701), 401 (above per-txn)
  await asService();
  const ap1 = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 300, 'autopay', 'order', $3, 'auto below') r`, [`ap1-${stamp}`, orgA, orgA])).r;
  const ap1Replay = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 300, 'autopay', 'order', $3, 'auto below') r`, [`ap1-${stamp}`, orgA, orgA])).r;
  const ap2 = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 400, 'autopay', 'test', null, 'auto at limit') r`, [`ap2-${stamp}`, orgA])).r;
  const apOverPeriod = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 1, 'autopay', 'test', null, 'auto over period') r`, [`ap-overp-${stamp}`, orgA])).r;
  const apOverTxn = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 401, 'autopay', 'test', null, 'auto over txn') r`, [`ap-overt-${stamp}`, orgA])).r;
  ok(
    ap1.ok === true && ap1Replay.replayed === true && ap1.journal_id === ap1Replay.journal_id && ap2.ok === true,
    'autopay below (300, idempotent replay) and at exact per-txn & period limit (400 => total 700) succeed',
  );
  ok(
    apOverPeriod.ok === false && apOverPeriod.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      apOverTxn.ok === false && apOverTxn.code === 'AUTOPAY_MANDATE_REQUIRED',
    'autopay above period limit (701 > 700) and above per-txn limit (401 > 400) refused',
  );

  // Duplicate business event detection: same (org, service_code, ref_type, ref_id) with a DIFFERENT event_key
  const apDupBiz = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 300, 'autopay', 'order', $3, 'dup business event') r`, [`ap1-dupkey-${stamp}`, orgA, orgA])).r;
  ok(apDupBiz.ok === false && apDupBiz.code === 'DUPLICATE_BUSINESS_EVENT' && apDupBiz.duplicate_detected === true, 'same business event under different event_key blocked & surfaced');

  // Period rollover: backdate captured events into yesterday -> daily limit resets
  await owner();
  await db.query(`update public.billable_events set created_at = now() - interval '2 days' where event_key in ($1, $2)`, [`ap1-${stamp}`, `ap2-${stamp}`]);
  await asService();
  const apRollover = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 400, 'autopay', 'test', null, 'period rollover') r`, [`ap-roll-${stamp}`, orgA])).r;
  ok(apRollover.ok === true && apRollover.status === 'captured', 'period rollover resets daily spend allowance and autopay succeeds');

  // Price version change outside approved terms -> requires renewed consent
  await as(admin, 'aal2', true);
  await db.query(`select public.set_wallet_mandate_terms_requirement('dropship', 'v1.0', 'pv-2')`);
  await as(ownerA);
  const myMandatesDrift = await all(`select needs_reconsent from public.list_my_mandates('dropship', 'active', null)`);
  await asService();
  const apDrift = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 100, 'autopay', 'test', null, 'price drift') r`, [`ap-drift-${stamp}`, orgA])).r;
  ok(myMandatesDrift[0]?.needs_reconsent === true && apDrift.ok === false && apDrift.code === 'AUTOPAY_MANDATE_REQUIRED', 'price version change invalidates old mandate until renewed consent');

  // Renewed consent with pv-2 -> succeeds with mandate_version = 2
  await as(ownerA);
  const m2 = (await one(`select public.create_mandate('dropship', 'USD', 'v1.0', true, 400, 700, 'daily', now() + interval '30 days', null, 'pv-2', null) r`)).r;
  await asService();
  const apRenewed = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'dropship', 100, 'autopay', 'test', null, 'renewed consent') r`, [`ap-ren-${stamp}`, orgA])).r;
  ok(m2.mandate_version === 2 && apRenewed.ok === true, 'renewed consent creates mandate_version=2 and restores autopay');

  // Expired mandate stops autopay
  await owner();
  await db.query(`update public.wallet_mandates set expires_at = now() - interval '1 minute' where id = $1`, [m2.id]);
  await asService();
  const apExpired = (await one(`select public.wallet_mandate_ok($1, 'USD', 'dropship', 100) ok`, [orgA])).ok;
  ok(apExpired === false, 'expired mandate returns false in wallet_mandate_ok');

  // Restore future expiry then test explicit revoke stops autopay
  await owner();
  await db.query(`update public.wallet_mandates set expires_at = now() + interval '10 days' where id = $1`, [m2.id]);
  await as(ownerA);
  const revRes = (await one(`select public.revoke_mandate($1, 'No longer needed') r`, [m2.id])).r;
  await asService();
  const apRevoked = (await one(`select public.wallet_mandate_ok($1, 'USD', 'dropship', 100) ok`, [orgA])).ok;
  ok(revRes.status === 'revoked' && apRevoked === false, 'revoked mandate stops autopay immediately');

  // ── 3. Concurrent same event check + Competing events for one balance ──
  const chargeFnDef = (await one(`select pg_get_functiondef('public.pay_event(text,uuid,text,text,bigint,text,text,uuid,text,text,text,uuid)'::regprocedure) d`)).d;
  ok(/pg_advisory_xact_lock/i.test(chargeFnDef) && /on conflict \(event_key\) do nothing/i.test(chargeFnDef), 'concurrency guard: pay_event uses wallet advisory lock & ON CONFLICT');

  // Org B has 2000: compete 1200 (ok), 900 (refused awaiting_payment), 800 (ok -> exact 0)
  await asService();
  const comp1 = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 1200, 'explicit') r`, [`comp1-${stamp}`, orgB])).r;
  const comp2 = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 900, 'explicit') r`, [`comp2-${stamp}`, orgB])).r;
  const comp3 = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 800, 'explicit') r`, [`comp3-${stamp}`, orgB])).r;
  await owner();
  const balBZero = Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgB])).b);
  ok(
    comp1.ok === true && comp2.ok === false && comp2.code === 'WALLET_INSUFFICIENT' && comp2.status === 'awaiting_payment' &&
      comp2.fallback_attempted === false && Array.isArray(comp2.payment_options) && comp2.payment_options.some((o) => o.method === 'wallet_topup') &&
      comp3.ok === true && balBZero === 0,
    'competing events serialize without overdraft; insufficient stays awaiting_payment with top-up/manual options & no fallback',
  );

  // ── 4. Available vs Reserved (wallet_holds + escrow_holds separated) + Hold / Partial Capture / Release / Expiry / Cron ──
  // Fund Org B with 1000 USD and 500 CNY
  await fundOrg(orgB, 1000, 'b2', 'USD');
  await fundOrg(orgB, 500, 'b2cny', 'CNY');
  const divSRC = (await one(`select division_id_of('SRC') id`)).id;
  const ordB = (await one(`insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, total_cents, deposit_cents, currency, is_seed) values ($1, $2, 'PV2B Esc Ord', 'deposit_pending', 1, 200, 200, 200, 'USD', true) returning id`, [orgB, divSRC])).id;

  await asService();
  const wh1 = (await one(`select public.reserve_wallet_hold($1, 300, 'USD', 'warehouse', 'asn', $2, now() + interval '1 hour', null) r`, [orgB, `asn-1-${stamp}`])).r;
  const wh2 = (await one(`select public.reserve_wallet_hold($1, 150, 'USD', 'sourcing', 'rfq', $2, now() + interval '1 hour', null) r`, [orgB, `rfq-cancel-${stamp}`])).r;
  const whCny = (await one(`select public.reserve_wallet_hold($1, 200, 'CNY', 'dropship', 'order', $2, now() + interval '1 hour', null) r`, [orgB, `cny-1-${stamp}`])).r;
  await one(`select public.create_escrow_hold_internal($1, $2, 'sourcing', 'order', $3, 'wallet', 200, 'USD', $4) id`, [orgB, divSRC, ordB, `eh-b-${stamp}`]);

  await as(ownerB);
  const bals = await all(`select * from public.my_wallet_balances()`);
  const usdBal = bals.find((x) => x.currency === 'USD');
  const cnyBal = bals.find((x) => x.currency === 'CNY');
  ok(
    Number(usdBal.available_minor) === 350 && Number(usdBal.wallet_holds_minor) === 450 && Number(usdBal.escrow_holds_minor) === 200 &&
      Number(usdBal.reserved_minor) === 650 && Number(usdBal.total_minor) === 1000 &&
      Number(cnyBal.available_minor) === 300 && Number(cnyBal.wallet_holds_minor) === 200 && Number(cnyBal.total_minor) === 500,
    `my_wallet_balances shows available, wallet_holds + escrow_holds separately, and total per currency (USD avail=350 wh=450 eh=200, CNY avail=300 wh=200)`,
  );

  // Partial capture 180 of 300 hold (120 returns to available) + exact-once capture guard
  await asService();
  const cap1 = (await one(`select public.capture_wallet_hold($1, 'warehouse', 180) r`, [wh1.hold_id])).r;
  const cap1Same = (await one(`select public.capture_wallet_hold($1, 'warehouse', 180) r`, [wh1.hold_id])).r;
  const cap1Diff = await tryq(`select public.capture_wallet_hold($1, 'warehouse', 200) r`, [wh1.hold_id]);
  const cancelRes = (await one(`select public.cancel_wallet_holds($1, 'sourcing', 'rfq', $2, 'order cancelled') n`, [orgB, `rfq-cancel-${stamp}`])).n;
  const capCny = (await one(`select public.capture_wallet_hold($1, 'dropship', 200) r`, [whCny.hold_id])).r;
  ok(
    cap1.captured_minor === 180 && cap1.released_minor === 120 && cap1Same.replayed === true &&
      /HOLD_ALREADY_CAPTURED/.test(cap1Diff.err ?? '') && Number(cancelRes) === 1 && capCny.captured_minor === 200,
    'partial capture releases 120 remainder, exact-once capture rejects differing replay, cancellation releases 150 unused hold, CNY hold captures',
  );

  // Expiry: expired hold refused on capture & released by expire_holds(), plus pg_cron scheduled
  const whExp = (await one(`select public.reserve_wallet_hold($1, 100, 'USD', 'warehouse', 'asn', $2, now() + interval '1 hour', null) r`, [orgB, `asn-exp-${stamp}`])).r;
  await owner();
  await db.query(`update public.wallet_holds set expires_at = now() - interval '1 minute' where id = $1`, [whExp.hold_id]);
  await asService();
  const capExpErr = await tryq(`select public.capture_wallet_hold($1, 'warehouse', 100)`, [whExp.hold_id]);
  const expCnt = Number((await one(`select public.expire_holds() n`)).n);
  await owner();
  const expStatus = (await one(`select status from public.wallet_holds where id = $1`, [whExp.hold_id])).status;
  const cronExp = await one(`select jobname, command from cron.job where jobname = 'octopus-expire-holds'`);
  ok(
    /HOLD_EXPIRED/.test(capExpErr.err ?? '') && expCnt >= 1 && expStatus === 'expired' && cronExp?.command === 'select public.expire_holds()',
    'expired hold cannot be captured, expire_holds() expires it cleanly, and octopus-expire-holds pg_cron job is scheduled',
  );

  // ── 5. Low-balance alert once per crossing ──
  await as(ownerB);
  await db.query(`select public.set_wallet_low_balance_threshold('USD', 500, null)`);
  // Currently Org B USD available = 350 + 120 (partial capture rel) + 150 (cancel rel) = 620 (>= 500)
  await asService();
  await db.query(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 200, 'explicit')`, [`lb1-${stamp}`, orgB]); // 620 -> 420 (< 500 -> alert #1)
  await db.query(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 100, 'explicit')`, [`lb2-${stamp}`, orgB]); // 420 -> 320 (still < 500 -> NO 2nd alert)
  const lbNotif1 = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and dedupe_key like 'low-bal:%'`, [orgB])).n);
  await fundOrg(orgB, 300, 'lb-recover', 'USD'); // 320 -> 620 (>= 500 -> recovers)
  await asService();
  await db.query(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 200, 'explicit')`, [`lb3-${stamp}`, orgB]); // 620 -> 420 (< 500 -> alert #2)
  const lbNotif2 = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and dedupe_key like 'low-bal:%'`, [orgB])).n);
  ok(lbNotif1 === 1 && lbNotif2 === 2, `low-balance alert fires once per crossing (after 2 debits=${lbNotif1}, after recovery+crossing=${lbNotif2})`);

  // ── 6. Failed-charge queue + NO blind retry + duplicate refund surfacing ──
  // After top-up of 1000, comp2 (in failed_charges) must STILL remain 'open' (no blind retry!)
  await fundOrg(orgB, 1000, 'b-topup-after-fail', 'USD');
  const fcRow = await one(`select id, status, reason_code from public.failed_charges where org_id = $1 and event_key = $2`, [orgB, `comp2-${stamp}`]);
  ok(fcRow?.status === 'open' && fcRow?.reason_code === 'WALLET_INSUFFICIENT', 'failed charge remains open in queue after top-up (never blind retried)');

  // Permission check: support cannot view finance queue; customer A cannot see Org B's failed charge; finance can view
  await as(support, 'aal2', true);
  ok(/FORBIDDEN/.test((await tryq(`select * from public.finance_failed_charges_queue('open', 50)`)).err ?? ''), 'non-finance staff refused from finance_failed_charges_queue');
  await as(ownerA);
  const aFailed = await all(`select * from public.list_my_failed_charges('open')`);
  ok(!aFailed.some((x) => x.id === fcRow.id), 'Org A cannot see Org B failed charges');
  await as(fin1, 'aal2', true);
  const finFailed = await all(`select * from public.finance_failed_charges_queue('open', 100)`);
  ok(finFailed.some((x) => x.id === fcRow.id), 'Finance sees open failed charge in queue');

  // Create a failed autopay charge on Org A (revoked mandate), fund, ensure retry refuses while revoked, then renew & retry succeeds
  await as(ownerA);
  const m3 = (await one(`select public.create_mandate('qc', 'USD', 'v1.0', true, 1000, 2000, 'monthly', null, null, null, null) r`)).r;
  await owner();
  // Drain Org A to 50 using 'warehouse' so 'qc' monthly spend remains 0 and 200 fails with WALLET_INSUFFICIENT
  const curBalA = Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgA])).b);
  await asService();
  if (curBalA > 50) {
    await db.query(`select public.wallet_charge_billable_event($1, $2, 'USD', 'warehouse', $3, 'explicit')`, [`drain-a-${stamp}`, orgA, curBalA - 50]);
  }
  const failAuto = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'qc', 200, 'autopay') r`, [`fail-auto-${stamp}`, orgA])).r;
  await as(ownerA);
  await db.query(`select public.revoke_mandate($1, 'revoke before topup')`, [m3.id]);
  await fundOrg(orgA, 1000, 'a-topup-revoked');
  // Explicit retry in autopay mode still refuses because mandate was revoked!
  await as(ownerA);
  const retryRevoked = (await one(`select public.retry_failed_charge($1, false) r`, [failAuto.failed_charge_id])).r;
  ok(retryRevoked.ok === false && retryRevoked.code === 'AUTOPAY_MANDATE_REQUIRED', 'retry of failed autopay charge after top-up refused when mandate revoked');

  // Re-consent and explicit retry succeeds
  await db.query(`select public.create_mandate('qc', 'USD', 'v1.0', true, 1000, 2000, 'monthly', null, null, null, null)`);
  const retryOk = (await one(`select public.retry_failed_charge($1, false) r`, [failAuto.failed_charge_id])).r;
  const fcResolved = (await one(`select status from public.failed_charges where id = $1`, [failAuto.failed_charge_id])).status;
  ok(retryOk.ok === true && fcResolved === 'resolved', `explicit retry succeeds after renewed mandate and resolves failed_charge (ok=${retryOk.ok}, code=${retryOk.code ?? 'none'}, status=${fcResolved})`);

  // Duplicate refund attempt surfaced
  await asService();
  const refOk = (await one(`select public.refund_wallet_billable_event($1, 100, $2, 'partial refund') r`, [`fail-auto-${stamp}`, `rk-ok-${stamp}`])).r;
  const refDup = (await one(`select public.refund_wallet_billable_event($1, 150, $2, 'over refund') r`, [`fail-auto-${stamp}`, `rk-over-${stamp}`])).r;
  await as(fin1, 'aal2', true);
  const dups = await all(`select * from public.finance_duplicate_detections('open', 100)`);
  ok(
    refOk.ok === true && refDup.ok === false && refDup.duplicate_detected === true &&
      dups.some((d) => d.duplicate_kind === 'over_refund_detected') &&
      dups.some((d) => d.duplicate_kind === 'duplicate_business_event'),
    'duplicate business event and over-refund attempt surfaced in wallet_duplicate_detections',
  );

  // ── 7. Statement correctness (opening - debits + credits = closing) & tenant/margin isolation ──
  await as(ownerA);
  const stSummary = await all(`select * from public.my_wallet_statement_summary('USD', now() - interval '1 hour', now() + interval '1 minute')`);
  const stRows = await all(`select * from public.my_wallet_statement('USD', now() - interval '1 hour', now() + interval '1 minute', null, 500, 0)`);
  const sumUsd = stSummary[0];
  const rowDebitSum = stRows.reduce((a, r) => a + Number(r.debit_minor), 0);
  const rowCreditSum = stRows.reduce((a, r) => a + Number(r.credit_minor), 0);
  const lastRunning = stRows.length ? Number(stRows[stRows.length - 1].running_balance_minor) : 0;
  await owner();
  const actualBalA = Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgA])).b);
  const hasInternalLeak = Object.keys(stRows[0] ?? {}).some((k) => /margin|cost|internal|received_note/.test(k));
  const leakedOtherOrg = stRows.some((r) => String(r.reference ?? '').includes(orgB));
  ok(
    Number(sumUsd.opening_balance_minor) - Number(sumUsd.debits_minor) + Number(sumUsd.credits_minor) === Number(sumUsd.closing_balance_minor) &&
      Number(sumUsd.closing_balance_minor) === actualBalA &&
      lastRunning === actualBalA &&
      rowDebitSum === Number(sumUsd.debits_minor) &&
      rowCreditSum === Number(sumUsd.credits_minor) &&
      !hasInternalLeak && !leakedOtherOrg,
    `statement correctness: opening(${sumUsd.opening_balance_minor}) - debits(${sumUsd.debits_minor}) + credits(${sumUsd.credits_minor}) = closing(${sumUsd.closing_balance_minor}) === ledger(${actualBalA}), zero leaks`,
  );

  // ── 8. Daily Reconciliation detects injected mismatches (inside txn) & never auto-corrects ──
  // Inject unmatched open wallet_holds row, unmatched escrow_holds row, and orphan billable_event mismatch
  const injHoldId = (
    await one(
      `insert into public.wallet_holds(org_id, amount_cents, currency, service, ref_type, ref_id, status)
       values ($1, 777, 'USD', 'warehouse', 'recon_inject', $2, 'open') returning id`,
      [orgA, `inj-${stamp}`],
    )
  ).id;
  const injOrdA = (await one(`insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, total_cents, deposit_cents, currency, is_seed) values ($1, $2, 'PV2B Inj Esc Ord', 'deposit_pending', 1, 333, 333, 333, 'USD', true) returning id`, [orgA, divSRC])).id;
  await db.query(
    `insert into public.escrow_holds(org_id, division_id, service, target_type, target_id, order_id, funding_method, amount_cents, currency, status, idempotency_key)
     values ($1, $2, 'sourcing', 'order', $3, $3, 'wallet', 333, 'USD', 'held', $4)`,
    [orgA, divSRC, injOrdA, `inj-esc-${stamp}`],
  );
  await db.query(
    `insert into public.billable_events(event_key, org_id, currency, service_code, amount_minor, status, journal_id)
     values ($1, $2, 'USD', 'qc', 555, 'captured', null)`,
    [`inj-ev-${stamp}`, orgA],
  );
  await as(fin1, 'aal2', true);
  const reconRes = (await one(`select public.run_daily_wallet_reconciliation('manual') r`)).r;
  const findings = await all(`select check_kind, org_id, expected_minor, actual_minor from public.wallet_reconciliation_findings where run_id = $1`, [reconRes.run_id]);
  await owner();
  const injStillOpen = (await one(`select status from public.wallet_holds where id = $1`, [injHoldId])).status;
  const cronRecon = await one(`select jobname, command from cron.job where jobname = 'octopus-wallet-reconciliation'`);
  ok(
    reconRes.status === 'discrepancies_found' &&
      findings.some((f) => f.check_kind === 'hold_subledger_mismatch' && f.org_id === orgA && Number(f.expected_minor) === 777) &&
      findings.some((f) => f.check_kind === 'escrow_subledger_mismatch' && f.org_id === orgA && Number(f.expected_minor) === 333) &&
      findings.some((f) => f.check_kind === 'billable_event_journal_mismatch' && f.org_id === orgA && Number(f.expected_minor) === 555) &&
      injStillOpen === 'open' &&
      cronRecon?.jobname === 'octopus-wallet-reconciliation',
    'reconciliation detects injected hold_subledger, escrow_subledger & billable_event mismatches without auto-correcting; pg_cron scheduled',
  );

  // ── 9. Independent Wallet Adjustment Approval (maker != checker, step-up, linked journal, old/new audit) ──
  await as(support, 'aal2', true);
  ok(/FORBIDDEN/.test((await tryq(`select public.request_wallet_adjustment($1, 250, 'USD', 'credit', 'support forbidden')`, [orgA])).err ?? ''), 'non-finance staff cannot request adjustment');

  await as(fin1, 'aal2', false);
  ok(/STEP_UP_REQUIRED/.test((await tryq(`select public.request_wallet_adjustment($1, 250, 'USD', 'credit', 'stale step up')`, [orgA])).err ?? ''), 'stale 2FA finance cannot request adjustment');

  await as(fin1, 'aal2', true);
  const adjReq = (await one(`select public.request_wallet_adjustment($1, 250, 'USD', 'credit', 'Goodwill fee credit') r`, [orgA])).r;
  ok(adjReq.ok === true && adjReq.status === 'requested' && !!adjReq.staff_approval_id, 'Finance 1 requests adjustment (+250) with reason');

  // Maker cannot approve own request
  ok(/MAKER_CANNOT_APPROVE/.test((await tryq(`select public.decide_wallet_adjustment($1, true, 'self approve')`, [adjReq.id])).err ?? ''), 'maker Fin1 cannot approve own adjustment');

  // Checker with stale 2FA refused
  await as(fin2, 'aal2', false);
  ok(/STEP_UP_REQUIRED/.test((await tryq(`select public.decide_wallet_adjustment($1, true, 'stale checker')`, [adjReq.id])).err ?? ''), 'checker Fin2 with stale 2FA refused (STEP_UP_REQUIRED)');

  // Checker Fin2 with fresh 2FA approves
  await as(fin2, 'aal2', true);
  const adjDec = (await one(`select public.decide_wallet_adjustment($1, true, 'Verified goodwill credit') r`, [adjReq.id])).r;
  await owner();
  const adjAudits = await all(`select action, before, after from public.audit_log where entity = 'wallet_adjustment' and entity_id = $1 order by id`, [adjReq.id]);
  ok(
    adjDec.ok === true && adjDec.status === 'executed' && !!adjDec.journal_id &&
      Number(adjDec.new_balance_minor) === Number(adjDec.old_balance_minor) + 250 &&
      adjAudits.some((a) => a.action === 'wallet.adjustment_requested' && a.before?.balance_minor != null && a.after?.status === 'requested') &&
      adjAudits.some((a) => a.action === 'wallet.adjustment_approved' && a.before?.balance_minor != null && Number(a.after?.balance_minor) === Number(adjDec.new_balance_minor)),
    'Finance 2 approves adjustment -> linked journal posted, old/new balances audited on both steps',
  );

  // ── 10. Emergency stop blocks new debits but allows refund, revoke, statements, hold release ──
  // Prepare a hold + debit adjustment request while enabled
  await asService();
  const stopHold = (await one(`select public.reserve_wallet_hold($1, 100, 'USD', 'sourcing', 'rfq', $2, null, null) r`, [orgA, `stop-h-${stamp}`])).r;
  await as(fin1, 'aal2', true);
  const debitAdj = (await one(`select public.request_wallet_adjustment($1, 50, 'USD', 'debit', 'Test debit adj before stop') r`, [orgA])).r;
  await as(ownerA);
  const mStop = (await one(`select public.create_mandate('sample', 'USD', 'v1.0', true, null, null, null, null, null, null, null) r`)).r;

  // Enable emergency stop!
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(false, 'PV2B stop verification')`);

  // New debits blocked: reserve_wallet_hold, capture_wallet_hold, wallet_charge_billable_event, retry_failed_charge, debit adjustment
  await asService();
  ok(/DEBITS_PAUSED/.test((await tryq(`select public.reserve_wallet_hold($1, 50, 'USD', 'sourcing', 'rfq', $2, null, null)`, [orgA, `stop-h2-${stamp}`])).err ?? ''), 'emergency stop blocks reserve_wallet_hold');
  ok(/DEBITS_PAUSED/.test((await tryq(`select public.capture_wallet_hold($1, 'sourcing', 100)`, [stopHold.hold_id])).err ?? ''), 'emergency stop blocks capture_wallet_hold');
  const stopCharge = (await one(`select public.wallet_charge_billable_event($1, $2, 'USD', 'sample', 50, 'autopay') r`, [`stop-ch-${stamp}`, orgA])).r;
  ok(stopCharge.ok === false && stopCharge.code === 'DEBITS_PAUSED', 'emergency stop blocks wallet_charge_billable_event');
  await as(ownerA);
  const stopRetry = (await one(`select public.retry_failed_charge($1, true) r`, [stopCharge.failed_charge_id])).r;
  ok(stopRetry.ok === false && stopRetry.code === 'DEBITS_PAUSED', 'emergency stop blocks retry_failed_charge');
  await as(fin2, 'aal2', true);
  ok(/DEBITS_PAUSED/.test((await tryq(`select public.decide_wallet_adjustment($1, true, 'try debit during stop')`, [debitAdj.id])).err ?? ''), 'emergency stop blocks debit wallet adjustment');

  // Allowed during stop: refund, release_hold, revoke_mandate, statement, balances, credit adjustment
  await asService();
  const stopRefund = (await one(`select public.refund_wallet_billable_event($1, 50, $2, 'refund during stop') r`, [`fail-auto-${stamp}`, `rk-stop-${stamp}`])).r;
  await db.query(`select public.release_hold($1, 'cancel during stop', false)`, [stopHold.hold_id]);
  await as(ownerA);
  const stopRevoke = (await one(`select public.revoke_mandate($1, 'revoke during stop') r`, [mStop.id])).r;
  const stopSt = await all(`select * from public.my_wallet_statement('USD', null, null, null, 20, 0)`);
  const stopBal = await all(`select * from public.my_wallet_balances()`);
  ok(
    stopRefund.ok === true && stopRevoke.status === 'revoked' && stopSt.length > 0 && stopBal.length > 0,
    'during emergency stop: refund, hold release, revoke_mandate, my_wallet_statement, and my_wallet_balances all keep working',
  );

  // Ledger balance invariant across the entire DB
  await owner();
  const unbalanced = Number(
    (
      await one(
        `select count(*) n from (
           select le.journal_id, la.currency
             from public.ledger_entries le
             join public.ledger_accounts la on la.id = le.account_id
            group by 1, 2
           having sum(le.debit_cents) <> sum(le.credit_cents)
         ) x`,
      )
    ).n,
  );
  ok(unbalanced === 0, `double-entry ledger balanced across all currencies (unbalanced=${unbalanced})`);
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end().catch(() => {});
  }
}

for (let attempt = 1; attempt <= 5; attempt++) {
  try {
    await runSuiteOnce();
    break;
  } catch (e) {
    if (e.code === '40P01' && attempt < 5) {
      console.log(`↻ deadlock on attempt ${attempt}: ${e.detail ?? e.message}`);
      await new Promise((r) => setTimeout(r, 600 * attempt));
      continue;
    }
    console.error('✘ crashed:', e.message, e.detail ?? '');
    failed++;
    break;
  }
}

console.log(failed ? `\npv2-wallet-management: ${failed} check(s) failed` : '\npv2-wallet-management: all passed');
process.exit(failed ? 1 : 0);
