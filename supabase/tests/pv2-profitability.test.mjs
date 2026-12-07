// Pricing v2 · Migration 334 — Operating Expenses & Profitability / Break-Even Engine
// STAGING ONLY, one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-profitability.test.mjs
// Optional: PV2_NO_MIGRATION=1 node supabase/tests/pv2-profitability.test.mjs (expects failure before 334)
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
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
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
  await db.query('savepoint sp_prof');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_prof');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_prof');
    return { err: e.message, rows: [] };
  }
};

function resolveMaybeWip(file) {
  for (const dir of ['supabase/migrations', 'docs/pricing-v2/wip']) {
    const p = path.resolve(dir, file);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const PREREQ_FILES = [
  '20261101000330_pv2_core_engine.sql',
  '20261101000331_pv2_calculators_a_l.sql',
  '20261101000332_pv2_wiring_legacy_fallback.sql',
  '20261101000333_pv2_revenue_leakage.sql',
];
const TARGET_MIG = '20261101000334_pv2_profitability.sql';

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    for (const f of PREREQ_FILES) {
      const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [f])).n;
      if (!applied) {
        const p = resolveMaybeWip(f);
        if (p) {
          await db.query(fs.readFileSync(p, 'utf8'));
          console.log(`  (loaded prereq ${f} inside transaction)`);
        }
      }
    }
    const applied334 = (await one(`select count(*)::int n from public._migrations where name = $1`, [TARGET_MIG])).n;
    if (!applied334) {
      const p = resolveMaybeWip(TARGET_MIG);
      if (!p) throw new Error(`Missing ${TARGET_MIG}`);
      await db.query(fs.readFileSync(p, 'utf8'));
      console.log(`  (loaded ${TARGET_MIG} inside transaction)`);
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 334)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2prof-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [
      id, `PV2 Prof ${tag}`, email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finA = await mkUser('finA', 'finance');
  const finB = await mkUser('finB', 'finance');
  const opsU = await mkUser('ops', 'operations');
  const custU = await mkUser('cust');

  const orgA = (await one(`insert into public.organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', false) returning id`, [`TEST-PROF-A-${stamp}`])).id;
  const orgB = (await one(`insert into public.organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', false) returning id`, [`TEST-PROF-B-${stamp}`])).id;
  const divSrc = (await one(`select public.division_id_of('SRC') id`)).id;
  const dsProd = await one(`select p.id, v.id as variant_id, v.item_id from public.dropship_products p join public.dropship_variants v on v.product_id = p.id limit 1`);
  const catProd = await one(`select id from public.products where status = 'live' limit 1`);
  const sup = await one(`select id from public.suppliers limit 1`);

  // ── 1. operating_expenses starts empty (excluding closed e2e-pv2 test history), governed, strictly INTERNAL_COST & unpublishable ──
  const initialOpexCount = (await one(`select count(*)::int n from public.operating_expenses where coalesce(scope_key, '') not like 'e2e-pv2-%' or status = 'active'`)).n;
  const isReg = (await one(`select exists(select 1 from public.pricing_governed_tables where table_name = 'operating_expenses') v`)).v;
  ok(initialOpexCount === 0 && isReg === true,
    'operating_expenses starts with 0 rows and is registered in pricing_governed_tables');

  // Permission checks: customer / anon / non-finance refused
  await asAnon();
  ok(/permission denied/i.test((await tryq(`select public.pricing_profitability_report()`)).err ?? ''), 'anon refused on profitability report');
  await as(custU);
  ok(/FORBIDDEN/.test((await tryq(`select public.pricing_profitability_report()`)).err ?? ''), 'customer refused on profitability report');
  await as(opsU);
  ok(/FORBIDDEN/.test((await tryq(`select public.pricing_profitability_report()`)).err ?? ''), 'operations staff refused on profitability report');

  // Maker-checker governance on operating_expenses + unpublishable guard
  await as(finA);
  const nullOpexId = (await one(`select public.pricing_create_draft('operating_expenses', $1::jsonb, $2, 'Unset opex') id`,
    [JSON.stringify({ category: 'rent', period: 'monthly', amount_minor: null, currency: 'USD', department_scope: 'ALL' }), `rent-null-${stamp}`])).id;
  await db.query(`select public.pricing_submit_version('operating_expenses', $1, 'Submit null opex')`, [nullOpexId]);
  const selfApp = await tryq(`select public.pricing_approve_version('operating_expenses', $1, 'Self', null, 'UTC', true)`, [nullOpexId]);
  ok(/TWO_PERSON_REQUIRED/.test(selfApp.err ?? ''), 'operating_expenses refuses self-approval without owner override');
  await as(finB);
  await db.query(`select public.pricing_approve_version('operating_expenses', $1, 'Approved null', null, 'UTC', true)`, [nullOpexId]);
  const pubErr = await tryq(`select public.pricing_publish_version('operating_expenses', $1, true, 'Attempt publish')`, [nullOpexId]);
  ok(/INTERNAL_COST_UNPUBLISHABLE/.test(pubErr.err ?? ''), 'operating_expenses can never be published');

  // ── 2. Unknown costs / NULL opex => 'unknown' (JSON null + status), NEVER false profit ──
  await owner();
  const unkSo = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, merchant_status, staff_stage, fulfilment_mode)
    values ($1, 'manual', 'Unknown Cost Buyer', '{"line1":"1 St"}'::jsonb, 'AE', 'USD', 'standard', 1000, 100, 200, 1300, 1300, 'paid', 'delivered', 'delivered', 'octopus_ships') returning id`, [orgA])).id;
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents) values ($1, 0, 'none', 100)`, [unkSo]);

  await as(finA);
  const unkRep = (await one(`select public.pricing_profitability_report(current_date, current_date, $1::jsonb) r`,
    [JSON.stringify({ org_id: orgA, department: 'DS' })])).r;
  ok(unkRep.profit_status === 'unknown'
     && unkRep.summary.gross_profit_minor === null
     && unkRep.summary.contribution_minor === null
     && unkRep.summary.fixed_opex_minor === null
     && unkRep.summary.break_even_sales_minor === null
     && unkRep.summary.projected_month_end_operating_profit_minor === null
     && unkRep.missing_cost_sources.some((m) => m.status === 'cost source missing'),
    'unknown goods cost & NULL opex return JSON null + status=unknown + cost source missing (never false profit)');

  // Deactivate the null opex row via rollback/supersede with concrete ephemeral test values for arithmetic checks
  await as(finA);
  const opexMonthlyId = (await one(`select public.pricing_create_draft('operating_expenses', $1::jsonb, $2, 'Monthly fixed test') id`,
    [JSON.stringify({ category: 'rent', period: 'monthly', amount_minor: 3100, currency: 'USD', department_scope: 'ALL' }), `rent-null-${stamp}`])).id;
  await db.query(`select public.pricing_submit_version('operating_expenses', $1)`, [opexMonthlyId]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('operating_expenses', $1, 'Approve monthly opex', null, 'UTC', true)`, [opexMonthlyId]);

  await as(finA);
  const opexDailyId = (await one(`select public.pricing_create_draft('operating_expenses', $1::jsonb, $2, 'Daily fixed test') id`,
    [JSON.stringify({ category: 'utilities', period: 'daily', amount_minor: 100, currency: 'USD', department_scope: 'ALL' }), `util-daily-${stamp}`])).id;
  await db.query(`select public.pricing_submit_version('operating_expenses', $1)`, [opexDailyId]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('operating_expenses', $1, 'Approve daily opex', null, 'UTC', true)`, [opexDailyId]);

  // ── 3. Exact Break-Even, Required Daily Order Volume, Projected Month-End, Estimated vs Actual ──
  await owner();
  const testDate = '2026-12-10'; // 31 days in Dec 2026; elapsed = 10; remaining = 21
  const txAt = '2026-12-10T10:00:00Z';

  // Order 1 (Actual stock_purchases): rev = 2000, goods_cost = 600, carrier_cost = 200 => contribution = 1200
  const soAct = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, merchant_status, staff_stage, fulfilment_mode, created_at)
    values ($1, 'manual', 'Actual Buyer', '{"line1":"10 St"}'::jsonb, 'US', 'USD', 'express', 1400, 200, 400, 2000, 2000, 'paid', 'delivered', 'delivered', 'octopus_ships', $2::timestamptz) returning id`,
    [orgB, txAt])).id;
  await db.query(`insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
    values ($1, $2, $3, $4, 'DS-ACT-01', 'Test DS Product', 'fast_ship', 2, 700, 1400, 1000, 2000)`, [soAct, dsProd.id, dsProd.variant_id, dsProd.item_id]);
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents, captured_at)
    values ($1, 600, 'stock_purchases', 200, $2::timestamptz)`, [soAct, txAt]);
  // Post actual exp:shipping:carrier ledger entry so soAct carrier cost is actual
  await db.query(`select post_journal('Carrier bill', jsonb_build_array(
    jsonb_build_object('account', ledger_account('exp:shipping:carrier', 'Carrier', 'expense'), 'debit', 200::bigint, 'credit', 0),
    jsonb_build_object('account', cash_account('USD'), 'debit', 0, 'credit', 200::bigint)
  ), $1, 'shipping', 'store_order', $2)`, [`prof-car-${stamp}`, soAct]);
  await db.query(`update public.journals set created_at = $1::timestamptz where idempotency_key = $2`, [txAt, `prof-car-${stamp}`]);

  // Order 2 (Estimated supplier_cost): rev = 2000, goods_cost = 800 (supplier_cost), carrier_cost = 400 (rate card estimate) => contribution = 800
  const rcEst = (await one(`
    insert into public.shipping_rate_cards (country, method, carrier_code, carrier_service_code, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, active)
    values ('ZW', 'standard', 'yunexpress', 'STD', 400, 0, 100, 5000, 5000, 5, 10, true) returning id`)).id;
  const soEst = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, shipping_rate_card_id, payment_state, merchant_status, staff_stage, fulfilment_mode, created_at)
    values ($1, 'manual', 'Est Buyer', '{"line1":"11 St"}'::jsonb, 'ZW', 'USD', 'standard', 1400, 0, 600, 2000, 2000, $2, 'paid', 'delivered', 'delivered', 'octopus_ships', $3::timestamptz) returning id`,
    [orgB, rcEst, txAt])).id;
  await db.query(`insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
    values ($1, $2, $3, $4, 'DS-EST-01', 'Test DS Product', 'fast_ship', 2, 700, 1400, 1000, 2000)`, [soEst, dsProd.id, dsProd.variant_id, dsProd.item_id]);
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents, shipping_rate_card_id, captured_at)
    values ($1, 800, 'supplier_cost', 400, $2, $3::timestamptz)`, [soEst, rcEst, txAt]);

  await as(finA);
  const rep = (await one(`select public.pricing_profitability_report('2026-12-01'::date, '2026-12-10'::date, $1::jsonb) r`,
    [JSON.stringify({ org_id: orgB, department: 'DS', as_of_date: testDate })])).r;
  const s = rep.summary;

  // Independent JS arithmetic verification:
  // revenue = 2000 + 2000 = 4000
  // goods_cogs = 600 + 800 = 1400 => gross_profit = 2600
  // actual_var = 600 (goods act) + 200 (ship act) = 800
  // est_var = 800 (goods est) + 400 (ship est) = 1200
  // direct_var = 2000 => contribution = 2000
  // contribution_margin = 2000 / 4000 = 0.5
  // fixed_opex = 3100 (monthly) + 100 * 31 (daily * 31 days in Dec) = 6200
  // break_even_sales = 6200 / 0.5 = 12400
  // remaining_break_even = max(0, 6200 - 2000) = 4200
  // avg_contrib_per_order = 2000 / 2 = 1000; remaining_days = 21
  // required_daily_order_volume = ceil((4200 / 1000) / 21) = ceil(0.2) = 1
  // projected_month_end_operating_profit = ((2000 / 10) * 31) - 6200 = 6200 - 6200 = 0
  const expRev = 4000;
  const expGross = 4000 - 1400;
  const expActCost = 800;
  const expEstCost = 1200;
  const expContrib = 2000;
  const expOpex = 3100 + 100 * 31;
  const expBreakeven = Math.round(expOpex / (expContrib / expRev));
  const expRemBe = Math.max(0, expOpex - expContrib);
  const expReqDaily = Math.ceil((expRemBe / (expContrib / 2)) / 21);
  const expProjected = Math.round(((expContrib / 10) * 31) - expOpex);

  ok(Number(s.revenue_minor) === expRev && Number(s.gross_profit_minor) === expGross && Number(s.contribution_minor) === expContrib,
    `revenue (${s.revenue_minor}=${expRev}), gross_profit (${s.gross_profit_minor}=${expGross}), contribution (${s.contribution_minor}=${expContrib})`);
  ok(Number(s.actual_variable_cost_minor) === expActCost && Number(s.estimated_variable_cost_minor) === expEstCost,
    `actual (${s.actual_variable_cost_minor}=${expActCost}) vs estimated (${s.estimated_variable_cost_minor}=${expEstCost}) separated`);
  ok(Number(s.fixed_opex_minor) === expOpex && Number(s.break_even_sales_minor) === expBreakeven
     && Number(s.remaining_break_even_minor) === expRemBe && Number(s.required_daily_order_volume) === expReqDaily
     && Number(s.projected_month_end_operating_profit_minor) === expProjected,
    `break-even (${s.break_even_sales_minor}=${expBreakeven}), remaining (${s.remaining_break_even_minor}=${expRemBe}), req daily vol (${s.required_daily_order_volume}=${expReqDaily}), projected profit (${s.projected_month_end_operating_profit_minor}=${expProjected})`);

  // Verify daily, monthly, department, customer, product, shipping lane breakdowns
  ok(rep.daily_contribution.length === 1 && Number(rep.daily_contribution[0].contribution_minor) === expContrib, 'daily_contribution accurate');
  ok(rep.monthly_contribution.length === 1 && Number(rep.monthly_contribution[0].operating_profit_minor) === (expContrib - expOpex), 'monthly_contribution accurate');
  ok(rep.by_department.some((d) => d.department === 'DS' && Number(d.contribution_minor) === expContrib), 'by_department accurate');
  ok(rep.by_customer.length === 1 && rep.by_customer[0].org_id === orgB && Number(rep.by_customer[0].contribution_minor) === expContrib, 'by_customer accurate');
  ok(rep.by_product.length >= 1 && Number(rep.by_product[0].revenue_minor) === 2800 && Number(rep.by_product[0].goods_cogs_minor) === 1400 && Number(rep.by_product[0].gross_profit_minor) === 1400,
    'by_product accurate');
  ok(rep.by_shipping_lane.length === 2
     && rep.by_shipping_lane.some((l) => l.destination === 'US' && l.service === 'express:unassigned' && Number(l.lane_contribution_minor) === 200)
     && rep.by_shipping_lane.some((l) => l.destination === 'ZW' && l.service === 'standard:yunexpress' && Number(l.lane_contribution_minor) === 200),
    'by_shipping_lane (origin/destination/service) accurate');

  // ── 4. Loss-making quote flag (flag only, never alters approvals) ──
  await owner();
  const lossRfq = (await one(`insert into public.rfqs (org_id, division_id, product_id, title, quantity, currency, status) values ($1, $2, $3, 'Loss RFQ', 10, 'USD', 'quoting') returning id`, [orgB, divSrc, catProd.id])).id;
  const lossQuote = (await one(`
    insert into public.quotes (code, rfq_id, supplier_id, division_id, unit_price_cents, quantity, shipping_cents, supplier_cost_minor, status, currency)
    values ($1, $2, $3, $4, 50, 10, 0, 80, 'sent', 'USD') returning id`, [`QT-LOSS-${stamp}`, lossRfq, sup.id, divSrc])).id;

  await as(finA);
  const flagRes = (await one(`select public.pricing_check_quote_loss_flag('quote', $1) r`, [lossQuote])).r;
  const saCount = (await one(`select count(*)::int n from public.staff_approvals where ref_id = $1`, [lossQuote])).n;
  ok(flagRes.flagged === true && flagRes.flag_kind === 'loss_making' && flagRes.approval_policy_hook === 'staff_approvals' && flagRes.approval_modified === false && saCount === 0,
    'loss-making quote flagged via approval policy hook without modifying or creating approval blocks');
} catch (e) {
  failed++;
  console.error('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-profitability: ${failed} check(s) failed` : '\nall pv2-profitability checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
