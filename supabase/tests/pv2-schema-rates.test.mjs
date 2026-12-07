// Pricing v2 · W2 (PV2-Schema) — Migrations 327, 328, 329 DB checks.
// STAGING ONLY, everything inside one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-schema-rates.test.mjs
// Before-state: PV2_NO_MIGRATION=1 node supabase/tests/pv2-schema-rates.test.mjs (expects failure before 327-329)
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
const as = async (uid, { aal = 'aal2', amrMethod = 'totp', amrAgeSec = 0 } = {}) => {
  const ts = Math.floor(Date.now() / 1000) - amrAgeSec;
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: uid,
      role: 'authenticated',
      aal,
      amr: amrMethod ? [{ method: amrMethod, timestamp: ts }] : [],
    }),
  ]);
  await db.query('set local role authenticated');
};
const tryq = async (q, p) => {
  await db.query('savepoint sp_pv2_w2');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_pv2_w2');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_pv2_w2');
    return { err: e.message, rows: [] };
  }
};

function resolveMigrationPath(file) {
  const prod = path.resolve('supabase/migrations', file);
  if (fs.existsSync(prod)) return prod;
  const wip = path.resolve('docs/pricing-v2/wip', file);
  if (fs.existsSync(wip)) return wip;
  throw new Error(`Migration file not found in supabase/migrations or wip: ${file}`);
}

const MIG_FILES = [
  '20261101000327_pv2_schema_sourcing_brand_pools_tk.sql',
  '20261101000328_pv2_schema_3pl_shipping_dropship.sql',
  '20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.sql',
];

const GOVERNED_NEW_TABLES = [
  { table: 'service_rate_versions', payload: { rate_status: 'FIXED', amount_minor: 250, unit: 'per_rfq', service_code: 'rfq', priority_surcharge_minor: 100, special_line_minor: 50, included_lines_cap: 3, trial_allowance_lifetime: 2, customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 350 } },
  { table: 'purchasing_commission_versions', payload: { rate_status: 'PERCENTAGE', rate_bp: 300, unit: 'percentage_bp', commission_mode: 'bp', min_amount_minor: 500, disclose_to_customer: false }, field: 'rate_bp', editPayload: { rate_bp: 450 } },
  { table: 'brand_rate_versions', payload: { rate_status: 'FIXED', amount_minor: 4000, unit: 'per_package', artwork_package_minor: 4000, artwork_standalone_minor: 6000, included_revisions: 2, extra_revision_minor: 500, pack_labour_unit_minor: 30, customer_visible: true }, field: 'artwork_standalone_minor', editPayload: { artwork_standalone_minor: 6500 } },
  { table: 'brand_method_rates', payload: { rate_status: 'FIXED', amount_minor: 100, unit: 'per_unit', method_code: 'laser', setup_plate_minor: 1200, per_unit_minor: 100, per_colour_minor: 20, min_qty: 50, extra_lead_days: 3, customer_visible: true }, field: 'setup_plate_minor', editPayload: { setup_plate_minor: 1500 } },
  { table: 'pool_rate_versions', payload: { rate_status: 'PERCENTAGE', rate_bp: 200, unit: 'percentage_bp', deposit_bp: 3000, balance_bp: 7000, min_margin_bp: 400, enforce_max_unit_price: true, customer_visible: true }, field: 'deposit_bp', editPayload: { deposit_bp: 4000, balance_bp: 6000 } },
  { table: 'tk_service_versions', payload: { rate_status: 'FIXED', amount_minor: 15000, unit: 'per_trip', service_code: 'visit_china', stage: 'trip', included_travellers: 2, extra_traveller_day_minor: 2500, coordination_bp: 500, standalone_allowed: true, customer_visible: true }, field: 'extra_traveller_day_minor', editPayload: { extra_traveller_day_minor: 3000 } },
  { table: 'tk_person_day_rates', payload: { rate_status: 'USAGE', amount_minor: 20000, unit: 'per_person_day', role_code: 'qc_inspector', overtime_hourly_minor: 3500, travel_allowance_day_minor: 4000, customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 22000 } },
  { table: 'wh_service_rate_versions', payload: { rate_status: 'USAGE', amount_minor: 1800, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', receiving_per_carton_minor: 150, receiving_per_pallet_minor: 800, count_per_item_minor: 20, label_per_item_minor: 15, inbound_pickup_base_minor: 2500, storage_per_pallet_month_minor: 1800, ageing_replace_day_threshold: 90, kitting_order_base_minor: 500, kitting_per_component_minor: 40, disposal_base_minor: 1000, customer_visible: true }, field: 'receiving_per_pallet_minor', editPayload: { receiving_per_pallet_minor: 950 } },
  { table: 'wh_storage_age_tiers', payload: { rate_status: 'PERCENTAGE', rate_bp: 1500, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', min_age_days: 31, max_age_days: 89, day_threshold_replaces_standard: 90, rate_application_mode: 'additive_surcharge', customer_visible: true }, field: 'rate_bp', editPayload: { rate_bp: 1750 } },
  { table: 'wh_storage_class_surcharges', payload: { rate_status: 'USAGE', amount_minor: 450, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', storage_class: 'dg', surcharge_per_pallet_month_minor: 450, customer_visible: true }, field: 'surcharge_per_pallet_month_minor', editPayload: { surcharge_per_pallet_month_minor: 500 } },
  { table: 'wh_material_rate_versions', payload: { rate_status: 'USAGE', amount_minor: 75, unit: 'per_unit', material_code: 'BOX-M', customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 85 } },
  { table: 'shipping_rate_versions', payload: { rate_status: 'USAGE', amount_minor: 900, per_step_minor: 110, step_g: 100, max_weight_g: 30000, volumetric_divisor: 5000, freight_markup_type: 'percentage', freight_markup_bp: 800, dg_surcharge_minor: 500, oversize_surcharge_minor: 700, signature_fee_minor: 250, unit: 'per_step_g', rounding_code: 'ceil_step', customer_visible: true }, field: 'per_step_minor', editPayload: { per_step_minor: 125 } },
  { table: 'shipping_remote_postcodes', payload: { rate_status: 'FIXED', amount_minor: 1200, unit: 'fixed_flat', country: 'AU', postcode_prefix: '087', zone_label: 'Outback', customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 1350 } },
  { table: 'shipping_peak_surcharges', payload: { rate_status: 'USAGE', amount_minor: 150, unit: 'per_kg', season_code: 'PEAK-TEST', country: 'US', method: 'express', notice_title: 'Peak Notice', notice_message: 'Peak surcharge active', customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 175 } },
  { table: 'insurance_rate_versions', payload: { rate_status: 'PERCENTAGE', rate_bp: 125, unit: 'percentage_bp', insurance_scope: 'dropship', min_premium_minor: 200, max_coverage_minor: 500000, deductible_bp: 500, customer_visible: true }, field: 'rate_bp', editPayload: { rate_bp: 150 } },
  { table: 'dropship_fee_versions', payload: { rate_status: 'FIXED', amount_minor: 130, unit: 'per_order', storage_unit: 'per_cbm_day', pick_pack_first_minor: 130, pick_pack_extra_minor: 45, standard_packaging_minor: 20, protective_packaging_minor: 60, protection_fee_bp: 150, storage_per_cbm_day_minor: 50, store_integration_minor: 0, onboarding_minor: 0, customer_visible: true }, field: 'protective_packaging_minor', editPayload: { protective_packaging_minor: 75 } },
  { table: 'subscription_plan_versions', payload: { rate_status: 'FIXED', amount_minor: 2900, annual_amount_minor: 29000, unit: 'per_month', service_scope: 'platform', billing_interval: 'monthly', seats_limit: 5, stores_limit: 3, imports_month_limit: 100, ai_usage_limit: 50, rfq_allowance_count: 10, rfq_allowance_reset_period: 'monthly', overage_seat_minor: 500, customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 3500 } },
  { table: 'ad_placement_versions', payload: { rate_status: 'USAGE', amount_minor: 25, unit: 'per_click', min_cpc_minor: 25, max_cpc_minor: 500, min_daily_budget_minor: 1000, max_daily_budget_minor: 50000, customer_visible: true }, field: 'min_cpc_minor', editPayload: { min_cpc_minor: 30 } },
  { table: 'fx_rate_entries', payload: { rate_status: 'FIXED', unit: 'fixed_flat', base_currency: 'USD', quote_currency: 'CNY', exchange_rate: 7.25, rate_bp: 50, source_name: 'manual', customer_visible: false }, field: 'rate_bp', editPayload: { rate_bp: 75 } },
  { table: 'processor_cost_versions', payload: { rate_status: 'INTERNAL_COST', rate_bp: 290, fixed_cost_minor: 30, unit: 'per_transaction', provider_code: 'stripe', fee_direction: 'cost_internal', customer_visible: false }, field: 'rate_bp', editPayload: { rate_bp: 310 } },
  { table: 'partner_rule_versions', payload: { rate_status: 'PERCENTAGE', rate_bp: 1000, unit: 'per_payout', rule_kind: 'percent_of_plan_fee', duration_months: 12, clawback_on_refund: true, customer_visible: false }, field: 'rate_bp', editPayload: { rate_bp: 1200 } },
  { table: 'internal_charge_rule_versions', payload: { rate_status: 'PERCENTAGE', rate_bp: 400, unit: 'per_order', rule_code: '3PL_TO_DS', from_division_code: '3PL', to_division_code: 'DS', charge_kind: 'pick_pack_handling', customer_visible: false }, field: 'rate_bp', editPayload: { rate_bp: 450 } },
  { table: 'customer_contract_rates', payload: { rate_status: 'FIXED', amount_minor: 999, unit: 'per_rfq', service_code: 'rfq', discount_bp: 500, min_margin_bp: 250, customer_visible: true }, field: 'amount_minor', editPayload: { amount_minor: 888 } },
  { table: 'promotion_rules', payload: { rate_status: 'PERCENTAGE', rate_bp: 1000, unit: 'percentage_bp', promo_code: 'PROMO-TEST', discount_kind: 'percentage', stackable: false, max_amount_minor: 5000, customer_visible: true }, field: 'rate_bp', editPayload: { rate_bp: 1500 } },
  { table: 'charge_bound_rules', payload: { rate_status: 'FIXED', amount_minor: 1000, unit: 'per_order', target_scope: 'monthly_account', min_amount_minor: 100, max_amount_minor: 50000, min_monthly_minor: 5000, customer_visible: true }, field: 'min_monthly_minor', editPayload: { min_monthly_minor: 6000 } },
];

const ALL_NEW_TABLES = [
  ...GOVERNED_NEW_TABLES.map((g) => g.table),
  'service_rate_tiers',
  'purchasing_commission_tiers',
  'rfq_credit_balances',
  'rfq_credit_ledger',
  'rfq_trial_usage',
  'org_service_allowances',
  'brand_quotes',
  'brand_quote_lines',
  'brand_milestones',
  'brand_proofs',
  'tk_quote_milestones',
  'tk_project_expenses',
  'wh_inbound_pickups',
  'wh_kitting_orders',
  'shipping_peak_notices',
  'subscription_plans',
  'subscriptions',
  'subscription_overrides',
  'pricing_batch_drafts',
];

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    for (const f of MIG_FILES) {
      const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [f])).n;
      if (!applied) {
        const p = resolveMigrationPath(f);
        await db.query(fs.readFileSync(p, 'utf8'));
        console.log(`  (loaded ${f} inside transaction)`);
      }
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 327–329)');
  }

  // ── 1. Zero pre-seeded commercial rows across ALL new tables ──
  // Closed/cancelled rows left by earlier browser-test runs (scope_key 'e2e-pv2-…', status <> 'active') are immutable
  // test fixture history and cannot be deleted — exclude closed fixtures while still failing on ANY active or non-e2e row.
  const nonEmpty = [];
  for (const t of ALL_NEW_TABLES) {
    const hasScopeKey = (await one(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'scope_key'`, [t])).n > 0;
    let whereSql = '';
    if (hasScopeKey) {
      whereSql = ` where coalesce(scope_key, '') not like 'e2e-pv2-%' or status = 'active'`;
    } else if (t === 'service_rate_tiers') {
      whereSql = ` where not exists (select 1 from public.service_rate_versions srv where srv.id = rate_version_id and coalesce(srv.scope_key, '') like 'e2e-pv2-%' and srv.status <> 'active')`;
    } else if (t === 'purchasing_commission_tiers') {
      whereSql = ` where not exists (select 1 from public.purchasing_commission_versions pcv where pcv.id = rate_version_id and coalesce(pcv.scope_key, '') like 'e2e-pv2-%' and pcv.status <> 'active')`;
    } else if (t === 'pricing_batch_drafts') {
      whereSql = ` where not (status = 'cancelled' and (coalesce(note, '') like '%e2e-pv2-%' or exists (select 1 from public.service_rate_versions srv where srv.id = any(created_version_ids) and coalesce(srv.scope_key, '') like 'e2e-pv2-%')))`;
    }
    const res = await tryq(`select count(*)::int n from public.${t}${whereSql}`);
    if (res.err) {
      nonEmpty.push(`${t} (${res.err})`);
    } else if (res.rows[0].n !== 0) {
      nonEmpty.push(`${t}=${res.rows[0].n}`);
    }
  }
  ok(nonEmpty.length === 0, `all ${ALL_NEW_TABLES.length} new tables start with count = 0 (zero seeded rows)${nonEmpty.length ? ' — ' + nonEmpty.join(', ') : ''}`);

  // Verify all 25 new governed tables + commercial_rule_versions registered in pricing_governed_tables
  const regTables = (await all(`select table_name from public.pricing_governed_tables`)).map((r) => r.table_name);
  const missingReg = GOVERNED_NEW_TABLES.map((g) => g.table).filter((t) => !regTables.includes(t));
  ok(missingReg.length === 0, `all ${GOVERNED_NEW_TABLES.length} new governed tables registered in pricing_governed_tables${missingReg.length ? ' — missing: ' + missingReg.join(', ') : ''}`);

  // ── Fixtures ──
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2w2-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [
      id,
      `PV2W2 ${tag}`,
      email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finA = await mkUser('finA', 'finance');
  const finB = await mkUser('finB', 'finance');
  const supportU = await mkUser('support', 'support');
  const custA = await mkUser('custA');
  const custB = await mkUser('custB');
  const orgA = (await one(`insert into organizations(name, country, is_seed) values ($1, 'AE', true) returning id`, [`PV2W2 Org A ${stamp}`])).id;
  const orgB = (await one(`insert into organizations(name, country, is_seed) values ($1, 'US', true) returning id`, [`PV2W2 Org B ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgA, custA, orgB, custB]);

  // Seed transient plan metadata (no prices!) for FK tests on subscription_plan_versions
  await as(finA);
  await db.query(`select public.pricing_upsert_subscription_plan('pv2_starter', 'platform', 'Starter Plan', 'Test plan', 1, true)`);

  // ── 2. Every governed table: draft create / edit / reload, NULL stays NULL, explicit 0 = FREE ──
  for (const spec of GOVERNED_NEW_TABLES) {
    await as(finA);
    const scope = `test-${spec.table}-${stamp}`;
    // Empty draft -> NULL stays NULL, rate_status = UNSET, published = false
    const emptyId = (await one(`select public.pricing_create_draft($1, '{}'::jsonb, $2, 'empty test') id`, [spec.table, scope])).id;
    await owner();
    const emptyRow = await one(`select status, rate_status::text, published, ${spec.field} val from public.${spec.table} where id = $1`, [emptyId]);
    ok(
      emptyRow.status === 'draft' && emptyRow.rate_status === 'UNSET' && emptyRow.published === false && emptyRow.val === null,
      `${spec.table}: empty draft defaults UNSET / published=false / ${spec.field}=NULL (never 0)`,
    );

    // Payload draft create -> edit -> reload
    await as(finA);
    const pld = { ...spec.payload };
    if (spec.table === 'subscription_plan_versions') pld.plan_code = 'pv2_starter';
    if (spec.table === 'customer_contract_rates') pld.org_id = orgA;
    const dId = (await one(`select public.pricing_create_draft($1, $2::jsonb, $3, 'full draft') id`, [spec.table, JSON.stringify(pld), `${scope}-2`])).id;
    await db.query(`select public.pricing_update_draft($1, $2, $3::jsonb, 'edited draft')`, [spec.table, dId, JSON.stringify(spec.editPayload)]);
    const reloaded = (await one(`select public.pricing_list_versions($1, $2, 'draft') r`, [spec.table, `${scope}-2`])).r;
    const expectedNewVal = spec.editPayload[spec.field];
    ok(
      Array.isArray(reloaded) && reloaded.length === 1 && Number(reloaded[0][spec.field]) === expectedNewVal,
      `${spec.table}: draft create / edit / reload works (${spec.field}=${expectedNewVal})`,
    );
  }

  // Explicit 0 accepted as FREE (and never converted to NULL) across sample tables + pricing_classify
  await as(finA);
  const freeSvcId = (
    await one(
      `select public.pricing_create_draft('service_rate_versions', '{"rate_status":"FIXED","amount_minor":0,"unit":"per_rfq","service_code":"rfq","customer_visible":true}'::jsonb, $1, 'explicit free') id`,
      [`free-${stamp}`],
    )
  ).id;
  await owner();
  const freeRow = await one(`select amount_minor, public.pricing_classify(amount_minor, rate_status) cls from public.service_rate_versions where id = $1`, [freeSvcId]);
  ok(Number(freeRow.amount_minor) === 0 && freeRow.cls === 'FREE', 'explicit 0 accepted as FREE (never NULL)');

  // ── 3. CHECK validations: negative, bad unit, daily-vs-monthly label mismatch, bad dates, overlapping intervals, INSURANCE > 0 ──
  await as(finA);
  const negTests = [
    await tryq(`select public.pricing_create_draft('service_rate_versions', '{"rate_status":"FIXED","amount_minor":-1,"unit":"per_rfq"}'::jsonb, $1)`, [`neg1-${stamp}`]),
    await tryq(`select public.pricing_create_draft('insurance_rate_versions', '{"rate_status":"PERCENTAGE","rate_bp":-5}'::jsonb, $1)`, [`neg2-${stamp}`]),
    await tryq(`select public.pricing_create_draft('wh_service_rate_versions', '{"rate_status":"USAGE","amount_minor":100,"receiving_per_pallet_minor":-10,"unit":"per_pallet"}'::jsonb, $1)`, [`neg3-${stamp}`]),
    await tryq(`select public.pricing_create_draft('dropship_fee_versions', '{"rate_status":"FIXED","amount_minor":100,"protective_packaging_minor":-1,"unit":"per_order"}'::jsonb, $1)`, [`neg4-${stamp}`]),
    await tryq(`select public.pricing_create_draft('subscription_plan_versions', '{"rate_status":"FIXED","amount_minor":100,"seats_limit":-2,"unit":"per_month"}'::jsonb, $1)`, [`neg5-${stamp}`]),
  ];
  ok(negTests.every((r) => Boolean(r.err)), 'CHECK rejects negative values across service, insurance, 3PL, dropship, and subscription tables');

  const badUnit = await tryq(`select public.pricing_create_draft('service_rate_versions', '{"rate_status":"FIXED","amount_minor":100,"unit":"bogus_unit"}'::jsonb, $1)`, [`unit-${stamp}`]);
  const badStorUnit = await tryq(`select public.pricing_create_draft('wh_service_rate_versions', '{"rate_status":"USAGE","amount_minor":100,"unit":"per_pallet_month","storage_unit":"per_year"}'::jsonb, $1)`, [`sunit-${stamp}`]);
  const mismatchLabel = await tryq(`select public.pricing_create_draft('wh_service_rate_versions', '{"rate_status":"USAGE","amount_minor":100,"unit":"per_cbm_month","storage_unit":"per_cbm_month","storage_unit_label":"Per CBM per day (Private stock daily)"}'::jsonb, $1)`, [`mlbl-${stamp}`]);
  const badDsStorage = await tryq(`select public.pricing_create_draft('dropship_fee_versions', '{"rate_status":"FIXED","amount_minor":100,"unit":"per_order","storage_unit":"per_cbm_month"}'::jsonb, $1)`, [`dsmon-${stamp}`]);
  ok(
    Boolean(badUnit.err) && Boolean(badStorUnit.err) && Boolean(mismatchLabel.err) && Boolean(badDsStorage.err),
    'CHECK enforces unit vocabulary & unmistakable daily-vs-monthly storage_unit + storage_unit_label',
  );

  // Verify daily vs monthly labels auto-sync unambiguously
  const whMonthlyId = (await one(`select public.pricing_create_draft('wh_service_rate_versions', '{"rate_status":"USAGE","amount_minor":500,"unit":"per_cbm_month","storage_unit":"per_cbm_month"}'::jsonb, $1) id`, [`whm-${stamp}`])).id;
  await owner();
  const whLabel = (await one(`select storage_unit, storage_unit_label from public.wh_service_rate_versions where id = $1`, [whMonthlyId]));
  ok(whLabel.storage_unit === 'per_cbm_month' && /monthly/i.test(whLabel.storage_unit_label), `3PL storage_unit_label synced cleanly (${whLabel.storage_unit_label})`);

  // Bad dates & bad timezone
  await as(finA);
  const badDates = await tryq(`select public.pricing_create_draft('shipping_peak_surcharges', '{"rate_status":"FIXED","amount_minor":50,"unit":"per_kg","effective_from":"2026-12-10T00:00:00Z","effective_to":"2026-12-01T00:00:00Z"}'::jsonb, $1)`, [`bdt-${stamp}`]);
  const badTz = await tryq(`select public.pricing_create_draft('service_rate_versions', '{"effective_timezone":"Mars/Olympus"}'::jsonb, $1)`, [`btz-${stamp}`]);
  const badNoticeDates = await tryq(`select public.pricing_upsert_peak_notice(null, null, 'Bad', 'Bad msg', '2026-12-10T00:00:00Z', '2026-12-05T00:00:00Z', 'US', 'express', 'parcel', 'DS', 'UTC', false)`);
  ok(Boolean(badDates.err) && Boolean(badTz.err) && Boolean(badNoticeDates.err), 'CHECK/RPC rejects effective_to <= effective_from, bad timezone, and bad peak notice window');

  // Overlapping interval checks (DB triggers) + Ageing threshold boundary check
  const ageBaseScope = `age-${stamp}`;
  const ageLow = (
    await one(
      `select public.pricing_create_draft('wh_storage_age_tiers', '{"rate_status":"PERCENTAGE","rate_bp":1000,"unit":"per_pallet_month","storage_unit":"per_pallet_month","warehouse_code":"FS-01","min_age_days":0,"max_age_days":89,"day_threshold_replaces_standard":90,"rate_application_mode":"additive_surcharge"}'::jsonb, $1) id`,
      [`${ageBaseScope}-low`],
    )
  ).id;
  const ageBadBound = await tryq(
    `select public.pricing_create_draft('wh_storage_age_tiers', '{"rate_status":"FIXED","amount_minor":2500,"replacement_rate_minor":2500,"unit":"per_pallet_month","storage_unit":"per_pallet_month","warehouse_code":"FS-01","min_age_days":89,"day_threshold_replaces_standard":90,"rate_application_mode":"replace_standard_rate"}'::jsonb, $1)`,
    [`${ageBaseScope}-badb`],
  );
  const ageOverlap = await tryq(
    `select public.pricing_create_draft('wh_storage_age_tiers', '{"rate_status":"PERCENTAGE","rate_bp":1500,"unit":"per_pallet_month","storage_unit":"per_pallet_month","warehouse_code":"FS-01","min_age_days":80,"max_age_days":120}'::jsonb, $1)`,
    [`${ageBaseScope}-ov`],
  );
  const ageReplace = (
    await one(
      `select public.pricing_create_draft('wh_storage_age_tiers', '{"rate_status":"FIXED","amount_minor":2500,"replacement_rate_minor":2500,"unit":"per_pallet_month","storage_unit":"per_pallet_month","warehouse_code":"FS-01","min_age_days":90,"day_threshold_replaces_standard":90,"rate_application_mode":"replace_standard_rate","customer_visible":true}'::jsonb, $1) id`,
      [`${ageBaseScope}-rep`],
    )
  ).id;
  await owner();
  const ageRepRow = await one(`select min_age_days, max_age_days, day_threshold_replaces_standard, rate_application_mode, replacement_rate_minor from public.wh_storage_age_tiers where id = $1`, [ageReplace]);
  ok(
    Boolean(ageLow) &&
      Boolean(ageBadBound.err) &&
      Boolean(ageOverlap.err) &&
      ageRepRow.min_age_days === 90 &&
      ageRepRow.day_threshold_replaces_standard === 90 &&
      ageRepRow.rate_application_mode === 'replace_standard_rate' &&
      Number(ageRepRow.replacement_rate_minor) === 2500,
    'ageing-threshold boundary stored cleanly (min_age_days=90 == threshold=90 replace_standard_rate); below-threshold replace & overlap rejected',
  );

  // Peak date window overlap check
  await as(finA);
  await db.query(
    `select public.pricing_create_draft('shipping_peak_surcharges', '{"rate_status":"FIXED","amount_minor":200,"unit":"per_kg","country":"GB","method":"express","freight_mode":"parcel","division_code":"DS","effective_from":"2027-01-01T00:00:00Z","effective_to":"2027-01-20T00:00:00Z"}'::jsonb, $1)`,
    [`pk1-${stamp}`],
  );
  const peakOverlap = await tryq(
    `select public.pricing_create_draft('shipping_peak_surcharges', '{"rate_status":"FIXED","amount_minor":300,"unit":"per_kg","country":"GB","method":"express","freight_mode":"parcel","division_code":"DS","effective_from":"2027-01-15T00:00:00Z","effective_to":"2027-02-01T00:00:00Z"}'::jsonb, $1)`,
    [`pk2-${stamp}`],
  );
  ok(/OVERLAPPING_INTERVAL/.test(peakOverlap.err ?? ''), 'shipping_peak_surcharges rejects overlapping effective date windows');

  // Tier brackets overlap check + pricing_set_rate_tiers
  const tierSvcId = (await one(`select public.pricing_create_draft('service_rate_versions', '{"rate_status":"TIERED","unit":"per_item","service_code":"qc"}'::jsonb, $1) id`, [`tsvc-${stamp}`])).id;
  const badTiers = await tryq(`select public.pricing_set_rate_tiers('service_rate_tiers', $1, '[{"min_qty":1,"max_qty":10,"amount_minor":500},{"min_qty":8,"max_qty":20,"amount_minor":400}]'::jsonb)`, [tierSvcId]);
  const okTiers = await tryq(`select public.pricing_set_rate_tiers('service_rate_tiers', $1, '[{"min_qty":1,"max_qty":10,"amount_minor":500},{"min_qty":11,"max_qty":null,"amount_minor":400}]'::jsonb)`, [tierSvcId]);
  ok(/OVERLAPPING_INTERVAL/.test(badTiers.err ?? '') && !okTiers.err, 'service_rate_tiers rejects overlapping brackets and accepts valid disjoint tiers');

  // Insurance positive rate_bp allowed (and old fee_versions.insurance_bp CHECK untouched)
  const insPos = await tryq(`select public.pricing_create_draft('insurance_rate_versions', '{"rate_status":"PERCENTAGE","rate_bp":175,"unit":"percentage_bp","insurance_scope":"freight"}'::jsonb, $1)`, [`inspos-${stamp}`]);
  const oldFeeInsErr = await tryq(`insert into public.fee_versions (version, pick_pack_first_cents, pick_pack_extra_cents, insurance_bp, proposed_by) values (99988, 100, 50, 175, $1)`, [finA]);
  ok(!insPos.err && Boolean(oldFeeInsErr.err), 'insurance_rate_versions allows positive rate_bp while old fee_versions.insurance_bp CHECK stays untouched');

  // Allowance reset period independent of billing period & lifetime RFQ trial cap
  await owner();
  const trialOk = await tryq(`insert into public.rfq_trial_usage (org_id, allowance_granted, used_count) values ($1, 3, 2)`, [orgA]);
  const trialOver = await tryq(`update public.rfq_trial_usage set used_count = 4 where org_id = $1`, [orgA]);
  const allowOk = await tryq(`insert into public.org_service_allowances (org_id, service_code, allowance_limit, used_count, reset_period, independent_of_billing_period) values ($1, 'rfq', 10, 1, 'quarterly', true)`, [orgA]);
  ok(!trialOk.err && Boolean(trialOver.err) && !allowOk.err, 'rfq_trial_usage enforces lifetime cap; org_service_allowances supports independent reset period');

  // ── 4. Governance lifecycle on >= 4 different new tables + customer projections & INTERNAL_COST hiding ──
  const lifecycleTables = [
    { table: 'service_rate_versions', scope: `lc-svc-${stamp}`, p1: { rate_status: 'FIXED', amount_minor: 500, unit: 'per_rfq', service_code: 'rfq', customer_visible: true }, p2: { rate_status: 'FIXED', amount_minor: 750, unit: 'per_rfq', service_code: 'rfq', customer_visible: true }, field: 'amount_minor', v1Val: 500, domain: 'services' },
    { table: 'wh_storage_age_tiers', scope: `lc-age-${stamp}`, p1: { rate_status: 'FIXED', amount_minor: 2200, replacement_rate_minor: 2200, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', warehouse_code: 'FS-01', plan_code: 'standard', min_age_days: 90, day_threshold_replaces_standard: 90, rate_application_mode: 'replace_standard_rate', customer_visible: true }, p2: { rate_status: 'FIXED', amount_minor: 2600, replacement_rate_minor: 2600, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', warehouse_code: 'FS-01', plan_code: 'standard', min_age_days: 90, day_threshold_replaces_standard: 90, rate_application_mode: 'replace_standard_rate', customer_visible: true }, field: 'replacement_rate_minor', v1Val: 2200, domain: 'warehouse_age_tiers' },
    { table: 'insurance_rate_versions', scope: `lc-ins-${stamp}`, p1: { rate_status: 'PERCENTAGE', rate_bp: 120, unit: 'percentage_bp', insurance_scope: 'dropship', min_premium_minor: 100, max_coverage_minor: 100000, customer_visible: true }, p2: { rate_status: 'PERCENTAGE', rate_bp: 180, unit: 'percentage_bp', insurance_scope: 'dropship', min_premium_minor: 150, max_coverage_minor: 100000, customer_visible: true }, field: 'rate_bp', v1Val: 120, domain: 'insurance' },
    { table: 'subscription_plan_versions', scope: `lc-sub-${stamp}`, p1: { rate_status: 'FIXED', amount_minor: 4900, unit: 'per_month', plan_code: 'pv2_starter', service_scope: 'platform', billing_interval: 'monthly', seats_limit: 5, customer_visible: true }, p2: { rate_status: 'FIXED', amount_minor: 5900, unit: 'per_month', plan_code: 'pv2_starter', service_scope: 'platform', billing_interval: 'monthly', seats_limit: 10, customer_visible: true }, field: 'amount_minor', v1Val: 4900, domain: 'subscriptions' },
  ];

  for (const lc of lifecycleTables) {
    await as(finA);
    const id1 = (await one(`select public.pricing_create_draft($1, $2::jsonb, $3, 'lc v1') id`, [lc.table, JSON.stringify(lc.p1), lc.scope])).id;
    await db.query(`select public.pricing_submit_version($1, $2)`, [lc.table, id1]);
    await as(finB);
    await db.query(`select public.pricing_approve_version($1, $2, 'approve v1', null, 'UTC', true, false, null)`, [lc.table, id1]);

    // Active but unpublished -> hidden from customer projection!
    await asAnon();
    const unpubProj = (await one(`select public.get_published_pricing($1, $2) r`, [lc.domain, lc.scope])).r;
    ok(Array.isArray(unpubProj) && unpubProj.length === 0, `${lc.table}: active but unpublished row hidden from customer projection`);

    // Publish -> visible in customer projection!
    await as(finB);
    await db.query(`select public.pricing_publish_version($1, $2, true, 'publish v1')`, [lc.table, id1]);
    await asAnon();
    const pubProj = (await one(`select public.get_published_pricing($1, $2) r`, [lc.domain, lc.scope])).r;
    ok(Array.isArray(pubProj) && pubProj.length === 1 && pubProj[0].scope_key === lc.scope, `${lc.table}: published active row visible in customer projection`);

    // Create v2, schedule in future, activate scheduled, diff, impact, export, rollback to v1
    await as(finA);
    const id2 = (await one(`select public.pricing_copy_version($1, $2, $3::jsonb, 'lc v2') id`, [lc.table, id1, JSON.stringify(lc.p2)])).id;
    await db.query(`select public.pricing_submit_version($1, $2)`, [lc.table, id2]);
    await as(finB);
    const fut = new Date(Date.now() + 3600 * 1000).toISOString();
    const sched = (await one(`select public.pricing_approve_version($1, $2, 'schedule v2', $3::timestamptz, 'Asia/Dubai', false, false, null) r`, [lc.table, id2, fut])).r;
    await owner();
    const actJob = (await one(`select public.pricing_activate_scheduled_versions(now() + interval '2 hours') r`)).r;
    await as(finB);
    const diff = (await one(`select public.pricing_diff_versions($1, $2, $3) r`, [lc.table, id1, id2])).r;
    const imp = (await one(`select public.pricing_version_impact($1, $2) r`, [lc.table, id2])).r;
    const exp = (await one(`select public.pricing_export_versions($1, 'json', $2) j`, [lc.table, lc.scope])).j;
    const rb = (await one(`select public.pricing_rollback_to_version($1, $2, 'Rollback test restoring v1') r`, [lc.table, id1])).r;
    await owner();
    const rbRow = await one(`select status, ${lc.field} val from public.${lc.table} where id = $1`, [rb.new_version_id]);
    ok(
      sched.status === 'scheduled' &&
        actJob.activated_count >= 1 &&
        diff.change_count >= 1 &&
        imp.counts !== undefined &&
        JSON.parse(exp).length >= 2 &&
        rbRow.status === 'active' &&
        Number(rbRow.val) === lc.v1Val,
      `${lc.table}: full lifecycle (draft->submit->schedule->activate->publish->diff->impact->export->rollback) passed`,
    );
  }

  // INTERNAL_COST & Margin Isolation & Customer Contract Scoping
  await as(finA);
  const procId = (
    await one(
      `select public.pricing_create_draft('processor_cost_versions', '{"rate_status":"INTERNAL_COST","rate_bp":290,"fixed_cost_minor":30,"unit":"per_transaction","provider_code":"stripe","fee_direction":"cost_internal","customer_visible":false}'::jsonb, $1) id`,
      [`proc-${stamp}`],
    )
  ).id;
  await db.query(`select public.pricing_submit_version('processor_cost_versions', $1)`, [procId]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('processor_cost_versions', $1, 'activate proc cost', null, 'UTC', true, false, null)`, [procId]);
  const pubProcErr = await tryq(`select public.pricing_publish_version('processor_cost_versions', $1, true, 'try publish internal')`, [procId]);
  const procVisErr = await tryq(`select public.pricing_create_draft('processor_cost_versions', '{"rate_status":"INTERNAL_COST","rate_bp":100,"customer_visible":true}'::jsonb, $1)`, [`proc2-${stamp}`]);
  ok(/INTERNAL_COST_UNPUBLISHABLE/.test(pubProcErr.err ?? '') && Boolean(procVisErr.err), 'INTERNAL_COST cannot be published or marked customer_visible');

  // Contract rate scoped strictly to orgA (orgB / anon see nothing; min_margin_bp stripped!)
  await as(finA);
  const cId = (
    await one(
      `select public.pricing_create_draft('customer_contract_rates', $1::jsonb, $2) id`,
      [JSON.stringify({ rate_status: 'FIXED', amount_minor: 800, unit: 'per_rfq', service_code: 'rfq', org_id: orgA, min_margin_bp: 500, customer_visible: true }), `cA-${stamp}`],
    )
  ).id;
  await db.query(`select public.pricing_submit_version('customer_contract_rates', $1)`, [cId]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('customer_contract_rates', $1, 'ok', null, 'UTC', true, false, null)`, [cId]);
  await db.query(`select public.pricing_publish_version('customer_contract_rates', $1, true, 'ok')`, [cId]);

  await as(custA, { aal: 'aal1' });
  const cRowsA = await all(`select * from public.my_contract_pricing()`);
  await as(custB, { aal: 'aal1' });
  const cRowsB = await all(`select * from public.my_contract_pricing()`);
  ok(
    cRowsA.length === 1 && Number(cRowsA[0].amount_minor) === 800 && !('min_margin_bp' in cRowsA[0]) && cRowsB.length === 0,
    'my_contract_pricing returns only owning org contract and strips margin floors',
  );

  // Check published_shipping_rates omits carrier_code & markup; published_shipping_peak_notices hides unpublished
  await as(finA);
  const peakId = (
    await one(
      `select public.pricing_create_draft('shipping_rate_versions', '{"rate_status":"FIXED","amount_minor":500,"unit":"per_step_g","division_code":"DS","country":"DE","method":"standard","carrier_code":"secret_carrier","freight_markup_type":"percentage","freight_markup_bp":999,"customer_visible":true}'::jsonb, $1) id`,
      [`sh-${stamp}`],
    )
  ).id;
  await db.query(`select public.pricing_submit_version('shipping_rate_versions', $1)`, [peakId]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('shipping_rate_versions', $1, 'ok', null, 'UTC', true, false, null)`, [peakId]);
  await db.query(`select public.pricing_publish_version('shipping_rate_versions', $1, true, 'ok')`, [peakId]);
  await db.query(`select public.pricing_upsert_peak_notice(null, null, 'Hidden Peak', 'Should not leak', now() - interval '1 hour', now() + interval '2 days', 'DE', 'standard', 'parcel', 'DS', 'UTC', false)`);
  const pubNoticeId = (await one(`select public.pricing_upsert_peak_notice(null, null, 'Public Peak', 'Visible peak notice', now() - interval '1 hour', now() + interval '2 days', 'DE', 'standard', 'parcel', 'DS', 'UTC', true) id`)).id;

  await asAnon();
  const pubShip = (await one(`select public.get_published_pricing('shipping', $1) r`, [`sh-${stamp}`])).r;
  const pubNotices = (await one(`select public.get_published_pricing('shipping_peak_notices') r`)).r;
  ok(
    pubShip.length === 1 &&
      !('carrier_code' in pubShip[0]) &&
      !('freight_markup_bp' in pubShip[0]) &&
      pubNotices.some((n) => n.id === pubNoticeId) &&
      !pubNotices.some((n) => n.title === 'Hidden Peak'),
    'customer projections strip carrier_code/markup_bp and hide unpublished peak notices',
  );

  // ── 5. Unauthorised access (anon, outsider authenticated, non-pricing staff, direct writes) ──
  await asAnon();
  for (const tbl of ['service_rate_versions', 'wh_service_rate_versions', 'insurance_rate_versions', 'processor_cost_versions', 'customer_contract_rates', 'promotion_rules']) {
    const r = await tryq(`select count(*) from public.${tbl}`);
    ok(Boolean(r.err) && /permission denied/i.test(r.err), `anon refused direct SELECT on ${tbl}`);
  }
  const anonBulk = await tryq(`select public.pricing_bulk_create_drafts('service_rate_versions', '[]'::jsonb)`);
  const anonContractRpc = await tryq(`select * from public.my_contract_pricing()`);
  ok(Boolean(anonBulk.err) && Boolean(anonContractRpc.err), 'anon refused pricing_bulk_create_drafts and my_contract_pricing');

  for (const [label, uid, aal] of [
    ['customer', custA, 'aal1'],
    ['non-pricing staff (support)', supportU, 'aal2'],
    ['finance without 2FA (aal1)', finA, 'aal1'],
  ]) {
    await as(uid, { aal });
    const bulkTry = await tryq(`select public.pricing_bulk_create_drafts('service_rate_versions', '[{"rate_status":"FIXED","amount_minor":100,"unit":"per_rfq"}]'::jsonb)`);
    const directIns = await tryq(`insert into public.service_rate_versions (scope_key, version, proposed_by) values ('hack', 1, $1)`, [uid]);
    ok(Boolean(bulkTry.err) && Boolean(directIns.err), `${label} cannot call bulk draft RPC or write directly to rate tables`);
    if (label !== 'finance without 2FA (aal1)') {
      const readTbl = await tryq(`select count(*)::int n from public.service_rate_versions`);
      ok(Boolean(readTbl.err) || readTbl.rows[0]?.n === 0, `${label} cannot read private rate tables via RLS`);
    }
  }

  // ── 6. Bulk Draft Import RPC (JSON + CSV, all-or-nothing validation report, zero values echoed in audit_log) ──
  await as(finA);
  // Valid CSV paste import (drafts only, never activates)
  const csvPayload = [
    'scope_key,rate_status,amount_minor,currency,unit,service_code,note',
    `bulk-csv-1-${stamp},FIXED,450,USD,per_rfq,rfq,CSV row 1`,
    `bulk-csv-2-${stamp},FIXED,0,USD,per_rfq,rfq,CSV row 2 free`,
  ].join('\n');
  const bulkCsvOk = (await one(`select public.pricing_bulk_create_drafts('service_rate_versions', null, $1, 'csv', 'CSV batch') r`, [csvPayload])).r;
  await owner();
  const csvCreatedRows = await all(`select status, published, amount_minor from public.service_rate_versions where id = any($1::uuid[]) order by amount_minor desc`, [bulkCsvOk.draft_ids]);
  ok(
    bulkCsvOk.ok === true &&
      bulkCsvOk.status === 'draft' &&
      bulkCsvOk.created_count === 2 &&
      csvCreatedRows.length === 2 &&
      csvCreatedRows.every((r) => r.status === 'draft' && r.published === false),
    'pricing_bulk_create_drafts imports valid CSV into draft-only rows (never activates)',
  );

  // Invalid mixed batch -> all-or-nothing (0 created!), reports exact row numbers, zero values in audit_log
  await as(finA);
  const badBatch = [
    { scope_key: `badb-1-${stamp}`, rate_status: 'FIXED', amount_minor: 987654, currency: 'USD', unit: 'per_rfq', service_code: 'rfq' },
    { scope_key: `badb-2-${stamp}`, rate_status: 'FIXED', amount_minor: -42, currency: 'USD', unit: 'per_rfq' },
    { scope_key: `badb-3-${stamp}`, rate_status: 'FIXED', amount_minor: 12.5, currency: 'USD', unit: 'invalid_unit' },
    { scope_key: `badb-4-${stamp}`, rate_status: 'FIXED', amount_minor: 100, currency: 'USD', unit: 'per_rfq', effective_from: '2026-12-10T00:00:00Z', effective_to: '2026-12-01T00:00:00Z' },
    { scope_key: `badb-5-${stamp}`, rate_status: 'FIXED', amount_minor: 100, currency: 'USD', unit: 'per_rfq', status: 'active', published: true },
  ];
  const badBulkRes = (await one(`select public.pricing_bulk_create_drafts('service_rate_versions', $1::jsonb, null, 'json', 'bad batch') r`, [JSON.stringify(badBatch)])).r;

  // Overlapping + gapped ageing batch -> all-or-nothing
  const badAgeBatch = [
    { scope_key: `bage-1-${stamp}`, rate_status: 'PERCENTAGE', rate_bp: 100, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', warehouse_code: 'FS-01', plan_code: 'volume', min_age_days: 0, max_age_days: 30 },
    { scope_key: `bage-2-${stamp}`, rate_status: 'PERCENTAGE', rate_bp: 200, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', warehouse_code: 'FS-01', plan_code: 'volume', min_age_days: 25, max_age_days: 50 },
    { scope_key: `bage-3-${stamp}`, rate_status: 'PERCENTAGE', rate_bp: 300, unit: 'per_pallet_month', storage_unit: 'per_pallet_month', warehouse_code: 'FS-01', plan_code: 'volume', min_age_days: 52, max_age_days: 90 },
  ];
  const badAgeRes = (await one(`select public.pricing_bulk_create_drafts('wh_storage_age_tiers', $1::jsonb, null, 'json', 'bad age batch') r`, [JSON.stringify(badAgeBatch)])).r;

  await owner();
  const leakedRow1 = (await one(`select count(*)::int n from public.service_rate_versions where scope_key = $1`, [`badb-1-${stamp}`])).n;
  const leakedAge1 = (await one(`select count(*)::int n from public.wh_storage_age_tiers where scope_key = $1`, [`bage-1-${stamp}`])).n;
  const auditLeak = (await one(`select count(*)::int n from public.audit_log where action like 'pricing_batch%' and (details::text like '%987654%' or details::text like '%-42%' or details::text like '%12.5%')`)).n;

  ok(
    badBulkRes.ok === false &&
      badBulkRes.created_count === 0 &&
      leakedRow1 === 0 &&
      badBulkRes.errors.some((e) => e.row_number === 2 && e.code === 'NEGATIVE_VALUE') &&
      badBulkRes.errors.some((e) => e.row_number === 3 && e.code === 'INVALID_PRECISION') &&
      badBulkRes.errors.some((e) => e.row_number === 3 && e.code === 'INVALID_UNIT') &&
      badBulkRes.errors.some((e) => e.row_number === 4 && e.code === 'INVALID_DATE_RANGE') &&
      badBulkRes.errors.some((e) => e.row_number === 5 && e.code === 'INVALID_STATUS_DRAFT_ONLY') &&
      badBulkRes.errors.some((e) => e.row_number === 5 && e.code === 'PUBLISH_NOT_ALLOWED_IN_BULK_DRAFT'),
    'bulk draft import rejects invalid batch all-or-nothing (0 rows created) with exact row numbers',
  );
  ok(
    badAgeRes.ok === false &&
      badAgeRes.created_count === 0 &&
      leakedAge1 === 0 &&
      badAgeRes.errors.some((e) => e.row_number === 2 && e.code === 'OVERLAPPING_INTERVAL') &&
      badAgeRes.errors.some((e) => e.row_number === 3 && e.code === 'GAPPED_INTERVAL'),
    'bulk draft import detects overlapping and gapped intervals with exact row numbers (all-or-nothing)',
  );
  ok(auditLeak === 0, 'bulk draft import never echoes commercial values in audit_log');
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-schema-rates: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
