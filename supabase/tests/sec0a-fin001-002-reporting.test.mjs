// Phase 0A · FIN-001 + FIN-002 (+ FIN-013 diagnostics) — Revenue duplication, omitted Pay-now B2B orders, and cc: split KPI inflation.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
//  1. FIN-001: division_report() must count each transaction EXACTLY ONCE (ex-VAT), never double-counting Dropship
//     (wallet / pay_later / protection release / reweigh / plan billing) or SaaS (wallet / card / pay_later), never
//     double-subtracting cancellations (ds_order_cancel_core), properly netting DS10 refunds (ds10_refund_execute),
//     and NOT omitting Pay-now B2B orders (Sourcing core_approve_quote + record_payment/webhook, MOQ pool settle_pool + payment).
//  2. FIN-002: admin_revenue_by_stream() must exclude internal cost-centre reclassification journals (idempotency_key like 'cc:%')
//     so Finance dashboards (/admin/finance, /office/accounts) show 1x gross revenue and 0% fake refunds while cc_report() stays intact.
//  3. FIN-013 diagnostics: DS10 claim refund (exp:refunds) reduces division_report net to 0 and keeps cc_report centres intact.
// Run: node supabase/tests/sec0a-fin001-002-reporting.test.mjs
import pg from 'pg';
import fs from 'node:fs';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]);
  await db.query('set local role authenticated');
};
const service = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
};
const rpc = async (q, p) => (await one(q, p)).r;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000312_w2_revenue_reporting_and_paylater.sql';

const mkUser = async (tag, role) => {
  const email = `sec0a-w2r-${tag}-${stamp}@example.com`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `W2R ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

try {
  await db.query('begin');

  const migPath = `supabase/migrations/${MIG}`;
  if (!process.env.SKIP_UNAPPLIED_MIGRATION && fs.existsSync(migPath)) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG])).n;
    if (!applied) {
      await db.query(fs.readFileSync(migPath, 'utf8'));
      console.log(`  (${MIG} loaded inside rolled-back txn)`);
    }
  }

  // Ensure USD platform currency & mock provider inside rolled-back txn
  await db.query(`update site_settings set value = '"USD"'::jsonb where key = 'platform_currency'`);
  await db.query(`update site_settings set value = 'true'::jsonb where key = 'wallet_enabled'`);
  await db.query(`update payment_provider_settings set enabled = (provider = 'mock'), fee_mode = 'absorb', fee_bp = 0, fee_fixed_cents = 0, priority = case when provider = 'mock' then 1 else 10 end`);

  const admin = await mkUser('admin', 'admin');
  const fin1 = await mkUser('fin1', 'finance');
  const fin2 = await mkUser('fin2', 'finance');
  const ops = await mkUser('ops', 'operations');
  const merch = await mkUser('merch');

  // Non-seed synthetic org so BOTH admin_revenue_by_stream() and division_report(..., false) see our synthetic txns
  const org = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', false) returning id`, [`W2R Test Co ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merch]);
  await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  await db.query(`insert into dropship_markets(org_id, country, locked_by_staff) values ($1, 'GB', false), ($1, 'AE', false) on conflict do nothing`, [org]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await db.query(`select set_config('octopus.allow_credit_eligible_write', 'true', true)`);
  await db.query(`update organizations set credit_eligible = true where id = $1`, [org]);
  await db.query(`select set_config('octopus.allow_credit_eligible_write', '', true)`);
  await db.query(`insert into customer_credit_terms(org_id, division_id, credit_limit_cents, net_days, status, proposed_by, approved_by, approved_at) values ($1, null, 2000000, 30, 'active', $2, $3, now())`, [org, fin1, fin2]);

  // Fund wallet with $5,000
  await db.query(`select post_journal('W2R funding', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 500000::bigint, 'credit', 0),
    jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000::bigint, 'org', $1)
  ), $2, 'topup', 'organization', $1)`, [org, `w2r-fund-${stamp}`]);

  // Helper to read division_report revenue & admin_revenue_by_stream
  const divRev = async (code, includeTest = false) => {
    await as(admin);
    const rows = await all(`select * from division_report(null, null, $1) where division_code = $2`, [includeTest, code]);
    await owner();
    return Number(rows[0]?.revenue_converted_minor ?? 0);
  };
  const streamStats = async () => {
    await as(admin);
    const rows = await all(`select stream, sum(credit_cents)::bigint cred, sum(debit_cents)::bigint deb, sum(net_cents)::bigint net from admin_revenue_by_stream(now() - interval '1 hour', now() + interval '1 hour') group by stream`);
    await owner();
    const m = {};
    for (const r of rows) m[r.stream] = { cred: Number(r.cred), deb: Number(r.deb), net: Number(r.net) };
    return m;
  };
  const totalGrossDebNet = (stats) => {
    let cred = 0, deb = 0, net = 0;
    for (const v of Object.values(stats)) { cred += v.cred; deb += v.deb; net += v.net; }
    return { cred, deb, net };
  };

  // Fixture variant for Dropship (GB zero-rated VAT so subtotal = total)
  const v1 = await one(`select v.id, v.model_no, v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id join dropship_routes r on r.product_id = p.id where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and v.pool_kind = 'public' and r.destination_country = 'GB' and r.shipping_method = 'express' and r.is_active and dropship_product_supplier_eligible(p) limit 1`);
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 30) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'W2R test stock', $3, null)`, [v1.item_id, 30 - free, defW]);

  const intakeDs = async (extId) => {
    await service();
    const r = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
      external_order_id: extId, external_order_name: '#' + extId.slice(-4),
      buyer_name: 'Alice GB', buyer_phone: '+447700000000',
      address: { name: 'Alice GB', line1: '10 Fleet St', city: 'London', postcode: 'SW1A 1AA', country: 'GB' },
      risk: 'low', shipping_method: 'express',
      lines: [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 4000 }],
    })]);
    await owner();
    return r;
  };

  // ── 1. Wallet-paid Dropship order: FIN-001 (1x in division_report) & FIN-002 (1x gross, 0 debit in admin_revenue_by_stream) ──
  const dsRev0 = await divRev('DS');
  const st0 = totalGrossDebNet(await streamStats());
  const dsWal = await intakeDs(`W2R-WAL-${stamp}`);
  await as(merch);
  const chWal = await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[dsWal.store_order_id]]);
  await owner();
  const soWal = await one(`select * from store_orders where id = $1`, [dsWal.store_order_id]);
  const dsRev1 = await divRev('DS');
  const st1 = totalGrossDebNet(await streamStats());
  const dsWalSub = Number(soWal.subtotal_cents);

  ok(chWal.charged === 1 && dsRev1 - dsRev0 === dsWalSub,
    `FIN-001a wallet-paid Dropship order adds 1x subtotal (${dsWalSub}c) to division_report DS (got +${dsRev1 - dsRev0}c)`);
  ok(st1.cred - st0.cred === dsWalSub && st1.deb - st0.deb === 0 && st1.net - st0.net === dsWalSub,
    `FIN-002 admin_revenue_by_stream excludes cc: split → gross +${st1.cred - st0.cred}c (expected ${dsWalSub}c), debit/refunds +${st1.deb - st0.deb}c (expected 0c), net +${st1.net - st0.net}c`);

  // Verify cc_report() still captures all three cost centres intact
  await as(admin);
  const ccRep = await rpc(`select cc_report(current_date, current_date) r`);
  await owner();
  const ccSum = ccRep.centres.reduce((a, x) => a + Number(x.revenue_cents), 0);
  ok(ccSum >= dsWalSub, `FIN-002b cc_report() still sees cost-centre split revenues (sum ${ccSum}c >= ${dsWalSub}c)`);

  // ── 2. Pay-later Dropship order: 1x in division_report ──
  const dsPl = await intakeDs(`W2R-PL-${stamp}`);
  await as(merch);
  await rpc(`select ds_order_charge($1::uuid[], 'pay_later') r`, [[dsPl.store_order_id]]);
  await owner();
  const soPl = await one(`select * from store_orders where id = $1`, [dsPl.store_order_id]);
  const dsRev2 = await divRev('DS');
  ok(dsRev2 - dsRev1 === Number(soPl.subtotal_cents),
    `FIN-001b pay-later Dropship order adds 1x subtotal (${soPl.subtotal_cents}c) to division_report DS (got +${dsRev2 - dsRev1}c)`);

  // ── 3. Payment-protection Dropship order: 0 while held, 1x on release ──
  const dsProt = await intakeDs(`W2R-PROT-${stamp}`);
  await as(merch);
  await rpc(`select ds_order_charge($1::uuid[], 'protection') r`, [[dsProt.store_order_id]]);
  await owner();
  const dsRevHeld = await divRev('DS');
  ok(dsRevHeld === dsRev2, `FIN-001c held Payment-protection DS order adds 0c before release (got +${dsRevHeld - dsRev2}c)`);

  const holdProt = await one(`select id, amount_cents from escrow_holds where store_order_id = $1`, [dsProt.store_order_id]);
  await service();
  await rpc(`select execute_escrow_action_internal($1, 'release', $2, 'W2R test release', $3, 'wallet') r`, [holdProt.id, holdProt.amount_cents, admin]);
  await owner();
  const soProt = await one(`select * from store_orders where id = $1`, [dsProt.store_order_id]);
  const dsRevRel = await divRev('DS');
  ok(dsRevRel - dsRevHeld === Number(soProt.subtotal_cents),
    `FIN-001d released Payment-protection DS order adds 1x subtotal (${soProt.subtotal_cents}c) to division_report DS (got +${dsRevRel - dsRevHeld}c)`);

  // ── 4. Pre-pack cancel (ds_order_cancel) vs DS10 claim refund (ds10_refund_execute) ──
  // 4a. Cancel dsWal before packing -> must subtract 1x, leaving dsRevRel - dsWalSub
  await as(merch);
  const canWal = await rpc(`select ds_order_cancel($1, 'W2R cancel test') r`, [dsWal.store_order_id]);
  await owner();
  const dsRevAfterCancel = await divRev('DS');
  ok(canWal.accepted === true && dsRevAfterCancel === dsRevRel - dsWalSub,
    `FIN-001e pre-pack ds_order_cancel subtracts 1x (${dsWalSub}c), not 2x (got delta ${dsRevAfterCancel - dsRevRel}c)`);

  // 4b. DS10 claim refund on dsPl (mark handed_over -> open claim -> refund in full) -> net contribution of dsPl must equal 0 (dsRevAfterDs10 === dsRev1 - dsWalSub)
  await db.query(`update store_orders set staff_stage = 'handed_over' where id = $1`, [dsPl.store_order_id]);
  await as(merch);
  const ds10Case = await rpc(`select ds10_claim_open($1, 'lost', 'refund', 'Parcel lost in transit.', '{}') r`, [dsPl.store_order_id]);
  await as(admin);
  await rpc(`select ds10_case_refund($1, $2, 'Approved full claim') r`, [ds10Case.id, Number(soPl.total_cents)]);
  await owner();
  const dsRevAfterDs10 = await divRev('DS');
  const expRefBal = Number((await one(`select coalesce(sum(le.debit_cents - le.credit_cents), 0)::bigint n from ledger_entries le join ledger_accounts la on la.id = le.account_id join journals j on j.id = le.journal_id where la.code = 'exp:refunds' and not j.is_seed`)).n);
  await as(admin);
  const ccAfterDs10 = await rpc(`select cc_report(current_date, current_date) r`);
  await owner();
  const otherExpRef = Number((ccAfterDs10.other ?? []).find((x) => x.code === 'exp:refunds')?.amount_cents ?? 0);
  ok(dsRevAfterDs10 === dsRevAfterCancel - Number(soPl.subtotal_cents) && dsRevAfterDs10 === dsRev0 + Number(soProt.subtotal_cents) && expRefBal >= Number(soPl.subtotal_cents) && otherExpRef >= Number(soPl.subtotal_cents),
    `FIN-001f + FIN-013 ds10_refund_execute leaves 0 phantom revenue on refunded DS order (delta ${dsRevAfterDs10 - dsRevAfterCancel}c, net DS +${dsRevAfterDs10 - dsRev0}c, exp:refunds=${expRefBal}c, cc_report.other exp:refunds=${otherExpRef}c)`);

  // 4c. Dropship sample order + Aggregator Pay-now Dropship order (neither has commercial_invoice yet -> must still count 1x!)
  await as(merch);
  const smpRes = await rpc(`select create_dropship_sample_order($1, 1, 'GB', 'express', 'Alice GB', '+447700000000', '{"line1":"10 Fleet St","city":"London","postcode":"SW1A 1AA","country":"GB"}'::jsonb, $2, 'DDP', false) r`, [v1.id, `w2r-smp-${stamp}`]);
  const dsAgg = await intakeDs(`W2R-AGG-${stamp}`);
  const soAgg = await one(`select * from store_orders where id = $1`, [dsAgg.store_order_id]);
  await as(merch);
  const chkDsAgg = await rpc(`select create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'card', 'mock', false, $4) r`, [org, soAgg.id, soAgg.total_cents, `w2r-dsagg-${stamp}`]);
  await service();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_w2r_dsagg') r`, [`evt-dsagg-${stamp}`, chkDsAgg.checkout_id, soAgg.total_cents]);
  await owner();
  const dsRevAfterSmpAgg = await divRev('DS');
  ok(smpRes.ok && dsRevAfterSmpAgg - dsRevAfterDs10 === Number(smpRes.subtotal_cents) + Number(soAgg.subtotal_cents),
    `FIN-001l DS sample (${smpRes.subtotal_cents}c) + aggregator pay_now (${soAgg.subtotal_cents}c) count 1x in division_report DS (got +${dsRevAfterSmpAgg - dsRevAfterDs10}c)`);

  // ── 5. SaaS subscriptions (wallet, card webhook, pay_later) -> 1x each in division_report SRC ──
  await db.query(`insert into saas_plans (code, name, service, division_id, billing_interval, price_cents, active, is_test)
    values ('w2r_saas_test', 'W2R SaaS Test', 'dropship', division_id_of('SRC'), 'monthly', 2900, true, false)
    on conflict (code) do update set price_cents = 2900, active = true, is_test = false`);
  const srcRev0 = await divRev('SRC');
  await as(merch);
  await rpc(`select subscribe_saas_plan($1, 'w2r_saas_test', 'pay_now', 'wallet', $2) r`, [org, `w2r-saas-wal-${stamp}`]);
  const chkSaas = await rpc(`select subscribe_saas_plan($1, 'w2r_saas_test', 'pay_now', 'card', $2) r`, [org, `w2r-saas-chk-${stamp}`]);
  await service();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, 2900, 'USD', 'pay_w2r_saas') r`, [`evt-saas-${stamp}`, chkSaas.checkout_id]);
  await as(merch);
  await rpc(`select subscribe_saas_plan($1, 'w2r_saas_test', 'pay_later', 'card', $2) r`, [org, `w2r-saas-pl-${stamp}`]);
  await owner();
  const srcRevAfterSaas = await divRev('SRC');
  ok(srcRevAfterSaas - srcRev0 === 2900 * 3,
    `FIN-001g 3 SaaS plans (wallet + card + pay_later × 2900c) add exactly 8700c to division_report SRC (got +${srcRevAfterSaas - srcRev0}c)`);

  // ── 6. Pay-now B2B Sourcing order (core_approve_quote + record_payment, NO transition to balance_pending) ──
  const sup = await one(`select id from suppliers where archived_at is null order by code limit 1`);
  const rfqId = (await one(`insert into rfqs(org_id, division_id, title, quantity, status, is_seed) values ($1, division_id_of('SRC'), 'W2R Sourcing RFQ', 10, 'quoting', false) returning id`, [org])).id;
  const quoteId = (await one(`insert into quotes(code, rfq_id, supplier_id, unit_price_cents, quantity, shipping_cents, incoterm, lead_time_days, valid_until, currency, status) values ($1, $2, $3, 1000, 10, 0, 'FOB', 7, now() + interval '7 days', 'USD', 'sent') returning id`, [`Q-W2R-${stamp}`, rfqId, sup.id])).id;
  await db.query(`update site_settings set value = '100'::jsonb where key = 'deposit_pct'`);
  await as(merch);
  const srcApproved = await rpc(`select approve_quote($1) r`, [quoteId]);
  await owner();
  const srcRevAfterQuote = await divRev('SRC');
  ok(srcRevAfterQuote === srcRevAfterSaas,
    `FIN-001h unpaid B2B quote approval (pi:) stays in pipeline, adds 0c to division_report SRC (got +${srcRevAfterQuote - srcRevAfterSaas}c)`);

  await as(fin1);
  await db.query(`select record_payment($1, 10000, 'bank_transfer', $2)`, [srcApproved.order_id, `W2R-BANK-${stamp}`]);
  await owner();
  const srcRevAfterPay = await divRev('SRC');
  ok(srcRevAfterPay - srcRevAfterQuote === 10000,
    `FIN-001i Pay-now B2B Sourcing order (100% paid via record_payment) adds 10000c to division_report SRC (got +${srcRevAfterPay - srcRevAfterQuote}c)`);

  // ── 7. Pay-now MOQ Pool order (settle_pool + confirm_aggregator_webhook) ──
  const poolRev0 = await divRev('POOL');
  const poolProd = (await one(`insert into products(external_id, division_id, slug, title, supplier_id, status, moq, incoterm, unit, currency, is_seed)
    values ($1, division_id_of('POOL'), $2, 'W2R Pool Prod', $3, 'live', 10, 'FOB', 'pcs', 'USD', false) returning id`, [`W2R-EXT-${stamp}`, `w2r-pool-${stamp}`, sup.id])).id;
  await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 10, 1000, 'USD')`, [poolProd]);
  const poolId = (await one(`insert into pools(code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed)
    values ($1, $2, $3, division_id_of('POOL'), 'open', 10, 10, 5, 10, now() + interval '5 days', 1000, 'USD', 30, false) returning id`, [`W2R-P-${stamp.slice(-4)}`, poolProd, sup.id])).id;
  const pledgeId = (await one(`insert into pool_pledges(pool_id, org_id, division_id, qty, deposit_minor, currency, pay_source, status, is_seed)
    values ($1, $2, division_id_of('POOL'), 10, 3000, 'USD', 'card', 'paid', false) returning id`, [poolId, org])).id;
  await db.query(`select post_journal('W2R pool escrow', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 3000, 'credit', 0),
    jsonb_build_object('account', escrow_account('USD'), 'debit', 0, 'credit', 3000)
  ), $1, 'pools', 'pool', $2)`, [`w2r-pool-esc-${stamp}`, poolId]);
  await service();
  await rpc(`select settle_pool($1) r`, [poolId]);
  await owner();
  const poolOrd = await one(`select id, total_cents, paid_cents from orders where pool_pledge_id = $1`, [pledgeId]);
  const poolRevAfterSettle = await divRev('POOL');
  ok(poolRevAfterSettle === poolRev0,
    `FIN-001j settled MOQ pool order before balance payment adds 0c to division_report POOL (got +${poolRevAfterSettle - poolRev0}c)`);

  await as(merch);
  const poolChk = await rpc(`select create_payment_checkout($1, 'pools', 'pay_now', 'order', $2, 7000, 'USD', 'card', 'mock', false, $3) r`, [org, poolOrd.id, `w2r-pool-chk-${stamp}`]);
  await service();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, 7000, 'USD', 'pay_w2r_pool') r`, [`evt-pool-${stamp}`, poolChk.checkout_id]);
  await owner();
  const poolRevAfterPay = await divRev('POOL');
  ok(poolRevAfterPay - poolRevAfterSettle === 10000,
    `FIN-001k paid MOQ pool order adds 10000c to division_report POOL (got +${poolRevAfterPay - poolRevAfterSettle}c)`);

  // Ledger must remain balanced across all synthetic operations
  const diff = Number((await one(`select coalesce(sum(debit_cents - credit_cents), 0) d from ledger_entries`)).d);
  ok(diff === 0, `Double-entry ledger remains balanced (diff = ${diff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-fin001-002-reporting: ${failed} check(s) failed` : '\nsec0a-fin001-002-reporting: all passed');
process.exit(failed ? 1 : 0);
