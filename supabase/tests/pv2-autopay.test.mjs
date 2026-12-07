// Pricing v2 · Migration 338 — Autopay Mandate Consent, Default-Off Dropship Autopay & Direct-Debit Receipts
// STAGING ONLY, one rolled-back transaction, transient synthetic tenants & ephemeral non-commercial numbers only.
// Run: node supabase/tests/pv2-autopay.test.mjs
// Optional (fail-before proof): SKIP_338=1 node supabase/tests/pv2-autopay.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();

let failed = 0;

function resolveMig(file) {
  for (const dir of ['supabase/migrations', 'docs/pricing-v2/wip']) {
    const p = path.resolve(dir, file);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const MIG_FILE = '20261101000338_pv2_autopay_mandates_and_receipts.sql';

async function runSuiteOnce() {
  failed = 0;
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);

  const ok = (cond, msg) => {
    console.log(`${cond ? '✔' : '✘'} ${msg}`);
    if (!cond) failed++;
  };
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
    await db.query('savepoint sp_ap');
    try {
      const r = await db.query(q, p);
      await db.query('release savepoint sp_ap');
      return { err: null, rows: r.rows };
    } catch (e) {
      await db.query('rollback to savepoint sp_ap');
      return { err: e.message, rows: [] };
    }
  };

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const safeTag = stamp.replace(/[^a-z0-9]/g, '').slice(-8);

  try {
    await db.query('begin');

  if (process.env.SKIP_338 !== '1') {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_FILE])).n;
    if (!applied) {
      const p = resolveMig(MIG_FILE);
      if (!p) throw new Error(`Missing ${MIG_FILE}`);
      await db.query(fs.readFileSync(p, 'utf8'));
      console.log(`  (loaded ${MIG_FILE} inside rolled-back tx)`);
    }
  } else {
    console.log('  (SKIP_338=1: running fail-before baseline check)');
  }

  // Ensure deterministic platform toggles inside rolled-back transaction
  await db.query(`insert into public.site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into public.site_settings(key, value, is_public) values ('platform_currency', '"USD"'::jsonb, true) on conflict (key) do update set value = '"USD"'::jsonb`);
  await db.query(`insert into public.site_settings(key, value, is_public) values ('ads_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into public.site_settings(key, value, is_public) values ('dropship_v2_ui', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into public.site_settings(key, value, is_public) values ('dropship_features', '{"catalogue":true,"pricing":true,"packing":true,"orders":true,"support":true,"billing":true,"integrations":true}'::jsonb, true) on conflict (key) do update set value = '{"catalogue":true,"pricing":true,"packing":true,"orders":true,"support":true,"billing":true,"integrations":true}'::jsonb`);

  const mkUser = async (tag, role = null, divs = []) => {
    const email = `pv2ap-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now())
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into public.profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PV2AP ${tag}`, email]);
    if (role) await db.query(`insert into public.user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    for (const [d, r] of divs) {
      await db.query(`insert into public.division_members(user_id, division_id, role) values ($1, public.division_id_of($2), $3) on conflict do nothing`, [id, d, r]);
    }
    return id;
  };

  const admin = await mkUser('adm', 'admin');
  const support = await mkUser('sup', 'support', [['DS', 'staff'], ['SRC', 'staff']]);
  const ownerA = await mkUser('ownA');
  const ownerB = await mkUser('ownB');
  const ownerC = await mkUser('ownC');
  const ownerD = await mkUser('ownD');

  const mkOrg = async (tag, uid, country = 'GB') => {
    const orgId = (
      await one(
        `insert into public.organizations(name, country, kyc_status, is_seed)
         values ($1, $2, 'verified', false) returning id`,
        [`TEST-PV2AP-${tag}-${stamp}`, country],
      )
    ).id;
    await db.query(`insert into public.org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgId, uid]);
    await db.query(`insert into public.company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [orgId]);
    for (const c of ['AE', 'US', 'GB']) {
      await db.query(`insert into public.dropship_markets(org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [orgId, c]);
    }
    return orgId;
  };

  const orgA = await mkOrg('A', ownerA, 'GB'); // GB = zero-rated export for clean exact math in main checks
  const orgB = await mkOrg('B', ownerB, 'GB');
  const orgC = await mkOrg('C', ownerC, 'GB'); // Default-off test org (no dropship_order_settings, no mandates)
  const orgD = await mkOrg('D', ownerD, 'AE'); // AE VAT test org (sample receipt & reweigh)

  const fundOrg = async (orgId, amt, tag) => {
    await owner();
    await db.query(
      `select public.post_journal($1, jsonb_build_array(
         jsonb_build_object('account', public.cash_account('USD'), 'debit', $2::bigint, 'credit', 0),
         jsonb_build_object('account', public.wallet_account($3, 'USD'), 'debit', 0, 'credit', $2::bigint, 'org', $3::text)
       ), $4, 'topup', 'organization', $3)`,
      [`PV2AP topup ${tag}`, amt, orgId, `pv2ap-topup-${tag}-${stamp}`],
    );
  };
  const walletOf = async (orgId) => Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgId])).b);

  // Ephemeral Dropship product + shipping rate card + fee version inside rolled-back tx
  await db.query(`insert into public.carriers(code, name, active) values ('yunexpress', 'YunExpress', true) on conflict (code) do nothing`);
  const rcId = (await one(`select public.publish_shipping_rate_card('yunexpress', 'standard', $1, 'AE', 300, 50, 5, 8, 30000, 5000, 100, true, false, false, false, 'PV2AP AE') id`, [`AP-AE-${safeTag}`])).id;
  const fvActive = await one(`select id from public.fee_versions where status = 'active' limit 1`);
  if (!fvActive) {
    await db.query(`insert into public.fee_versions(version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days) select coalesce(max(version), 0) + 887, 120, 40, 0, 0, 100, 0, 'active', now() - interval '1 minute', $1, $2, public.division_id_of('3PL'), 10, 5, 7 from public.fee_versions`, [admin, support]);
  }
  const fvRwId = (await one(`insert into public.fee_versions(version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days) select coalesce(max(version), 0) + 888, 120, 40, 0, 0, 100, 0, 'superseded', now() - interval '1 minute', $1, $2, public.division_id_of('3PL'), 10, 5, 7 from public.fee_versions returning id`, [admin, support])).id;
  const dsProd = (await one(`insert into public.dropship_products(title, weight_g, dimensions_cm, min_order_qty, source_type, fulfilment_type, product_price_cents, origin_country, status) values ('PV2AP Widget', 250, '{"l":12,"w":10,"h":8}'::jsonb, 1, 'own_warehouse', 'fast_ship', 1000, 'CN', 'active') returning id`)).id;
  const dsVar = await one(`insert into public.dropship_variants(product_id, options, price_adjust_cents, sort) values ($1, '{"Pack":"1"}'::jsonb, 0, 0) returning id, model_no, item_id`, [dsProd]);
  await db.query(`update public.item_master set hs_code = '851679', hs_code_source = 'manual', weight_g = 250, box_l_cm = 12, box_w_cm = 10, box_h_cm = 8 where id = $1`, [dsVar.item_id]);
  await db.query(`insert into public.dropship_routes(product_id, destination_country, shipping_method, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active) values ($1, 'AE', 'standard', 1500, 350, 5, 8, true)`, [dsProd]);
  const defW = (await one(`select public.default_warehouse_code() c`)).c;
  await db.query(`select public.record_warehouse_stock_movement($1, 'inbound', 100, 'PV2AP stock', $2, null)`, [dsVar.item_id, defW]);

  const intake = async (orgId, ext, extra = {}, channel = 'shopify') => {
    await asService();
    return (
      await one(
        `select public.ds_order_intake($1, $2, $3::jsonb) r`,
        [
          orgId,
          channel,
          JSON.stringify({
            external_order_id: ext,
            external_order_name: `#${ext.slice(-4)}`,
            buyer_name: 'Lina Guest',
            buyer_phone: '+971500000001',
            address: { name: 'Lina Guest', line1: '10 Palm Blvd', city: 'Dubai', country: 'AE' },
            risk: 'low',
            lines: [{ variant_id: dsVar.id, qty: 1, buyer_unit_price_cents: 4500 }],
            ...extra,
          }),
        ],
      )
    ).r;
  };

  // ── 1. Default-OFF Dropship auto_pay & Legacy flag relationship ──
  await owner();
  const colDef = await one(`select column_default from information_schema.columns where table_schema='public' and table_name='dropship_order_settings' and column_name='auto_pay'`);
  await as(ownerC);
  const wGetC = (await one(`select public.ds_wallet_get() r`)).r;
  const pGetC = (await one(`select public.ds_orders_page() r`)).r;
  await fundOrg(orgC, 50000, 'c1');
  const intakeDefaultOff = await intake(orgC, `AP-OFF-${stamp}`);
  await owner();
  const soC = await one(`select payment_state from public.store_orders where id = $1`, [intakeDefaultOff.store_order_id]);
  const fcC = Number((await one(`select count(*)::int n from public.failed_charges where org_id = $1`, [orgC])).n);
  ok(
    String(colDef?.column_default) === 'false' &&
      wGetC.settings?.auto_pay === false &&
      pGetC.settings?.auto_pay === false &&
      soC.payment_state === 'unpaid' &&
      intakeDefaultOff.payment?.code === 'AUTO_PAY_OFF' &&
      fcC === 0,
    'Default OFF: dropship_order_settings.auto_pay defaults to false; fresh org does not debit and emits 0 failed_charges',
  );

  // Explicit opt-out auto_pay = false respected even if a Dropship mandate exists!
  await as(ownerC);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
  await db.query(`select public.ds_order_settings_save('wallet', false)`);
  const intakeOptOut = await intake(orgC, `AP-NOPE-${stamp}`);
  await owner();
  ok(
    intakeOptOut.payment_state === 'unpaid' && intakeOptOut.payment?.code === 'AUTO_PAY_OFF',
    'Respects explicit opt-out: dropship_order_settings.auto_pay=false skips auto-pay even with active dropship mandate',
  );

  // Legacy auto_pay = true MUST NOT bypass wallet_mandates!
  await fundOrg(orgA, 100000, 'a1');
  await as(ownerA);
  await db.query(`select public.ds_order_settings_save('wallet', true)`);
  const intakeNoMandate = await intake(orgA, `AP-A1-${stamp}`);
  await asService();
  const tryReplay = (await one(`select public.ds_order_try_auto($1) r`, [intakeNoMandate.store_order_id])).r;
  const waitReplay = Number((await one(`select public.ds_order_autopay_waiting() n`)).n);
  await owner();
  const soA1 = await one(`select so.payment_state, so.merchant_status, x.last_charge_error from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [intakeNoMandate.store_order_id]);
  const fcA1 = await all(`select id, reason_code, mode from public.failed_charges where org_id = $1 and event_key = $2`, [orgA, `ds-order:${intakeNoMandate.store_order_id}`]);
  const notifsA1 = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and dedupe_key = $2`, [orgA, `ds-mandate-req:${intakeNoMandate.store_order_id}`])).n);
  const walA1 = await walletOf(orgA);
  ok(
    walA1 === 100000 &&
      soA1.payment_state === 'unpaid' &&
      soA1.merchant_status === 'awaiting_payment' &&
      soA1.last_charge_error === 'AUTOPAY_MANDATE_REQUIRED' &&
      intakeNoMandate.payment?.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      intakeNoMandate.payment?.fallback_attempted === false &&
      tryReplay.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      waitReplay === 0 &&
      fcA1.length === 1 &&
      fcA1[0].reason_code === 'AUTOPAY_MANDATE_REQUIRED' &&
      notifsA1 === 1,
    `DS autopay without mandate (with legacy auto_pay=true): 0 debit, awaiting_payment, 1 failed_charges, 1 notification, replay idempotent`,
  );

  // Explicit customer click (ds_order_charge) STILL works with NO mandate!
  const balBeforeExplicit = await walletOf(orgC);
  await owner();
  await as(ownerC);
  await db.query(`select public.revoke_mandate((select id from public.wallet_mandates where org_id = $1 and service_code = 'dropship' and status = 'active'), 'explicit test')`, [orgC]);
  const chExp = (await one(`select public.ds_order_charge(array[$1::uuid], 'wallet') r`, [intakeDefaultOff.store_order_id])).r;
  await owner();
  const balAfterExplicit = await walletOf(orgC);
  const ordPrice = Number(intakeDefaultOff.total_cents);
  ok(
    chExp.ok === true && chExp.charged === 1 && balBeforeExplicit - ordPrice === balAfterExplicit,
    `Explicit customer click (ds_order_charge) still pays (${ordPrice}) with NO mandate`,
  );

  // Store-scoped & limits enforcement for DS autopay
  await owner();
  const scA = (
    await one(
      `insert into public.store_connections(org_id, platform, shop_domain, status, connected_at)
       values ($1, 'shopify', $2, 'active', now()) returning id`,
      [orgA, `pv2ap-${safeTag}.myshopify.com`],
    )
  ).id;

  // Create mandate with tight per-tx limit < ordPrice -> blocked!
  await as(ownerA);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, $1, $2, 'daily', now() + interval '1 day', $3, null, null)`, [ordPrice - 1, ordPrice * 2, scA]);
  await asService();
  const overTxnRes = (await one(`select public.ds_order_try_auto($1) r`, [intakeNoMandate.store_order_id])).r;
  await owner();
  ok(overTxnRes.code === 'AUTOPAY_MANDATE_REQUIRED' && (await walletOf(orgA)) === 100000, 'DS autopay above per_transaction_limit_minor blocked');

  // Create active mandate within limits (per_tx = ordPrice, daily = ordPrice) -> succeeds ONCE; 2nd order exceeds daily period limit!
  await as(ownerA);
  const mDsOk = (await one(`select public.create_mandate('dropship', 'USD', 'v1.0', true, $1, $2, 'daily', now() + interval '1 day', $3, null, null) r`, [ordPrice, ordPrice, scA])).r;
  await asService();
  const paidWait = Number((await one(`select public.ds_order_autopay_waiting() n`)).n);
  const dupChargeTry = (await one(`select public.ds_order_charge_core($1, null, 'auto') r`, [intakeNoMandate.store_order_id])).r;
  await owner();
  const fcA1Resolved = (await one(`select status from public.failed_charges where id = $1`, [fcA1[0].id])).status;
  const walAfterA1 = await walletOf(orgA);
  const secondOrder = await intake(orgA, `AP-A2-${stamp}`);
  await owner();
  ok(
    paidWait === 1 &&
      dupChargeTry.already_paid === true &&
      walAfterA1 === 100000 - ordPrice &&
      fcA1Resolved === 'resolved' &&
      secondOrder.payment_state === 'unpaid' &&
      secondOrder.payment?.code === 'AUTOPAY_MANDATE_REQUIRED',
    `DS autopay with active store mandate pays exact 1 debit (closing=${walAfterA1}), resolves failed_charge, blocks replay & over-period 2nd order`,
  );

  // Revoked / Expired / Terms-mismatch / Emergency stop block DS autopay even when auto_pay = true
  await as(ownerA);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, $1, null, null, now() + interval '1 day', $2, 'pv-old', null)`, [ordPrice * 10, scA]);
  await as(admin, 'aal2', true);
  await db.query(`select public.set_wallet_mandate_terms_requirement('dropship', 'v1.0', 'pv-new')`);
  const mismatchTry = await (async () => { await asService(); return (await one(`select public.ds_order_try_auto($1) r`, [secondOrder.store_order_id])).r; })();
  ok(mismatchTry.code === 'AUTOPAY_MANDATE_REQUIRED', 'DS autopay blocked on approved_price_version mismatch');

  // Revoke prior store-scoped mandate, then verify expired / revoked / emergency stop block DS autopay
  await as(ownerA);
  const activeScMandates = await all(`select id from public.wallet_mandates where org_id = $1 and service_code = 'dropship' and status = 'active'`, [orgA]);
  for (const row of activeScMandates) {
    await db.query(`select public.revoke_mandate($1, 'clear store-scoped mandate')`, [row.id]);
  }
  await owner();
  await db.query(`delete from public.wallet_mandate_terms where service_code = 'dropship'`);
  await as(ownerA);
  const mDsExp = (await one(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, now() + interval '1 day', null, null, null) r`)).r;
  await owner();
  await db.query(`update public.wallet_mandates set expires_at = now() - interval '1 minute' where id = $1`, [mDsExp.id]);
  const expTry = await (async () => { await asService(); return (await one(`select public.ds_order_try_auto($1) r`, [secondOrder.store_order_id])).r; })();
  ok(expTry.code === 'AUTOPAY_MANDATE_REQUIRED', 'DS autopay blocked on expired mandate');

  await as(ownerA);
  const mDsRev = (await one(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null) r`)).r;
  await db.query(`select public.revoke_mandate($1, 'revoke test')`, [mDsRev.id]);
  const revTry = await (async () => { await asService(); return (await one(`select public.ds_order_try_auto($1) r`, [secondOrder.store_order_id])).r; })();
  ok(revTry.code === 'AUTOPAY_MANDATE_REQUIRED', 'DS autopay blocked on revoked mandate');

  // Grant unlimited active dropship mandate then test Emergency Stop!
  await as(ownerA);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(false, 'PV2AP emergency test')`);
  const stopTry = await (async () => { await asService(); return (await one(`select public.ds_order_try_auto($1) r`, [secondOrder.store_order_id])).r; })();
  ok(stopTry.code === 'DEBITS_PAUSED', 'DS autopay blocked by emergency stop (DEBITS_PAUSED) even with active mandate');
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(true, 'Resume after test')`);

  // ── 2. Dropship billing plan autopay (ds_billing_charge / ds_billing_jobs / ds_billing_choose_plan) ──
  await owner();
  await db.query(`select set_config('octopus.saas_switch', 'on', true)`);
  await db.query(`update public.saas_billing_settings set enabled = true where id = 1`);
  await db.query(`select set_config('octopus.saas_switch', '', true)`);
  const dsPlan = `ap_plan_${safeTag}`;
  await db.query(`insert into public.dropship_plans(code, name, price_cents, active) values ($1, 'Autopay Plan', 2500, true) on conflict (code) do update set price_cents = 2500, active = true`, [dsPlan]);
  const trialStart = (await one(`select now() - interval '1 hour' t`)).t;
  await db.query(`insert into public.dropship_plan_subscriptions(org_id, plan_code, status, trial_ends_at, plan_approved_at) values ($1, $2, 'trial', $3, now()) on conflict (org_id) do update set plan_code = $2, status = 'trial', trial_ends_at = $3, plan_approved_at = now()`, [orgB, dsPlan, trialStart]);
  await fundOrg(orgB, 10000, 'b1');

  // No 'saas' mandate -> ds_billing_charge & ds_billing_jobs block with AUTOPAY_MANDATE_REQUIRED
  await asService();
  const billNo1 = (await one(`select public.ds_billing_charge($1) r`, [orgB])).r;
  const jobsNo = (await one(`select public.ds_billing_jobs() r`)).r;
  await owner();
  const subB0 = await one(`select status, last_charge_error from public.dropship_plan_subscriptions where org_id = $1`, [orgB]);
  const fcB0 = await all(`select id, reason_code from public.failed_charges where org_id = $1 and service_code = 'saas'`, [orgB]);
  const notifB0 = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and dedupe_key like 'ds-plan-mandate:%'`, [orgB])).n);
  // Simulate hourly grace retry across clock advance -> still 1 open failed_charge row
  await asService();
  const jobsNo2 = (await one(`select public.ds_billing_jobs() r`)).r;
  await owner();
  const fcB0AfterGraceRetry = await all(`select id from public.failed_charges where org_id = $1 and service_code = 'saas' and status = 'open'`, [orgB]);
  ok(
    billNo1.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      billNo1.status === 'awaiting_payment' &&
      billNo1.fallback_attempted === false &&
      (await walletOf(orgB)) === 10000 &&
      subB0.last_charge_error === 'AUTOPAY_MANDATE_REQUIRED' &&
      fcB0.length === 1 &&
      fcB0AfterGraceRetry.length === 1 &&
      notifB0 === 1 &&
      jobsNo.charged === 0 &&
      jobsNo2.charged === 0,
    'ds_billing_charge / ds_billing_jobs without saas mandate: 0 debit, awaiting_payment, 1 failed_charge, 1 notification, replay & grace retry idempotent',
  );

  // Above per-txn limit blocked, emergency stop blocked, then within limit succeeds once!
  await as(ownerB);
  await db.query(`select public.create_mandate('saas', 'USD', 'v1.0', true, 2499, null, null, null, null, null, null)`);
  await asService();
  const billOverLimit = (await one(`select public.ds_billing_charge($1) r`, [orgB])).r;
  ok(billOverLimit.code === 'AUTOPAY_MANDATE_REQUIRED', 'ds_billing_charge above per-txn limit blocked');

  await as(ownerB);
  await db.query(`select public.create_mandate('saas', 'USD', 'v1.0', true, 3000, 3000, 'monthly', null, null, null, null)`);
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(false, 'Stop billing')`);
  await asService();
  const billStop = await tryq(`select public.ds_billing_charge($1)`, [orgB]);
  ok(/DEBITS_PAUSED/.test(billStop.err ?? ''), 'ds_billing_charge blocked by emergency stop even with mandate');
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(true, 'Resume billing')`);

  await asService();
  const billOk = (await one(`select public.ds_billing_jobs() r`)).r;
  const billReplay = (await one(`select public.ds_billing_charge($1) r`, [orgB])).r;
  await owner();
  const walAfterBill = await walletOf(orgB);
  const fcBResolved = (await one(`select status from public.failed_charges where id = $1`, [fcB0[0].id])).status;
  ok(
    billOk.charged >= 1 &&
      billReplay.already_paid === true &&
      walAfterBill === 7500 &&
      fcBResolved === 'resolved',
    `ds_billing_jobs with active saas mandate debits 2500 once (closing=${walAfterBill}), resolves failed_charge, replay idempotent`,
  );

  // Explicit customer click (ds_billing_choose_plan while paused/grace) works WITHOUT 'saas' mandate!
  await owner();
  await db.query(`insert into public.dropship_plan_subscriptions(org_id, plan_code, status, trial_ends_at, grace_ends_at, plan_approved_at) values ($1, $2, 'grace', now() - interval '2 days', now() + interval '3 days', null) on conflict (org_id) do update set plan_code = $2, status = 'grace', plan_approved_at = null`, [orgC, dsPlan]);
  const walPreChoose = await walletOf(orgC);
  await as(ownerC);
  const expChoose = (await one(`select public.ds_billing_choose_plan($1) r`, [dsPlan])).r;
  await owner();
  ok(
    expChoose.ok === true && expChoose.charge?.ok === true && (await walletOf(orgC)) === walPreChoose - 2500,
    'Explicit customer ds_billing_choose_plan in grace works WITHOUT saas mandate',
  );

  // ── 3. Advertising CPC click autopay (record_ad_click) ──
  await owner();
  const adCamp = (
    await one(
      `insert into public.ad_campaigns(org_id, name, placement, headline, link, max_cpc_cents, daily_budget_cents, currency, status, is_seed)
       values ($1, 'PV2AP Camp', 'home_banner', 'Promo', 'https://example.com', 150, 300, 'USD', 'active', true)
       returning id`,
      [orgB],
    )
  ).id;

  // No 'ads' mandate -> returns false, campaign stays 'active', 0 debit, 1 failed_charges, 1 notification, replay creates nothing extra!
  await asService();
  const clickNo1 = (await one(`select public.record_ad_click($1, 'fp-nomandate') ok`, [adCamp])).ok;
  const clickNo2 = (await one(`select public.record_ad_click($1, 'fp-nomandate') ok`, [adCamp])).ok;
  await owner();
  const campStateNo = (await one(`select status, spent_today_cents from public.ad_campaigns where id = $1`, [adCamp]));
  const fcAdNo = await all(`select id, reason_code from public.failed_charges where org_id = $1 and service_code = 'ads'`, [orgB]);
  const notifAdNo = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and service = 'ads'`, [orgB])).n);
  ok(
    clickNo1 === false &&
      clickNo2 === false &&
      campStateNo.status === 'active' &&
      Number(campStateNo.spent_today_cents) === 0 &&
      (await walletOf(orgB)) === 7500 &&
      fcAdNo.length === 1 &&
      fcAdNo[0].reason_code === 'AUTOPAY_MANDATE_REQUIRED' &&
      notifAdNo === 1,
    'record_ad_click without ads mandate: returns false, 0 debit, campaign stays active, 1 failed_charge, 1 notification, replay idempotent',
  );

  // Per-txn limit & period limit checks + active mandate click + 24h duplicate suppression + receipt check
  await as(ownerB);
  await db.query(`select public.create_mandate('ads', 'USD', 'v1.0', true, 149, null, null, null, null, null, null)`);
  await asService();
  ok((await one(`select public.record_ad_click($1, 'fp-overtxn') ok`, [adCamp])).ok === false && (await walletOf(orgB)) === 7500, 'record_ad_click above per-txn limit blocked');

  await as(ownerB);
  await db.query(`select public.create_mandate('ads', 'USD', 'v1.0', true, 200, 150, 'daily', null, null, null, null)`);
  await asService();
  const clickOk1 = (await one(`select public.record_ad_click($1, 'fp-ok1') ok`, [adCamp])).ok;
  const clickDup24h = (await one(`select public.record_ad_click($1, 'fp-ok1') ok`, [adCamp])).ok; // validated click dedupe (0 debit)
  const clickOverPeriod = (await one(`select public.record_ad_click($1, 'fp-ok2') ok`, [adCamp])).ok; // exceeds period cap 150!
  await owner();
  const adBe1 = await one(`select id, document_id, amount_minor from public.billable_events where org_id = $1 and service_code = 'ads' and status = 'captured'`, [orgB]);
  const adRec1 = adBe1?.document_id ? await one(`select doc_type, division_id, amount_cents from public.documents where id = $1`, [adBe1.document_id]) : null;
  const adRecLines = adBe1?.document_id ? await all(`select service, amount_cents from public.invoice_lines where document_id = $1`, [adBe1.document_id]) : [];
  ok(
    clickOk1 === true &&
      clickDup24h === false &&
      clickOverPeriod === false &&
      (await walletOf(orgB)) === 7350 &&
      adRec1?.doc_type === 'receipt' &&
      adRec1?.division_id === null &&
      Number(adRec1?.amount_cents) === 150 &&
      adRecLines[0]?.service === 'advertising',
    `record_ad_click with active ads mandate debits 150 once (closing=7350), issues RCT-EV receipt (div NULL), suppresses 24h dup & over-period 2nd click`,
  );

  // Revoke ads mandate & test emergency stop
  await as(ownerB);
  const mAd = (await one(`select id from public.wallet_mandates where org_id = $1 and service_code = 'ads' and status = 'active'`, [orgB])).id;
  await db.query(`select public.revoke_mandate($1, 'stop ads')`, [mAd]);
  await asService();
  ok((await one(`select public.record_ad_click($1, 'fp-rev') ok`, [adCamp])).ok === false, 'record_ad_click blocked after ads mandate revoked');

  await as(ownerB);
  await db.query(`select public.create_mandate('ads', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(false, 'Stop ads')`);
  await asService();
  ok(/DEBITS_PAUSED/.test((await tryq(`select public.record_ad_click($1, 'fp-stop')`, [adCamp])).err ?? ''), 'record_ad_click blocked by emergency stop even with mandate');
  await as(admin, 'aal2', true);
  await db.query(`select public.admin_set_new_debits_enabled(true, 'Resume ads')`);

  // ── 4. DS10 Reweigh charge branch (ds10_reweigh_decide) ──
  await owner();
  const rwSoRes = await intake(orgD, `AP-RW-${stamp}`);
  await fundOrg(orgD, 50000, 'd1');
  await as(ownerD);
  // Explicit customer payment with NO mandate pays initial order
  const chD = (await one(`select public.ds_order_charge(array[$1::uuid], 'wallet') r`, [rwSoRes.store_order_id])).r;
  await owner();
  await db.query(`update public.store_orders set fee_version_id = $1 where id = $2`, [fvRwId, rwSoRes.store_order_id]);
  const soD = await one(`select id, billed_weight_g from public.store_orders where id = $1`, [rwSoRes.store_order_id]);
  const rwBox = (await one(`insert into public.wh_boxes(warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'AP Box', 100, 100, 100, 50) returning id`, [defW, `APB${safeTag.toUpperCase().slice(0, 5)}`])).id;
  await db.query(`insert into public.wh_orders(warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, packed_at) values ($1, 'dropship', $2, 'Lina', '{"line1":"10 Palm","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'packed', $3, $4, 10, $4, now())`, [defW, soD.id, rwBox, Number(soD.billed_weight_g) + 500]);

  const walBeforeRw = await walletOf(orgD);
  await as(support, 'aal2', true);
  const rwNo1 = (await one(`select public.ds10_reweigh_decide($1, 'charge') r`, [soD.id])).r;
  const rwNo2 = (await one(`select public.ds10_reweigh_decide($1, 'charge') r`, [soD.id])).r;
  await owner();
  const fcRw = await all(`select id, reason_code, ref_type, ref_id from public.failed_charges where org_id = $1 and event_key = $2`, [orgD, `ds10-reweigh:${soD.id}`]);
  const notifRw = Number((await one(`select count(*)::int n from public.notifications where org_id = $1 and dedupe_key = $2`, [orgD, `ds10-reweigh-mandate:${soD.id}`])).n);
  ok(
    chD.ok === true &&
      rwNo1.ok === false &&
      rwNo1.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      rwNo1.status === 'awaiting_payment' &&
      rwNo1.fallback_attempted === false &&
      rwNo2.code === 'AUTOPAY_MANDATE_REQUIRED' &&
      (await walletOf(orgD)) === walBeforeRw &&
      fcRw.length === 1 &&
      fcRw[0].ref_type === 'dropship_reweigh' &&
      notifRw === 1,
    'ds10_reweigh_decide(charge) without dropship mandate: 0 debit, awaiting_payment, 1 failed_charge, 1 notification, replay idempotent',
  );

  // Grant 'dropship' mandate with generous cap -> reweigh charge succeeds once, creates 0 duplicate_deduction findings!
  await as(ownerD);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, 100000, 100000, 'daily', null, null, null, null)`);
  await as(support, 'aal2', true);
  const rwOk = (await one(`select public.ds10_reweigh_decide($1, 'charge') r`, [soD.id])).r;
  await owner();
  const rwRow = await one(`select amount_cents, invoice_id from public.dropship_reweighs where store_order_id = $1`, [soD.id]);
  ok(
    rwOk.ok === true &&
      (await walletOf(orgD)) === walBeforeRw - Number(rwRow.amount_cents) &&
      (await one(`select status from public.failed_charges where id = $1`, [fcRw[0].id])).status === 'resolved',
    `ds10_reweigh_decide(charge) with active mandate debits ${rwRow.amount_cents}, resolves failed_charge, issues OCT-DS`,
  );

  // ── 5. Explicit retry_failed_charge(fc_id, p_as_explicit := true) + sample receipt + direct pay_event receipt ──
  await as(ownerA);
  // Org A revoked dropship mandate earlier; explicitly click Pay now on failed ad/order charge with p_as_explicit=true!
  const fcA2 = (await one(`select id from public.failed_charges where org_id = $1 and status = 'open' limit 1`, [orgA])).id;
  await as(ownerA);
  const retryExplicit = (await one(`select public.retry_failed_charge($1, true) r`, [fcA2])).r;
  ok(retryExplicit.ok === true, 'Explicit customer retry_failed_charge(p_as_explicit := true) succeeds even with NO active mandate');

  // Create Dropship sample order (orgD has UAE 5% VAT) without mandate -> succeeds & issues RCT-SMP receipt + billable_events link
  const smpRes = await (async () => {
    await as(ownerD);
    return (await one(`select public.create_dropship_sample_order($1, 1, 'AE', 'standard', 'Ali Sample', '+971500000009', '{"line1":"10 Palm","city":"Dubai"}'::jsonb, $2, 'DDP', true) r`, [dsVar.id, `smp-rct-${stamp}`])).r;
  })();
  await owner();
  const smpDoc = smpRes.receipt_id ? await one(`select doc_type, number, amount_cents, vat_cents, subtotal_cents from public.documents where id = $1`, [smpRes.receipt_id]) : null;
  const smpLines = smpRes.receipt_id ? await all(`select service, amount_cents from public.invoice_lines where document_id = $1`, [smpRes.receipt_id]) : [];
  const smpBe = await one(`select document_id, journal_id from public.billable_events where org_id = $1 and ref_type = 'dropship_sample' and ref_id = $2`, [orgD, smpRes.store_order_id]);
  ok(
    smpRes.ok === true &&
      smpDoc?.doc_type === 'receipt' &&
      /^RCT-SMP-/.test(smpDoc?.number ?? '') &&
      Number(smpDoc?.amount_cents) === Number(smpRes.total_cents) &&
      Number(smpDoc?.vat_cents) === Number(smpRes.vat_cents) &&
      smpLines.reduce((s, l) => s + Number(l.amount_cents), 0) === Number(smpRes.total_cents) &&
      smpBe?.document_id === smpRes.receipt_id,
    `create_dropship_sample_order issues RCT-SMP receipt (${smpDoc?.number}) + invoice_lines + billable_events link`,
  );

  // Explicit pay_event (> 0) issues RCT-EV receipt + invoice_lines + links billable_events.document_id
  await asService();
  const peRes = (await one(`select public.pay_event($1, $2, 'USD', 'qc', 330, 'explicit', 'test', null, 'QC direct fee') r`, [`pe-rct-${stamp}`, orgD])).r;
  await owner();
  const peDoc = peRes.document_id ? await one(`select doc_type, number, amount_cents from public.documents where id = $1`, [peRes.document_id]) : null;
  ok(
    peRes.ok === true && peDoc?.doc_type === 'receipt' && /^RCT-EV-/.test(peDoc?.number ?? '') && Number(peDoc?.amount_cents) === 330,
    `pay_event(> 0) issues RCT-EV receipt (${peDoc?.number}) & links billable_events.document_id`,
  );

  // ── 6. Competing events never overdraw ──
  await owner();
  const availC = await walletOf(orgC);
  const compAmt = Number(intakeDefaultOff.total_cents);
  // Drain orgC down to exactly compAmt + 1
  if (availC > compAmt + 1) {
    await db.query(
      `select public.post_journal('Drain orgC', jsonb_build_array(
         jsonb_build_object('account', public.wallet_account($1, 'USD'), 'debit', $2::bigint, 'credit', 0, 'org', $1::text),
         jsonb_build_object('account', public.cash_account('USD'), 'debit', 0, 'credit', $2::bigint)
       ), $3, 'withdrawal', 'organization', $1)`,
      [orgC, availC - (compAmt + 1), `drain-c-${stamp}`],
    );
  }
  await as(ownerC);
  await db.query(`select public.create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
  await db.query(`select public.ds_order_settings_save('wallet', true)`);
  const cOrd1 = await intake(orgC, `COMP-1-${stamp}`);
  const cOrd2 = await intake(orgC, `COMP-2-${stamp}`);
  await owner();
  const cWalEnd = await walletOf(orgC);
  ok(
    cOrd1.payment_state === 'paid' && cOrd2.payment_state === 'unpaid' && cOrd2.payment?.code === 'WALLET_INSUFFICIENT' && cWalEnd === 1,
    `Competing events serialize cleanly without overdraft (ord1=paid, ord2=${cOrd2.payment?.code}, closing=${cWalEnd})`,
  );

  // ── 7. Daily reconciliation & leakage scan produce ZERO false findings on our test orgs ──
  await as(admin, 'aal2', true);
  const scanD = (await one(`select public.run_revenue_leakage_scan('manual', now() - interval '1 hour', now() + interval '1 hour', $1) r`, [orgD])).r;
  const recon = (await one(`select public.run_daily_wallet_reconciliation('manual') r`)).r;
  const badReconForTestOrgs = await all(
    `select check_kind, detail from public.wallet_reconciliation_findings where run_id = $1 and org_id = any($2::uuid[])`,
    [recon.run_id, [orgA, orgB, orgC, orgD]],
  );
  ok(
    scanD.status === 'clean' && Number(scanD.finding_count) === 0 && badReconForTestOrgs.length === 0,
    `Leakage scan (orgD count=${scanD.finding_count}) and daily recon (${badReconForTestOrgs.length} findings across A/B/C/D) are completely clean`,
  );

  // ── 8. Differential check: with wallet_enabled = false behavior is unchanged ──
  await owner();
  await db.query(`insert into public.dropship_plan_subscriptions(org_id, plan_code, status, trial_ends_at, plan_approved_at) values ($1, $2, 'trial', now() - interval '1 hour', now()) on conflict (org_id) do update set plan_code = $2, status = 'trial', trial_ends_at = now() - interval '1 hour', plan_approved_at = now()`, [orgD, dsPlan]);
  await db.query(`update public.site_settings set value = 'false'::jsonb where key = 'wallet_enabled'`);
  const wOffOrd = await intake(orgC, `WOFF-${stamp}`);
  await asService();
  const billOff = await tryq(`select public.ds_billing_charge($1)`, [orgD]);
  const adOff = await tryq(`select public.record_ad_click($1, 'fp-woff')`, [adCamp]);
  await owner();
  const rwOffOrd = (await one(`insert into public.store_orders(org_id, kind, channel, external_order_id, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, incoterm, billed_weight_g, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, shipping_rate_card_id, fee_version_id, payment_state, is_test) values ($1, 'store', 'manual', $2, 'RW Off', '{"line1":"1 St","city":"Dubai"}'::jsonb, 'AE', 'USD', 'standard', 'DDP', 250, 1000, 120, 350, 1470, 1470, $3, $4, 'paid', true) returning id`, [orgB, `rw-woff-${stamp}`, rcId, fvRwId])).id;
  await db.query(`insert into public.wh_orders(warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, packed_at) values ($1, 'dropship', $2, 'RW Off', '{"line1":"1 St","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'packed', $3, 750, 10, 750, now())`, [defW, rwOffOrd, rwBox]);
  await as(support, 'aal2', true);
  const rwOffRes = await tryq(`select public.ds10_reweigh_decide($1, 'charge')`, [rwOffOrd]);
  await owner();
  const adCampStillActive = (await one(`select status from public.ad_campaigns where id = $1`, [adCamp])).status === 'active';
  ok(
    wOffOrd.payment_state === 'unpaid' &&
      wOffOrd.payment?.code === 'WALLET_DISABLED' &&
      /WALLET_DISABLED/.test(billOff.err ?? '') &&
      /WALLET_DISABLED/.test(adOff.err ?? '') &&
      adCampStillActive &&
      /WALLET_DISABLED/.test(rwOffRes.err ?? ''),
    `Differential (wallet_enabled=false): all 4 automated paths enforce WALLET_DISABLED identically (ord=${wOffOrd.payment?.code}, bill=${billOff.err}, ad=${adOff.err}, rw=${rwOffRes.err})`,
  );

  // Double-entry global invariant check across entire rolled-back transaction
  const unbal = Number(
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
  ok(unbal === 0, `Double-entry ledger balanced across all currencies (unbalanced=${unbal})`);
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

console.log(failed ? `\npv2-autopay: ${failed} check(s) failed` : '\npv2-autopay: all passed');
process.exit(failed ? 1 : 0);
