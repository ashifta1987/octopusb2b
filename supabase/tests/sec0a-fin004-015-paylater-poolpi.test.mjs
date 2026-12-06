// Phase 0A · FIN-004 + FIN-015 — poolpi: double-booking on MOQ pool orders and Pay-later lifecycle gaps.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
//  1. FIN-004a: Settled MOQ pool order (poolpi:) paid online via confirm_aggregator_webhook must credit ar:<org>
//     (not revenue+VAT again!), leaving ar:<org> at 0, rev:orders at 1x, vat:output at 1x.
//  2. FIN-004b: Settled MOQ pool order (poolpi:) on Pay later shipped via trg_orders_pay_later must issue ONE OCT-POOL-
//     invoice and NOT post duplicate paylater-ar: revenue+VAT.
//  3. FIN-015a: B2B order jumping directly to 'delivered' (skipping 'shipped') must still trigger issue_pay_later_shipment_invoice().
//  4. FIN-015b: Dropship pay-later via ds_order_charge_core when pay_later_invoice_trigger='order_confirmation' must issue
//     EXACTLY ONE OCT-DS- invoice and ONE rev:dropship journal (not 2x).
//  5. FIN-015c: Direct checkout_pay_later(..., 'dropship', 'dropship_order', ...) must NOT leave store_orders unpaid or
//     credit_reservations orphaned; it marks store_orders paid, issues OCT-DS-, and updates dropship_order_intake.
//  6. FIN-015d: cancel_store_order releases any open 'reserved' credit_reservations on dropship_order.
//  7. Grants check (Migration 278 rule) on created/replaced helpers.
// Run: node supabase/tests/sec0a-fin004-015-paylater-poolpi.test.mjs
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
  const email = `sec0a-w2p-${tag}-${stamp}@example.com`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `W2P ${tag}`, email]);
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

  // Explicitly opt AE-SANFORD into charges_vat inside rolled-back tx so AE MOQ pool tests keep exercising vat:output double-booking checks
  if ((await one(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = 'legal_entities' and column_name = 'charges_vat'`)).n > 0) {
    await db.query(`update public.legal_entities set charges_vat = true where code = 'AE-SANFORD'`);
  }
  await db.query(`update site_settings set value = '"USD"'::jsonb where key = 'platform_currency'`);
  await db.query(`update payment_provider_settings set enabled = (provider = 'mock'), fee_mode = 'absorb', fee_bp = 0, fee_fixed_cents = 0, priority = case when provider = 'mock' then 1 else 10 end`);

  const admin = await mkUser('admin', 'admin');
  const fin1 = await mkUser('fin1', 'finance');
  const fin2 = await mkUser('fin2', 'finance');
  const merch = await mkUser('merch');

  // Use AE org so UAE 5% VAT is active on MOQ pools too -> tests both revenue AND vat:output double-booking!
  const org = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`W2P UAE Co ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merch]);
  await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  await db.query(`insert into dropship_markets(org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [org]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await db.query(`select set_config('octopus.allow_credit_eligible_write', 'true', true)`);
  await db.query(`update organizations set credit_eligible = true where id = $1`, [org]);
  await db.query(`select set_config('octopus.allow_credit_eligible_write', '', true)`);
  await db.query(`insert into customer_credit_terms(org_id, division_id, credit_limit_cents, net_days, status, proposed_by, approved_by, approved_at) values ($1, null, 2000000, 30, 'active', $2, $3, now())`, [org, fin1, fin2]);

  const acctBal = async (codePrefix, orgId = null) => Number((await one(`
    select coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint n
      from ledger_entries le join ledger_accounts la on la.id = le.account_id
     where la.code = $1 and ($2::uuid is null or le.org_id = $2)
  `, [codePrefix, orgId])).n);
  const arBal = async (orgId) => -(await acctBal(`ar:${orgId}`));

  const sup = await one(`select id from suppliers where archived_at is null order by code limit 1`);
  const poolProd = (await one(`insert into products(external_id, division_id, slug, title, supplier_id, status, moq, incoterm, unit, currency, is_seed)
    values ($1, division_id_of('POOL'), $2, 'W2P Pool Prod', $3, 'live', 10, 'FOB', 'pcs', 'USD', true) returning id`, [`W2P-EXT-${stamp}`, `w2p-pool-${stamp}`, sup.id])).id;
  await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 10, 1000, 'USD')`, [poolProd]);

  // ── 1. FIN-004a: Settled MOQ pool order paid online via confirm_aggregator_webhook ──
  const pool1 = (await one(`insert into pools(code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed)
    values ($1, $2, $3, division_id_of('POOL'), 'open', 10, 10, 5, 10, now() + interval '5 days', 1000, 'USD', 30, true) returning id`, [`W2P-1-${stamp.slice(-4)}`, poolProd, sup.id])).id;
  const pledge1 = (await one(`insert into pool_pledges(pool_id, org_id, division_id, qty, deposit_minor, currency, pay_source, status, is_seed)
    values ($1, $2, division_id_of('POOL'), 10, 3000, 'USD', 'card', 'paid', true) returning id`, [pool1, org])).id;
  await db.query(`select post_journal('W2P pool1 escrow', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 3000, 'credit', 0),
    jsonb_build_object('account', escrow_account('USD'), 'debit', 0, 'credit', 3000)
  ), $1, 'pools', 'pool', $2)`, [`w2p-esc1-${stamp}`, pool1]);

  const arBefore1 = await arBal(org);
  const revBefore1 = await acctBal('rev:orders');
  const vatBefore1 = await acctBal('vat:output');
  await service();
  await rpc(`select settle_pool($1) r`, [pool1]);
  await owner();
  const pOrd1 = await one(`select id, subtotal_cents, vat_cents, total_cents, paid_cents from orders where pool_pledge_id = $1`, [pledge1]);
  const balDue1 = Number(pOrd1.total_cents) - Number(pOrd1.paid_cents);

  await as(merch);
  const pChk1 = await rpc(`select create_payment_checkout($1, 'pools', 'pay_now', 'order', $2, $3, 'USD', 'card', 'mock', false, $4) r`, [org, pOrd1.id, balDue1, `w2p-chk1-${stamp}`]);
  await service();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_w2p_1') r`, [`evt-w2p-1-${stamp}`, pChk1.checkout_id, balDue1]);
  await owner();

  const arDelta1 = (await arBal(org)) - arBefore1;
  const revDelta1 = (await acctBal('rev:orders')) - revBefore1;
  const vatDelta1 = (await acctBal('vat:output')) - vatBefore1;
  ok(arDelta1 === 0 && revDelta1 === Number(pOrd1.subtotal_cents) && vatDelta1 === Number(pOrd1.vat_cents),
    `FIN-004a pool order online balance payment: ar:<org> delta = ${arDelta1}c (expected 0), rev:orders = +${revDelta1}c (expected ${pOrd1.subtotal_cents}), vat:output = +${vatDelta1}c (expected ${pOrd1.vat_cents})`);

  // ── 2. FIN-004b: Settled MOQ pool order on Pay later -> shipped (issue_pay_later_shipment_invoice) ──
  const pool2 = (await one(`insert into pools(code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed)
    values ($1, $2, $3, division_id_of('POOL'), 'open', 10, 10, 5, 10, now() + interval '5 days', 1000, 'USD', 30, true) returning id`, [`W2P-2-${stamp.slice(-4)}`, poolProd, sup.id])).id;
  const pledge2 = (await one(`insert into pool_pledges(pool_id, org_id, division_id, qty, deposit_minor, currency, pay_source, status, is_seed)
    values ($1, $2, division_id_of('POOL'), 10, 3000, 'USD', 'card', 'paid', true) returning id`, [pool2, org])).id;
  await db.query(`select post_journal('W2P pool2 escrow', jsonb_build_array(
    jsonb_build_object('account', cash_account('USD'), 'debit', 3000, 'credit', 0),
    jsonb_build_object('account', escrow_account('USD'), 'debit', 0, 'credit', 3000)
  ), $1, 'pools', 'pool', $2)`, [`w2p-esc2-${stamp}`, pool2]);

  const arBefore2 = await arBal(org);
  const revBefore2 = await acctBal('rev:orders');
  const vatBefore2 = await acctBal('vat:output');
  await service();
  await rpc(`select settle_pool($1) r`, [pool2]);
  await owner();
  const pOrd2 = await one(`select id, subtotal_cents, vat_cents, total_cents, paid_cents from orders where pool_pledge_id = $1`, [pledge2]);
  const balDue2 = Number(pOrd2.total_cents) - Number(pOrd2.paid_cents);

  await as(merch);
  const plPoolRes = await rpc(`select checkout_pay_later($1, 'pools', 'order', $2, $3, 'USD', $4) r`, [org, pOrd2.id, balDue2, `w2p-pl-pool-${stamp}`]);
  await owner();
  await db.query(`update orders set status = 'shipped' where id = $1`, [pOrd2.id]);

  const arDelta2 = (await arBal(org)) - arBefore2;
  const revDelta2 = (await acctBal('rev:orders')) - revBefore2;
  const vatDelta2 = (await acctBal('vat:output')) - vatBefore2;
  const poolInv = await one(`select number, doc_type from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [pOrd2.id]);
  const poolResv = await one(`select status, invoice_id from credit_reservations where id = $1`, [plPoolRes.reservation_id]);
  ok(poolInv && /^OCT-POOL-/.test(poolInv.number) && poolResv.status === 'invoiced'
     && arDelta2 === balDue2 && revDelta2 === Number(pOrd2.subtotal_cents) && vatDelta2 === Number(pOrd2.vat_cents),
    `FIN-004b pool order Pay-later shipment (${poolInv?.number}): ar:<org> delta = ${arDelta2}c (expected ${balDue2}), rev:orders = +${revDelta2}c (expected ${pOrd2.subtotal_cents}), vat:output = +${vatDelta2}c (expected ${pOrd2.vat_cents})`);

  // ── 3. FIN-015a: B2B order jumping directly to 'delivered' (skipping 'shipped') still triggers Pay-later invoice ──
  const srcOrd = (await one(`insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, subtotal_cents, vat_rate_bp, vat_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
    values ($1, division_id_of('SRC'), 'W2P Direct Delivered Order', 'in_production', 10, 5000, 0, 50000, 500, 2500, 52500, 52500, 0, 100, 'USD', true) returning id`, [org])).id;
  await as(merch);
  const plDirect = await rpc(`select checkout_pay_later($1, 'sourcing', 'order', $2, 52500, 'USD', $3) r`, [org, srcOrd, `w2p-direct-del-${stamp}`]);
  await owner();
  await db.query(`update orders set status = 'delivered' where id = $1`, [srcOrd]);
  const directInv = await one(`select number from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [srcOrd]);
  const directResv = await one(`select status, invoice_id from credit_reservations where id = $1`, [plDirect.reservation_id]);
  ok(Boolean(directInv?.number) && directResv.status === 'invoiced' && directResv.invoice_id,
    `FIN-015a order jumping directly to delivered triggers Pay-later invoice (${directInv?.number})`);

  // ── 4. FIN-015b: Dropship Pay-later via ds_order_charge_core when trigger = 'order_confirmation' does NOT double-book ──
  const v1 = await one(`select v.id, v.model_no, v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id join dropship_routes r on r.product_id = p.id where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and v.pool_kind = 'public' and r.destination_country = 'AE' and r.shipping_method = 'standard' and r.is_active and dropship_product_supplier_eligible(p) limit 1`);
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'W2P test stock', $3, null)`, [v1.item_id, 20 - free, defW]);

  const intakeAe = async (extId) => {
    await service();
    const r = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
      external_order_id: extId, external_order_name: '#' + extId.slice(-4),
      buyer_name: 'Omar AE', buyer_phone: '+971500000000',
      address: { name: 'Omar AE', line1: '1 Marina', city: 'Dubai', country: 'AE' },
      risk: 'low', shipping_method: 'standard',
      lines: [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 4000 }],
    })]);
    await owner();
    return r;
  };

  await db.query(`update payment_option_settings set pay_later_invoice_trigger = 'order_confirmation' where service = 'dropship' and option = 'pay_later'`);
  const ds1 = await intakeAe(`W2P-OC-${stamp}`);
  const invCountBefore1 = Number((await one(`select count(*)::int n from documents where org_id = $1 and doc_type = 'commercial_invoice'`, [org])).n);
  const dsRevBefore = await acctBal('rev:dropship') + await acctBal('rev:dropship:goods') + await acctBal('rev:warehouse:pickpack') + await acctBal('rev:warehouse:packaging') + await acctBal('rev:shipping:partner');
  const dsVatBefore = await acctBal('vat:output');
  await as(merch);
  await rpc(`select ds_order_charge($1::uuid[], 'pay_later') r`, [[ds1.store_order_id]]);
  await owner();
  const so1 = await one(`select * from store_orders where id = $1`, [ds1.store_order_id]);
  const invCountAfter1 = Number((await one(`select count(*)::int n from documents where org_id = $1 and doc_type = 'commercial_invoice'`, [org])).n);
  const dsRevAfter = await acctBal('rev:dropship') + await acctBal('rev:dropship:goods') + await acctBal('rev:warehouse:pickpack') + await acctBal('rev:warehouse:packaging') + await acctBal('rev:shipping:partner');
  const dsVatAfter = await acctBal('vat:output');
  ok(invCountAfter1 - invCountBefore1 === 1 && dsRevAfter - dsRevBefore === Number(so1.subtotal_cents) && dsVatAfter - dsVatBefore === Number(so1.vat_cents),
    `FIN-015b ds_order_charge('pay_later') with order_confirmation trigger: 1 invoice (got ${invCountAfter1 - invCountBefore1}), 1x rev (+${dsRevAfter - dsRevBefore}c vs ${so1.subtotal_cents}), 1x vat (+${dsVatAfter - dsVatBefore}c vs ${so1.vat_cents})`);

  // Restore dropship trigger back to 'shipment' for test 5
  await db.query(`update payment_option_settings set pay_later_invoice_trigger = 'shipment' where service = 'dropship' and option = 'pay_later'`);

  // ── 5. FIN-015c: Direct checkout_pay_later(..., 'dropship', 'dropship_order', ...) must mark paid, invoice & update intake ──
  const ds2 = await intakeAe(`W2P-DIR-${stamp}`);
  const so2Before = await one(`select * from store_orders where id = $1`, [ds2.store_order_id]);
  await as(merch);
  const directDsPl = await rpc(`select checkout_pay_later($1, 'dropship', 'dropship_order', $2, $3, 'USD', $4) r`, [org, ds2.store_order_id, so2Before.total_cents, `paylater:dropship_order:${ds2.store_order_id}:${so2Before.total_cents}`]);
  await owner();
  const so2After = await one(`select so.payment_state, x.payment_option, x.invoice_id, x.charged_cents from store_orders so left join dropship_order_intake x on x.store_order_id = so.id where so.id = $1`, [ds2.store_order_id]);
  const resv2 = await one(`select status, invoice_id from credit_reservations where target_type = 'dropship_order' and target_id = $1`, [ds2.store_order_id]);
  ok(so2After.payment_state === 'paid' && so2After.payment_option === 'pay_later' && Boolean(so2After.invoice_id) && Number(so2After.charged_cents) === Number(so2Before.total_cents)
     && resv2?.status === 'invoiced' && resv2?.invoice_id === so2After.invoice_id && Boolean(directDsPl.invoice_id),
    `FIN-015c direct checkout_pay_later on dropship_order marks store_orders paid, populates intake & issues OCT-DS invoice (${directDsPl.invoice_number})`);

  // ── 6. FIN-015d/e: cancel_store_order + ds_order_expire_due release open 'reserved' credit_reservations on dropship_order ──
  const ds3 = await intakeAe(`W2P-CAN-${stamp}`);
  const termsRow = await one(`select id from customer_credit_terms where org_id = $1 and status = 'active' limit 1`, [org]);
  const resvOpenId = (await one(`insert into credit_reservations(org_id, division_id, credit_terms_id, service, target_type, target_id, amount_cents, currency, net_days, invoice_trigger, status, idempotency_key)
    values ($1, division_id_of('DS'), $2, 'dropship', 'dropship_order', $3, 5000, 'USD', 30, 'shipment', 'reserved', $4) returning id`, [org, termsRow.id, ds3.store_order_id, `w2p-resv-can-${stamp}`])).id;
  await as(merch);
  await rpc(`select cancel_store_order($1, 'W2P cancel release') r`, [ds3.store_order_id]);
  await owner();
  const resvAfterCan = await one(`select status, released_at from credit_reservations where id = $1`, [resvOpenId]);
  ok(resvAfterCan.status === 'released' && Boolean(resvAfterCan.released_at),
    `FIN-015d cancel_store_order releases open reserved credit_reservation (status = ${resvAfterCan.status})`);

  const ds4 = await intakeAe(`W2P-EXP-${stamp}`);
  const resvExpId = (await one(`insert into credit_reservations(org_id, division_id, credit_terms_id, service, target_type, target_id, amount_cents, currency, net_days, invoice_trigger, status, idempotency_key)
    values ($1, division_id_of('DS'), $2, 'dropship', 'dropship_order', $3, 5000, 'USD', 30, 'shipment', 'reserved', $4) returning id`, [org, termsRow.id, ds4.store_order_id, `w2p-resv-exp-${stamp}`])).id;
  await db.query(`update dropship_order_intake set payment_due_at = now() - interval '1 minute' where store_order_id = $1`, [ds4.store_order_id]);
  await service();
  await db.query(`select ds_order_expire_due()`);
  await owner();
  const resvAfterExp = await one(`select status, released_at from credit_reservations where id = $1`, [resvExpId]);
  ok(resvAfterExp.status === 'released' && Boolean(resvAfterExp.released_at),
    `FIN-015e ds_order_expire_due releases open reserved credit_reservation (status = ${resvAfterExp.status})`);

  // ── 7. FIN-015f: checkout_pay_later on B2B order when trigger='order_confirmation' handles missing AR without double-invoicing ──
  await db.query(`update payment_option_settings set pay_later_invoice_trigger = 'order_confirmation' where service = 'sourcing' and option = 'pay_later'`);
  const srcOrdOc = (await one(`insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, subtotal_cents, vat_rate_bp, vat_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
    values ($1, division_id_of('SRC'), 'W2P OC B2B Order', 'pi_issued', 10, 1000, 0, 10000, 500, 500, 10500, 10500, 0, 100, 'USD', true) returning id`, [org])).id;
  const srcRevBeforeOc = await acctBal('rev:orders');
  await as(merch);
  const plOc = await rpc(`select checkout_pay_later($1, 'sourcing', 'order', $2, 10500, 'USD', $3) r`, [org, srcOrdOc, `w2p-src-oc-${stamp}`]);
  await owner();
  const srcRevAfterOc = (await acctBal('rev:orders')) - srcRevBeforeOc;
  const srcInvsOc = await all(`select id from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [srcOrdOc]);
  ok(Boolean(plOc.invoice_id) && srcInvsOc.length === 1 && srcRevAfterOc === 10000,
    `FIN-015f B2B order with order_confirmation trigger (no prior pi:) posts 1x AR/rev (+${srcRevAfterOc}c vs 10000) and 1 invoice (got ${srcInvsOc.length})`);
  await db.query(`update payment_option_settings set pay_later_invoice_trigger = 'shipment' where service = 'sourcing' and option = 'pay_later'`);

  // ── 7. Grants check (Migration 278 rule) ──
  for (const fn of ['issue_pay_later_shipment_invoice(uuid)', 'confirm_aggregator_webhook(text,text,text,uuid,bigint,text,text,text,text,jsonb)', 'trg_orders_pay_later_lifecycle()', 'ds_order_charge_core(uuid,text,text)']) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${fn}`]);
    ok(!g.a && !g.u && g.s, `Grant ${fn}: anon=${g.a}, auth=${g.u}, service=${g.s} (expected false/false/true)`);
  }
  const oar = await one(`select to_regprocedure('public.order_ar_posted(uuid)') p`);
  if (oar.p) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, ['public.order_ar_posted(uuid)']);
    ok(!g.a && !g.u && g.s, `Grant order_ar_posted(uuid): anon=${g.a}, auth=${g.u}, service=${g.s} (expected false/false/true)`);
  } else {
    ok(false, 'Grant order_ar_posted(uuid): helper does not exist yet');
  }

  const diff = Number((await one(`select coalesce(sum(debit_cents - credit_cents), 0) d from ledger_entries`)).d);
  ok(diff === 0, `Double-entry ledger remains balanced (diff = ${diff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-fin004-015-paylater-poolpi: ${failed} check(s) failed` : '\nsec0a-fin004-015-paylater-poolpi: all passed');
process.exit(failed ? 1 : 0);
