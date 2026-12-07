// Pricing v2 · PV2-A (Migration 322) — Wallet Gateway, Controls, Idempotency & QUOTE_REQUIRED vs FREE
// STAGING ONLY, one rolled-back transaction, synthetic tenants & ephemeral non-commercial test amounts only.
// Run (pass after / in-tx): node supabase/tests/pv2-wallet-gateway.test.mjs
// Run (fail before proof):    SKIP_MIGRATION=1 node supabase/tests/pv2-wallet-gateway.test.mjs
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
const all = async (q, p = []) => (await db.query(q, p)).rows;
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

const MIG_FILE = '20261101000322_pv2_wallet_gateway_controls.sql';
const MIG_PATHS = [
  `supabase/migrations/${MIG_FILE}`,
  `docs/pricing-v2/wip/${MIG_FILE}`,
];
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const safeTag = stamp.replace(/[^a-z0-9]/g, '').slice(-8);

const mkUser = async (tag, role = null, divs = []) => {
  const email = `pv2a-${tag}-${stamp}@example.com`;
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now())
       returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PV2A ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  for (const [d, r] of divs) {
    await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), $3) on conflict do nothing`, [id, d, r]);
  }
  return id;
};

try {
  await db.query('begin');

  if (!process.env.SKIP_MIGRATION) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_FILE])).n;
    if (applied === 0) {
      const path = MIG_PATHS.find((p) => fs.existsSync(p));
      if (!path) throw new Error(`Missing migration file ${MIG_FILE}`);
      await db.query(fs.readFileSync(path, 'utf8'));
    }
  }

  // Ensure deterministic boolean flag setup inside rolled-back tx
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings(key, value, is_public) values ('platform_currency', '"USD"'::jsonb, true) on conflict (key) do update set value = '"USD"'::jsonb`);
  await db.query(`insert into site_settings(key, value, is_public) values ('ads_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings(key, value, is_public) values ('pool_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);

  const custA = await mkUser('custa');
  const custB = await mkUser('custb');
  const admin = await mkUser('adm', 'admin');
  const support = await mkUser('sup', 'support', [['DS', 'staff'], ['SRC', 'staff']]);

  const orgA = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'US', 'verified', true) returning id`, [`TEST PV2A Org A ${stamp}`])).id;
  const orgB = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'US', 'verified', true) returning id`, [`TEST PV2A Org B ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgA, custA, orgB, custB]);

  const fundOrg = async (org, amt, tag) => {
    await owner();
    await db.query(
      `select post_journal($1, jsonb_build_array(
         jsonb_build_object('account', cash_account('USD'), 'debit', $2::bigint, 'credit', 0),
         jsonb_build_object('account', wallet_account($3, 'USD'), 'debit', 0, 'credit', $2::bigint, 'org', $3::text)
       ), $4, 'topup', 'organization', $3)`,
      [`PV2A topup ${tag}`, amt, org, `pv2a-topup-${tag}-${stamp}`],
    );
  };

  // ── 1. Grants, RLS & Safe Read Surface ──
  const privFns = [
    'pay_event(text,uuid,text,text,bigint,text,text,uuid,text,text,text,uuid)',
    'refund_event(text,bigint,text,text)',
    'wallet_mandate_ok(uuid,text,text,bigint)',
    'assert_wallet_debit_allowed()',
    'billing_new_debits_enabled()',
    'record_pending_billable_event(text,uuid,text,text,bigint,text,text,uuid,text,text,uuid)',
  ];
  for (const sig of privFns) {
    const g = await tryq(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(!g.err && g.rows[0] && !g.rows[0].a && !g.rows[0].u && g.rows[0].s, `grants: ${sig} is service_role only`);
  }
  const admPriv = await tryq(`select has_function_privilege('anon', 'public.admin_set_new_debits_enabled(boolean,text)'::regprocedure, 'execute') a, has_function_privilege('authenticated', 'public.admin_set_new_debits_enabled(boolean,text)'::regprocedure, 'execute') u`);
  ok(!admPriv.err && !admPriv.rows[0]?.a && admPriv.rows[0]?.u, 'grants: admin_set_new_debits_enabled revoked from anon, executable by authenticated (guarded inside)');

  // Direct writes refused for customers
  await as(custA);
  const directIns = await tryq(`insert into public.billable_events(event_key, org_id, currency, service_code) values ($1, $2, 'USD', 'rfq')`, [`hack-${stamp}`, orgA]);
  const directCtrl = await tryq(`update public.billing_controls set new_debits_enabled = false`);
  ok(/permission denied/i.test(directIns.err ?? '') && /permission denied/i.test(directCtrl.err ?? ''), 'RLS/grants: customers cannot write billable_events or billing_controls directly');

  // Non-admin / stale 2FA refused on emergency stop toggle
  const nonAdmStop = await tryq(`select public.admin_set_new_debits_enabled(false, 'nope')`);
  ok(/FORBIDDEN/.test(nonAdmStop.err ?? ''), `customer cannot toggle emergency stop (${nonAdmStop.err})`);
  await as(admin, 'aal2', false);
  const staleStop = await tryq(`select public.admin_set_new_debits_enabled(false, 'stale')`);
  ok(/STEP_UP_REQUIRED/.test(staleStop.err ?? ''), `stale 2FA admin rejected with STEP_UP_REQUIRED (${staleStop.err})`);

  await as(admin, 'aal2', true);
  const ctrlRes = await tryq(`select public.get_billing_controls() r`);
  ok(!ctrlRes.err && ctrlRes.rows[0]?.r?.new_debits_enabled === true, 'billing_controls.new_debits_enabled defaults to true');

  // ── 2. Gateway pay_event: exact, insufficient, excess, NULL=RATE_UNSET, 0=FREE, replay, concurrent reasoning, competing, cross-org, autopay ──
  await owner();
  await fundOrg(orgA, 1000, 'a1');
  await fundOrg(orgB, 500, 'b1');

  await asService();
  // 2a. NULL amount -> RATE_UNSET (posts nothing)
  const rNull = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', null, 'explicit', 'test', null, 'null rate') r`, [`ev-null-${stamp}`, orgA]);
  ok(/RATE_UNSET/.test(rNull.err ?? ''), `pay_event(NULL) raises RATE_UNSET (${rNull.err})`);
  await owner();
  const beNullCnt = await tryq(`select count(*)::int n from public.billable_events where event_key = $1`, [`ev-null-${stamp}`]);
  ok(!beNullCnt.err && beNullCnt.rows[0]?.n === 0, 'pay_event(NULL) inserts 0 billable_events');

  // 2b. 0 amount -> explicit FREE (captured with 0 debit, no journal, idempotent)
  await asService();
  const rFree1 = await tryq(`select public.pay_event($1, $2, 'USD', 'dropship_request', 0, 'explicit', 'test', null, 'free event') r`, [`ev-free-${stamp}`, orgA]);
  const rFree2 = await tryq(`select public.pay_event($1, $2, 'USD', 'dropship_request', 0, 'explicit', 'test', null, 'free event') r`, [`ev-free-${stamp}`, orgA]);
  ok(!rFree1.err && rFree1.rows[0]?.r?.status === 'captured' && rFree1.rows[0]?.r?.journal_id === null && rFree2.rows[0]?.r?.replayed === true && rFree2.rows[0]?.r?.event_id === rFree1.rows[0]?.r?.event_id,
    'pay_event(0) records FREE event as captured with null journal_id and is idempotent');

  // 2c. Autopay mode refused by stub wallet_mandate_ok -> AUTOPAY_MANDATE_REQUIRED
  const rAuto = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 100, 'autopay', 'test', null, 'autopay test') r`, [`ev-auto-${stamp}`, orgA]);
  ok(/AUTOPAY_MANDATE_REQUIRED/.test(rAuto.err ?? ''), `pay_event('autopay') rejected by stub wallet_mandate_ok (${rAuto.err})`);

  // 2d. Exact debit + replay + opening-debit=closing
  const openA = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const rExact1 = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 1000, 'explicit', 'test', null, 'exact debit') r`, [`ev-exact-${stamp}`, orgA]);
  const rExact2 = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 1000, 'explicit', 'test', null, 'exact debit') r`, [`ev-exact-${stamp}`, orgA]);
  await owner();
  const closeA = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const evExactRes = await tryq(`select count(*)::int n from public.billable_events where event_key = $1`, [`ev-exact-${stamp}`]);
  const jExactCnt = Number((await one(`select count(*) n from public.journals where idempotency_key = $1`, [`ev:ev-exact-${stamp}`])).n);
  ok(!rExact1.err && rExact1.rows[0]?.r?.status === 'captured' && rExact2.rows[0]?.r?.replayed === true
     && rExact1.rows[0]?.r?.journal_id === rExact2.rows[0]?.r?.journal_id
     && evExactRes.rows[0]?.n === 1 && jExactCnt === 1 && openA - 1000 === closeA && closeA === 0,
    `exact debit 1000 -> closing ${closeA}, replay idempotent (1 event, 1 journal)`);

  // Concurrency check: verify pay_event acquires pg_advisory_xact_lock BEFORE reading billable_events and uses ON CONFLICT DO NOTHING
  const peDef = await tryq(`select pg_get_functiondef('public.pay_event(text,uuid,text,text,bigint,text,text,uuid,text,text,text,uuid)'::regprocedure) d`);
  ok(!peDef.err && /pg_advisory_xact_lock/i.test(peDef.rows[0]?.d ?? '') && /on conflict \(event_key\) do nothing/i.test(peDef.rows[0]?.d ?? ''),
    'concurrency: pay_event serializes per-(org,currency) wallet lock and handles concurrent unique event_key via ON CONFLICT');

  // 2e. Insufficient / excess funds -> refused, no overdraft
  await asService();
  const rInsuff = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 1, 'explicit', 'test', null, 'overdraft test') r`, [`ev-ins-${stamp}`, orgA]);
  ok(/WALLET_INSUFFICIENT/.test(rInsuff.err ?? ''), `pay_event on 0 balance raises WALLET_INSUFFICIENT (${rInsuff.err})`);

  // 2f. Cross-org event_key reuse refused
  const rCross = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 100, 'explicit', 'test', null, 'cross org') r`, [`ev-exact-${stamp}`, orgB]);
  await owner();
  const balBAfterCross = Number((await one(`select wallet_balance($1, 'USD') b`, [orgB])).b);
  ok(/EVENT_KEY_CONFLICT/.test(rCross.err ?? '') && balBAfterCross === 500, `cross-org event_key reuse refused (${rCross.err}); Org B untouched (${balBAfterCross})`);

  // 2g. Two distinct events competing for one balance (Org B has 500: 350 succeeds, 200 refused, 150 succeeds)
  await asService();
  const rComp1 = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 350, 'explicit', 'test', null, 'compete 1') r`, [`ev-c1-${stamp}`, orgB]);
  const rComp2 = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 200, 'explicit', 'test', null, 'compete 2') r`, [`ev-c2-${stamp}`, orgB]);
  const rComp3 = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 150, 'explicit', 'test', null, 'compete 3') r`, [`ev-c3-${stamp}`, orgB]);
  await owner();
  const balBComp = Number((await one(`select wallet_balance($1, 'USD') b`, [orgB])).b);
  ok(!rComp1.err && /WALLET_INSUFFICIENT/.test(rComp2.err ?? '') && !rComp3.err && balBComp === 0,
    `competing events: 350 ok, 200 refused (WALLET_INSUFFICIENT), 150 ok -> exact 0 closing (${balBComp})`);

  // Customer-safe view / RPC isolation: Org A sees own events, 0 of Org B, and zero internal fields
  await as(custA);
  const myViewRes = await tryq(`select * from public.my_billable_events`);
  const myRpcRes = await tryq(`select * from public.list_my_billable_events(50, 0)`);
  const leakedB = (myViewRes.rows ?? []).some((r) => r.org_id === orgB) || (myRpcRes.rows ?? []).some((r) => r.org_id === orgB);
  const hasOwnA = (myViewRes.rows ?? []).some((r) => r.event_key === `ev-exact-${stamp}`) && (myRpcRes.rows ?? []).some((r) => r.event_key === `ev-exact-${stamp}`);
  const noInternal = !Object.keys(myViewRes.rows[0] ?? {}).some((k) => /margin|cost|created_by|error_code|pending_refund/.test(k));
  ok(!myViewRes.err && !myRpcRes.err && !leakedB && hasOwnA && noInternal,
    'customer safe reads: my_billable_events & list_my_billable_events show own org only with no internal fields');

  // ── 3. Refund caps (partial, duplicate, pending cap, over-refund, during emergency stop) ──
  await owner();
  await fundOrg(orgA, 2000, 'a2');
  await asService();
  const rCap = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 1000, 'explicit', 'test', null, 'refundable') r`, [`ev-ref-${stamp}`, orgA]);
  ok(!rCap.err && rCap.rows[0]?.r?.status === 'captured', 'created refundable 1000 event');

  // Partial 400 + duplicate replay + second partial 300
  const rf1 = await tryq(`select public.refund_event($1, 400, $2, 'partial 1') r`, [`ev-ref-${stamp}`, `rk1-${stamp}`]);
  const rf1Dup = await tryq(`select public.refund_event($1, 400, $2, 'partial 1') r`, [`ev-ref-${stamp}`, `rk1-${stamp}`]);
  const rf2 = await tryq(`select public.refund_event($1, 300, $2, 'partial 2') r`, [`ev-ref-${stamp}`, `rk2-${stamp}`]);
  ok(!rf1.err && rf1Dup.rows[0]?.r?.replayed === true && rf1Dup.rows[0]?.r?.journal_id === rf1.rows[0]?.r?.journal_id && !rf2.err && Number(rf2.rows[0]?.r?.refunded_minor) === 700,
    'refund_event partial (400), duplicate replay (idempotent), partial 2 (300 -> total 700)');

  // Pending refund row (200) leaves only 100 available
  await owner();
  const evRefRow = await tryq(`select id from public.billable_events where event_key = $1`, [`ev-ref-${stamp}`]);
  if (evRefRow.rows[0]?.id) {
    await db.query(`insert into public.billable_event_refunds(billable_event_id, refund_key, org_id, currency, amount_minor, status, reason) values ($1, $2, $3, 'USD', 200, 'pending', 'pending cap')`, [evRefRow.rows[0].id, `rk-pend-${stamp}`, orgA]);
  }
  await asService();
  const rfOver = await tryq(`select public.refund_event($1, 150, $2, 'over cap') r`, [`ev-ref-${stamp}`, `rk-over-${stamp}`]);
  ok(/REFUND_EXCEEDS_CAPTURED/.test(rfOver.err ?? ''), `over-refund incl. pending cap refused (${rfOver.err})`);

  // Emergency stop ON (admin + fresh step-up) -> blocks NEW debits across ALL paths, while refund_event STILL WORKS!
  await as(admin, 'aal2', true);
  const stopRes = await tryq(`select public.admin_set_new_debits_enabled(false, 'Emergency incident test') r`);
  await owner();
  const auditStop = await one(`select details from public.audit_log where action = 'billing_controls.emergency_stop' order by id desc limit 1`);
  ok(!stopRes.err && stopRes.rows[0]?.r?.new_debits_enabled === false && auditStop?.details?.old?.new_debits_enabled === true && auditStop?.details?.new?.new_debits_enabled === false,
    'emergency stop toggled OFF with admin + step-up + old/new audit log');

  // Verify refund_event (final 100) STILL WORKS while debits are paused!
  await asService();
  const rfFinal = await tryq(`select public.refund_event($1, 100, $2, 'refund during pause') r`, [`ev-ref-${stamp}`, `rk-final-${stamp}`]);
  ok(!rfFinal.err && Number(rfFinal.rows[0]?.r?.refunded_minor) === 800, 'refund_event succeeds even when emergency stop is ON');

  // Replay of already-captured pay_event still returns replayed=true during emergency stop
  const rRepPaused = await tryq(`select public.pay_event($1, $2, 'USD', 'qc', 1000, 'explicit', 'test', null, 'exact debit') r`, [`ev-exact-${stamp}`, orgA]);
  ok(!rRepPaused.err && rRepPaused.rows[0]?.r?.replayed === true, 'idempotent replay of existing pay_event succeeds during emergency stop');

  // ── 4. All debit paths honour BOTH emergency stop (DEBITS_PAUSED) AND wallet_enabled=false (WALLET_DISABLED) ──
  await owner();
  await fundOrg(orgA, 100000, 'a3');
  // Open hold placed BEFORE pause (temporarily resume to place hold, verify hold subtracts from available, then pause again)
  await tryq(`update public.billing_controls set new_debits_enabled = true where id = 1`);
  const balBeforeHold = Number((await one(`select wallet_available($1, 'USD') a`, [orgA])).a);
  await asService();
  const openHoldId = (await one(`select public.place_hold($1, 100, 'dropship', 'test_hold', $2) id`, [orgA, `h-open-${stamp}`])).id;
  await owner();
  const balDuringHold = Number((await one(`select wallet_available($1, 'USD') a`, [orgA])).a);
  ok(balBeforeHold - balDuringHold === 100, `hold subtracts from wallet_available (${balBeforeHold} -> ${balDuringHold})`);
  await tryq(`update public.billing_controls set new_debits_enabled = false where id = 1`);

  // Fixtures for order/proforma/pool/ad/dropship/saas/reweigh
  const divSRC = (await one(`select division_id_of('SRC') id`)).id;
  const ord1 = (await one(`insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, total_cents, deposit_cents, currency, is_seed) values ($1, $2, 'PV2A Ord', 'deposit_pending', 1, 500, 500, 500, 'USD', true) returning id`, [orgA, divSRC])).id;
  const pf1 = (await one(`insert into documents(org_id, division_id, doc_type, number, amount_cents, paid_cents, currency, status, is_seed, data) values ($1, $2, 'proforma_invoice', $3, 500, 0, 'USD', 'awaiting_payment', true, '{"service":"brand"}'::jsonb) returning id`, [orgA, divSRC, `PF-PV2A-${stamp}`])).id;
  const sup = await one(`select id from suppliers where verified and archived_at is null limit 1`);
  const cat = await one(`select id from categories limit 1`);
  const prod = await one(`insert into products(supplier_id, category_id, title, slug, moq, incoterm, status) values ($1, $2, 'PV2A Pool Prod', $3, 10, 'FOB', 'live') returning id`, [sup.id, cat.id, `pv2a-prod-${stamp}`]);
  await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 10, 500, 'USD')`, [prod.id]);
  const pool = (await one(`insert into pools(code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed) values ($1, $2, $3, division_id_of('POOL'), 'open', 100, 0, 10, 10, now() + interval '5 days', 500, 'USD', 20, true) returning id`, [`POOL-PV2A-${stamp}`, prod.id, sup.id])).id;
  const adCamp = (await one(`insert into ad_campaigns(org_id, name, placement, headline, link, max_cpc_cents, daily_budget_cents, currency, status, is_seed) values ($1, 'PV2A Ad', 'home_banner', 'Ad', 'https://example.com', 100, 5000, 'USD', 'active', true) returning id`, [orgA])).id;
  const planCode = `pv2a_plan_${safeTag}`;
  await db.query(`insert into saas_plans(code, name, service, division_id, billing_interval, price_cents, active, is_test) values ($1, 'PV2A Plan', 'sourcing', $2, 'monthly', 500, true, true)`, [planCode, divSRC]);

  // Dropship fixtures (store_order, sample variant, plan sub, reweigh)
  await db.query(`insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`, [orgA]);
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'AE') on conflict do nothing`, [orgA]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set payment_mode = 'wallet', auto_pay = false`, [orgA]);
  const dsProd = await one(`insert into dropship_products(title, weight_g, dimensions_cm, min_order_qty, source_type, fulfilment_type, product_price_cents, origin_country, status) values ('PV2A DS Prod', 200, '{"l":10,"w":10,"h":10}'::jsonb, 1, 'own_warehouse', 'fast_ship', 500, 'CN', 'active') returning id`);
  const dsVar = await one(`insert into dropship_variants(product_id, options, price_adjust_cents, sort) values ($1, '{"Size":"M"}'::jsonb, 0, 0) returning id, item_id`, [dsProd.id]);
  await db.query(`update item_master set hs_code = '851679', hs_code_source = 'manual' where id = $1`, [dsVar.item_id]);
  await db.query(`insert into dropship_routes(product_id, destination_country, shipping_method, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active) values ($1, 'AE', 'standard', 900, 200, 5, 8, true)`, [dsProd.id]);
  await db.query(`insert into carriers(code, name, active) values ('yunexpress', 'YunExpress', true) on conflict (code) do nothing`);
  const rcId = (await one(`select publish_shipping_rate_card('yunexpress', 'standard', 'PV2A-AE', 'AE', 200, 50, 5, 8, 30000, 5000, 100, true, false, false, false, 'PV2A AE') id`)).id;
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 20, 'PV2A stock', default_warehouse_code(), null)`, [dsVar.item_id]);
  const dsSo = (await one(`insert into store_orders(org_id, kind, channel, external_order_id, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, incoterm, billed_weight_g, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, is_test) values ($1, 'store', 'manual', $2, 'PV2A Buyer', '{"line1":"1 St","city":"Dubai"}'::jsonb, 'AE', 'USD', 'standard', 'DDP', 200, 500, 100, 200, 800, 800, 'unpaid', true) returning id`, [orgA, `pv2a-so-${stamp}`])).id;
  await db.query(`insert into store_order_items(store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents) values ($1, $2, $3, $4, 'PV2A-M', 'PV2A DS Prod', 'fast_ship', 1, 500, 500, 500, 500)`, [dsSo, dsProd.id, dsVar.id, dsVar.item_id]);
  await db.query(`insert into dropship_plans(code, name, price_cents, active) values ('pv2a_ds', 'PV2A DS', 500, true) on conflict (code) do update set price_cents = 500, active = true`);
  await db.query(`insert into dropship_plan_subscriptions(org_id, plan_code, status, trial_ends_at, plan_approved_at) values ($1, 'pv2a_ds', 'trial', now() - interval '1 hour', now()) on conflict (org_id) do update set plan_code = 'pv2a_ds', status = 'trial', trial_ends_at = now() - interval '1 hour', plan_approved_at = now()`, [orgA]);
  await db.query(`select set_config('octopus.saas_switch', 'on', true)`);
  await db.query(`update saas_billing_settings set enabled = true where id = 1`);
  await db.query(`select set_config('octopus.saas_switch', '', true)`);

  // Reweigh fixture
  const defW = (await one(`select default_warehouse_code() c`)).c;
  const fvRw = (await one(`insert into fee_versions(version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days) select coalesce(max(version), 0) + 777, 100, 50, 0, 0, 100, 0, 'superseded', now(), $1, $2, division_id_of('3PL'), 10, 5, 7 from fee_versions returning id`, [admin, support])).id;
  const dsSoRw = (await one(`insert into store_orders(org_id, kind, channel, external_order_id, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, incoterm, billed_weight_g, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, shipping_rate_card_id, fee_version_id, payment_state, is_test) values ($1, 'store', 'manual', $2, 'PV2A RW', '{"line1":"1 St","city":"Dubai"}'::jsonb, 'AE', 'USD', 'standard', 'DDP', 200, 500, 100, 200, 800, 800, $3, $4, 'paid', true) returning id`, [orgA, `pv2a-rw-${stamp}`, rcId, fvRw])).id;
  const boxRw = (await one(`insert into wh_boxes(warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'PV2A Box', 100, 100, 100, 50) returning id`, [defW, `PV2AB${safeTag.toUpperCase()}`])).id;
  await db.query(`insert into wh_orders(warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, packed_at) values ($1, 'dropship', $2, 'PV2A RW', '{"line1":"1 St","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'packed', $3, 800, 10, 800, now())`, [defW, dsSoRw, boxRw]);

  const checkAllBlocked = async (expectedCode, label) => {
    const chk = async (q, p, desc) => {
      const r = await tryq(q, p);
      const hit = Boolean(r.err && r.err.includes(expectedCode));
      ok(hit, `${desc} -> ${expectedCode}${hit ? '' : ` (got: ${r.err ?? 'SUCCEEDED'})`}`);
    };
    await asService();
    await chk(`select public.pay_event($1, $2, 'USD', 'qc', 100, 'explicit')`, [`pe-${label}-${stamp}`, orgA], `${label}: pay_event`);
    await chk(`select public.wallet_charge($1, 100, 'test', 'service_fees', $2)`, [orgA, `wc-${label}-${stamp}`], `${label}: wallet_charge`);
    await chk(`select public.place_hold($1, 100, 'dropship', 'test_h', $2)`, [orgA, `ph-${label}-${stamp}`], `${label}: place_hold`);
    if (expectedCode === 'DEBITS_PAUSED') {
      await chk(`select public.capture_hold($1, 'dropship', 100)`, [openHoldId], `${label}: capture_hold`);
    }
    await chk(`select public.create_escrow_hold_internal($1, $2, 'sourcing', 'order', $3, 'wallet', 500, 'USD', $4)`, [orgA, divSRC, ord1, `eh-${label}-${stamp}`], `${label}: create_escrow_hold_internal(wallet)`);
    await chk(`select public.ds_order_charge_core($1, 'wallet', 'merchant')`, [dsSo], `${label}: ds_order_charge_core(wallet)`);
    await chk(`select public.ds_order_charge_core($1, 'protection', 'merchant')`, [dsSo], `${label}: ds_order_charge_core(protection)`);
    ok((await one(`select payment_state from public.store_orders where id = $1`, [dsSo])).payment_state === 'unpaid', `${label}: ds_order stays unpaid (no fallback)`);
    await chk(`select public.ds_billing_charge($1)`, [orgA], `${label}: ds_billing_charge`);
    await chk(`select public.record_ad_click($1, $2)`, [adCamp, `fp-${label}-${stamp}`], `${label}: record_ad_click`);
    ok((await one(`select status from public.ad_campaigns where id = $1`, [adCamp])).status === 'active', `${label}: ad_campaign not falsely paused`);

    await as(support, 'aal2', true);
    await chk(`select public.ds10_reweigh_decide($1, 'charge')`, [dsSoRw], `${label}: ds10_reweigh_decide(charge)`);

    await as(custA, 'aal2', true);
    await chk(`select public.create_dropship_sample_order($1, 1, 'AE', 'standard', 'Buyer', '+97150', '{"line1":"1 St","city":"Dubai"}'::jsonb, $2)`, [dsVar.id, `smp-${label}-${stamp}`], `${label}: create_dropship_sample_order`);
    await chk(`select public.subscribe_saas_plan($1, $2, 'pay_now', 'wallet', $3)`, [orgA, planCode, `saas-${label}-${stamp}`], `${label}: subscribe_saas_plan(wallet)`);
    await chk(`select public.join_pool($1, 10, null, 'wallet', null, 'Default')`, [pool], `${label}: join_pool(wallet)`);
    await chk(`select public.pay_service_proforma($1, 500, 'wallet', null, $2)`, [pf1, `pf-${label}-${stamp}`], `${label}: pay_service_proforma(wallet)`);
    await chk(`select public.record_payment($1, 500, 'wallet', $2)`, [ord1, `rp-${label}-${stamp}`], `${label}: record_payment(wallet)`);
    await owner();
  };

  await db.query('savepoint blk_stop');
  await checkAllBlocked('DEBITS_PAUSED', 'emergency_stop');
  await db.query('rollback to savepoint blk_stop');

  // Verify release_hold still works when debits are paused
  await asService();
  const relHold = await tryq(`select public.release_hold($1, 'cancel during emergency stop')`, [openHoldId]);
  ok(!relHold.err, `release_hold works during emergency stop (${relHold.err ?? 'ok'})`);

  // Resume debits, disable wallet_enabled -> check WALLET_DISABLED across all paths
  await as(admin, 'aal2', true);
  await tryq(`select public.admin_set_new_debits_enabled(true, 'Resume after test')`);
  await owner();
  await db.query(`update site_settings set value = 'false'::jsonb where key = 'wallet_enabled'`);
  await db.query('savepoint blk_wal');
  await checkAllBlocked('WALLET_DISABLED', 'wallet_disabled');
  await db.query('rollback to savepoint blk_wal');

  // Re-enable wallet_enabled for idempotency & pricing state checks
  await db.query(`update site_settings set value = 'true'::jsonb where key = 'wallet_enabled'`);

  // ── 5. Idempotency-after-insert fixes (core_submit_rfq, create_dropship_product_request, subscribe_saas_plan) ──
  // 5a. submit_rfq / core_submit_rfq replay creates ONE rfq + ONE billable_event + ONE charge
  await db.query(`insert into service_prices(service_code, amount_minor, currency, effective_from) values ('rfq', 250, 'USD', now() - interval '1 second')`);
  const balPreRfq = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  await as(custA, 'aal1');
  const rfqRes1 = await tryq(`select public.submit_rfq('PV2A Idem RFQ', 100, 'Details', null, 'AE', 'Dubai', 100, 'FOB', $1) id`, [`rfq-idem-${stamp}`]);
  const rfqRes2 = await tryq(`select public.submit_rfq('PV2A Idem RFQ', 100, 'Details', null, 'AE', 'Dubai', 100, 'FOB', $1) id`, [`rfq-idem-${stamp}`]);
  await owner();
  const balPostRfq = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const rfqRows = Number((await one(`select count(*) n from public.rfqs where org_id = $1 and title = 'PV2A Idem RFQ'`, [orgA])).n);
  ok(!rfqRes1.err && rfqRes1.rows[0]?.id === rfqRes2.rows[0]?.id && rfqRows === 1 && balPreRfq - balPostRfq === 250,
    `submit_rfq replay creates 1 RFQ (${rfqRows}) and 1 charge (${balPreRfq - balPostRfq})`);

  // 5b. create_dropship_product_request replay creates ONE rfq + ONE dpr + ONE charge (with ephemeral >0 price)
  await db.query(`insert into service_prices(service_code, amount_minor, currency, effective_from) values ('dropship_request', 300, 'USD', now() - interval '1 second')`);
  const balPreDpr = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  await as(custA, 'aal1');
  const dpr1 = (await one(`select public.create_dropship_product_request('PV2A DS Req', 'https://example.com/p', 'Home', 400, '50 to 200', array['AE'], false, null, '{}'::text[], $1) r`, [`dpr-idem-${stamp}`])).r;
  const dpr2 = (await one(`select public.create_dropship_product_request('PV2A DS Req', 'https://example.com/p', 'Home', 400, '50 to 200', array['AE'], false, null, '{}'::text[], $1) r`, [`dpr-idem-${stamp}`])).r;
  await owner();
  const balPostDpr = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const dprCnt = Number((await one(`select count(*) n from public.dropship_product_requests d join public.rfqs r on r.id = d.rfq_id where r.org_id = $1 and r.title = 'PV2A DS Req'`, [orgA])).n);
  const dprRfqCnt = Number((await one(`select count(*) n from public.rfqs where org_id = $1 and title = 'PV2A DS Req'`, [orgA])).n);
  ok(dpr1.rfq_id === dpr2.rfq_id && dpr2.idempotent === true && dprCnt === 1 && dprRfqCnt === 1 && balPreDpr - balPostDpr === 300,
    `create_dropship_product_request replay creates 1 rfq (${dprRfqCnt}), 1 dpr (${dprCnt}), 1 charge (${balPreDpr - balPostDpr})`);

  // 5c. subscribe_saas_plan replay creates ONE saas_subscription + ONE invoice + ONE charge
  const balPreSaas = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  await as(custA, 'aal1');
  const sub1 = (await one(`select public.subscribe_saas_plan($1, $2, 'pay_now', 'wallet', $3) r`, [orgA, planCode, `saas-idem-${stamp}`])).r;
  const sub2 = (await one(`select public.subscribe_saas_plan($1, $2, 'pay_now', 'wallet', $3) r`, [orgA, planCode, `saas-idem-${stamp}`])).r;
  await owner();
  const balPostSaas = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const subCnt = Number((await one(`select count(*) n from public.saas_subscriptions where org_id = $1 and plan_code = $2`, [orgA, planCode])).n);
  const invCnt = Number((await one(`select count(*) n from public.documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'plan_code' = $2`, [orgA, planCode])).n);
  ok(sub1.subscription_id === sub2.subscription_id && sub1.invoice_id === sub2.invoice_id && sub2.idempotent === true
     && subCnt === 1 && invCnt === 1 && balPreSaas - balPostSaas === Number(sub1.total_cents),
    `subscribe_saas_plan replay creates 1 subscription (${subCnt}), 1 invoice (${invCnt}), 1 charge (${balPreSaas - balPostSaas})`);

  // ── 6. Missing/Unset service price => QUOTE_REQUIRED (NOT zero), Explicit 0 => FREE, Configured >0 => Charged ──
  await db.query(`delete from public.service_prices where service_code in ('rfq', 'qc')`);
  const unsetCheck = await one(`select public.current_service_price('rfq', 'USD') r, public.current_service_price('qc', 'USD') q`);
  ok(unsetCheck.r === null && unsetCheck.q === null, 'setup: current_service_price is NULL when unset');

  const balBeforeUnset = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  await as(custA, 'aal1');
  const unsetRfqId = (await one(`select public.submit_rfq('PV2A Unset RFQ', 50, 'Needs quote', null, 'AE', 'Dubai', null, 'FOB', $1) id`, [`rfq-unset-${stamp}`])).id;
  const unsetSvcId = (await one(`select public.request_service('qc', '{"product":"Gloves"}'::jsonb, null, $1) id`, [`qc-unset-${stamp}`])).id;
  await owner();
  const balAfterUnset = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);

  const uRfq = await tryq(`select fee_minor, pricing_status, paid_via, status from public.rfqs where id = $1`, [unsetRfqId]);
  const uSvc = await tryq(`select fee_minor, pricing_status, paid_via, status from public.service_requests where id = $1`, [unsetSvcId]);
  const uBeRfq = await tryq(`select amount_minor, status, kind from public.billable_events where ref_type = 'rfq' and ref_id = $1`, [unsetRfqId]);
  const uBeSvc = await tryq(`select amount_minor, status, kind from public.billable_events where ref_type = 'service_request' and ref_id = $1`, [unsetSvcId]);
  const uNotifRfq = Number((await one(`select count(*) n from public.staff_notifications where ref_type = 'rfq' and ref_id = $1 and kind = 'pricing.quote_required'`, [unsetRfqId])).n);
  const uNotifSvc = Number((await one(`select count(*) n from public.staff_notifications where ref_type = 'service_request' and ref_id = $1 and kind = 'pricing.quote_required'`, [unsetSvcId])).n);

  ok(
    balBeforeUnset === balAfterUnset
      && uRfq.rows[0]?.pricing_status === 'QUOTE_REQUIRED' && uRfq.rows[0]?.paid_via === 'quote_required' && Number(uRfq.rows[0]?.fee_minor) === 0
      && uSvc.rows[0]?.pricing_status === 'QUOTE_REQUIRED' && uSvc.rows[0]?.paid_via === 'quote_required' && uSvc.rows[0]?.status === 'requested' && Number(uSvc.rows[0]?.fee_minor) === 0
      && uBeRfq.rows[0]?.amount_minor === null && uBeRfq.rows[0]?.status === 'pending' && uBeRfq.rows[0]?.kind === 'quote'
      && uBeSvc.rows[0]?.amount_minor === null && uBeSvc.rows[0]?.status === 'pending' && uBeSvc.rows[0]?.kind === 'quote'
      && uNotifRfq === 1 && uNotifSvc === 1,
    'unset price -> QUOTE_REQUIRED (accepted, 0 charge, unpriced billable_events, staff notified)',
  );

  // Explicit 0 -> FREE (NOT QUOTE_REQUIRED, 0 charge, no staff quote notification, captured FREE billable_event)
  await db.query(`insert into public.service_prices(service_code, amount_minor, currency, effective_from) values ('qc', 0, 'USD', now() - interval '10 minutes')`);
  await as(custA, 'aal1');
  const freeSvcId = (await one(`select public.request_service('qc', '{"product":"Free QC"}'::jsonb, null, $1) id`, [`qc-free-${stamp}`])).id;
  await owner();
  const fSvc = await tryq(`select fee_minor, pricing_status, paid_via, status from public.service_requests where id = $1`, [freeSvcId]);
  const fBe = await tryq(`select amount_minor, status, journal_id from public.billable_events where ref_type = 'service_request' and ref_id = $1`, [freeSvcId]);
  const fNotif = Number((await one(`select count(*) n from public.staff_notifications where ref_type = 'service_request' and ref_id = $1 and kind = 'pricing.quote_required'`, [freeSvcId])).n);
  ok(fSvc.rows[0]?.pricing_status === 'FREE' && fSvc.rows[0]?.paid_via === 'free' && fSvc.rows[0]?.status === 'paid' && Number(fSvc.rows[0]?.fee_minor) === 0
     && Number(fBe.rows[0]?.amount_minor) === 0 && fBe.rows[0]?.status === 'captured' && fBe.rows[0]?.journal_id === null && fNotif === 0,
    'explicit 0 price -> FREE (status=paid, paid_via=free, captured 0 billable_event, no journal, no quote notification)');

  // Configured positive price -> PRICED (charged exact amount)
  await db.query(`insert into public.service_prices(service_code, amount_minor, currency, effective_from) values ('qc', 450, 'USD', now() - interval '1 second')`);
  const balPreQc = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  await as(custA, 'aal1');
  const pricedSvcId = (await one(`select public.request_service('qc', '{"product":"Priced QC"}'::jsonb, null, $1) id`, [`qc-priced-${stamp}`])).id;
  await owner();
  const balPostQc = Number((await one(`select wallet_balance($1, 'USD') b`, [orgA])).b);
  const pSvc = await tryq(`select fee_minor, pricing_status, paid_via, status from public.service_requests where id = $1`, [pricedSvcId]);
  ok(pSvc.rows[0]?.pricing_status === 'PRICED' && pSvc.rows[0]?.paid_via === 'wallet' && pSvc.rows[0]?.status === 'paid' && Number(pSvc.rows[0]?.fee_minor) === 450 && balPreQc - balPostQc === 450,
    `configured price 450 -> PRICED (charged ${balPreQc - balPostQc}, status=${pSvc.rows[0]?.status})`);

  // ── 7. Ledger balance invariant ──
  const unbalanced = Number((await one(`select count(*) n from (select le.journal_id, la.currency from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id group by 1, 2 having sum(le.debit_cents) <> sum(le.credit_cents)) x`)).n);
  ok(unbalanced === 0, `all journals balanced per currency (unbalanced=${unbalanced})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-wallet-gateway: ${failed} check(s) failed` : '\npv2-wallet-gateway: all passed');
process.exit(failed ? 1 : 0);
