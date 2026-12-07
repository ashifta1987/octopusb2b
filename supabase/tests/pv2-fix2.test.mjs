// Pricing v2 · PV2-Fix2 (Migration 337) — Lookup Scope, Effective Window & Fixture Cleanup Regression Tests.
// STAGING ONLY, everything inside one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-fix2.test.mjs
// Before-state: PV2_NO_MIGRATION=1 node supabase/tests/pv2-fix2.test.mjs (expects failure before 337)
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}`);
  if (!cond) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const service = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
  await db.query('set local role service_role');
};
const asAnon = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'anon' })]);
  await db.query('set local role anon');
};
const as = async (uid, { aal = 'aal2', amrMethod = 'totp' } = {}) => {
  const ts = Math.floor(Date.now() / 1000);
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: amrMethod, timestamp: ts }] }),
  ]);
  await db.query('set local role authenticated');
};
const tryq = async (q, p) => {
  await db.query('savepoint sp_fix2');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_fix2');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_fix2');
    return { err: e.message, rows: [] };
  }
};

function resolveMig(file) {
  for (const dir of ['supabase/migrations', 'docs/pricing-v2/wip']) {
    const p = path.resolve(dir, file);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Missing migration file: ${file}`);
}

const TARGET_MIG = '20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql';

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [TARGET_MIG])).n;
    if (!applied) {
      await db.query(fs.readFileSync(resolveMig(TARGET_MIG), 'utf8'));
      console.log(`  (loaded ${TARGET_MIG} inside transaction)`);
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 337)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2fix2-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(
      `insert into public.profiles(id, full_name, email, active) values ($1, $2, $3, true) on conflict (id) do update set active = true`,
      [id, `PV2 Fix2 ${tag}`, email],
    );
    if (role) await db.query(`insert into public.user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finA = await mkUser('finA', 'finance');
  const finB = await mkUser('finB', 'finance');
  const adminU = await mkUser('adm', 'admin');
  const custNoPlan = await mkUser('cust0');
  const custPlan = await mkUser('custP');

  const orgNoPlan = (
    await one(
      `insert into public.organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', false) returning id`,
      [`PV2 Fix2 NoPlan ${stamp}`],
    )
  ).id;
  const orgPlan = (
    await one(
      `insert into public.organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', false) returning id`,
      [`PV2 Fix2 Plan ${stamp}`],
    )
  ).id;
  await db.query(
    `insert into public.org_members (org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`,
    [orgNoPlan, custNoPlan, orgPlan, custPlan],
  );

  // Create subscription plan & assign ONLY to orgPlan
  const planCode = `pv2fix2_${stamp.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`.slice(0, 38);
  await as(finA);
  await db.query(`select public.pricing_upsert_subscription_plan($1, 'platform', 'Fix2 Plan', null, 99, true)`, [planCode]);
  await owner();
  const pvId = (
    await one(
      `insert into public.subscription_plan_versions (scope_key, version, status, rate_status, currency, unit, plan_code, service_scope, amount_minor, proposed_by, approved_by, approved_at, approval_kind, published)
       values ($1, 1, 'active', 'FIXED', 'USD', 'per_month', $2, 'platform', 1000, $3, $4, now(), 'second_person', false) returning id`,
      [`sub-${stamp}`, planCode, finA, finB],
    )
  ).id;
  await db.query(
    `insert into public.subscriptions (org_id, plan_code, plan_version_id, billing_interval, status)
     values ($1, $2, $3, 'monthly', 'active')`,
    [orgPlan, planCode, pvId],
  );

  // Enable wallet + legacy service_prices + mock payment provider + fund wallets
  await db.query(
    `insert into public.site_settings(key, value, is_public)
     values ('wallet_enabled', 'true'::jsonb, true), ('app_environment', '"staging"'::jsonb, true)
     on conflict (key) do update set value = excluded.value`,
  );
  await db.query(`update public.payment_provider_settings set enabled = true where provider = 'mock'`);
  await db.query(
    `insert into public.service_prices(service_code, amount_minor, currency, effective_from)
     values ('qc', 450, 'USD', now() - interval '10 minutes'),
            ('rfq', 350, 'USD', now() - interval '10 minutes')`,
  );
  for (const oid of [orgNoPlan, orgPlan]) {
    await db.query(
      `select public.post_journal('fix2 topup', jsonb_build_array(
        jsonb_build_object('account', public.cash_account('USD'), 'debit', 50000::bigint, 'credit', 0),
        jsonb_build_object('account', public.wallet_account($1, 'USD'), 'debit', 0, 'credit', 50000::bigint, 'org', $1)
      ), $2, 'wallet_topup', 'test', $1)`,
      [oid, `fix2-topup-${oid}-${stamp}`],
    );
  }

  const makeVersion = async (
    table,
    payload,
    { scope, effFrom = null, activate = true, publish = false } = {},
  ) => {
    await as(finA);
    const id = (
      await one(`select public.pricing_create_draft($1, $2::jsonb, $3, 'fix2 test', false) id`, [
        table,
        JSON.stringify(payload),
        scope,
      ])
    ).id;
    await db.query(`select public.pricing_submit_version($1, $2, 'submit')`, [table, id]);
    await as(finB);
    await db.query(
      `select public.pricing_approve_version($1, $2, 'approve', $3::timestamptz, 'UTC', $4, false, null)`,
      [table, id, effFrom, activate],
    );
    if (publish && activate && payload.rate_status !== 'INTERNAL_COST') {
      await db.query(`select public.pricing_publish_version($1, $2, true, 'publish')`, [table, id]);
    }
    await owner();
    return id;
  };

  // ── 1. Plan-scoped DISABLED/active row does NOT disable unscoped service, DOES apply when scope matches ──
  await makeVersion(
    'service_rate_versions',
    { service_code: 'qc', plan_code: planCode, rate_status: 'DISABLED', currency: 'USD', unit: 'per_request', customer_visible: false },
    { scope: `fix2-qc-${stamp}`, effFrom: new Date(Date.now() - 600_000).toISOString(), activate: true, publish: false },
  );
  await makeVersion(
    'service_rate_versions',
    { service_code: 'rfq', plan_code: planCode, rate_status: 'DISABLED', currency: 'USD', unit: 'per_rfq', customer_visible: false },
    { scope: `fix2-rfq-${stamp}`, effFrom: new Date(Date.now() - 600_000).toISOString(), activate: true, publish: false },
  );
  await makeVersion(
    'charge_bound_rules',
    { target_scope: 'order', service_code: 'sourcing', plan_code: planCode, rate_status: 'FIXED', min_amount_minor: 90000, max_amount_minor: 100000, currency: 'USD', customer_visible: true },
    { scope: `fix2-bnd-${stamp}`, effFrom: new Date(Date.now() - 600_000).toISOString(), activate: true, publish: true },
  );

  // Unscoped org succeeds on qc (legacy 450) and rfq (legacy 350) and checkout (not blocked by planCode bound)
  await owner();
  const qcUnscopedRes = await tryq(
    `select public.core_request_service($1, $2, 'qc', '{}'::jsonb, null, $3, 'web') id`,
    [orgNoPlan, custNoPlan, `qc-unsc-${stamp}`],
  );
  const rfqUnscopedRes = await tryq(
    `select public.core_submit_rfq($1, $2, 'Unscoped RFQ', 5, 'details', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web', null) id`,
    [orgNoPlan, custNoPlan, `rfq-unsc-${stamp}`],
  );
  const qcUnscopedRow = qcUnscopedRes.rows[0]?.id
    ? await one(`select fee_minor, pricing_status from public.service_requests where id = $1`, [qcUnscopedRes.rows[0].id])
    : null;
  const rfqUnscopedRow = rfqUnscopedRes.rows[0]?.id
    ? await one(`select fee_minor, pricing_status, billing_mode from public.rfqs where id = $1`, [rfqUnscopedRes.rows[0].id])
    : null;

  const divSRC = (await one(`select id from public.divisions where code = 'SRC'`)).id;
  const ordNoPlan = (
    await one(
      `insert into public.orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
       values ($1, $2, 'Fix2 Order NoPlan', 'pi_issued', 1, 5000, 0, 5000, 5000, 0, 100, 'USD', true) returning id`,
      [orgNoPlan, divSRC],
    )
  ).id;
  const ordPlan = (
    await one(
      `insert into public.orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
       values ($1, $2, 'Fix2 Order Plan', 'pi_issued', 1, 5000, 0, 5000, 5000, 0, 100, 'USD', true) returning id`,
      [orgPlan, divSRC],
    )
  ).id;

  const chkNoPlan = await tryq(
    `select public.create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 5000, 'USD', 'card', 'mock', false, $3) r`,
    [orgNoPlan, ordNoPlan, `chk-np-${stamp}`],
  );
  const chkPlan = await tryq(
    `select public.create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 5000, 'USD', 'card', 'mock', false, $3) r`,
    [orgPlan, ordPlan, `chk-p-${stamp}`],
  );

  // Leakage Detector 6 must NOT be suppressed for orgNoPlan by planCode-scoped DISABLED row
  await db.query(
    `insert into public.rfqs (org_id, division_id, title, quantity, fee_minor, currency, pricing_status, paid_via, status)
     values ($1, $2, 'Free Review NoPlan', 5, 0, 'USD', 'FREE', 'free', 'submitted')`,
    [orgNoPlan, divSRC],
  );
  await as(finA);
  const leakNoPlan = (
    await one(
      `select public.run_revenue_leakage_scan('manual', now() - interval '5 minutes', now() + interval '5 seconds', $1) r`,
      [orgNoPlan],
    )
  ).r;
  const leakFindings = await one(
    `select count(*)::int n from public.revenue_leakage_findings where run_id = $1 and kind = 'incorrect_free_classification'`,
    [leakNoPlan.run_id],
  );

  // Scope-matching orgPlan MUST see DISABLED and fail with SERVICE_INACTIVE
  await owner();
  const qcScopedRes = await tryq(
    `select public.core_request_service($1, $2, 'qc', '{}'::jsonb, null, $3, 'web') id`,
    [orgPlan, custPlan, `qc-sc-${stamp}`],
  );
  const rfqScopedRes = await tryq(
    `select public.core_submit_rfq($1, $2, 'Scoped RFQ', 5, 'details', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web', null) id`,
    [orgPlan, custPlan, `rfq-sc-${stamp}`],
  );

  ok(
    !qcUnscopedRes.err &&
      Number(qcUnscopedRow?.fee_minor) === 450 &&
      !rfqUnscopedRes.err &&
      Number(rfqUnscopedRow?.fee_minor) === 350 &&
      rfqUnscopedRow?.billing_mode === null &&
      !chkNoPlan.err &&
      leakFindings.n >= 1,
    `plan-scoped DISABLED/bound rows do NOT pollute unscoped org (qc=${qcUnscopedRow?.fee_minor}, rfq=${rfqUnscopedRow?.fee_minor}, detector6=${leakFindings.n})`,
  );
  ok(
    /SERVICE_INACTIVE/.test(qcScopedRes.err ?? '') &&
      /SERVICE_INACTIVE/.test(rfqScopedRes.err ?? '') &&
      /AMOUNT_OUT_OF_RANGE/.test(chkPlan.err ?? ''),
    `scope-matching orgPlan hits DISABLED/bound rules (qc=${qcScopedRes.err}, rfq=${rfqScopedRes.err}, chk=${chkPlan.err})`,
  );

  // ── 2. Expired row (effective_to <= now()) is ignored ──
  const pastFrom = new Date(Date.now() - 7200_000).toISOString();
  const pastTo = new Date(Date.now() - 3600_000).toISOString();
  await makeVersion(
    'service_rate_versions',
    {
      service_code: 'certification',
      rate_status: 'DISABLED',
      currency: 'USD',
      unit: 'per_certificate',
      effective_to: pastTo,
      customer_visible: false,
    },
    { scope: `fix2-exp-cert-${stamp}`, effFrom: pastFrom, activate: true, publish: false },
  );
  await makeVersion(
    'service_rate_versions',
    {
      service_code: 'rfq',
      rate_status: 'FIXED',
      amount_minor: 0,
      trial_allowance_lifetime: 5,
      currency: 'USD',
      unit: 'per_rfq',
      effective_to: pastTo,
      customer_visible: false,
    },
    { scope: `fix2-exp-trial-${stamp}`, effFrom: pastFrom, activate: true, publish: false },
  );
  await makeVersion(
    'commercial_rule_versions',
    {
      rate_status: 'PERCENTAGE',
      sourcing_min_margin_bp: 9900,
      currency: 'USD',
      effective_to: pastTo,
      customer_visible: false,
    },
    { scope: `fix2-exp-comm-${stamp}`, effFrom: pastFrom, activate: true, publish: false },
  );

  // Create profitable quote (unit_price=100, supplier_cost=50 -> 5000bp margin) — expired 9900bp rule must NOT flag it!
  const supRow = await one(`select id from public.suppliers limit 1`);
  const expQuoteId = (
    await one(
      `insert into public.quotes (code, rfq_id, supplier_id, division_id, unit_price_cents, quantity, shipping_cents, supplier_cost_minor, status, currency)
       select $1, r.id, $2, $3, 100, 10, 0, 50, 'sent', 'USD'
         from public.rfqs r where r.org_id = $4 limit 1
       returning id`,
      [`QT-EXP-${stamp}`, supRow.id, divSRC, orgNoPlan],
    )
  ).id;

  const expCertReq = await tryq(
    `select public.core_request_service($1, $2, 'certification', '{}'::jsonb, null, $3, 'web') id`,
    [orgNoPlan, custNoPlan, `cert-exp-${stamp}`],
  );
  await as(finA);
  const expLossFlag = (await one(`select public.pricing_check_quote_loss_flag('quote', $1) r`, [expQuoteId])).r;
  await as(custNoPlan, { aal: 'aal1' });
  const expCalc = (
    await one(
      `select public.pricing_calculate($1::jsonb) r`,
      [JSON.stringify({ calc_type: 'event', org_id: orgNoPlan, service_code: 'certification', currency: 'USD' })],
    )
  ).r;
  await owner();
  const expTrial = (await one(`select public.grant_rfq_trial_allowance($1) r`, [orgNoPlan])).r;

  ok(
    !expCertReq.err &&
      expCalc.requires_quote === true &&
      !expCalc.blocked_reasons?.includes('RATE_DISABLED') &&
      expTrial.granted === false &&
      expTrial.reason === 'ALLOWANCE_UNCONFIGURED' &&
      expLossFlag.flagged === false &&
      expLossFlag.flag_kind === 'ok',
    `expired rows (effective_to <= now()) are ignored across service_request, engine, trial allowance, and quote loss flag`,
  );

  // ── 3. Not-yet-effective (scheduled / future effective_from) row is ignored ──
  const futFrom = new Date(Date.now() + 3600_000).toISOString();
  await makeVersion(
    'service_rate_versions',
    { service_code: 'certification', rate_status: 'DISABLED', currency: 'USD', unit: 'per_certificate', customer_visible: false },
    { scope: `fix2-fut-cert-${stamp}`, effFrom: futFrom, activate: false, publish: false },
  );

  const futCertReq = await tryq(
    `select public.core_request_service($1, $2, 'certification', '{}'::jsonb, null, $3, 'web') id`,
    [orgNoPlan, custNoPlan, `cert-fut-${stamp}`],
  );
  await as(custNoPlan, { aal: 'aal1' });
  const futCalc = (
    await one(
      `select public.pricing_calculate($1::jsonb) r`,
      [JSON.stringify({ calc_type: 'event', org_id: orgNoPlan, service_code: 'certification', currency: 'USD' })],
    )
  ).r;

  ok(
    !futCertReq.err && futCalc.requires_quote === true && !futCalc.blocked_reasons?.includes('RATE_DISABLED'),
    'not-yet-effective (scheduled / future effective_from) row is ignored',
  );

  // ── 4. pricing_close_test_fixture_rows() ACL + closes ONLY e2e-pv2-% rows (non-e2e row survives!) ──
  const e2eScope = `e2e-pv2-fix2-${stamp}`;
  const nonE2eScope = `real-cfg-fix2-${stamp}`;
  const e2eDraftScope = `e2e-pv2-draft-${stamp}`;

  const e2eActiveId = await makeVersion(
    'service_rate_versions',
    { service_code: 'media', rate_status: 'FIXED', amount_minor: 1000, currency: 'USD', unit: 'per_package', customer_visible: true },
    { scope: e2eScope, effFrom: new Date(Date.now() - 600_000).toISOString(), activate: true, publish: true },
  );
  const nonE2eActiveId = await makeVersion(
    'service_rate_versions',
    { service_code: 'media_photo', rate_status: 'FIXED', amount_minor: 2000, currency: 'USD', unit: 'per_sku', customer_visible: true },
    { scope: nonE2eScope, effFrom: new Date(Date.now() - 600_000).toISOString(), activate: true, publish: true },
  );

  await as(finA);
  const e2eDraftId = (
    await one(
      `select public.pricing_create_draft('service_rate_versions', '{"service_code":"media_video","rate_status":"FIXED","amount_minor":500,"currency":"USD","unit":"per_asset"}'::jsonb, $1, 'e2e draft', false) id`,
      [e2eDraftScope],
    )
  ).id;
  const nonE2eDraftId = (
    await one(
      `select public.pricing_create_draft('service_rate_versions', '{"service_code":"media_video","rate_status":"FIXED","amount_minor":600,"currency":"USD","unit":"per_asset"}'::jsonb, $1, 'real draft', false) id`,
      [`real-draft-${stamp}`],
    )
  ).id;
  await owner();

  const e2eBatchId = (
    await one(
      `insert into public.pricing_batch_drafts (target_table, source_format, row_count, created_version_ids, status, proposed_by, note)
       values ('service_rate_versions', 'csv', 1, array[$1::uuid], 'draft', $2, 'e2e batch') returning id`,
      [e2eDraftId, finA],
    )
  ).id;
  const nonE2eBatchId = (
    await one(
      `insert into public.pricing_batch_drafts (target_table, source_format, row_count, created_version_ids, status, proposed_by, note)
       values ('service_rate_versions', 'csv', 1, array[$1::uuid], 'draft', $2, 'real batch') returning id`,
      [nonE2eDraftId, finA],
    )
  ).id;

  // Non-service callers must be refused
  await asAnon();
  const anonClose = await tryq(`select public.pricing_close_test_fixture_rows()`);
  await as(adminU);
  const admClose = await tryq(`select public.pricing_close_test_fixture_rows()`);
  ok(
    /permission denied|FORBIDDEN/i.test(anonClose.err ?? '') &&
      /permission denied|FORBIDDEN/i.test(admClose.err ?? ''),
    'pricing_close_test_fixture_rows() is strictly service_role only',
  );

  await service();
  const closeRes = await tryq(`select public.pricing_close_test_fixture_rows() r`);
  await owner();

  const afterE2eActive = await one(
    `select status, published, effective_to, effective_to <= now() as closed_in_window from public.service_rate_versions where id = $1`,
    [e2eActiveId],
  );
  const afterNonE2eActive = await one(
    `select status, published, effective_to from public.service_rate_versions where id = $1`,
    [nonE2eActiveId],
  );
  const afterE2eDraft = await one(`select status from public.service_rate_versions where id = $1`, [e2eDraftId]);
  const afterNonE2eDraft = await one(`select status from public.service_rate_versions where id = $1`, [nonE2eDraftId]);
  const afterE2eBatch = await one(`select status from public.pricing_batch_drafts where id = $1`, [e2eBatchId]);
  const afterNonE2eBatch = await one(`select status from public.pricing_batch_drafts where id = $1`, [nonE2eBatchId]);
  const auditClose = await one(
    `select action from public.audit_log where action = 'pricing.test_fixtures_closed' order by created_at desc limit 1`,
  );

  ok(
    !closeRes.err &&
      afterE2eActive.status === 'superseded' &&
      afterE2eActive.published === false &&
      afterE2eActive.effective_to !== null &&
      afterE2eActive.closed_in_window === true &&
      afterE2eDraft.status === 'cancelled' &&
      afterE2eBatch.status === 'cancelled' &&
      Boolean(auditClose),
    'cleanup function closes e2e-pv2 active/draft/batch rows with effective_to <= now(), unpublished, and audit-logged',
  );
  ok(
    afterNonE2eActive.status === 'active' &&
      afterNonE2eActive.published === true &&
      afterNonE2eActive.effective_to === null &&
      afterNonE2eDraft.status === 'draft' &&
      afterNonE2eBatch.status === 'draft',
    'cleanup function leaves non-e2e rows and batch drafts completely untouched',
  );

  // Verify pricing_retire_version retires nonE2eActiveId cleanly via adminU + AAL2
  await as(adminU);
  const retRes = await tryq(
    `select public.pricing_retire_version('service_rate_versions', $1, 'Fix2 test retire') r`,
    [nonE2eActiveId],
  );
  await owner();
  const afterRetire = await one(
    `select status, published, effective_to from public.service_rate_versions where id = $1`,
    [nonE2eActiveId],
  );
  ok(
    !retRes.err &&
      afterRetire.status === 'superseded' &&
      afterRetire.published === false &&
      afterRetire.effective_to !== null,
    'pricing_retire_version cleanly end-dates and unpublishes an active version without deleting history',
  );
} catch (e) {
  console.error('✘ unexpected error:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-fix2: ${failed} check(s) failed` : '\nall pv2-fix2 checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
