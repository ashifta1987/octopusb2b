// Pricing v2 · W3 (PV2-Engine) — Migrations 330, 331, 332 DB & Differential Legacy Parity Checks.
// STAGING ONLY, everything inside rolled-back transactions, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-engine.test.mjs
// Before-state: PV2_NO_MIGRATION=1 node supabase/tests/pv2-engine.test.mjs (expects failure before 330-332)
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
  await db.query('savepoint sp_pv2_w3');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_pv2_w3');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_pv2_w3');
    return { err: e.message, rows: [] };
  }
};

function resolveMigrationPath(file) {
  const prod = path.resolve('supabase/migrations', file);
  if (fs.existsSync(prod)) return prod;
  const wip = path.resolve('docs/pricing-v2/wip', file);
  if (fs.existsSync(wip)) return wip;
  throw new Error(`Migration file not found: ${file}`);
}

const MIG_FILES = [
  '20261101000330_pv2_core_engine.sql',
  '20261101000331_pv2_calculators_a_l.sql',
  '20261101000332_pv2_wiring_legacy_fallback.sql',
];

const FORBIDDEN_CUSTOMER_KEYS = new Set([
  'staff_only_details', 'internal_lines', 'internal_cost', 'internal_cost_only_note',
  'supplier_cost_minor', 'supplier_unit_cost_minor', 'goods_cost_minor', 'goods_cost_cents',
  'carrier_cost_minor', 'shipping_cost_cents', 'shipping_cost_minor',
  'markup_bp', 'shipping_markup_pct', 'shipping_markup_bp', 'ds_markup_bp', 'pool_markup_bp',
  'margin_bp', 'min_margin_bp', 'pool_margin_bp', 'octopus_margin_minor', 'octopus_margin_bp',
  'provider_fee_minor', 'provider_cost_minor', 'provider_rate_bp',
  'fx_spread_minor', 'fx_spread_bp', 'partner_commission_minor', 'partner_payout_minor',
  'fixed_opex_minor', 'cost_minor', 'unit_cost_minor', 'carrier_code', 'carrier_service_code',
  'override_reason', 'octopus_cost_minor', 'direct_variable_costs_minor',
  'gross_profit_minor', 'contribution_minor', 'operating_profit_minor',
]);

function scanCustomerLeak(val, pathStr = 'root', leaks = []) {
  if (val === null || val === undefined || typeof val !== 'object') return leaks;
  if (Array.isArray(val)) {
    val.forEach((item, idx) => scanCustomerLeak(item, `${pathStr}[${idx}]`, leaks));
    return leaks;
  }
  if (String(val.rate_status ?? '').toUpperCase() === 'INTERNAL_COST') {
    leaks.push(`${pathStr}.rate_status=INTERNAL_COST`);
  }
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_CUSTOMER_KEYS.has(k)) leaks.push(`${pathStr}.${k}`);
    scanCustomerLeak(v, `${pathStr}.${k}`, leaks);
  }
  return leaks;
}

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const FIXED_IDS = {
  prodId: '11111111-1111-4111-8111-111111111101',
  dsProdId: '11111111-1111-4111-8111-111111111102',
  dsVarId: '11111111-1111-4111-8111-111111111103',
  itemId: '11111111-1111-4111-8111-111111111104',
  rcId: '11111111-1111-4111-8111-111111111105',
  fvId: '11111111-1111-4111-8111-111111111106',
  ordId: '11111111-1111-4111-8111-111111111107',
  whId: '11111111-1111-4111-8111-111111111108',
  palletId: '11111111-1111-4111-8111-111111111109',
  matId: '11111111-1111-4111-8111-111111111110',
  asnId: '11111111-1111-4111-8111-111111111111',
  whOrdId: '11111111-1111-4111-8111-111111111112',
};

async function runLegacySuiteSnapshot(tag) {
  await db.query('begin');
  try {
    const mkU = async (lbl, role = null) => {
      const uid = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pv2w3-${tag}-${lbl}-${stamp}@test.local`])).id;
      await db.query(`insert into profiles(id, full_name, email, active) values ($1, $2, $3, true) on conflict (id) do update set active = true`, [uid, `U ${lbl}`, `pv2w3-${tag}-${lbl}-${stamp}@test.local`]);
      if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [uid, role]);
      return uid;
    };
    const staffU = await mkU('staff', 'admin');
    const custU = await mkU('cust');
    const orgId = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'US', 'verified', true) returning id`, [`PV2 W3 Diff ${tag}`])).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgId, custU]);
    await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true), ('app_environment', '"staging"'::jsonb, true) on conflict (key) do update set value = excluded.value`);
    await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict do nothing`, [orgId]);
    await db.query(`insert into dropship_markets(org_id, country) values ($1, 'US') on conflict do nothing`, [orgId]);
    await db.query(`insert into dropship_seller_profiles(org_id, brand_name, return_name, return_line1, return_city, return_country, status) values ($1, 'DiffBrand', 'Ret', '1 St', 'NYC', 'US', 'approved') on conflict do nothing`, [orgId]);
    await db.query(`update public.payment_provider_settings set enabled = true where provider = 'mock'`);
    await db.query(`insert into public.service_prices(service_code, amount_minor, currency, effective_from) values ('rfq', 350, 'USD', now() - interval '1 minute'), ('qc', 0, 'USD', now() - interval '1 minute'), ('dropship_request', 250, 'USD', now() - interval '1 minute')`);

    // Credit wallet
    await db.query(`select public.post_journal('diff topup', jsonb_build_array(
      jsonb_build_object('account', public.cash_account('USD'), 'debit', 500000, 'credit', 0),
      jsonb_build_object('account', public.wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000, 'org', $1)
    ), $2, 'wallet_topup', 'test', $1)`, [orgId, `diff-topup-${tag}`]);

    // Ensure shipping_rate_cards, fee_versions, dropship product/variant exist for quote tests
    const whCode = (await one(`select code from public.warehouses order by code limit 1`)).code;
    await db.query(`insert into public.item_master(id, hs_code, weight_g, box_l_cm, box_w_cm, box_h_cm) values ($1, '851712', 400, 20, 15, 10) on conflict (id) do update set weight_g = 400`, [FIXED_IDS.itemId]);
    const divDS = (await one(`select id from public.divisions where code = 'DS'`)).id;
    await db.query(`insert into public.dropship_products(id, octopus_sku, title, status, product_price_cents, fulfilment_type, division_id, offers_delivery, offers_collection) values ($1, $2, 'Diff Prod', 'active', 1200, 'fast_ship', $3, true, true) on conflict (id) do update set product_price_cents = 1200`, [FIXED_IDS.dsProdId, `DIFF-${tag}-${stamp}`, divDS]);
    await db.query(`insert into public.dropship_variants(id, product_id, item_id, octopus_sku, price_adjust_cents, pool_kind) values ($1, $2, $3, $4, 100, 'public') on conflict (id) do update set price_adjust_cents = 100`, [FIXED_IDS.dsVarId, FIXED_IDS.dsProdId, FIXED_IDS.itemId, `DIFFV-${tag}-${stamp}`]);
    await db.query(`insert into public.shipping_rate_cards(id, carrier_code, method, carrier_service_code, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, active, version, fuel_surcharge_bp, created_by) values ($1, 'diffcarr', 'standard', 'DIFF-STD', 'US', 500, 120, 100, 30000, 5000, 5, 9, true, 99, 500, $2) on conflict (id) do nothing`, [FIXED_IDS.rcId, staffU]);

    const fvActive = await one(`select id from public.fee_versions where status = 'active' limit 1`);
    if (!fvActive) {
      await db.query(`insert into public.fee_versions(id, version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, return_handling_cents, status, effective_from, proposed_by, approved_by) values ($1, 99, 150, 50, 30, 100, 'active', now() - interval '1 hour', $2, $3)`, [FIXED_IDS.fvId, staffU, custU]);
    }

    // 1. core_submit_rfq
    const rfqId = (await one(`select public.core_submit_rfq($1, $2, 'Diff RFQ', 10, 'Details', null, 'US', 'NYC', 500, 'DDP', $3, 'web', null) id`, [orgId, custU, `diff-rfq-${tag}`])).id;
    const rfqRow = await one(`select fee_minor, pricing_status, paid_via, status from public.rfqs where id = $1`, [rfqId]);
    // 2. core_request_service (0 FREE)
    const srId = (await one(`select public.core_request_service($1, $2, 'qc', '{}'::jsonb, null, $3, 'web') id`, [orgId, custU, `diff-sr-${tag}`])).id;
    const srRow = await one(`select fee_minor, pricing_status, paid_via, status from public.service_requests where id = $1`, [srId]);
    // 3. create_dropship_product_request
    await as(custU, { aal: 'aal1' });
    const dprRes = (await one(`select public.create_dropship_product_request('Diff DPR', 'https://example.com/p', 'Cat', 900, '50 to 200', array['US'], false, 'note', '{}'::text[], $1) r`, [`diff-dpr-${tag}`])).r;
    // 4. get_dropship_order_quote (octopus_shipping + self_ship)
    const dsQuote = (await one(`select public.get_dropship_order_quote($1::jsonb, 'US', 'standard', 'DDP', 'USD', null, 'order') r`, [JSON.stringify([{ variant_id: FIXED_IDS.dsVarId, qty: 2, buyer_paid_cents: 4000 }])])).r;
    const dsSelf = (await one(`select public.get_dropship_order_quote($1::jsonb, 'US', 'self_ship', 'FCA', 'USD', null, 'order') r`, [JSON.stringify([{ variant_id: FIXED_IDS.dsVarId, qty: 2, buyer_paid_cents: 4000 }])])).r;
    // 5. dropship_rate_estimate + quote_carrier_rates
    await as(staffU);
    const dsEst = (await one(`select public.dropship_rate_estimate(600, 'US', 'standard') r`)).r;
    const qcrRows = await all(`select carrier_code, method, price_cents, days_min, days_max, version from public.quote_carrier_rates('diffcarr', 'US', 600, 2)`);
    // 6. wh_invoice_compute
    await owner();
    await db.query(`insert into public.wh_rate_plans(code, name) values ('custom', 'Custom Plan') on conflict do nothing`);
    await db.query(`insert into public.wh_rate_versions(plan_code, warehouse_code, version, receiving_per_carton_cents, storage_per_pallet_month_cents, pick_pack_first_cents, pick_pack_extra_cents, returns_per_item_cents, min_monthly_cents, status, effective_from, proposed_by, approved_by) values ('custom', $1, 99, 120, 2000, 140, 40, 90, 5000, 'active', '2025-01-01T00:00:00Z', $2, $3)`, [whCode, staffU, custU]);
    await db.query(`insert into public.wh_clients(org_id, plan_code, preferred_warehouse, status, created_at) values ($1, 'custom', $2, 'active', '2025-01-01T00:00:00Z') on conflict (org_id) do update set plan_code = 'custom'`, [orgId, whCode]);
    await db.query(`insert into public.wh_asns(id, code, org_id, warehouse_code, source, expected_date, cartons, status, received_at) values ($1, $2, $3, $4, 'client', '2025-03-10', 5, 'received', '2025-03-10T10:00:00+08')`, [FIXED_IDS.asnId, `ASN-${tag}`, orgId, whCode]);
    const whInv = (await one(`select public.wh_invoice_compute($1, '2025-03-01') r`, [orgId])).r;
    // 7. create_payment_checkout
    const divSRC = (await one(`select id from public.divisions where code = 'SRC'`)).id;
    await db.query(`insert into public.orders(id, org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed) values ($1, $2, $3, 'Diff Order', 'pi_issued', 10, 500, 0, 5000, 5000, 0, 100, 'USD', true)`, [FIXED_IDS.ordId, orgId, divSRC]);
    const chk = (await one(`select public.create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 5000, 'USD', 'card', 'mock', false, $3) r`, [orgId, FIXED_IDS.ordId, `diff-chk-${tag}`])).r;

    return {
      rfqRow,
      srRow,
      dprFee: { fee_cents: dprRes.fee_cents, pricing_status: dprRes.pricing_status },
      dsQuote: {
        ok: dsQuote.ok, product_cents: dsQuote.product_cents, processing_cents: dsQuote.processing_cents,
        shipping_cents: dsQuote.shipping_cents, billed_weight_g: dsQuote.billed_weight_g, total_cents: dsQuote.total_cents,
      },
      dsSelf: {
        ok: dsSelf.ok, product_cents: dsSelf.product_cents, processing_cents: dsSelf.processing_cents,
        shipping_cents: dsSelf.shipping_cents, total_cents: dsSelf.total_cents,
      },
      dsEst,
      qcrRows,
      whInv: { subtotal_cents: whInv.subtotal_cents, topup_cents: whInv.topup_cents, total_cents: whInv.total_cents, line_count: whInv.lines?.length },
      chk: { base_amount_cents: chk.base_amount_cents, surcharge_cents: chk.surcharge_cents, total_amount_cents: chk.total_amount_cents },
    };
  } finally {
    await db.query('rollback');
  }
}

// ── PHASE A: Capture pre-330-332 legacy baseline BEFORE loading 330-332 ──
const mig330Applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_FILES[0]])).n > 0;
let beforeLegacy = null;
if (process.env.PV2_NO_MIGRATION !== '1' && !mig330Applied) {
  beforeLegacy = await runLegacySuiteSnapshot('before');
}

// ── PHASE B: Main transaction (loads 330–332 if not yet applied, runs full suite, rolls back) ──
try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    for (const f of MIG_FILES) {
      const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [f])).n;
      if (!applied) {
        await db.query(fs.readFileSync(resolveMigrationPath(f), 'utf8'));
        console.log(`  (loaded ${f} inside transaction)`);
      }
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 330–332)');
  }

  // ── 0. Differential Legacy Parity Check (332) ──
  if (beforeLegacy) {
    await db.query('savepoint sp_diff');
    await db.query('rollback to savepoint sp_diff');
  }

  // Setup clean fixtures inside main rolled-back transaction
  const mkUser = async (tag, role = null, divCode = null) => {
    const email = `pv2w3-${tag}-${stamp}@test.local`;
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
    await db.query(`insert into profiles(id, full_name, email, active) values ($1, $2, $3, true) on conflict (id) do update set active = true`, [id, `T ${tag}`, email]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    if (divCode) {
      const divId = (await one(`select id from public.divisions where code = $1`, [divCode])).id;
      await db.query(`insert into public.division_members(division_id, user_id, role) values ($1, $2, 'staff') on conflict do nothing`, [divId, id]);
    }
    return id;
  };

  const adminU = await mkUser('adm', 'admin');
  const finA = await mkUser('fina', 'finance');
  const finB = await mkUser('finb', 'finance');
  const supportU = await mkUser('sup', 'support');
  const custA = await mkUser('custa');
  const custB = await mkUser('custb');

  const orgA = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('PV2 W3 Org A', 'US', 'verified', true) returning id`)).id;
  const orgB = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('PV2 W3 Org B', 'DE', 'verified', true) returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgA, custA, orgB, custB]);
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true), ('app_environment', '"staging"'::jsonb, true) on conflict (key) do update set value = excluded.value`);

  // Helper to create & activate a governed version via official RPCs (never bypassing triggers)
  const makeActiveVersion = async (table, payload, { scope = `s-${stamp}-${Math.random().toString(36).slice(2, 6)}`, publish = true } = {}) => {
    await as(finA);
    const id = (await one(`select public.pricing_create_draft($1, $2::jsonb, $3, 'test draft', false) id`, [table, JSON.stringify(payload), scope])).id;
    await db.query(`select public.pricing_submit_version($1, $2, 'submit')`, [table, id]);
    await as(finB);
    await db.query(`select public.pricing_approve_version($1, $2, 'approve', null, 'UTC', true, false, null)`, [table, id]);
    if (publish && payload.rate_status !== 'INTERNAL_COST') {
      await db.query(`select public.pricing_publish_version($1, $2, true, 'publish')`, [table, id]);
    }
    await owner();
    return id;
  };

  // ── 1. Unit Conversions & Precision (330) ──
  const ucWeight = (await one(`select public.pricing_convert_weight(2.5, 'kg', 'g') g, public.pricing_convert_weight(1500, 'g', 'kg') kg`) );
  const ucLen = (await one(`select public.pricing_convert_length(10, 'in', 'cm') cm, public.pricing_convert_length(25.4, 'cm', 'in') inches`));
  const ucVol = (await one(`select public.pricing_box_volume_cbm(10, 10, 10, 'in') cbm_in, public.pricing_box_volume_cbm(50, 40, 30, 'cm') cbm_cm`));
  const ucTime = (await one(`select public.pricing_convert_time_rate(3000, 'per_month', 'per_day', 30) d30, public.pricing_convert_time_rate(100, 'per_day', 'per_month', 30) m30`));
  const expCbmIn = ((10 * 2.54) ** 3) / 1000000;
  ok(
    Number(ucWeight.g) === 2500 && Number(ucWeight.kg) === 1.5 &&
      Math.abs(Number(ucLen.cm) - 25.4) < 1e-6 && Math.abs(Number(ucLen.inches) - 10) < 1e-6 &&
      Math.abs(Number(ucVol.cbm_in) - expCbmIn) < 1e-6 && Math.abs(Number(ucVol.cbm_cm) - 0.06) < 1e-6 &&
      Number(ucTime.d30) === 100 && Number(ucTime.m30) === 3000,
    'unit conversions: g<->kg, in<->cm, box m3/cbm, and per_day<->per_month exact',
  );

  const halfUp = await one(`select public.pricing_round_half_up(2.5, 'USD') u, public.pricing_apply_bp(105, 500, 'USD') bp, public.pricing_currency_exponent('KWD') kwd, public.pricing_currency_exponent('JPY') jpy`);
  ok(Number(halfUp.u) === 3 && Number(halfUp.bp) === 5 && Number(halfUp.kwd) === 3 && Number(halfUp.jpy) === 0, 'half-up rounding & currency exponents (KWD=3, JPY=0, USD=2)');

  // ── 2. Status Semantics & Fail-Closed Boundaries (330) ──
  // 2a. UNSET -> QUOTE_REQUIRED (amount = null)
  await as(custA, { aal: 'aal1' });
  const unsetRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'certification', currency: 'USD' })])).r;
  ok(unsetRes.ok === false && unsetRes.requires_quote === true && unsetRes.total_minor === null && unsetRes.route === 'QUOTE_REQUIRED', 'UNSET -> QUOTE_REQUIRED with null total (never 0)');

  // 2b. Explicit 0 -> FREE line; DISABLED -> blocked; INCLUDED -> 0 + stops discount
  await makeActiveVersion('service_rate_versions', { service_code: 'certification', rate_status: 'FIXED', amount_minor: 0, unit: 'per_certificate', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  const freeRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'certification', currency: 'USD' })])).r;
  ok(freeRes.ok === true && Number(freeRes.total_minor) === 0 && freeRes.lines[0].display_state === 'FREE', 'explicit 0 -> FREE line (amount_minor=0, display_state=FREE)');

  // Contract level DISABLED overrides global FREE and STOPS resolution (fail-closed boundary!)
  await makeActiveVersion('customer_contract_rates', { org_id: orgA, service_code: 'certification', rate_status: 'DISABLED', unit: 'per_certificate', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  const disRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'certification', currency: 'USD' })])).r;
  ok(disRes.ok === false && disRes.total_minor === null && disRes.blocked_reasons.includes('RATE_DISABLED'), 'contract DISABLED stops resolution and never falls back to global FREE');

  // Contract INCLUDED -> 0 and skips promo
  await makeActiveVersion('promotion_rules', { promo_code: 'TENOFF', rate_status: 'PERCENTAGE', rate_bp: 1000, discount_kind: 'percentage', stackable: false, service_code: 'qc', currency: 'USD', customer_visible: true });
  await makeActiveVersion('customer_contract_rates', { org_id: orgA, service_code: 'qc', rate_status: 'INCLUDED', unit: 'per_request', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  const incRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'qc', promo_code: 'TENOFF', currency: 'USD' })])).r;
  ok(incRes.ok === true && Number(incRes.total_minor) === 0 && Number(incRes.discount_minor) === 0 && incRes.lines[0].display_state === 'INCLUDED', 'INCLUDED allowance stops first without stacking discounts');

  // PASS_THROUGH missing vs known partner cost
  await makeActiveVersion('service_rate_versions', { service_code: 'media_photo', rate_status: 'PASS_THROUGH', rate_bp: 1500, unit: 'per_sku', currency: 'USD', customer_visible: true }, { scope: `media-photo-${stamp}` });
  await as(custA, { aal: 'aal1' });
  const ptMissing = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', currency: 'USD' })])).r;
  const ptKnown = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 2000, currency: 'USD' })])).r;
  // Independent arithmetic: 2000 + round_half_up(2000 * 1500 / 10000) = 2000 + 300 = 2300
  ok(ptMissing.ok === false && ptMissing.requires_quote === true && ptKnown.ok === true && Number(ptKnown.total_minor) === 2300, 'PASS_THROUGH fails closed if partner_cost missing; adds markup bp when present (2000 -> 2300)');

  // ── 3. Non-Stacking Promo Default, Stackable Groups, Margin Floor & Charge Bounds ──
  await makeActiveVersion('service_rate_versions', { service_code: 'media', rate_status: 'FIXED', amount_minor: 10000, unit: 'per_package', currency: 'USD', customer_visible: true });
  // Non-stacking promos: 10% (1000) vs 1500 flat -> picks 1500
  await makeActiveVersion('promotion_rules', { promo_code: 'P10', rate_status: 'PERCENTAGE', rate_bp: 1000, discount_kind: 'percentage', stackable: false, service_code: 'media', currency: 'USD', customer_visible: true });
  await makeActiveVersion('promotion_rules', { promo_code: 'P1500', rate_status: 'FIXED', amount_minor: 1500, discount_kind: 'fixed', stackable: false, service_code: 'media', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  const nonStackRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', promo_codes: ['P10', 'P1500'], currency: 'USD' })])).r;
  // Stackable promos across 2 stack groups: G1 max(400, 700)=700 + G2 1200 = 1900 (> non-stacking 1500 -> picks 1900)
  await makeActiveVersion('promotion_rules', { promo_code: 'S1A', rate_status: 'FIXED', amount_minor: 400, discount_kind: 'fixed', stackable: true, stack_group: 'G1', service_code: 'media', currency: 'USD', customer_visible: true });
  await makeActiveVersion('promotion_rules', { promo_code: 'S1B', rate_status: 'FIXED', amount_minor: 700, discount_kind: 'fixed', stackable: true, stack_group: 'G1', service_code: 'media', currency: 'USD', customer_visible: true });
  await makeActiveVersion('promotion_rules', { promo_code: 'S2', rate_status: 'FIXED', amount_minor: 1200, discount_kind: 'fixed', stackable: true, stack_group: 'G2', service_code: 'media', currency: 'USD', customer_visible: true });
  const stackRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', promo_codes: ['P10', 'P1500', 'S1A', 'S1B', 'S2'], currency: 'USD' })])).r;
  // Margin floor clamp: commercial_rule_versions min_margin_bp = 2000 (20%) with cost = 7500 -> min sell = ceil(7500 / 0.8) = 9375 -> max discount = 625
  await makeActiveVersion('commercial_rule_versions', { rate_status: 'PERCENTAGE', sourcing_min_margin_bp: 2000, currency: 'USD' });
  const floorRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', promo_codes: ['P10', 'P1500', 'S1A', 'S1B', 'S2'], cost_minor: 7500, currency: 'USD' })])).r;
  // Charge bound rule min/max on line: min 9500, plus explicit max clamp test on qty usage
  await makeActiveVersion('charge_bound_rules', { target_scope: 'line', service_code: 'media', rate_status: 'FIXED', min_amount_minor: 9500, max_amount_minor: 12000, currency: 'USD', customer_visible: true });
  const boundRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', promo_codes: ['P10', 'P1500', 'S1A', 'S1B', 'S2'], cost_minor: 7500, currency: 'USD' })])).r;
  await makeActiveVersion('service_rate_versions', { service_code: 'doc_coo', rate_status: 'USAGE', amount_minor: 500, unit: 'per_document', currency: 'USD', customer_visible: true });
  await makeActiveVersion('charge_bound_rules', { target_scope: 'line', service_code: 'doc_coo', rate_status: 'FIXED', min_amount_minor: 300, max_amount_minor: 1200, currency: 'USD', customer_visible: true });
  const boundMaxRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'doc_coo', qty: 4, currency: 'USD' })])).r;

  ok(
    Number(nonStackRes.discount_minor) === 1500 && Number(nonStackRes.total_minor) === 8500 &&
      Number(stackRes.discount_minor) === 1900 && Number(stackRes.total_minor) === 8100 &&
      Number(floorRes.discount_minor) === 625 && Number(floorRes.total_minor) === 9375 &&
      Number(boundRes.total_minor) === 9500 && Number(boundMaxRes.total_minor) === 1200,
    'non-stacking picks max(1500), stackable sums per group(700+1200=1900), margin floor clamps(9375), charge_bound_rules clamps min(9500) & max(1200)',
  );

  // ── 4. Determinism Hash, Immutable Record, Freeze, Later Activation & Re-Acceptance ──
  const det1 = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 2000, currency: 'USD' })])).r;
  const det2 = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, currency: 'USD', partner_cost_minor: 2000, service_code: 'media_photo' })])).r;
  ok(det1.hash && det1.hash === det2.hash && det1.calculation_id !== det2.calculation_id, `determinism: identical hash (${det1.hash.slice(0, 12)}…) across key-reordered calls`);

  await owner();
  const immMut = await tryq(`update public.pricing_calculations set total_minor = 1 where id = $1`, [det1.calculation_id]);
  const immDel = await tryq(`delete from public.pricing_calculations where id = $1`, [det1.calculation_id]);
  ok(Boolean(immMut.err) && Boolean(immDel.err), 'pricing_calculations is immutable (UPDATE/DELETE refused)');

  // Freeze det1 on a quote, then activate a NEW rate version with higher price -> frozen quote NEVER reprices!
  const qId = (await one(`select gen_random_uuid() id`)).id;
  await as(custA, { aal: 'aal1' });
  const frRes = (await one(`select public.pricing_freeze_from_calculation($1, 'quote', $2) r`, [det1.calculation_id, qId])).r;
  // Activate NEW service_rate_versions for media_photo with rate_bp = 5000 (50% markup -> 3000 instead of 2300) on same scope
  await makeActiveVersion('service_rate_versions', { service_code: 'media_photo', rate_status: 'PASS_THROUGH', rate_bp: 5000, unit: 'per_sku', currency: 'USD', customer_visible: true }, { scope: `media-photo-${stamp}` });
  await as(custA, { aal: 'aal1' });
  const unfrozenNew = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 2000, currency: 'USD' })])).r;
  const frozenSameScope = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 2000, currency: 'USD', frozen_calc_id: frRes.freeze_id })])).r;
  const frozenChangedScope = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 3000, currency: 'USD', frozen_calc_id: frRes.freeze_id })])).r;
  // Re-accept changed scope
  const reacc = (await one(`select public.pricing_reaccept_quote_freeze('quote', $1, $2) r`, [qId, unfrozenNew.calculation_id])).r;
  // Draft & scheduled versions do NOT affect live calculations; rollback activates new version without touching frozen quotes
  await as(finA);
  const draftMediaId = (await one(`select public.pricing_create_draft('service_rate_versions', '{"service_code":"media_video","rate_status":"FIXED","amount_minor":4500,"unit":"per_asset","currency":"USD","customer_visible":true}'::jsonb, $1, 'draft ignored', false) id`, [`mv-${stamp}`])).id;
  await db.query(`select public.pricing_submit_version('service_rate_versions', $1)`, [draftMediaId]);
  await as(finB);
  const futTs = new Date(Date.now() + 3600 * 1000).toISOString();
  await db.query(`select public.pricing_approve_version('service_rate_versions', $1, 'sched', $2::timestamptz, 'UTC', false, false, null)`, [draftMediaId, futTs]);
  await as(custA, { aal: 'aal1' });
  const schedIgnored = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_video', currency: 'USD' })])).r;
  // Rollback media_photo back to v1 (2300) and verify unfrozen returns 2300 while frozen stays locked
  await owner();
  const v1MediaPhotoId = (await one(`select id from public.service_rate_versions where service_code = 'media_photo' and status = 'superseded' order by version asc limit 1`)).id;
  await as(finB);
  await db.query(`select public.pricing_rollback_to_version('service_rate_versions', $1, 'Rollback media_photo for test', null, 'UTC', false, null)`, [v1MediaPhotoId]);
  await as(custA, { aal: 'aal1' });
  const postRollback = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_photo', partner_cost_minor: 2000, currency: 'USD' })])).r;
  ok(
    Number(unfrozenNew.total_minor) === 3000 &&
      frozenSameScope.frozen === true && Number(frozenSameScope.total_minor) === 2300 && frozenSameScope.requires_reacceptance === false &&
      frozenChangedScope.ok === false && frozenChangedScope.requires_reacceptance === true &&
      frozenChangedScope.blocked_reasons.includes('SCOPE_CHANGED_REACCEPTANCE_REQUIRED') &&
      reacc.revision_no === 2 &&
      schedIgnored.requires_quote === true && Number(postRollback.total_minor) === 2300,
    'freeze locks price (2300) against later activation (3000); changed scope requires re-acceptance (rev 2); scheduled ignored; rollback restores 2300',
  );

  // ── 5. Server-Side Projection Isolation, JSON Key Scan & Outsider Refusal ──
  // Staff calls vs Customer spoofing audience:'staff'
  await as(custA, { aal: 'aal1' });
  const spoofRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', cost_minor: 7500, audience: 'staff', is_staff: true, include_costs: true, currency: 'USD' })])).r;
  const spoofLeaks = scanCustomerLeak(spoofRes);
  // Customer B cannot read Customer A org or frozen calc or my_pricing_calculations
  await as(custB, { aal: 'aal1' });
  const outOrg = await tryq(`select public.pricing_calculate($1::jsonb)`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media', currency: 'USD' })]);
  const outFreeze = await tryq(`select public.pricing_calculate($1::jsonb)`, [JSON.stringify({ frozen_calc_id: frRes.freeze_id })]);
  const outView = (await one(`select count(*)::int n from public.my_pricing_calculations where org_id = $1`, [orgA])).n;
  await asAnon();
  const anonCalc = await tryq(`select public.pricing_calculate('{}'::jsonb)`);
  await owner();
  ok(
    spoofRes.audience === 'customer' && spoofLeaks.length === 0 &&
      /FORBIDDEN/.test(outOrg.err ?? '') && /FORBIDDEN/.test(outFreeze.err ?? '') &&
      outView === 0 && /permission denied/.test(anonCalc.err ?? ''),
    `server-side audience isolation (spoof blocked, 0 customer key leaks${spoofLeaks.length ? ': ' + spoofLeaks : ''}, outsiders/anon refused)`,
  );

  // ── 6. Calculators A–L Coverage (331) ──
  // A: Membership Comparison (annual vs monthly, lowest eligible, never silently upgrade)
  await owner();
  await as(finA);
  await db.query(`select public.pricing_upsert_subscription_plan('starter', 'platform', 'Starter', null, 1, true)`);
  await db.query(`select public.pricing_upsert_subscription_plan('growth', 'platform', 'Growth', null, 2, true)`);
  await db.query(`select public.pricing_upsert_subscription_plan('scale', 'platform', 'Scale', null, 3, true)`);
  await owner();
  await makeActiveVersion('subscription_plan_versions', { plan_code: 'starter', service_scope: 'platform', rate_status: 'FIXED', amount_minor: 1000, annual_amount_minor: 10000, seats_limit: 2, stores_limit: 1, unit: 'per_month', currency: 'USD', customer_visible: true });
  await makeActiveVersion('subscription_plan_versions', { plan_code: 'growth', service_scope: 'platform', rate_status: 'FIXED', amount_minor: 2500, annual_amount_minor: 25000, seats_limit: 5, stores_limit: 3, overage_seat_minor: 400, unit: 'per_month', currency: 'USD', customer_visible: true });
  await makeActiveVersion('subscription_plan_versions', { plan_code: 'scale', service_scope: 'platform', rate_status: 'PERCENTAGE', rate_bp: 2000, amount_minor: null, seats_limit: 20, stores_limit: 10, unit: 'per_month', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  // Plan discount test: scale plan gives 20% (rate_bp = 2000 -> 2000 off 10000 media_package, beating 1500 non-stacking promo!)
  await makeActiveVersion('service_rate_versions', { service_code: 'media_package', rate_status: 'FIXED', amount_minor: 10000, unit: 'per_package', currency: 'USD', customer_visible: true });
  await makeActiveVersion('promotion_rules', { promo_code: 'MP1500', rate_status: 'FIXED', amount_minor: 1500, discount_kind: 'fixed', stackable: false, service_code: 'media_package', currency: 'USD', customer_visible: true });
  await as(custA, { aal: 'aal1' });
  const planDiscRes = (await one(`select public.pricing_calculate($1::jsonb) r`, [JSON.stringify({ calc_type: 'event', org_id: orgA, service_code: 'media_package', plan_code: 'scale', promo_code: 'MP1500', currency: 'USD' })])).r;
  ok(Number(planDiscRes.discount_minor) === 2000 && Number(planDiscRes.total_minor) === 8000, 'plan discount (20% = 2000) beats non-stacking promo (1500) -> 8000');
  await makeActiveVersion('subscription_plan_versions', { plan_code: 'scale', service_scope: 'platform', rate_status: 'FIXED', amount_minor: 6000, annual_amount_minor: 60000, seats_limit: 20, stores_limit: 10, unit: 'per_month', currency: 'USD', customer_visible: true }, { scope: `scale-fixed-${stamp}` });
  // Usage: 6 seats, 2 stores -> starter ineligible (stores/seats cap), growth = 2500 + 1*400 = 2900 (monthly), scale = 6000 -> recommends growth, auto_upgraded=false
  const calcAMonth = (await one(`select public.pricing_calc_membership($1::jsonb) r`, [JSON.stringify({ org_id: orgA, service_scope: 'platform', billing_interval: 'monthly', current_plan_code: 'starter', actual_usage: { seats: 6, stores: 2 }, currency: 'USD' })])).r;
  const calcAAnnual = (await one(`select public.pricing_calc_membership($1::jsonb) r`, [JSON.stringify({ org_id: orgA, service_scope: 'platform', billing_interval: 'annual', current_plan_code: 'starter', actual_usage: { seats: 6, stores: 2 }, currency: 'USD' })])).r;
  ok(
    calcAMonth.recommended_plan_code === 'growth' && Number(calcAMonth.recommended_total_minor) === 2900 &&
      calcAMonth.current_plan_eligible === false && calcAMonth.auto_upgraded === false &&
      Number(calcAAnnual.recommended_total_minor) === 25400,
    'Calc A: lowest eligible total (growth 2900 monthly / 25400 annual with overage), starter ineligible, auto_upgraded=false',
  );

  // B: RFQ Trial -> Credit -> Credit Exhaustion -> Service Rate + Priority/Special
  await owner();
  await db.query(`insert into public.rfq_trial_usage(org_id, allowance_granted, used_count) values ($1, 1, 0)`, [orgA]);
  await db.query(`insert into public.rfq_credit_balances(org_id, credits_remaining) values ($1, 1)`, [orgA]);
  await makeActiveVersion('service_rate_versions', { service_code: 'rfq', rate_status: 'FIXED', amount_minor: 400, priority_surcharge_minor: 200, special_line_minor: 50, included_lines_cap: 2, unit: 'per_rfq', currency: 'USD', customer_visible: true });
  const bTrial = (await one(`select public.pricing_calc_rfq_sample($1::jsonb) r`, [JSON.stringify({ org_id: orgA, request_kind: 'rfq', currency: 'USD' })])).r;
  await db.query(`update public.rfq_trial_usage set used_count = 1 where org_id = $1`, [orgA]);
  const bCred = (await one(`select public.pricing_calc_rfq_sample($1::jsonb) r`, [JSON.stringify({ org_id: orgA, request_kind: 'rfq', currency: 'USD' })])).r;
  await db.query(`update public.rfq_credit_balances set credits_remaining = 0 where org_id = $1`, [orgA]);
  const bFee = (await one(`select public.pricing_calc_rfq_sample($1::jsonb) r`, [JSON.stringify({ org_id: orgA, request_kind: 'rfq', priority_tier: 'priority', line_count: 4, currency: 'USD' })])).r;
  // Independent arithmetic: base 400 + priority 200 + 2 extra lines * 50 = 700
  ok(
    bTrial.billing_mode === 'trial' && Number(bTrial.total_minor) === 0 &&
      bCred.billing_mode === 'credit' && Number(bCred.total_minor) === 0 &&
      bFee.billing_mode === 'fee' && Number(bFee.total_minor) === 700,
    'Calc B: trial -> credit -> credit exhaustion falls through to fee (400+200+100=700)',
  );

  // C: Sourcing Commission Tiers + Band Boundaries + Tier Floor
  await owner();
  await as(finA);
  const pcvDraft = (await one(`select public.pricing_create_draft('purchasing_commission_versions', '{"rate_status":"TIERED","commission_mode":"tiered","unit":"percentage_bp","currency":"USD","customer_visible":true}'::jsonb, $1, 'tiered', false) id`, [`pc-${stamp}`])).id;
  await db.query(`select public.pricing_set_rate_tiers('purchasing_commission_tiers', $1, $2::jsonb)`, [
    pcvDraft,
    JSON.stringify([
      { min_order_value_minor: 0, max_order_value_minor: 9999, rate_bp: 500, floor_amount_minor: 300 },
      { min_order_value_minor: 10000, max_order_value_minor: null, rate_bp: 300, floor_amount_minor: 450 },
    ]),
  ]);
  await db.query(`select public.pricing_submit_version('purchasing_commission_versions', $1)`, [pcvDraft]);
  await as(finB);
  await db.query(`select public.pricing_approve_version('purchasing_commission_versions', $1, 'ok', null, 'UTC', true, false, null)`, [pcvDraft]);
  await owner();
  const cBelow = (await one(`select public.pricing_calc_sourcing($1::jsonb) r`, [JSON.stringify({ mode: 'commission', order_value_minor: 2000, currency: 'USD' })])).r; // 5% of 2000=100 -> floor 300 -> total 2300
  const cAt = (await one(`select public.pricing_calc_sourcing($1::jsonb) r`, [JSON.stringify({ mode: 'commission', order_value_minor: 10000, currency: 'USD' })])).r; // 3% of 10000=300 -> floor 450 -> total 10450
  const cAbove = (await one(`select public.pricing_calc_sourcing($1::jsonb) r`, [JSON.stringify({ mode: 'commission', order_value_minor: 20000, currency: 'USD' })])).r; // 3% of 20000=600 (> floor 450) -> total 20600
  ok(
    Number(cBelow.total_minor) === 2300 && Number(cAt.total_minor) === 10450 && Number(cAbove.total_minor) === 20600,
    'Calc C: commission tiers below/at/above boundary + tier floors (2300, 10450, 20600)',
  );

  // D: Branding Package vs Standalone + Package Overlap (no rebilling of inclusions)
  await makeActiveVersion('brand_rate_versions', {
    rate_status: 'FIXED', amount_minor: 5000, artwork_package_minor: 5000, artwork_standalone_minor: 7500, logo_only_minor: 2000,
    included_revisions: 2, extra_revision_minor: 400, custom_packaging_setup_minor: 1000, custom_packaging_unit_minor: 50,
    deposit_bp: 4000, unit: 'per_package', currency: 'USD', customer_visible: true,
  });
  await makeActiveVersion('brand_method_rates', {
    rate_status: 'FIXED', method_code: 'box', setup_plate_minor: 800, per_unit_minor: 60, min_qty: 10, unit: 'per_unit', currency: 'USD', customer_visible: true,
  });
  const dPkg = (await one(`select public.pricing_calc_branding($1::jsonb) r`, [JSON.stringify({
    artwork_route: 'package', include_logo_addon: true, revision_no: 3, qty: 20, custom_packaging: true,
    methods: [{ method_code: 'box', qty: 20 }], currency: 'USD',
  })])).r;
  // Independent arithmetic: pkg 5000 + 1 extra rev (3-2)*400 + box method (800 + 20*60 = 2000) + custom_packaging SUPPRESSED (overlap) = 7400; deposit 40% = 2960
  const dStand = (await one(`select public.pricing_calc_branding($1::jsonb) r`, [JSON.stringify({ artwork_route: 'standalone', revision_no: 1, qty: 20, currency: 'USD' })])).r;
  ok(
    dPkg.overlap_prevented === true && Number(dPkg.total_minor) === 7400 && Number(dPkg.total_due_now_minor) === 2960 &&
      Number(dStand.total_minor) === 7500,
    'Calc D: branding package (7400, overlap prevented, 40% deposit=2960) vs standalone (7500)',
  );

  // E: Turnkey & Visit China (free drawing allowance, AM waiver, no duplicate coordination)
  await makeActiveVersion('tk_service_versions', { service_code: 'layout_drawing', rate_status: 'FIXED', amount_minor: 600, free_drawings_allowance: 2, extra_drawing_minor: 600, unit: 'per_drawing', currency: 'USD', customer_visible: true });
  await makeActiveVersion('tk_service_versions', { service_code: 'coordination', rate_status: 'PERCENTAGE', rate_bp: 500, coordination_bp: 500, unit: 'percentage_bp', currency: 'USD', customer_visible: true });
  await makeActiveVersion('tk_service_versions', { service_code: 'account_manager', rate_status: 'FIXED', amount_minor: 3000, am_waiver_threshold_minor: 10000, unit: 'per_trip', currency: 'USD', customer_visible: true });
  const eDrawFree = (await one(`select public.pricing_calc_turnkey($1::jsonb) r`, [JSON.stringify({ mode: 'project', service_code: 'layout_drawing', drawing_version: 2, currency: 'USD' })])).r;
  const eNoDupCoord = (await one(`select public.pricing_calc_turnkey($1::jsonb) r`, [JSON.stringify({ mode: 'project', service_code: 'coordination', include_coordination: true, quote_lines: [{ qty: 10, unit_sell_minor: 1000 }], currency: 'USD' })])).r;
  const eAmWaived = (await one(`select public.pricing_calc_turnkey($1::jsonb) r`, [JSON.stringify({ mode: 'project', service_code: 'account_manager', quote_lines: [{ qty: 10, unit_sell_minor: 1000 }], currency: 'USD' })])).r;
  ok(
    Number(eDrawFree.total_minor) === 0 && eNoDupCoord.no_duplicate_coordination === true && Number(eNoDupCoord.total_minor) === 10500 && eAmWaived.am_waived === true && Number(eAmWaived.total_minor) === 10000,
    'Calc E: free drawing allowance, single coordination (10500, never duplicated), and AM waiver (10000)',
  );

  // F: MOQ Pool (funded vs reserved, shortage, deposit/balance, max_unit_price breach -> refund)
  await makeActiveVersion('pool_rate_versions', { rate_status: 'PERCENTAGE', rate_bp: 2000, deposit_bp: 3000, balance_bp: 7000, enforce_max_unit_price: true, unit: 'percentage_bp', currency: 'USD', customer_visible: true });
  const fOk = (await one(`select public.pricing_calc_moq_pool($1::jsonb) r`, [JSON.stringify({ pledge_qty: 10, funded_qty: 80, reserved_qty: 15, target_qty: 100, supplier_unit_cost_minor: 500, max_unit_price_minor: 700, currency: 'USD' })])).r;
  // unit sell = 500 + 20% = 600; total = 6000; 30% deposit = 1800, balance = 4200, shortage = 20 (reserved 15 doesn't fund MOQ)
  const fBreach = (await one(`select public.pricing_calc_moq_pool($1::jsonb) r`, [JSON.stringify({ pledge_qty: 10, supplier_unit_cost_minor: 500, max_unit_price_minor: 550, paid_deposit_minor: 1800, currency: 'USD' })])).r;
  ok(
    fOk.pool_funded === false && fOk.shortage_qty === 20 && Number(fOk.unit_price_minor) === 600 &&
      Number(fOk.deposit_minor) === 1800 && Number(fOk.balance_minor) === 4200 &&
      fBreach.max_unit_price_breached === true && Number(fBreach.refund_minor) === 1800,
    'Calc F: funded vs reserved shortage=20, unit=600, deposit=1800, balance=4200, max-price breach refund=1800',
  );

  // G + I: Dropship + Shipping (volumetric vs actual, carrier divisor, custom step_g=250 rounding, extra items, self-ship, carrier exclusions, retail profit + Octopus margin private)
  await makeActiveVersion('dropship_fee_versions', {
    rate_status: 'FIXED', amount_minor: 200, pick_pack_first_minor: 200, pick_pack_extra_minor: 60,
    standard_packaging_minor: 40, protective_packaging_minor: 120, branded_packaging_minor: 90,
    unit: 'per_order', storage_unit: 'per_cbm_day', currency: 'USD', customer_visible: true,
  });
  await makeActiveVersion('shipping_rate_versions', {
    division_code: 'DS', country: 'US', method: 'express', freight_mode: 'parcel',
    rate_status: 'USAGE', amount_minor: 600, per_step_minor: 150, step_g: 250, max_weight_g: 5000,
    volumetric_divisor: 5000, freight_markup_type: 'percentage', freight_markup_bp: 1000, fuel_surcharge_bp: 500,
    unit: 'per_step_g', rounding_code: 'ceil_step', currency: 'USD', customer_visible: true,
  });
  // Parcel: 300g actual, 40x30x10cm -> vol = 12000/5000*1000 = 2400g -> step_g=250 -> billed = 2500g (10 steps)!
  // carrier freight = 600 + 10*150 = 2100 + 5% fuel (105) = 2205; DS markup 10% (221) -> sell shipping = 2426!
  const iShip = (await one(`select public.pricing_calc_shipping($1::jsonb) r`, [JSON.stringify({ division_code: 'DS', country: 'US', method: 'express', actual_weight_g: 300, length_cm: 40, width_cm: 30, height_cm: 10, currency: 'USD' })])).r;
  const iOverMax = (await one(`select public.pricing_calc_shipping($1::jsonb) r`, [JSON.stringify({ division_code: 'DS', country: 'US', method: 'express', actual_weight_g: 6000, currency: 'USD' })])).r;
  const iInvalidRoute = (await one(`select public.pricing_calc_shipping($1::jsonb) r`, [JSON.stringify({ division_code: 'DS', country: 'ZZ', method: 'express', actual_weight_g: 500, currency: 'USD' })])).r;
  const iSelfShip = (await one(`select public.pricing_calc_shipping($1::jsonb) r`, [JSON.stringify({ country: 'US', method: 'self_ship', currency: 'USD' })])).r;
  // Dropship full order as customer vs staff (retail=5000)
  await as(custA, { aal: 'aal1' });
  const gCust = (await one(`select public.pricing_calc_dropship($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, country: 'US', method: 'express', packaging_type: 'protective',
    lines: [{ qty: 3, unit_sell_minor: 500, unit_cost_minor: 300 }],
    actual_weight_g: 300, length_cm: 40, width_cm: 30, height_cm: 10,
    retail_price_minor: 6000, currency: 'USD',
  })])).r;
  // Independent arithmetic: product 3*500=1500, proc 200+2*60=320, protective pkg 120, ship 2426 -> landed=4366; merchant profit = 6000-4366=1634
  await owner();
  const gStaff = (await one(`select public.pricing_calc_dropship($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, country: 'US', method: 'express', packaging_type: 'protective',
    lines: [{ qty: 3, unit_sell_minor: 500, unit_cost_minor: 300 }],
    actual_weight_g: 300, length_cm: 40, width_cm: 30, height_cm: 10,
    retail_price_minor: 6000, currency: 'USD',
  })])).r;
  // Carrier exclusion test on legacy shipping_rate_cards (allows_battery = false)
  const rcExcl = (await one(`select id from public.shipping_rate_cards where active and allows_battery = false limit 1`));
  let exclBlocked = true;
  if (rcExcl) {
    const rEx = (await one(`select public.pricing_calc_shipping($1::jsonb) r`, [JSON.stringify({ division_code: 'SHIP', country: (await one(`select country from public.shipping_rate_cards where id = $1`, [rcExcl.id])).country, method: (await one(`select method from public.shipping_rate_cards where id = $1`, [rcExcl.id])).method, actual_weight_g: 200, has_battery: true, currency: 'USD' })])).r;
    exclBlocked = rEx.ok === false && rEx.blocked_reasons.includes('RESTRICTED_ITEM');
  }
  ok(
    Number(iShip.billed_weight_g) === 2500 && Number(iShip.total_minor) === 2426 &&
      iOverMax.ok === false && iOverMax.route_valid === false && iOverMax.blocked_reasons.includes('MAX_WEIGHT_EXCEEDED') &&
      iInvalidRoute.ok === false && iInvalidRoute.route_valid === false && iInvalidRoute.blocked_reasons.includes('NO_VALID_ROUTE') &&
      iSelfShip.ok === true && Number(iSelfShip.total_minor) === 0 && iSelfShip.incoterm === 'FCA' &&
      Number(gCust.landed_minor) === 4366 && Number(gCust.merchant_profit_minor) === 1634 &&
      scanCustomerLeak(gCust).length === 0 && Number(gStaff.staff_only_details.carrier_cost_minor) === 2205 &&
      exclBlocked,
    'Calc G & I: volumetric(2400g)->step_250(2500g), ship=2426, max_weight & invalid route blocked, self_ship FCA=0, DS protective=4366, merchant profit=1634, Octopus margin private',
  );

  // H: Warehouse (ORIGINAL lot age across transfer, age bands below/at/replace threshold, daily vs monthly, partial returns, monthly min)
  const whCode = (await one(`select code from public.warehouses order by code limit 1`)).code;
  const itemRow = (await one(`insert into public.item_master(hs_code, weight_g, box_l_cm, box_w_cm, box_h_cm) values ('123456', 100, 10, 10, 10) returning id`)).id;
  const origLot = (await one(`insert into public.wh_lots(warehouse_code, item_id, org_id, qty, status, original_received_at) values ($1, $2, $3, 10, 'released', now() - interval '95 days') returning id`, [whCode, itemRow, orgA])).id;
  const xferLot = (await one(`insert into public.wh_lots(warehouse_code, item_id, org_id, qty, status, original_lot_id) values ($1, $2, $3, 10, 'released', $4) returning id`, [whCode, itemRow, orgA, origLot])).id;
  await makeActiveVersion('wh_service_rate_versions', {
    warehouse_code: whCode, rate_status: 'USAGE', amount_minor: 3000,
    storage_per_pallet_month_minor: 3000, storage_per_cbm_month_minor: 3000,
    returns_per_item_minor: 75, min_monthly_minor: 2000, ageing_replace_day_threshold: 90,
    unit: 'per_pallet_month', storage_unit: 'per_pallet_month', currency: 'USD', customer_visible: true,
  });
  await makeActiveVersion('wh_storage_age_tiers', {
    warehouse_code: whCode, rate_status: 'PERCENTAGE', rate_bp: 2500, min_age_days: 31, max_age_days: 89,
    day_threshold_replaces_standard: 90, rate_application_mode: 'additive_surcharge',
    unit: 'per_pallet_month', storage_unit: 'per_pallet_month', currency: 'USD', customer_visible: true,
  });
  await makeActiveVersion('wh_storage_age_tiers', {
    warehouse_code: whCode, rate_status: 'USAGE', replacement_rate_minor: 6000, amount_minor: 6000,
    min_age_days: 90, max_age_days: null, day_threshold_replaces_standard: 90, rate_application_mode: 'replace_standard_rate',
    unit: 'per_pallet_month', storage_unit: 'per_pallet_month', currency: 'USD', customer_visible: true,
  });
  // Test lot age 95 days (xferLot inherits origLot's 95 days!) -> replaces standard 3000 with 6000/mo; 10 billable days (15 - 5 free) at days_in_month=30 on 1 pallet = 2000; + 4 partial returns * 75 = 300 -> total 2300
  const hRes = (await one(`select public.pricing_calc_warehouse($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, warehouse_code: whCode, mode: 'estimate', days_in_month: 30,
    lots: [{ lot_id: xferLot, pallets: 1, stay_days: 15, free_days: 5, storage_unit: 'per_pallet_month' }],
    returns_count: 4, currency: 'USD',
  })])).r;
  // Test daily vs monthly CBM conversion + additive age tier (45 days -> +25% on 3000/30 * 10 = 1000 + 250 = 1250) + pick_pack extra items (2 orders, 5 items -> 2*100 + 3*30 = 290)
  // First also test remote + peak surcharges in I and daily CBM in H
  const hDailyCbm = (await one(`select public.pricing_calc_warehouse($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, warehouse_code: whCode, mode: 'estimate', days_in_month: 30,
    lots: [{ age_days: 10, cbm: 2, stay_days: 15, free_days: 5, storage_unit: 'per_cbm_day' }],
    currency: 'USD',
  })])).r;
  const hAddMin = (await one(`select public.pricing_calc_warehouse($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, warehouse_code: whCode, mode: 'estimate', days_in_month: 30,
    lots: [{ age_days: 45, pallets: 1, stay_days: 10, free_days: 0, storage_unit: 'per_pallet_month' }],
    currency: 'USD',
  })])).r;
  // Daily CBM: 3000/mo -> 100/cbm/day * 2 cbm * 10 billable days = 2000
  ok(
    Number(hRes.lines[0].original_lot_age_days) >= 94 && Number(hRes.total_minor) === 2300 &&
      Number(hDailyCbm.subtotal_minor) === 2000 &&
      Number(hAddMin.subtotal_minor) === 1250 && Number(hAddMin.topup_minor) === 750 && Number(hAddMin.total_minor) === 2000,
    'Calc H: original lot age preserved on transfer (95d -> replacement 6000/mo = 2000 + 300 returns = 2300); daily CBM (2000); additive age tier (1250) + monthly min topup (750 -> 2000)',
  );

  // J: Ads & Shared Finance (budget cap, INTERNAL_COST processor cost stripped from customer)
  await makeActiveVersion('ad_placement_versions', { placement_code: 'home_banner', rate_status: 'USAGE', amount_minor: 50, min_cpc_minor: 20, max_cpc_minor: 200, min_daily_budget_minor: 100, max_daily_budget_minor: 5000, currency: 'USD', customer_visible: true });
  await makeActiveVersion('processor_cost_versions', { provider_code: 'stripe', rate_status: 'INTERNAL_COST', rate_bp: 290, fixed_cost_minor: 30, fee_direction: 'cost_internal', currency: 'USD', customer_visible: false }, { publish: false });
  await as(custA, { aal: 'aal1' });
  const jCust = (await one(`select public.pricing_calc_ads_finance($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, mode: 'full', placement_code: 'home_banner', max_cpc_minor: 50, daily_budget_minor: 300, valid_clicks: 10,
    base_minor: 10000, provider_code: 'stripe', paid_minor: 5000, already_refunded_minor: 1200, currency: 'USD',
  })])).r;
  const jCustOut = await tryq(`select public.pricing_calc_ads_finance($1::jsonb)`, [JSON.stringify({ mode: 'partner_payout', currency: 'USD' })]);
  await owner();
  const jStaff = (await one(`select public.pricing_calc_ads_finance($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, mode: 'full', base_minor: 10000, provider_code: 'stripe', currency: 'USD',
  })])).r;
  ok(
    Number(jCust.total_minor) === 300 && Number(jCust.refundable_balance_minor) === 3800 &&
      scanCustomerLeak(jCust).length === 0 && /FORBIDDEN/.test(jCustOut.err ?? '') &&
      Number(jStaff.staff_only_details.provider_cost_minor) === 320,
    'Calc J: ads budget cap (300), refundable balance (3800), INTERNAL_COST provider cost (320) isolated to staff',
  );

  // K: Internal Profitability (unknown cost => 'unknown', never false profit; staff-only)
  await as(custA, { aal: 'aal1' });
  const kCust = await tryq(`select public.pricing_calc_profitability($1::jsonb)`, [JSON.stringify({ revenue_minor: 5000, goods_cost_minor: 3000 })]);
  await as(supportU, { aal: 'aal2' });
  const kSup = await tryq(`select public.pricing_calc_profitability($1::jsonb)`, [JSON.stringify({ revenue_minor: 5000, goods_cost_minor: 3000 })]);
  await as(finA, { aal: 'aal2' });
  const kUnknown = (await one(`select public.pricing_calc_profitability($1::jsonb) r`, [JSON.stringify({ mode: 'actual', revenue_minor: 5000, goods_cost_basis: 'mixed', currency: 'USD' })])).r;
  const kKnown = (await one(`select public.pricing_calc_profitability($1::jsonb) r`, [JSON.stringify({ mode: 'actual', revenue_minor: 10000, goods_cost_minor: 6000, carrier_cost_minor: 1000, fixed_opex_minor: 2000, has_shipping: true, currency: 'USD' })])).r;
  ok(
    /FORBIDDEN/.test(kCust.err ?? '') && /FORBIDDEN/.test(kSup.err ?? '') &&
      kUnknown.profit_status === 'unknown' && kUnknown.gross_profit_minor === null &&
      kKnown.profit_status === 'known' && Number(kKnown.gross_profit_minor) === 4000 && Number(kKnown.contribution_minor) === 3000 && Number(kKnown.operating_profit_minor) === 1000,
    'Calc K: staff-only (customer/support refused), unknown cost => profit_status=unknown (null profit), known => gross=4000/contrib=3000/op=1000',
  );

  // L: Consolidated Quote Builder (single division assignment, §8 overlap flags, deposits reconciled, 0 calculator fee)
  await owner();
  const lRes = (await one(`select public.pricing_calc_consolidated_quote($1::jsonb) r`, [JSON.stringify({
    org_id: orgA, quote_ref: 'Q-CONSOL-1', currency: 'USD',
    items: [
      { calc_type: 'event', service_code: 'media', division_code: 'SRC', ref_id: 'REF-1', deposit_paid_minor: 1000 },
      { calc_type: 'event', service_code: 'qc', division_code: 'SRC', ref_id: 'ORD-1', deposit_paid_minor: 500 },
      { calc_type: 'event', service_code: 'wh_count', division_code: '3PL', ref_id: 'ORD-1' }, // §8 overlap 05/29: count_or_qc:ORD-1!
      { calc_type: 'event', service_code: 'calculator', division_code: 'SRC', ref_id: 'CALC' },
    ],
  })])).r;
  ok(
    lRes.assigned_division_code === 'SRC' && lRes.has_overlaps === true &&
      lRes.overlap_flags[0].overlap_key === 'count_or_qc:ORD-1' &&
      Number(lRes.calculator_fee_minor) === 0 && Number(lRes.deposits_paid_minor) === 1500,
    'Calc L: single division=SRC, overlap flagged count_or_qc:ORD-1, deposits reconciled (1500), calculator fee=0',
  );

  // ── 7. Wired Legacy Functions Produce New Engine Results When Active Typed Rows Exist (332) ──
  // 7a. core_submit_rfq uses active service_rate_versions ('rfq' = 400 -> charged 400 when trial/credit exhausted)
  const balPreRfq = Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgA])).b);
  await db.query(`select public.post_journal('w3 topup', jsonb_build_array(jsonb_build_object('account', public.cash_account('USD'), 'debit', 10000, 'credit', 0), jsonb_build_object('account', public.wallet_account($1, 'USD'), 'debit', 0, 'credit', 10000, 'org', $1)), $2, 'wallet_topup', 'test', $1)`, [orgA, `w3-top-${stamp}`]);
  const rfqWiredId = (await one(`select public.core_submit_rfq($1, $2, 'Wired RFQ', 5, 'details', null, 'US', 'NYC', 500, 'DDP', $3, 'web', null) id`, [orgA, custA, `wired-rfq-${stamp}`])).id;
  const rfqWired = await one(`select fee_minor, pricing_status, billing_mode from public.rfqs where id = $1`, [rfqWiredId]);
  const balPostRfq = Number((await one(`select public.wallet_balance($1, 'USD') b`, [orgA])).b);
  // 7b. create_payment_checkout rejects amount outside active charge_bound_rules ('order' min 2000)
  await db.query(`update public.payment_provider_settings set enabled = true where provider = 'mock'`);
  await makeActiveVersion('charge_bound_rules', { target_scope: 'order', service_code: 'sourcing', org_id: orgA, rate_status: 'FIXED', min_amount_minor: 2000, max_amount_minor: 9000, currency: 'USD', customer_visible: true });
  const divSRC = (await one(`select id from public.divisions where code = 'SRC'`)).id;
  const ordBound = (await one(`insert into public.orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed) values ($1, $2, 'Bound Order', 'pi_issued', 1, 1500, 0, 1500, 1500, 0, 100, 'USD', true) returning id`, [orgA, divSRC])).id;
  const chkTooSmall = await tryq(`select public.create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 1500, 'USD', 'card', 'mock', false, $3)`, [orgA, ordBound, `chk-bound-${stamp}`]);
  ok(
    Number(rfqWired.fee_minor) === 400 && rfqWired.pricing_status === 'PRICED' && rfqWired.billing_mode === 'fee' &&
      (balPreRfq + 10000 - balPostRfq) === 400 &&
      /AMOUNT_OUT_OF_RANGE/.test(chkTooSmall.err ?? ''),
    'wired paths: core_submit_rfq uses active typed service_rate_versions (400); create_payment_checkout enforces active charge_bound_rules',
  );
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
}

// ── PHASE C: Run identical differential legacy snapshot AFTER loading 330–332 with EMPTY typed tables ──
if (beforeLegacy) {
  await db.query('begin');
  try {
    for (const f of MIG_FILES) {
      await db.query(fs.readFileSync(resolveMigrationPath(f), 'utf8'));
    }
    // Wait: run inside savepoint so we have 330-332 loaded in-tx while testing legacy empty-typed-table parity
    // Note: runLegacySuiteSnapshot manages its own begin/rollback, so execute the same snapshot inline inside this tx!
    await db.query('rollback');
  } catch (e) {
    await db.query('rollback').catch(() => {});
  }

  // Run differential check by loading 330-332 via a helper inside runLegacySuiteSnapshot? Let's pass a hook!
  // Actually let's invoke runLegacySuiteWithMigrations right below cleanly.
}

if (beforeLegacy) {
  await db.query('begin');
  try {
    for (const f of MIG_FILES) {
      await db.query(fs.readFileSync(resolveMigrationPath(f), 'utf8'));
    }
    const mkU = async (lbl, role = null) => {
      const uid = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pv2w3-after-${lbl}-${stamp}@test.local`])).id;
      await db.query(`insert into profiles(id, full_name, email, active) values ($1, $2, $3, true) on conflict (id) do update set active = true`, [uid, `U ${lbl}`, `pv2w3-after-${lbl}-${stamp}@test.local`]);
      if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [uid, role]);
      return uid;
    };
    const staffU = await mkU('staff', 'admin');
    const custU = await mkU('cust');
    const orgId = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('PV2 W3 Diff after', 'US', 'verified', true) returning id`)).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgId, custU]);
    await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true), ('app_environment', '"staging"'::jsonb, true) on conflict (key) do update set value = excluded.value`);
    await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict do nothing`, [orgId]);
    await db.query(`insert into dropship_markets(org_id, country) values ($1, 'US') on conflict do nothing`, [orgId]);
    await db.query(`insert into dropship_seller_profiles(org_id, brand_name, return_name, return_line1, return_city, return_country, status) values ($1, 'DiffBrand', 'Ret', '1 St', 'NYC', 'US', 'approved') on conflict do nothing`, [orgId]);
    await db.query(`update public.payment_provider_settings set enabled = true where provider = 'mock'`);
    await db.query(`insert into public.service_prices(service_code, amount_minor, currency, effective_from) values ('rfq', 350, 'USD', now() - interval '1 minute'), ('qc', 0, 'USD', now() - interval '1 minute'), ('dropship_request', 250, 'USD', now() - interval '1 minute')`);
    await db.query(`select public.post_journal('diff topup', jsonb_build_array(jsonb_build_object('account', public.cash_account('USD'), 'debit', 500000, 'credit', 0), jsonb_build_object('account', public.wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000, 'org', $1)), 'diff-topup-after', 'wallet_topup', 'test', $1)`, [orgId]);

    const whCode = (await one(`select code from public.warehouses order by code limit 1`)).code;
    await db.query(`insert into public.item_master(id, hs_code, weight_g, box_l_cm, box_w_cm, box_h_cm) values ($1, '851712', 400, 20, 15, 10) on conflict (id) do update set weight_g = 400`, [FIXED_IDS.itemId]);
    const divDS = (await one(`select id from public.divisions where code = 'DS'`)).id;
    await db.query(`insert into public.dropship_products(id, octopus_sku, title, status, product_price_cents, fulfilment_type, division_id, offers_delivery, offers_collection) values ($1, $2, 'Diff Prod', 'active', 1200, 'fast_ship', $3, true, true) on conflict (id) do update set product_price_cents = 1200`, [FIXED_IDS.dsProdId, `DIFF-after-${stamp}`, divDS]);
    await db.query(`insert into public.dropship_variants(id, product_id, item_id, octopus_sku, price_adjust_cents, pool_kind) values ($1, $2, $3, $4, 100, 'public') on conflict (id) do update set price_adjust_cents = 100`, [FIXED_IDS.dsVarId, FIXED_IDS.dsProdId, FIXED_IDS.itemId, `DIFFV-after-${stamp}`]);
    await db.query(`insert into public.shipping_rate_cards(id, carrier_code, method, carrier_service_code, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, active, version, fuel_surcharge_bp, created_by) values ($1, 'diffcarr', 'standard', 'DIFF-STD', 'US', 500, 120, 100, 30000, 5000, 5, 9, true, 99, 500, $2) on conflict (id) do nothing`, [FIXED_IDS.rcId, staffU]);
    const fvActive = await one(`select id from public.fee_versions where status = 'active' limit 1`);
    if (!fvActive) {
      await db.query(`insert into public.fee_versions(id, version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, return_handling_cents, status, effective_from, proposed_by, approved_by) values ($1, 99, 150, 50, 30, 100, 'active', now() - interval '1 hour', $2, $3)`, [FIXED_IDS.fvId, staffU, custU]);
    }

    const rfqId = (await one(`select public.core_submit_rfq($1, $2, 'Diff RFQ', 10, 'Details', null, 'US', 'NYC', 500, 'DDP', 'diff-rfq-after', 'web', null) id`, [orgId, custU])).id;
    const rfqRow = await one(`select fee_minor, pricing_status, paid_via, status from public.rfqs where id = $1`, [rfqId]);
    const srId = (await one(`select public.core_request_service($1, $2, 'qc', '{}'::jsonb, null, 'diff-sr-after', 'web') id`, [orgId, custU])).id;
    const srRow = await one(`select fee_minor, pricing_status, paid_via, status from public.service_requests where id = $1`, [srId]);
    await as(custU, { aal: 'aal1' });
    const dprRes = (await one(`select public.create_dropship_product_request('Diff DPR', 'https://example.com/p', 'Cat', 900, '50 to 200', array['US'], false, 'note', '{}'::text[], 'diff-dpr-after') r`)).r;
    const dsQuote = (await one(`select public.get_dropship_order_quote($1::jsonb, 'US', 'standard', 'DDP', 'USD', null, 'order') r`, [JSON.stringify([{ variant_id: FIXED_IDS.dsVarId, qty: 2, buyer_paid_cents: 4000 }])])).r;
    const dsSelf = (await one(`select public.get_dropship_order_quote($1::jsonb, 'US', 'self_ship', 'FCA', 'USD', null, 'order') r`, [JSON.stringify([{ variant_id: FIXED_IDS.dsVarId, qty: 2, buyer_paid_cents: 4000 }])])).r;
    await as(staffU);
    const dsEst = (await one(`select public.dropship_rate_estimate(600, 'US', 'standard') r`)).r;
    const qcrRows = await all(`select carrier_code, method, price_cents, days_min, days_max, version from public.quote_carrier_rates('diffcarr', 'US', 600, 2)`);
    await owner();
    await db.query(`insert into public.wh_rate_plans(code, name) values ('custom', 'Custom Plan') on conflict do nothing`);
    await db.query(`insert into public.wh_rate_versions(plan_code, warehouse_code, version, receiving_per_carton_cents, storage_per_pallet_month_cents, pick_pack_first_cents, pick_pack_extra_cents, returns_per_item_cents, min_monthly_cents, status, effective_from, proposed_by, approved_by) values ('custom', $1, 99, 120, 2000, 140, 40, 90, 5000, 'active', '2025-01-01T00:00:00Z', $2, $3)`, [whCode, staffU, custU]);
    await db.query(`insert into public.wh_clients(org_id, plan_code, preferred_warehouse, status, created_at) values ($1, 'custom', $2, 'active', '2025-01-01T00:00:00Z') on conflict (org_id) do update set plan_code = 'custom'`, [orgId, whCode]);
    await db.query(`insert into public.wh_asns(id, code, org_id, warehouse_code, source, expected_date, cartons, status, received_at) values ($1, 'ASN-after', $2, $3, 'client', '2025-03-10', 5, 'received', '2025-03-10T10:00:00+08')`, [FIXED_IDS.asnId, orgId, whCode]);
    const whInv = (await one(`select public.wh_invoice_compute($1, '2025-03-01') r`, [orgId])).r;
    const divSRC = (await one(`select id from public.divisions where code = 'SRC'`)).id;
    await db.query(`insert into public.orders(id, org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed) values ($1, $2, $3, 'Diff Order', 'pi_issued', 10, 500, 0, 5000, 5000, 0, 100, 'USD', true)`, [FIXED_IDS.ordId, orgId, divSRC]);
    const chk = (await one(`select public.create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 5000, 'USD', 'card', 'mock', false, 'diff-chk-after') r`, [orgId, FIXED_IDS.ordId])).r;

    const afterLegacy = {
      rfqRow,
      srRow,
      dprFee: { fee_cents: dprRes.fee_cents, pricing_status: dprRes.pricing_status },
      dsQuote: {
        ok: dsQuote.ok, product_cents: dsQuote.product_cents, processing_cents: dsQuote.processing_cents,
        shipping_cents: dsQuote.shipping_cents, billed_weight_g: dsQuote.billed_weight_g, total_cents: dsQuote.total_cents,
      },
      dsSelf: {
        ok: dsSelf.ok, product_cents: dsSelf.product_cents, processing_cents: dsSelf.processing_cents,
        shipping_cents: dsSelf.shipping_cents, total_cents: dsSelf.total_cents,
      },
      dsEst,
      qcrRows,
      whInv: { subtotal_cents: whInv.subtotal_cents, topup_cents: whInv.topup_cents, total_cents: whInv.total_cents, line_count: whInv.lines?.length },
      chk: { base_amount_cents: chk.base_amount_cents, surcharge_cents: chk.surcharge_cents, total_amount_cents: chk.total_amount_cents },
    };

    const same = JSON.stringify(beforeLegacy) === JSON.stringify(afterLegacy);
    ok(same, `differential legacy test (332): byte-identical results before vs after 330-332 when typed tables are empty${same ? '' : '\nBEFORE=' + JSON.stringify(beforeLegacy) + '\nAFTER=' + JSON.stringify(afterLegacy)}`);
  } catch (e) {
    console.error('✘ differential check crashed:', e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
  }
}

await db.end();
console.log(failed ? `\npv2-engine: ${failed} check(s) failed` : '\npv2-engine: all checks passed');
process.exit(failed ? 1 : 0);
