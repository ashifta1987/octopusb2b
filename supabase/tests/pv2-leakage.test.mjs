// Pricing v2 · Migration 333 — Revenue Leakage Control (11 Detectors, Exclusions, Drill-Down, Audited Dismissal, Cron)
// STAGING ONLY, one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-leakage.test.mjs
// Optional: PV2_NO_MIGRATION=1 node supabase/tests/pv2-leakage.test.mjs (expects failure before 333)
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
const as = async (uid, { aal = 'aal2', amr = [] } = {}) => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr }),
  ]);
  await db.query('set local role authenticated');
};
const tryq = async (q, p) => {
  await db.query('savepoint sp_leak');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_leak');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_leak');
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
];
const TARGET_MIG = '20261101000333_pv2_revenue_leakage.sql';

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    // Load any 330-332 drafts if present and unapplied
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
    const applied333 = (await one(`select count(*)::int n from public._migrations where name = $1`, [TARGET_MIG])).n;
    if (!applied333) {
      const p = resolveMaybeWip(TARGET_MIG);
      if (!p) throw new Error(`Missing ${TARGET_MIG}`);
      await db.query(fs.readFileSync(p, 'utf8'));
      console.log(`  (loaded ${TARGET_MIG} inside transaction)`);
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 333)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2leak-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [
      id, `PV2 Leak ${tag}`, email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finStaff = await mkUser('fin', 'finance');
  const opsStaff = await mkUser('ops', 'operations');
  const custUser = await mkUser('cust');
  const distUser = await mkUser('dist', 'distributor');

  const mkOrg = async (tag) =>
    (await one(`insert into public.organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', false) returning id`, [`TEST-LEAK-${tag}-${stamp}`])).id;

  const cleanOrg = await mkOrg('CLEAN');
  const dirtyOrg = await mkOrg('DIRTY');
  const exclOrg = await mkOrg('EXCL');
  await db.query(`insert into public.org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [cleanOrg, custUser]);

  const divSrc = (await one(`select public.division_id_of('SRC') id`)).id;
  const divDs = (await one(`select public.division_id_of('DS') id`)).id;
  const prod = await one(`select id from public.products where status = 'live' limit 1`);
  const dsProd = await one(`select p.id, v.id as variant_id, v.item_id from public.dropship_products p join public.dropship_variants v on v.product_id = p.id limit 1`);
  const whCode = (await one(`select default_warehouse_code() c`)).c;
  const mat = await one(`select id from public.wh_materials limit 1`);

  // ── 1. Permissions & No step-up required for read/scan ──
  await asAnon();
  ok(/permission denied/i.test((await tryq(`select public.run_revenue_leakage_scan('manual')`)).err ?? ''), 'anon refused on run_revenue_leakage_scan');
  await as(custUser);
  ok(/FORBIDDEN/.test((await tryq(`select public.run_revenue_leakage_scan('manual')`)).err ?? ''), 'customer refused on run_revenue_leakage_scan');
  ok(/FORBIDDEN/.test((await tryq(`select public.list_revenue_leakage_findings()`)).err ?? ''), 'customer refused on list_revenue_leakage_findings');
  await as(distUser);
  ok(/FORBIDDEN/.test((await tryq(`select public.revenue_leakage_summary()`)).err ?? ''), 'distributor refused on revenue_leakage_summary');
  await as(opsStaff);
  ok(/FORBIDDEN/.test((await tryq(`select public.run_revenue_leakage_scan('manual')`)).err ?? ''), 'operations without pricing/finance permission refused');

  // Finance staff with aal2 and empty amr (NO step-up) succeeds for read/scan
  await as(finStaff, { aal: 'aal2', amr: [] });
  const emptyScan = await tryq(`select public.run_revenue_leakage_scan('manual', now() - interval '5 minutes', now() + interval '5 minutes', $1) r`, [cleanOrg]);
  ok(!emptyScan.err && emptyScan.rows[0].r.status === 'clean' && emptyScan.rows[0].r.finding_count === 0,
    'finance staff can scan without step-up; clean org produces 0 findings');

  // ── 2. Clean data fixtures (must produce 0 findings across all 11 detectors) ──
  await owner();
  const cleanWinFrom = (await one(`select now() - interval '1 second' t`)).t;
  await db.query(`insert into public.site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`select post_journal('Clean topup', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 50000::bigint, 'credit', 0),
    jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 50000::bigint, 'org', $1)
  ), $2, 'topup', 'organization', $1)`, [cleanOrg, `leak-topup-${stamp}`]);

  // Clean captured billable_event WITH linked commercial_invoice + invoice_lines
  const cleanDocId = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, 1000, 1000, 1000, 'USD', 'paid') returning id`,
    [cleanOrg, divSrc, `INV-CLN-${stamp}`])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'sourcing', 'Clean fee', 1, 1000, 1000)`, [cleanDocId]);
  const cleanSrId = (await one(`
    insert into public.service_requests (org_id, service_code, fee_minor, paid_via, pricing_status, status, division_id)
    values ($1, 'qc', 1000, 'wallet', 'PRICED', 'completed', $2) returning id`, [cleanOrg, divSrc])).id;
  const cleanPayRes = (await one(`select public.pay_event($1, $2, 'USD', 'qc', 1000, 'explicit', 'service_request', $3, 'Clean QC', 'usage', 'service_fees', $4) r`,
    [`cln-sr-${stamp}`, cleanOrg, cleanSrId, divSrc])).r;
  await db.query(`update public.billable_events set document_id = $1 where id = $2`, [cleanDocId, cleanPayRes.event_id]);

  // Clean free service_request (explicit 0)
  await db.query(`
    insert into public.service_requests (org_id, service_code, fee_minor, paid_via, pricing_status, status, division_id)
    values ($1, 'dropship', 0, 'free', 'FREE', 'completed', $2)`, [cleanOrg, divDs]);

  // Clean dropship order with complete costs and shipping revenue > carrier cost + positive contribution
  const cleanSoId = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, merchant_status, staff_stage, fulfilment_mode)
    values ($1, 'manual', 'Clean Buyer', '{"line1":"1 St"}'::jsonb, 'AE', 'USD', 'standard', 500, 100, 300, 900, 900, 'paid', 'delivered', 'delivered', 'octopus_ships') returning id`, [cleanOrg])).id;
  const cleanSoInvId = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status, data)
    values ($1, $2, 'commercial_invoice', $3, 900, 900, 900, 'USD', 'paid', jsonb_build_object('store_order_id', $4::text)) returning id`,
    [cleanOrg, divDs, `INV-CDS-${stamp}`, cleanSoId])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'dropship', 'Products: Clean', 1, 500, 500)`, [cleanSoInvId]);
  await db.query(`insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_option, charged_cents, invoice_id) values ($1, $2, 'manual', 'wallet', 900, $3)`, [cleanSoId, cleanOrg, cleanSoInvId]);
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents) values ($1, 200, 'stock_purchases', 150)`, [cleanSoId]);

  await as(finStaff, { aal: 'aal2', amr: [] });
  const cleanScan = (await one(`select public.run_revenue_leakage_scan('manual', $1, now() + interval '5 seconds', $2) r`, [cleanWinFrom, cleanOrg])).r;
  ok(cleanScan.status === 'clean' && cleanScan.finding_count === 0,
    `clean dataset produces 0 findings across all 11 detectors (got ${cleanScan.finding_count})`);

  // ── 3. Positive injected cases for ALL 11 detectors ──
  await owner();
  const dirtyFrom = (await one(`select now() - interval '1 second' t`)).t;

  // (1) completed_without_billing: completed SR with fee > 0 and no billable_event/invoice/journal
  const d1Sr = (await one(`
    insert into public.service_requests (org_id, service_code, fee_minor, paid_via, pricing_status, status, division_id)
    values ($1, 'qc', 1200, 'wallet', 'PRICED', 'completed', $2) returning id`, [dirtyOrg, divSrc])).id;

  // (2) chargeable_delivered_unpaid: delivered B2B order unpaid & no credit terms
  const d2Ord = (await one(`
    insert into public.orders (org_id, division_id, title, quantity, unit_price_cents, total_cents, subtotal_cents, deposit_cents, paid_cents, status, currency, delivered_at)
    values ($1, $2, 'Unpaid Delivered Order', 2, 500, 1000, 1000, 300, 0, 'delivered', 'USD', now()) returning id`, [dirtyOrg, divSrc])).id;
  await db.query(`insert into public.documents (org_id, division_id, doc_type, number, order_id, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, $4, 1000, 1000, 0, 'USD', 'awaiting_payment')`, [dirtyOrg, divSrc, `INV-D2-${stamp}`, d2Ord]);

  // (3) missing_invoice_record: commercial_invoice with 0 invoice_lines
  const d3Doc = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, 700, 700, 700, 'USD', 'paid') returning id`, [dirtyOrg, divSrc, `INV-D3-${stamp}`])).id;

  // (4) duplicate_deduction: 2 captured billable_events for same (org, service_code, ref_type, ref_id)
  const d4Ref = (await one(`select gen_random_uuid() id`)).id;
  await db.query(`insert into public.billable_events (event_key, org_id, division_id, currency, service_code, kind, mode, amount_minor, status, document_id, ref_type, ref_id)
    values ($1, $2, $3, 'USD', 'qc', 'usage', 'explicit', 400, 'captured', $4, 'service_request', $5),
           ($6, $2, $3, 'USD', 'qc', 'usage', 'explicit', 400, 'captured', $4, 'service_request', $5)`,
    [`dup-be-1-${stamp}`, dirtyOrg, divSrc, cleanDocId, d4Ref, `dup-be-2-${stamp}`]);

  // (5) duplicate_refund: credit_notes summing > paid_cents on commercial_invoice
  const d5Inv = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, 500, 500, 500, 'USD', 'paid') returning id`, [dirtyOrg, divSrc, `INV-D5-${stamp}`])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'sourcing', 'Inv D5', 1, 500, 500)`, [d5Inv]);
  await db.query(`insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, currency, status, original_document_id, data)
    values ($1, $2, 'credit_note', $3, 300, 300, 'USD', 'issued', $4, '{"refund_destination":"wallet"}'::jsonb),
           ($1, $2, 'credit_note', $5, 300, 300, 'USD', 'issued', $4, '{"refund_destination":"wallet"}'::jsonb)`,
    [dirtyOrg, divSrc, `CN-D5A-${stamp}`, d5Inv, `CN-D5B-${stamp}`]);

  // (6) incorrect_free_classification: zero RFQ while policy ('rfq' in service_prices) is chargeable (> 0)
  const d6Rfq = (await one(`
    insert into public.rfqs (org_id, division_id, title, quantity, fee_minor, currency, pricing_status, paid_via, status)
    values ($1, $2, 'Zero RFQ Review Case', 10, 0, 'USD', 'FREE', 'free', 'submitted') returning id`, [dirtyOrg, divSrc])).id;

  // (7) unapproved_discount: order subtotal < unit_price*qty + shipping without promo/contract/override
  const d7Ord = (await one(`
    insert into public.orders (org_id, division_id, title, quantity, unit_price_cents, shipping_cents, subtotal_cents, total_cents, deposit_cents, paid_cents, status, currency)
    values ($1, $2, 'Unapproved Discount Order', 10, 100, 0, 750, 750, 225, 750, 'balance_paid', 'USD') returning id`, [dirtyOrg, divSrc])).id;
  await db.query(`insert into public.documents (org_id, division_id, doc_type, number, order_id, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, $4, 750, 750, 750, 'USD', 'paid')`, [dirtyOrg, divSrc, `INV-D7-${stamp}`, d7Ord]);

  // (8) expired_pricing_config: active shipping_rate_card past effective_to
  const d8Rc = (await one(`
    insert into public.shipping_rate_cards (country, method, carrier_code, carrier_service_code, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, active, effective_from, effective_to)
    values ('ZZ', 'express', 'yunexpress', 'EXP', 100, 10, 100, 5000, 5000, 3, 5, true, now() - interval '3 hours', now() - interval '2 hours') returning id`)).id;

  // (9) unbilled_warehouse_activity: received 3PL ASN + done stock disposal without wh_invoice_lines
  const d9Asn = (await one(`
    insert into public.wh_asns (org_id, warehouse_code, source, expected_date, cartons, status, received_at)
    values ($1, $2, 'client', current_date, 5, 'received', now()) returning id`, [dirtyOrg, whCode])).id;

  // (10) carrier_cost_exceeds_shipping_charge + (11) negative_contribution:
  // M305 ds_order_costs where shipping_cost_cents > shipping_cents and total cost > subtotal
  const d10So = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, merchant_status, staff_stage, fulfilment_mode)
    values ($1, 'manual', 'Loss Buyer', '{"line1":"2 St"}'::jsonb, 'AE', 'USD', 'standard', 400, 50, 100, 550, 550, 'paid', 'processing', 'paid_to_assign', 'octopus_ships') returning id`, [dirtyOrg])).id;
  const d10Inv = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status, data)
    values ($1, $2, 'commercial_invoice', $3, 550, 550, 550, 'USD', 'paid', jsonb_build_object('store_order_id', $4::text)) returning id`,
    [dirtyOrg, divDs, `INV-D10-${stamp}`, d10So])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'dropship', 'Products: Loss', 1, 400, 400)`, [d10Inv]);
  await db.query(`insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_option, charged_cents, invoice_id) values ($1, $2, 'manual', 'wallet', 550, $3)`, [d10So, dirtyOrg, d10Inv]);
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents) values ($1, 420, 'stock_purchases', 250)`, [d10So]);

  await as(finStaff, { aal: 'aal2', amr: [] });
  const dirtyScan = (await one(`select public.run_revenue_leakage_scan('manual', $1, now() + interval '5 seconds', $2) r`, [dirtyFrom, dirtyOrg])).r;
  // Note d8Rc has org_id = null, so let's also scan with p_org_id = null in the narrow window!
  const dirtyGlobalScan = (await one(`select public.run_revenue_leakage_scan('manual', now() - interval '3 hours', now() + interval '5 seconds', null) r`)).r;

  const expectedKinds = [
    'completed_without_billing',
    'chargeable_delivered_unpaid',
    'missing_invoice_record',
    'duplicate_deduction',
    'duplicate_refund',
    'incorrect_free_classification',
    'unapproved_discount',
    'expired_pricing_config',
    'unbilled_warehouse_activity',
    'carrier_cost_exceeds_shipping_charge',
    'negative_contribution',
  ];

  const foundInRun = await all(`select * from public.revenue_leakage_findings where run_id = $1`, [dirtyGlobalScan.run_id]);
  const foundKinds = new Set(foundInRun.map((f) => f.kind));
  const missingKinds = expectedKinds.filter((k) => !foundKinds.has(k));
  ok(missingKinds.length === 0,
    `all 11 detectors fired on positive injected cases${missingKinds.length ? ' — missing: ' + missingKinds.join(', ') : ''}`);

  // Verify detector #6 reported as 'review' and NEVER auto-converted fee_minor
  const f6 = foundInRun.find((f) => f.kind === 'incorrect_free_classification' && f.ref_id === d6Rfq);
  await owner();
  const rfqRowAfter = await one(`select fee_minor, pricing_status from public.rfqs where id = $1`, [d6Rfq]);
  await as(finStaff, { aal: 'aal2', amr: [] });
  ok(f6 && f6.status === 'review' && Number(rfqRowAfter.fee_minor) === 0 && rfqRowAfter.pricing_status === 'FREE',
    'detector 6 reports existing zero row as review and never auto-converts it');

  // Verify every finding includes exclusions_checked and contains NO commercial values
  const badExcl = foundInRun.filter((f) => !Array.isArray(f.exclusions_checked) || f.exclusions_checked.length === 0);
  const leakValues = foundInRun.filter((f) => /\b(1200|1000|750|550|420|250)\b/.test(f.summary) || /\b(1200|1000|750|550|420|250)\b/.test(JSON.stringify(f.evidence_refs)));
  ok(badExcl.length === 0 && leakValues.length === 0,
    `all findings list exclusions_checked (${foundInRun.length} rows) and contain ZERO commercial values`);

  // ── 4. Exclusion cases: FREE, active credit arrangements, contractual inclusions, FCA buyer_collects ──
  await owner();
  const exclFrom = (await one(`select now() - interval '1 second' t`)).t;

  // Excl A: Active credit_terms + credit_reservation excludes chargeable_delivered_unpaid & completed_without_billing
  const ctId = (await one(`
    insert into public.customer_credit_terms (org_id, division_id, credit_limit_cents, currency, net_days, status, proposed_by, approved_by, approved_at)
    values ($1, $2, 100000, 'USD', 30, 'active', $3, $4, now()) returning id`, [exclOrg, divSrc, opsStaff, finStaff])).id;
  const exOrd = (await one(`
    insert into public.orders (org_id, division_id, title, quantity, unit_price_cents, total_cents, subtotal_cents, deposit_cents, paid_cents, status, currency, delivered_at)
    values ($1, $2, 'Credit Order Excluded', 1, 500, 500, 500, 150, 0, 'delivered', 'USD', now()) returning id`, [exclOrg, divSrc])).id;
  await db.query(`insert into public.credit_reservations (org_id, division_id, credit_terms_id, service, target_type, target_id, order_id, amount_cents, net_days, status, idempotency_key)
    values ($1, $2, $3, 'sourcing', 'order', $4, $4, 500, 30, 'reserved', $5)`, [exclOrg, divSrc, ctId, exOrd, `cr-ex-${stamp}`]);

  // Excl B: Contractual inclusion (customer_contract_rates INCLUDED) excludes incorrect_free & unbilled_warehouse & unapproved_discount
  await db.query(`
    insert into public.customer_contract_rates (scope_key, version, status, rate_status, currency, org_id, service_code, proposed_by, approved_by, approved_at, approval_kind)
    values ($1, 1, 'active', 'INCLUDED', 'USD', $2, 'rfq', $3, $4, now(), 'second_person'),
           ($5, 1, 'active', 'INCLUDED', 'USD', $2, '3pl_receiving', $3, $4, now(), 'second_person')`,
    [`ccr-rfq-${stamp}`, exclOrg, opsStaff, finStaff, `ccr-3pl-${stamp}`]);
  await db.query(`insert into public.rfqs (org_id, division_id, title, quantity, fee_minor, currency, pricing_status, paid_via, status)
    values ($1, $2, 'Contract Included RFQ', 5, 0, 'USD', 'FREE', 'free', 'submitted')`, [exclOrg, divSrc]);
  await db.query(`insert into public.wh_asns (org_id, warehouse_code, source, expected_date, cartons, status, received_at)
    values ($1, $2, 'client', current_date, 3, 'received', now())`, [exclOrg, whCode]);

  // Excl C: FCA buyer_collects excludes carrier_cost_exceeds_shipping_charge (shipping_cents is null)
  const fcaSo = (await one(`
    insert into public.store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, incoterm, shipping_method, product_cents, processing_cents, shipping_cents, subtotal_cents, total_cents, payment_state, merchant_status, staff_stage, fulfilment_mode)
    values ($1, 'manual', 'FCA Buyer', '{"line1":"3 St"}'::jsonb, 'AE', 'USD', 'FCA', null, 300, 50, null, 350, 350, 'paid', 'delivered', 'delivered', 'buyer_collects') returning id`, [exclOrg])).id;
  const fcaInv = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status, data)
    values ($1, $2, 'commercial_invoice', $3, 350, 350, 350, 'USD', 'paid', jsonb_build_object('store_order_id', $4::text)) returning id`,
    [exclOrg, divDs, `INV-FCA-${stamp}`, fcaSo])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'dropship', 'FCA Goods', 1, 300, 300)`, [fcaInv]);
  await db.query(`insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_option, charged_cents, invoice_id) values ($1, $2, 'manual', 'wallet', 350, $3)`, [fcaSo, exclOrg, fcaInv]);
  await db.query(`insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents) values ($1, 100, 'stock_purchases', 0)`, [fcaSo]);

  await as(finStaff, { aal: 'aal2', amr: [] });
  const exclScan = (await one(`select public.run_revenue_leakage_scan('manual', $1, now() + interval '5 seconds', $2) r`, [exclFrom, exclOrg])).r;
  ok(exclScan.status === 'clean' && exclScan.finding_count === 0,
    `exclusions (credit terms, contractual INCLUDED, FCA buyer_collects) produce 0 findings (got ${exclScan.finding_count})`);

  // ── 5. Drill-down filters, Summary, Runs list, Dismissal (audited, no delete) ──
  const drillKind = (await one(`select public.list_revenue_leakage_findings('duplicate_refund', null, null, null, null, $1, 50, 0, true) r`, [dirtyGlobalScan.run_id])).r;
  const drillDept = (await one(`select public.list_revenue_leakage_findings(null, 'SHIP', null, null, null, $1, 50, 0, true) r`, [dirtyGlobalScan.run_id])).r;
  const drillDate = (await one(`select public.list_revenue_leakage_findings(null, null, $1, now() + interval '1 minute', null, $2, 50, 0, true) r`, [dirtyFrom, dirtyGlobalScan.run_id])).r;
  const summaryRes = (await one(`select public.revenue_leakage_summary($1) r`, [dirtyGlobalScan.run_id])).r;
  const runsList = (await one(`select public.list_revenue_leakage_runs(10, 0) r`)).r;

  ok(drillKind.length >= 1 && drillKind.every((x) => x.kind === 'duplicate_refund'), 'drill-down filters by kind');
  ok(drillDept.length >= 1 && drillDept.every((x) => x.department === 'SHIP'), 'drill-down filters by department');
  ok(drillDate.length >= 10, `drill-down filters by date (${drillDate.length} findings in window)`);
  ok(Number(summaryRes.total) === foundInRun.length && runsList.length >= 3, 'summary & runs list match scan counts');

  // Dismissal with short reason refused; valid dismissal succeeds & writes audit; same user allowed (no second approver required)
  const targetFindingId = f6.id;
  const badDismiss = await tryq(`select public.dismiss_revenue_leakage_finding($1, 'no')`, [targetFindingId]);
  ok(/REASON_REQUIRED/.test(badDismiss.err ?? ''), 'dismissal refuses reason < 5 chars');

  const goodDismiss = (await one(`select public.dismiss_revenue_leakage_finding($1, 'Reviewed legacy zero test row; owner approved exemption') r`, [targetFindingId])).r;
  ok(goodDismiss.ok === true && goodDismiss.status === 'dismissed' && goodDismiss.dismissed_by === finStaff,
    'dismissal succeeds with reason (same approver allowed)');

  await owner();
  const auditDismiss = await one(`select action, details from public.audit_log where action = 'pricing.leakage_finding_dismissed' and entity_id = $1`, [targetFindingId]);
  const delAttempt = await tryq(`delete from public.revenue_leakage_findings where id = $1`, [targetFindingId]);
  ok(Boolean(auditDismiss) && /NO_DELETE/.test(delAttempt.err ?? ''),
    'dismissal writes audit_log and findings can NEVER be deleted');

  // Verify pg_cron schedule exists
  const cronRow = await one(`select jobname, schedule from cron.job where jobname = 'octopus-revenue-leakage-scan'`);
  ok(Boolean(cronRow) && cronRow.jobname === 'octopus-revenue-leakage-scan',
    `pg_cron job octopus-revenue-leakage-scan scheduled (${cronRow?.schedule})`);
} catch (e) {
  failed++;
  console.error('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-leakage: ${failed} check(s) failed` : '\nall pv2-leakage checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
