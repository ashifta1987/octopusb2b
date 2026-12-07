// Pricing v2 · Migration 335 — Billing Protections (Trial Allowance, Credit-XOR-Fee, Overlap Keys, Payment Separation, Refund Caps, Disputed Rules)
// STAGING ONLY, one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-billing-protections.test.mjs
// Optional: PV2_NO_MIGRATION=1 node supabase/tests/pv2-billing-protections.test.mjs (expects failure before 335)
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
const as = async (uid, { aal = 'aal2', amrMethod = 'totp' } = {}) => {
  const ts = Math.floor(Date.now() / 1000);
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: amrMethod, timestamp: ts }] }),
  ]);
  await db.query('set local role authenticated');
};
const service = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
  await db.query('set local role service_role');
};
const tryq = async (q, p) => {
  await db.query('savepoint sp_bp');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_bp');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_bp');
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
  '20261101000334_pv2_profitability.sql',
];
const TARGET_MIG = '20261101000335_pv2_billing_protections.sql';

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
    const applied335 = (await one(`select count(*)::int n from public._migrations where name = $1`, [TARGET_MIG])).n;
    if (!applied335) {
      const p = resolveMaybeWip(TARGET_MIG);
      if (!p) throw new Error(`Missing ${TARGET_MIG}`);
      await db.query(fs.readFileSync(p, 'utf8'));
      console.log(`  (loaded ${TARGET_MIG} inside transaction)`);
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 335)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2bp-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [
      id, `PV2 BP ${tag}`, email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finA = await mkUser('finA', 'finance');
  const finB = await mkUser('finB', 'finance');
  const adminU = await mkUser('admin', 'admin');
  const cust1 = await mkUser('c1');
  const cust2 = await mkUser('c2');

  const divSrc = (await one(`select public.division_id_of('SRC') id`)).id;
  const divDs = (await one(`select public.division_id_of('DS') id`)).id;

  // ── 1. (a) Lifetime Trial RFQ Allowance + Survives Cancel/Reactivation + Duplicate Company Flagged ──
  const unverifiedOrg = (await one(`insert into public.organizations (name, country, kyc_status) values ($1, 'AE', 'not_started') returning id`, [`Unverified Co ${stamp}`])).id;
  const org1 = (await one(`insert into public.organizations (name, country, registration_no, tax_id, kyc_status) values ($1, 'AE', $2, $3, 'verified') returning id`,
    [`Apex Trading LLC`, `REG-${stamp}`, `TAX-${stamp}`])).id;
  const orgDupReg = (await one(`insert into public.organizations (name, country, registration_no, kyc_status) values ($1, 'AE', $2, 'verified') returning id`,
    [`Different Name Co`, `reg ${stamp}`])).id;
  const orgDupTax = (await one(`insert into public.organizations (name, country, registration_no, tax_id, kyc_status) values ($1, 'US', 'OTHER-REG', $2, 'verified') returning id`,
    [`Another Entity Corp`, `tax-${stamp}`])).id;
  const orgDupName = (await one(`insert into public.organizations (name, country, registration_no, kyc_status) values ($1, 'AE', 'OTHER-REG-2', 'verified') returning id`,
    [`APEX TRADING LTD.`])).id;

  await db.query(`insert into public.org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org1, cust1]);
  await db.query(`insert into public.company_services (org_id, service, status, started_at, division_id) values ($1, 'sourcing', 'on', now(), $2) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org1, divSrc]);

  await as(finA);
  // Dormant / NULL by default when unconfigured
  const dormantGrant = (await one(`select public.grant_rfq_trial_allowance($1) r`, [org1])).r;
  ok(dormantGrant.granted === false && dormantGrant.reason === 'ALLOWANCE_UNCONFIGURED',
    'trial grant stays dormant/NULL when allowance is unconfigured');

  // Unverified org refused
  const unverErr = await tryq(`select public.grant_rfq_trial_allowance($1, 2)`, [unverifiedOrg]);
  ok(/KYC_NOT_VERIFIED/.test(unverErr.err ?? ''), 'unverified company cannot be granted trial RFQ allowance');

  // Grant once after verification
  const g1 = (await one(`select public.grant_rfq_trial_allowance($1, 2) r`, [org1])).r;
  ok(g1.granted === true && g1.allowance_granted === 2 && g1.remaining_count === 2, 'verified company granted lifetime trial once');

  // Survives cancellation & reactivation (history kept, never resets)
  await owner();
  await db.query(`update public.rfq_trial_usage set used_count = 1 where org_id = $1`, [org1]);
  await db.query(`update public.company_services set status = 'off', ended_at = now() where org_id = $1 and service = 'sourcing'`, [org1]);
  await db.query(`update public.company_services set status = 'on', ended_at = null where org_id = $1 and service = 'sourcing'`, [org1]);
  const delTrial = await tryq(`delete from public.rfq_trial_usage where org_id = $1`, [org1]);
  ok(/TRIAL_HISTORY_IMMUTABLE/.test(delTrial.err ?? ''), 'rfq_trial_usage cannot be deleted on cancel');

  await as(finA);
  const g1Again = (await one(`select public.grant_rfq_trial_allowance($1, 2) r`, [org1])).r;
  const histEvents = (await one(`select array_agg(event_type order by created_at) evs from public.rfq_trial_history where org_id = $1`, [org1])).evs;
  ok(g1Again.granted === false && g1Again.already_granted === true && g1Again.used_count === 1 && g1Again.remaining_count === 1
     && histEvents.includes('service_cancelled') && histEvents.includes('service_reactivated'),
    `trial survives cancel/reactivate with used_count=${g1Again.used_count} preserved and full history`);

  // Conservative duplicate checks flag for review, never silently grant twice
  const gDupReg = (await one(`select public.grant_rfq_trial_allowance($1, 2) r`, [orgDupReg])).r;
  const gDupTax = (await one(`select public.grant_rfq_trial_allowance($1, 2) r`, [orgDupTax])).r;
  const gDupName = (await one(`select public.grant_rfq_trial_allowance($1, 2) r`, [orgDupName])).r;
  ok(gDupReg.granted === false && gDupReg.flagged_for_review && gDupReg.match_reasons.includes('registration_no'), 'duplicate by registration_no flagged');
  ok(gDupTax.granted === false && gDupTax.flagged_for_review && gDupTax.match_reasons.includes('tax_id'), 'duplicate by tax_id flagged');
  ok(gDupName.granted === false && gDupName.flagged_for_review && gDupName.match_reasons.includes('normalized_name_country'), 'duplicate by normalised name + country flagged');

  // Independent reset period (ignores subscription billing period)
  await as(finB);
  const pastStart = new Date(Date.now() - 40 * 86400_000).toISOString();
  await db.query(`select public.configure_org_service_allowance($1, 'rfq', 3, 'monthly', null, $2::timestamptz)`, [org1, pastStart]);
  await owner();
  await db.query(`update public.org_service_allowances set used_count = 3 where org_id = $1 and service_code = 'rfq'`, [org1]);
  await service();
  const refreshedAllow = (await one(`select * from public._refresh_org_service_allowance($1, 'rfq', now())`, [org1]));
  ok(refreshedAllow.used_count === 0 && refreshedAllow.independent_of_billing_period === true,
    'independent allowance reset period rolls over independently of subscription billing period');

  // ── 2. (b) Credit-XOR-Fee on RFQ charging + Invalid/Duplicate Zero Deduction + Exact Restore ──
  await owner();
  const orgXor = (await one(`insert into public.organizations (name, country, kyc_status) values ($1, 'AE', 'verified') returning id`, [`XOR Co ${stamp}`])).id;
  await db.query(`insert into public.org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgXor, cust2]);
  await db.query(`insert into public.site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`select post_journal('XOR topup', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 10000::bigint, 'credit', 0),
    jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 10000::bigint, 'org', $1)
  ), $2, 'topup', 'organization', $1)`, [orgXor, `xor-top-${stamp}`]);

  // DB CHECK forbids credit + fee simultaneously
  const badXorRow = await tryq(`insert into public.rfqs (org_id, division_id, title, quantity, fee_minor, credit_consumed, billing_mode)
    values ($1, $2, 'Invalid XOR', 1, 100, 1, 'credit')`, [orgXor, divSrc]);
  ok(/rfqs_credit_xor_fee_check|rfqs_billing_mode_shape_check/.test(badXorRow.err ?? ''),
    'DB CHECK constraint forbids simultaneous credit and fee on rfqs');

  // Configure: 1 trial + 1 credit + paid rate
  await as(finA);
  await db.query(`select public.grant_rfq_trial_allowance($1, 1)`, [orgXor]);
  await owner();
  await db.query(`insert into public.rfq_credit_balances (org_id, credits_remaining) values ($1, 1)`, [orgXor]);
  await db.query(`update public.service_prices set amount_minor = 300 where service_code = 'rfq' and currency = 'USD'`);

  // Invalid & duplicate submissions cause ZERO deduction
  await service();
  const invRfq = await tryq(`select public.core_submit_rfq($1, $2, 'Invalid qty', 0, 'd', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web')`, [orgXor, cust2, `inv-${stamp}`]);
  const trialAfterInv = (await one(`select used_count from public.rfq_trial_usage where org_id = $1`, [orgXor])).used_count;
  ok(Boolean(invRfq.err) && trialAfterInv === 0, 'invalid RFQ submission causes zero deduction');

  // Submit 1 -> consumes trial (used_count=1, fee=0, credit=0)
  const rfqTrialId = (await one(`select public.core_submit_rfq($1, $2, 'Trial RFQ', 10, 'd', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web') id`, [orgXor, cust2, `idem-t-${stamp}`])).id;
  // Replay with same idem -> zero extra deduction
  const rfqTrialReplay = (await one(`select public.core_submit_rfq($1, $2, 'Trial RFQ', 10, 'd', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web') id`, [orgXor, cust2, `idem-t-${stamp}`])).id;
  const rT = await one(`select billing_mode, trial_consumed, credit_consumed, fee_minor from public.rfqs where id = $1`, [rfqTrialId]);
  const credAfterT = (await one(`select credits_remaining from public.rfq_credit_balances where org_id = $1`, [orgXor])).credits_remaining;
  ok(rfqTrialReplay === rfqTrialId && rT.billing_mode === 'trial' && rT.trial_consumed === true && rT.credit_consumed === 0 && Number(rT.fee_minor) === 0 && credAfterT === 1,
    'submission 1 + replay consumes exactly 1 trial (XOR credit/fee)');

  // Submit 2 -> consumes credit (credits_remaining=0, fee=0, trial unchanged)
  const rfqCredId = (await one(`select public.core_submit_rfq($1, $2, 'Credit RFQ', 10, 'd', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web') id`, [orgXor, cust2, `idem-c-${stamp}`])).id;
  const rC = await one(`select billing_mode, trial_consumed, credit_consumed, fee_minor from public.rfqs where id = $1`, [rfqCredId]);
  const credAfterC = (await one(`select credits_remaining from public.rfq_credit_balances where org_id = $1`, [orgXor])).credits_remaining;
  const walBeforeFee = Number((await one(`select public.wallet_available($1, 'USD') w`, [orgXor])).w);
  ok(rC.billing_mode === 'credit' && rC.credit_consumed === 1 && !rC.trial_consumed && Number(rC.fee_minor) === 0 && credAfterC === 0 && walBeforeFee === 10000,
    'submission 2 consumes exactly 1 credit (XOR fee/trial)');

  // Submit 3 -> collects fee (300)
  const rfqFeeId = (await one(`select public.core_submit_rfq($1, $2, 'Fee RFQ', 10, 'd', null, 'AE', 'Dubai', 100, 'DDP', $3, 'web') id`, [orgXor, cust2, `idem-f-${stamp}`])).id;
  const rF = await one(`select billing_mode, trial_consumed, credit_consumed, fee_minor from public.rfqs where id = $1`, [rfqFeeId]);
  const walAfterFee = Number((await one(`select public.wallet_available($1, 'USD') w`, [orgXor])).w);
  ok(rF.billing_mode === 'fee' && Number(rF.fee_minor) === 300 && rF.credit_consumed === 0 && !rF.trial_consumed && walAfterFee === 9700,
    'submission 3 collects wallet fee (XOR credit/trial)');

  // Cancel all 3 and verify exact XOR restoration
  await as(cust2);
  const cancT = (await one(`select public.cancel_rfq($1, 'Cancel trial') r`, [rfqTrialId])).r;
  const cancC = (await one(`select public.cancel_rfq($1, 'Cancel credit') r`, [rfqCredId])).r;
  const cancF = (await one(`select public.cancel_rfq($1, 'Cancel fee') r`, [rfqFeeId])).r;
  await owner();
  const trialRestored = (await one(`select used_count from public.rfq_trial_usage where org_id = $1`, [orgXor])).used_count;
  const credRestored = (await one(`select credits_remaining from public.rfq_credit_balances where org_id = $1`, [orgXor])).credits_remaining;
  const walRestored = Number((await one(`select public.wallet_available($1, 'USD') w`, [orgXor])).w);
  ok(cancT.restoration.restored_kind === 'trial' && trialRestored === 0
     && cancC.restoration.restored_kind === 'credit' && credRestored === 1
     && cancF.restoration.restored_kind === 'fee' && walRestored === 10000,
    'cancellations restore the exact consumed item (trial / credit / fee)');

  // ── 3. (c) Overlap Single-Charge Keys across all 8 overlap pairs ──
  await service();
  const overlapGroups = [
    ['01/50', `ref01-${stamp}`, 'rfq', 'dropship_request'],
    ['05/29', `ref05-${stamp}`, 'qc', 'wh_count'],
    ['06/19', `ref06-${stamp}`, 'factory_audit', 'tk_factory_audit'],
    ['12/13/34', `ref12-${stamp}`, 'dropship_packaging', 'wh_material'],
    ['24/32/45', `ref24-${stamp}`, 'wh_pallet_storage', 'pp_storage'],
    ['25/42', `ref25-${stamp}`, 'wh_pick_first', 'ds_pick_first'],
    ['26/43', `ref26-${stamp}`, 'wh_pick_extra', 'ds_pick_extra'],
    ['47/53', `ref47-${stamp}`, 'dropship_plan', 'saas'],
  ];
  let overlapOk = true;
  for (const [grp, ref, svc1, svc2] of overlapGroups) {
    const p1 = await tryq(`select public.pay_event_with_overlap_key($1, $2, $3, $4, 'USD', $5, 100, 'explicit', 'overlap_test', null, 'first') r`,
      [grp, ref, `ov1-${grp}-${stamp}`, orgXor, svc1]);
    const p2 = await tryq(`select public.pay_event_with_overlap_key($1, $2, $3, $4, 'USD', $5, 100, 'explicit', 'overlap_test', null, 'second') r`,
      [grp, ref, `ov2-${grp}-${stamp}`, orgXor, svc2]);
    if (p1.err || !/OVERLAP_ALREADY_CHARGED/.test(p2.err ?? '')) {
      overlapOk = false;
      console.log(`  ✘ overlap ${grp} failed: p1=${p1.err}, p2=${p2.err}`);
    }
  }
  ok(overlapOk, 'all 8 overlap pairs (01/50, 05/29, 06/19, 12/13/34, 24/32/45, 25/42, 26/43, 47/53) block second charge');

  // ── 4. (d) Payment-Status Separation (store payment NEVER funds Octopus order) ──
  await owner();
  const dsProd = await one(`select p.id, v.id as variant_id, v.model_no, v.item_id from public.dropship_products p join public.dropship_variants v on v.product_id = p.id where p.status = 'active' and p.visible_to_org_id is null limit 1`);
  const whCode = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update public.item_master set weight_g = coalesce(weight_g, 200), box_l_cm = coalesce(box_l_cm, 15), box_w_cm = coalesce(box_w_cm, 10), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [dsProd.item_id]);
  await db.query(`insert into public.dropship_markets (org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [orgXor]);
  await db.query(`insert into public.company_services (org_id, service, status, started_at, division_id) values ($1, 'dropship', 'on', now(), $2) on conflict (org_id, service) do update set status = 'on'`, [orgXor, divDs]);
  await db.query(`insert into public.dropship_order_settings (org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [orgXor]);
  await db.query(`update public.site_settings set value = 'true'::jsonb where key = 'dropship_orders_enabled'`);
  const freeQty = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int q from public.warehouse_stock where item_id = $1 and warehouse_id = $2`, [dsProd.item_id, whCode])).q);
  if (freeQty < 5) await db.query(`select public.record_warehouse_stock_movement($1, 'inbound', $2, 'BP test', $3, null)`, [dsProd.item_id, 5 - freeQty, whCode]);

  await service();
  const intakeRes = (await one(`select public.ds_order_intake_core($1, 'shopify', $2::jsonb, true) r`, [
    orgXor,
    JSON.stringify({
      external_order_id: `BP-EXT-${stamp}`,
      external_order_name: `#BP-${stamp.slice(-4)}`,
      financial_status: 'paid', // merchant store payment is PAID
      buyer_name: 'Store Buyer',
      buyer_phone: '+971500000001',
      address: { name: 'Store Buyer', line1: '10 Marina', city: 'Dubai', country: 'AE' },
      risk: 'low',
      lines: [{ variant_id: dsProd.variant_id, qty: 1, buyer_unit_price_cents: 2500 }],
    }),
  ])).r;

  const soSep = await one(`select * from public.store_orders where id = $1`, [intakeRes.store_order_id]);
  const unlockAttempt = await tryq(`update public.store_orders set fulfilment_gate = 'unlocked' where id = $1`, [soSep.id]);
  ok(soSep.merchant_store_payment_status === 'paid' && soSep.payment_state === 'unpaid' && soSep.fulfilment_gate === 'locked' && /FULFILMENT_LOCKED_UNPAID/.test(unlockAttempt.err ?? ''),
    'merchant storefront paid status never funds Octopus order and fulfilment_gate stays locked');

  // Now merchant pays Octopus order via ds_order_charge_core => unlocks fulfilment_gate, sets billing_state=invoiced, settlement_state=settled
  await as(cust2);
  const dsChargeRes = (await one(`select public.ds_order_charge($1::uuid[], 'wallet') r`, [[soSep.id]])).r;
  const sepView = await one(`select * from public.order_status_breakdown where order_id = $1`, [soSep.id]);
  ok(dsChargeRes.charged === 1 && sepView.payment_state === 'paid' && sepView.fulfilment_gate === 'unlocked'
     && sepView.billing_state === 'invoiced' && sepView.settlement_state === 'settled' && sepView.merchant_store_payment_status === 'paid',
    'Octopus charge unlocks fulfilment_gate and updates order_status_breakdown independently of storefront status');

  // ── 5. (e) Refund Caps (completed + pending) + Audit Report ──
  await owner();
  const capInv = (await one(`
    insert into public.documents (org_id, division_id, doc_type, number, subtotal_cents, amount_cents, paid_cents, currency, status)
    values ($1, $2, 'commercial_invoice', $3, 1000, 1000, 1000, 'USD', 'paid') returning id`, [orgXor, divSrc, `INV-CAP-${stamp}`])).id;
  await db.query(`insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents) values ($1, 'sourcing', 'Cap line', 1, 1000, 1000)`, [capInv]);

  // Insert a pending staff_approvals refund of 600 on capInv, then try to refund 500 via issue_payment_refund => must fail (600 + 500 > 1000)!
  await db.query(`insert into public.staff_approvals (code, kind, ref_type, ref_id, org_id, amount_minor, currency, amount_usd_minor, limit_usd_minor, reason, requested_by, status)
    values ($1, 'refund', 'document', $2, $3, 600, 'USD', 600, 100000, 'Pending refund 600', $4, 'waiting')`,
    [`SA-PEND-${stamp}`, capInv, orgXor, finA]);
  await as(finB);
  const overPendingInv = await tryq(`select public.issue_payment_refund($1, $2, 500, 'Exceeds with pending', 'wallet', $3)`, [orgXor, capInv, `ipr-pend-${stamp}`]);
  ok(/INVALID_AMOUNT/.test(overPendingInv.err ?? ''), 'issue_payment_refund enforces completed + pending cap');

  // Escrow pending hold approval cap check (using real synthetic B2B order with unpaid balance)
  await owner();
  const capOrd = (await one(`
    insert into public.orders (org_id, division_id, title, quantity, unit_price_cents, total_cents, subtotal_cents, deposit_cents, paid_cents, status, currency)
    values ($1, $2, 'Escrow Cap Ord', 1, 1000, 1000, 1000, 300, 0, 'deposit_pending', 'USD') returning id`, [orgXor, divSrc])).id;
  const ehId = (await one(`select public.create_escrow_hold_internal($1, $2, 'sourcing', 'order', $3, 'wallet', 1000, 'USD', $4, null) id`,
    [orgXor, divSrc, capOrd, `eh-cap-${stamp}`])).id;
  await db.query(`insert into public.escrow_hold_approvals (hold_id, action, amount_cents, refund_destination, reason, status, proposed_by)
    values ($1, 'refund', 700, 'wallet', 'Pending hold refund', 'pending', $2)`, [ehId, finA]);
  await as(finB);
  const overHoldPending = await tryq(`select public.finance_act_on_escrow_hold($1, 'refund', 400, 'Second concurrent refund', 'wallet')`, [ehId]);
  ok(/INVALID_AMOUNT/.test(overHoldPending.err ?? ''), 'finance_act_on_escrow_hold enforces completed + pending cap');

  // DS10 pending case cap check (awaiting_approval blocks exceeding charged_cents)
  await owner();
  const dsFaId = (await one(`insert into public.finance_approvals (kind, org_id, amount_cents, currency, reason, requested_by)
    values ('refund', null, $1, 'USD', 'Pending DS10 approval', $2) returning id`, [Number(soSep.total_cents) - 100, finA])).id;
  await db.query(`insert into public.dropship_cases (store_order_id, org_id, kind, merchant_choice, description, status, refund_cents, finance_approval_id)
    values ($1, $2, 'damaged', 'refund', 'Pending DS10 case', 'awaiting_approval', $3, $4)`, [soSep.id, orgXor, Number(soSep.total_cents) - 100, dsFaId]);
  const ds10CapRem = Number((await one(`select public.ds10_refund_cap($1) c`, [soSep.id])).c);
  ok(ds10CapRem === 100, `ds10_refund_cap subtracts pending awaiting_approval case (remaining=${ds10CapRem})`);

  // Pool pledge double-refund guard across differing idempotency keys
  const capPool = (await one(`select id from public.pools limit 1`)).id;
  const capPledge = (await one(`insert into public.pool_pledges (pool_id, org_id, qty, deposit_minor, currency, pay_source, status, paid_at, division_id)
    values ($1, $2, 10, 400, 'USD', 'wallet', 'paid', now(), $3) returning *`, [capPool, orgXor, (await one(`select public.division_id_of('POOL') id`)).id]));
  await db.query(`select public.post_journal('Escrow top', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 400::bigint, 'credit', 0),
    jsonb_build_object('account', escrow_account('USD'), 'debit', 0, 'credit', 400::bigint)
  ), $1, 'pools', 'pool_pledge', $2)`, [`esc-top-${stamp}`, capPledge.id]);
  await db.query(`select public.pool_refund_deposit(p.*, 'First refund', $2) from public.pool_pledges p where p.id = $1`, [capPledge.id, `plref1-${stamp}`]);
  const dupPoolRef = await tryq(`select public.pool_refund_deposit(p.*, 'Second refund diff idem', $2) from public.pool_pledges p where p.id = $1`, [capPledge.id, `plref2-${stamp}`]);
  ok(/REFUND_EXCEEDS_CAP/.test(dupPoolRef.err ?? ''), 'pool_refund_deposit blocks duplicate refund with differing idempotency key');
  await as(finB);

  // Audit report checks
  const auditReport = (await one(`select public.pricing_refund_cap_audit() r`)).r;
  ok(Array.isArray(auditReport.paths) && auditReport.paths.length >= 14
     && auditReport.paths.some((p) => p.path === 'decide_finance_approval' && /partial_bypass/.test(p.bypass_status)),
    `pricing_refund_cap_audit reports all ${auditReport.paths.length} refund paths and flags remaining bypass conditions`);

  // ── 6. (f) Disputed Rollover / Proration / Refund Rules (NULL/dormant by default) ──
  const rulesRes = (await one(`select public.get_configurable_billing_policy_rules() r`)).r;
  ok(rulesRes.disputed_rules_status === 'dormant'
     && rulesRes.subscription_proration_rule === null
     && rulesRes.subscription_downgrade_rule === null
     && rulesRes.allowance_rollover_enabled === null
     && rulesRes.rfq_fee_refund_rule === null,
    'disputed rollover/proration/refund rules default to NULL / dormant');
} catch (e) {
  failed++;
  console.error('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-billing-protections: ${failed} check(s) failed` : '\nall pv2-billing-protections checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
