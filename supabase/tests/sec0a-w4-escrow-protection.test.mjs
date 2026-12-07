// Phase 0A · W4 (FIN-003, SRC-002, FIN-018) — Escrow release/refund GL, Sourcing Protection balance flow, DS10 partial escrow refunds.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-w4-escrow-protection.test.mjs
// Optional (before fix): SKIP_MIGRATION=1 node supabase/tests/sec0a-w4-escrow-protection.test.mjs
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
const service = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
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
const acctNetCredit = async (code) => {
  const r = await one(
    `select coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint net
       from ledger_entries le join ledger_accounts la on la.id = le.account_id
      where la.code = $1`,
    [code],
  );
  return Number(r.net);
};
const orgArBal = async (orgId) => {
  const r = await one(
    `select coalesce(sum(le.debit_cents - le.credit_cents), 0)::bigint net
       from ledger_entries le join ledger_accounts la on la.id = le.account_id
      where la.code = acct_code('ar:' || $1::text, 'USD') and la.org_id = $1::uuid`,
    [orgId],
  );
  return Number(r.net);
};

const MIG_FILE = '20261101000314_w4_refunds_escrow_wallet.sql';
const MIG_PATH = `supabase/migrations/${MIG_FILE}`;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const mkUser = async (tag, role = null, divs = []) => {
  const email = `w4-esc-${tag}-${stamp}@example.com`;
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
       returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `W4 ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  for (const [d, r] of divs) {
    await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), $3) on conflict do nothing`, [id, d, r]);
  }
  return id;
};

try {
  await db.query('begin');
  if (!process.env.SKIP_MIGRATION && fs.existsSync(MIG_PATH)) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_FILE])).n;
    if (applied === 0) {
      await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
    }
  }
  // Explicitly opt AE-SANFORD into charges_vat inside rolled-back tx to keep testing FIN-003(c) 5% VAT path
  if ((await one(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = 'legal_entities' and column_name = 'charges_vat'`)).n > 0) {
    await db.query(`update public.legal_entities set charges_vat = true where code = 'AE-SANFORD'`);
  }

  const custAE = await mkUser('custae');
  const custUS = await mkUser('custus');
  const fin1 = await mkUser('fin1', 'finance');
  const fin2 = await mkUser('fin2', 'finance');
  const admin = await mkUser('adm', 'admin');
  const ops = await mkUser('ops', 'operations', [['SRC', 'staff'], ['DS', 'staff'], ['POOL', 'staff']]);

  // Org in AE (tests UAE 5% VAT path too) and Org in US (zero-rated)
  const orgAE = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('W4 Escrow AE', 'AE', 'verified', true) returning id`)).id;
  const orgUS = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('W4 Escrow US', 'US', 'verified', true) returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgAE, custAE, orgUS, custUS]);

  // Fund wallets with real cash
  for (const org of [orgAE, orgUS]) {
    await db.query(
      `select post_journal('W4 escrow fund', jsonb_build_array(
         jsonb_build_object('account', cash_account('USD'), 'debit', 1000000::bigint, 'credit', 0),
         jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 1000000::bigint, 'org', $1::text)
       ), $2, 'topup', 'organization', $1)`,
      [org, `w4-fund-${org}-${stamp}`],
    );
  }
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`update payment_option_settings set enabled = true where option = 'payment_protection' and service in ('sourcing', 'dropship', 'pools')`);
  await db.query(`update site_settings set value = '30'::jsonb where key = 'deposit_pct'`);
  await db.query(`update site_settings set value = '30'::jsonb where key = 'quote_validity_days'`);

  const sup = await one(`select id from suppliers where verified and archived_at is null limit 1`)
    ?? await one(`insert into suppliers(name, country, verified) values ('W4 Escrow Sup', 'CN', true) returning id`);
  const cat = await one(`select id from categories limit 1`);
  const prod = await one(
    `insert into products(supplier_id, category_id, title, slug, moq, incoterm, status)
     values ($1, $2, 'W4 Escrow Widget', $3, 10, 'DDP', 'live') returning id`,
    [sup.id, cat.id, `w4-escrow-${stamp}`],
  );
  const terms = await one(`select id from terms_versions where status = 'published' and kind = 'general' order by published_at desc limit 1`);

  // ── 1. FIN-003(a): Non-DS hold WITHOUT prior pi:/doc-ar: released must credit rev:* + vat:output, NOT negative AR ──
  const ordNoPi = (await one(
    `insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
     values ($1, division_id_of('SRC'), 'W4 No-PI Order', 'pi_issued', 10, 10000, 0, 100000, 500, 5000, 'UAE VAT (5%)', 105000, 105000, 0, 100, 'USD', true)
     returning id`,
    [orgAE],
  )).id;
  await as(custAE, 'aal1');
  const hNoPi = (await one(`select (pay_with_protection_wallet('sourcing', 'order', $1, 105000, 'USD', $2) ->> 'hold_id')::uuid id`, [ordNoPi, `w4-nopi-${stamp}`])).id;
  await owner();
  const vatBeforeNoPi = await acctNetCredit('vat:output');
  const revBeforeNoPi = await acctNetCredit('rev:orders');
  const arBeforeNoPi = await orgArBal(orgAE);
  await db.query(`select execute_escrow_action_internal($1, 'release', 105000, 'Full release test', $2, 'wallet')`, [hNoPi, fin1]);

  const arDeltaNoPi = (await orgArBal(orgAE)) - arBeforeNoPi;
  const revAfterNoPi = await acctNetCredit('rev:orders');
  const vatAfterNoPi = await acctNetCredit('vat:output');
  ok(
    arDeltaNoPi === 0 && revAfterNoPi - revBeforeNoPi === 100000 && vatAfterNoPi - vatBeforeNoPi === 5000,
    `FIN-003(a) non-DS hold without pi: release leaves ar delta=0 (${arDeltaNoPi}), rev:orders +100000 (${revAfterNoPi - revBeforeNoPi}), vat:output +5000 (${vatAfterNoPi - vatBeforeNoPi})`,
  );

  // ── 2. FIN-003(b): partial_release must NOT issue a full-amount commercial_invoice prematurely ──
  const ordPart = (await one(
    `insert into orders(org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
     values ($1, division_id_of('SRC'), 'W4 Partial Release Order', 'pi_issued', 10, 5000, 0, 50000, 0, 0, 'Zero-rated export', 50000, 50000, 0, 100, 'USD', true)
     returning id`,
    [orgUS],
  )).id;
  await as(custUS, 'aal1');
  const hPart = (await one(`select (pay_with_protection_wallet('sourcing', 'order', $1, 50000, 'USD', $2) ->> 'hold_id')::uuid id`, [ordPart, `w4-part-${stamp}`])).id;
  await owner();
  await db.query(`select execute_escrow_action_internal($1, 'partial_release', 15000, '30% milestone', $2, 'wallet')`, [hPart, fin1]);
  const invAfterPartial = (await one(`select count(*)::int n from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [ordPart])).n;
  ok(invAfterPartial === 0, `FIN-003(b) partial_release does NOT prematurely issue a full commercial_invoice (invoices=${invAfterPartial})`);
  await db.query(`select execute_escrow_action_internal($1, 'release', 35000, 'Final 70% milestone', $2, 'wallet')`, [hPart, fin1]);
  const invAfterFinal = await all(`select amount_cents, paid_cents, status from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [ordPart]);
  ok(
    invAfterFinal.length === 1 && Number(invAfterFinal[0].amount_cents) === 50000 && invAfterFinal[0].status === 'paid',
    `FIN-003(b) final release issues 1 commercial_invoice for full released amount (count=${invAfterFinal.length}, amount=${invAfterFinal[0]?.amount_cents})`,
  );

  // ── 3. FIN-003(c): Refund on a pi:-backed Sourcing order must reverse AR, Revenue, and VAT back to 0 ──
  const rfqRef = (await one(
    `insert into rfqs(org_id, product_id, title, quantity, status, division_id, created_by)
     values ($1, $2, 'W4 PI Refund RFQ', 100, 'quoting', division_id_of('SRC'), $3) returning id`,
    [orgAE, prod.id, custAE],
  )).id;
  const qtRef = (await one(
    `insert into quotes(code, rfq_id, supplier_id, quantity, unit_price_cents, shipping_cents, incoterm, lead_time_days, valid_until, status, currency, division_id)
     values ($1, $2, $3, 100, 1000, 0, 'DDP', 10, now() + interval '30 days', 'sent', 'USD', division_id_of('SRC')) returning id`,
    [`QT-W4-REF-${stamp}`, rfqRef, sup.id],
  )).id;
  const revBeforePiBase = await acctNetCredit('rev:orders');
  const vatBeforePiBase = await acctNetCredit('vat:output');
  const arBeforePiBase = await orgArBal(orgAE);
  const appRef = (await one(`select core_approve_quote($1, $2, $3, 'test') r`, [orgAE, qtRef, terms?.id ?? null])).r;
  const ordPiRef = appRef.order_id;
  // Total = 100000 + 5000 VAT = 105000; fund full hold and refund
  const revBeforePiRef = (await acctNetCredit('rev:orders')) - revBeforePiBase;
  const vatBeforePiRef = (await acctNetCredit('vat:output')) - vatBeforePiBase;
  const arBeforePiRef = (await orgArBal(orgAE)) - arBeforePiBase;
  ok(
    revBeforePiRef === 100000 && vatBeforePiRef === 5000 && arBeforePiRef === 105000,
    `FIN-003(c) setup: pi: booked ar=105000, rev=100000, vat=5000 (got ar=${arBeforePiRef}, rev=${revBeforePiRef}, vat=${vatBeforePiRef})`,
  );
  await as(custAE, 'aal1');
  const hPiRef = (await one(`select (pay_with_protection_wallet('sourcing', 'order', $1, 105000, 'USD', $2) ->> 'hold_id')::uuid id`, [ordPiRef, `w4-piref-${stamp}`])).id;
  await owner();
  await db.query(`select execute_escrow_action_internal($1, 'refund', 105000, 'Order cancelled pre-invoice', $2, 'wallet')`, [hPiRef, fin1]);
  const arAfterPiRef = (await orgArBal(orgAE)) - arBeforePiBase;
  const revAfterPiRef = (await acctNetCredit('rev:orders')) - revBeforePiBase;
  const vatAfterPiRef = (await acctNetCredit('vat:output')) - vatBeforePiBase;
  ok(
    arAfterPiRef === 0 && revAfterPiRef === 0 && vatAfterPiRef === 0,
    `FIN-003(c) refund on pi: order reverses ar=0 (${arAfterPiRef}), rev=0 (${revAfterPiRef}), vat=0 (${vatAfterPiRef})`,
  );

  // ── 4. SRC-002: Sourcing order 30% deposit via Payment Protection -> 70% balance payment & DDP/FOB shipment ──
  const rfqSrc = (await one(
    `insert into rfqs(org_id, product_id, title, quantity, status, division_id, created_by)
     values ($1, $2, 'W4 SRC-002 RFQ', 100, 'quoting', division_id_of('SRC'), $3) returning id`,
    [orgUS, prod.id, custUS],
  )).id;
  const qtSrc = (await one(
    `insert into quotes(code, rfq_id, supplier_id, quantity, unit_price_cents, shipping_cents, incoterm, lead_time_days, valid_until, status, currency, division_id)
     values ($1, $2, $3, 100, 1000, 0, 'DDP', 10, now() + interval '30 days', 'sent', 'USD', division_id_of('SRC')) returning id`,
    [`QT-W4-SRC-${stamp}`, rfqSrc, sup.id],
  )).id;
  const arBeforeSrc = await orgArBal(orgUS);
  const appSrc = (await one(`select core_approve_quote($1, $2, $3, 'test') r`, [orgUS, qtSrc, terms?.id ?? null])).r;
  const ordSrc = appSrc.order_id; // total=100000, deposit=30000

  await as(custUS, 'aal1');
  const hDep = (await one(`select (pay_with_protection_wallet('sourcing', 'order', $1, 30000, 'USD', $2) ->> 'hold_id')::uuid id`, [ordSrc, `w4-src-dep-${stamp}`])).id;
  await owner();
  // Release the 30% deposit hold at production start
  await db.query(`select execute_escrow_action_internal($1, 'release', 30000, '30% deposit milestone', $2, 'wallet')`, [hDep, fin1]);

  const partialInvs = await all(`select id, number, amount_cents from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [ordSrc]);
  ok(
    partialInvs.length === 0,
    `SRC-002 releasing 30% deposit hold does NOT issue partial $300 commercial invoice (count=${partialInvs.length}, amount=${partialInvs[0]?.amount_cents ?? 'none'})`,
  );

  await as(ops, 'aal2');
  await db.query(`select transition_order($1, 'in_production', 'Started')`, [ordSrc]);
  await db.query(`select transition_order($1, 'qc', 'QC ready')`, [ordSrc]);
  await db.query(`select transition_order($1, 'balance_pending', 'QC ok')`, [ordSrc]);
  await owner();

  const fullInvs = await all(`select id, number, amount_cents, paid_cents, status from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [ordSrc]);
  ok(
    fullInvs.length === 1 && Number(fullInvs[0].amount_cents) === 100000,
    `SRC-002 balance_pending issues full $1,000 OCT-SRC- commercial invoice (count=${fullInvs.length}, amount=${fullInvs[0]?.amount_cents})`,
  );

  // Pay remaining 70% (70000) via wallet -> order_balance_cleared -> DDP create_b2b_shipment succeeds!
  await as(custUS, 'aal2');
  await db.query(`select record_payment($1, 70000, 'wallet', 'WALLET-BAL-70', null)`, [ordSrc]);
  await owner();
  const ordAfterBal = await one(`select status, paid_cents, total_cents, order_balance_cleared(orders.*) cleared from orders where id = $1`, [ordSrc]);
  const arSrcNet = (await orgArBal(orgUS)) - arBeforeSrc;
  ok(
    ordAfterBal.cleared === true && Number(ordAfterBal.paid_cents) === 100000 && ordAfterBal.status === 'balance_paid' && arSrcNet === 0,
    `SRC-002 remaining 70% paid: status=${ordAfterBal.status}, paid=${ordAfterBal.paid_cents}, cleared=${ordAfterBal.cleared}, ar=${arSrcNet}`,
  );
  await as(ops, 'aal2');
  const shipSrc = await tryq(`select create_b2b_shipment($1, 'yunexpress', 'DDP', 'TRK-SRC-002', null, 10.0, 1, 5000, 'USD') r`, [ordSrc]);
  ok(!shipSrc.err, `SRC-002 DDP shipment unlocked after full balance (${shipSrc.err ?? 'ok'})`);
  await owner();

  // ── 5. FIN-018: DS10 partial refund on open Payment protection hold & over-remaining refund ──
  await db.query(`insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`, [orgUS]);
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'US') on conflict do nothing`, [orgUS]);
  await db.query(`insert into carriers(code, name, active) values ('yunexpress', 'YunExpress', true) on conflict (code) do nothing`);
  await db.query(`select publish_shipping_rate_card('yunexpress', 'express', 'W4-US', 'US', 500, 100, 5, 8, 30000, 5000, 100, true, false, false, false, 'W4 US Express')`);
  await as(fin1, 'aal2');
  const fvId = (await one(`select propose_fee_version(120, 40, 0, 100, 250, 'W4 fee') id`)).id;
  await as(fin2, 'aal2');
  await db.query(`select activate_fee_version($1, 'W4 activate')`, [fvId]);
  await owner();

  const dsProd = await one(
    `insert into dropship_products(title, weight_g, dimensions_cm, min_order_qty, source_type, fulfilment_type, product_price_cents, origin_country, status)
     values ('W4 DS10 Item', 500, '{"l":20,"w":15,"h":10}'::jsonb, 1, 'own_warehouse', 'fast_ship', 2000, 'CN', 'active') returning id`,
  );
  const dsVar = await one(
    `insert into dropship_variants(product_id, options, price_adjust_cents, sort)
     values ($1, '{"Size":"One"}'::jsonb, 0, 0) returning id, item_id, model_no`,
    [dsProd.id],
  );
  await db.query(`update item_master set hs_code = '851679', hs_code_source = 'manual' where id = $1`, [dsVar.item_id]);
  await db.query(`insert into dropship_routes(product_id, destination_country, shipping_method, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active) values ($1, 'US', 'express', 3500, 1000, 5, 8, true)`, [dsProd.id]);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 50, 'W4 DS10 stock', default_warehouse_code(), null)`, [dsVar.item_id]);

  // Helper to create & protection-fund & hand over a DS store order
  const mkProtDs = async (ext, delivered = true) => {
    await as(custUS, 'aal1');
    const cr = (await one(
      `select create_dropship_store_order($1, 'manual', $2, '#' || $2, 'Sam Buyer', '+1555', '{"line1":"1 Main","city":"Austin","country":"US"}'::jsonb, 'US', 'USD', null, 'express', 'DDP', $3::jsonb, true) r`,
      [orgUS, ext, JSON.stringify([{ variant_id: dsVar.id, qty: 2, buyer_unit_price_cents: 5000 }])],
    )).r;
    const ch = (await one(`select ds_order_charge(array[$1]::uuid[], 'protection') r`, [cr.store_order_id])).r;
    await owner();
    await db.query(`update store_orders set staff_stage = 'handed_over', delivered_at = case when $2 then now() else null end where id = $1`, [cr.store_order_id, delivered]);
    const so = await one(`select * from store_orders where id = $1`, [cr.store_order_id]);
    return { so, holdId: so.escrow_hold_id };
  };

  // 5(a) Partial DS10 refund ($10 = 1000c) on open hold must NOT release remaining escrow early
  const dsA = await mkProtDs(`W4-FIN018-A-${stamp}`);
  const phA = `${orgUS}/${dsA.so.id}/${(await one('select gen_random_uuid() u')).u}.jpg`;
  await db.query(`insert into storage.objects (bucket_id, name, owner) values ('ds-claims', $1, $2)`, [phA, custUS]);
  await as(custUS, 'aal1');
  const cA = (await one(`select ds10_claim_open($1, 'damaged', 'refund', '1 item scuffed', $2::text[]) r`, [dsA.so.id, [phA]])).r;
  await owner();
  const walBefore18a = Number((await one(`select wallet_balance($1, 'USD') b`, [orgUS])).b);
  await as(ops, 'aal2');
  const rf18a = await tryq(`select ds10_case_refund($1, 1000, 'Partial $10 refund') r`, [cA.id]);
  await owner();
  const holdAfter18a = await one(`select status, amount_cents, released_cents, refunded_cents, invoice_id from escrow_holds where id = $1`, [dsA.holdId]);
  const walAfter18a = Number((await one(`select wallet_balance($1, 'USD') b`, [orgUS])).b);
  ok(
    !rf18a.err &&
      holdAfter18a.status === 'held' &&
      Number(holdAfter18a.released_cents) === 0 &&
      Number(holdAfter18a.refunded_cents) === 1000 &&
      holdAfter18a.invoice_id === null &&
      walAfter18a - walBefore18a === 1000,
    `FIN-018(a) partial DS10 refund ($10) keeps remaining hold in 'held' (status=${holdAfter18a.status}, released=${holdAfter18a.released_cents}, refunded=${holdAfter18a.refunded_cents}, walDelta=${walAfter18a - walBefore18a})`,
  );
  // And releasing the remaining balance later issues an invoice for amount - refunded (paid in full, not part_paid!)
  const rem18a = Number(holdAfter18a.amount_cents) - 1000;
  await db.query(`update escrow_holds set auto_release_at = now() - interval '1 minute' where id = $1`, [dsA.holdId]);
  await db.query(`select ds_protection_release_due()`);
  const inv18a = await one(`select amount_cents, paid_cents, status from documents where id = (select invoice_id from escrow_holds where id = $1)`, [dsA.holdId]);
  ok(
    inv18a && Number(inv18a.amount_cents) === rem18a && Number(inv18a.paid_cents) === rem18a && inv18a.status === 'paid',
    `FIN-018(a) subsequent release invoices exact net released ${rem18a}c as paid (got amount=${inv18a?.amount_cents}, paid=${inv18a?.paid_cents}, status=${inv18a?.status})`,
  );

  // 5(b) Refund > v_rem (after prior partial_release of 1500c, remaining=total-1500, refund requested=total-500 > v_rem)
  const dsB = await mkProtDs(`W4-FIN018-B-${stamp}`, false);
  const totalB = Number(dsB.so.total_cents);
  const partialRelB = 1500;
  const reqRefundB = totalB - 500; // exceeds v_rem = totalB - 1500 by 1000c
  await db.query(`select execute_escrow_action_internal($1, 'partial_release', $2, 'Early partial release', $3, 'wallet')`, [dsB.holdId, partialRelB, fin1]);
  await as(custUS, 'aal1');
  const cB = (await one(`select ds10_claim_open($1, 'lost', 'refund', 'Lost after partial release', '{}') r`, [dsB.so.id])).r;
  await owner();
  const walBefore18b = Number((await one(`select wallet_balance($1, 'USD') b`, [orgUS])).b);
  await as(ops, 'aal2');
  const rf18b = await tryq(`select ds10_case_refund($1, $2, 'Full claim refund') r`, [cB.id, reqRefundB]);
  await owner();
  const walAfter18b = Number((await one(`select wallet_balance($1, 'USD') b`, [orgUS])).b);
  const caseBAfter = await one(`select refund_cents, status from dropship_cases where id = $1`, [cB.id]);
  ok(
    !rf18b.err && Number(caseBAfter.refund_cents) === reqRefundB && walAfter18b - walBefore18b === reqRefundB,
    `FIN-018(b) over-remaining DS10 refund (${reqRefundB}c > v_rem ${totalB - partialRelB}c) refunds full ${reqRefundB}c without truncation (got refund_cents=${caseBAfter.refund_cents}, walDelta=${walAfter18b - walBefore18b}, err=${rf18b.err})`,
  );

  const ledger = await one(`select coalesce(sum(debit_cents - credit_cents), 0)::bigint diff from ledger_entries`);
  ok(Number(ledger.diff) === 0, `Double-entry ledger balanced to 0 cents (diff=${ledger.diff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
