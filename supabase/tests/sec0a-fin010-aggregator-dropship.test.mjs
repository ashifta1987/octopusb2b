// Phase 0A · FIN-010 — Aggregator-paid Dropship orders (`confirm_aggregator_webhook`) must issue an OCT-DS- commercial
// invoice + invoice_lines and populate dropship_order_intake (payment_option='aggregator', charged_cents, charged_at,
// charge_journal_id, invoice_id, legal_entity_id) without double-posting revenue in division_report or
// admin_revenue_by_stream, while staying idempotent on replay and preserving W3 FIN-012 overpayment guards.
//
// STAGING ONLY, one rolled-back transaction.
// Run: node supabase/tests/sec0a-fin010-aggregator-dropship.test.mjs
// Prove before-fix failure: SEC0A_NO_MIGRATION=1 node supabase/tests/sec0a-fin010-aggregator-dropship.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_NAME = '20261101000316_fin010_aggregator_dropship_invoice.sql';
const MIG_PATH = `supabase/migrations/${MIG_NAME}`;

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  const nowSec = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: uid,
      role: 'authenticated',
      aal,
      amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: nowSec }],
    }),
  ]);
  await db.query('set local role authenticated');
};
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
  await db.query('set local role service_role');
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const rpc = async (q, p = []) => (await one(q, p)).r;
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
const mkUser = async (email, role = null, div = null) => {
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()) returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2) on conflict do nothing`, [id, role]);
  if (div) await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), 'staff') on conflict do nothing`, [id, div]);
  return id;
};

try {
  await db.query('begin');

  if (process.env.SEC0A_NO_MIGRATION !== '1' && fs.existsSync(MIG_PATH)) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_NAME])).n;
    if (applied === 0) {
      await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
    }
  }

  // Explicitly opt AE-SANFORD into charges_vat inside rolled-back tx so AE Dropship card-order + cancel VAT reversal checks keep exercising 5% VAT
  if ((await one(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = 'legal_entities' and column_name = 'charges_vat'`)).n > 0) {
    await db.query(`update public.legal_entities set charges_vat = true where code = 'AE-SANFORD'`);
  }
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const uMerch = await mkUser(`sec0a-fin10-m-${stamp}@example.com`);
  const uAdmin = await mkUser(`sec0a-fin10-adm-${stamp}@example.com`, 'admin', 'DS');
  const uSupport = await mkUser(`sec0a-fin10-sup-${stamp}@example.com`, 'operations', 'DS');

  // Enable dropship features, wallet, staging mock provider, pay_now option
  await db.query(`insert into site_settings (key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings (key, value, is_public) values ('app_environment', '"staging"'::jsonb, false) on conflict (key) do update set value = '"staging"'::jsonb`);
  const allFeats = Object.fromEntries(
    ['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list', 'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]),
  );
  await db.query(`insert into site_settings (key, value, is_public) values ('dropship_features', $1::jsonb, true) on conflict (key) do update set value = excluded.value`, [JSON.stringify(allFeats)]);
  await db.query(`update payment_option_settings set enabled = true where service = 'dropship' and option in ('pay_now', 'payment_protection')`);
  await db.query(
    `insert into payment_provider_settings (provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents)
     values ('mock', 'Mock (test)', true, array['card', 'local_transfer']::text[], 1, current_legal_entity_id(now()), 'absorb', 0, 0)
     on conflict (provider) do update set enabled = true, methods = array['card', 'local_transfer']::text[], fee_mode = 'absorb', fee_bp = 0, fee_fixed_cents = 0, legal_entity_id = current_legal_entity_id(now())`,
  );

  // Synthetic verified AE merchant org (triggers 5% UAE VAT under AE-SANFORD)
  const org = (
    await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', false) returning id`, [
      `TEST · FIN010 AE ${stamp}`,
    ])
  ).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uMerch]);
  await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now())`, [org]);
  await db.query(`insert into dropship_markets(org_id, country, locked_by_staff) values ($1, 'AE', false), ($1, 'GB', false)`, [org]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false)`, [org]);

  // Pick a visible fast_ship variant with AE and GB routes and ensure stock at default warehouse
  const v1 = await one(`
    select dv.id, dv.model_no, dv.item_id
      from dropship_variants dv
      join dropship_products dp on dp.id = dv.product_id
     where dp.status = 'active' and dp.fulfilment_type = 'fast_ship' and dp.visible_to_org_id is null
       and dv.pool_kind = 'public' and dropship_product_supplier_eligible(dp)
       and exists (select 1 from shipping_rate_cards rc where rc.country = 'AE' and rc.method = 'standard' and rc.active)
       and exists (select 1 from shipping_rate_cards rc where rc.country = 'GB' and rc.method = 'standard' and rc.active)
       and (dp.product_price_cents is not null or (
         exists (select 1 from dropship_routes r where r.product_id = dp.id and r.destination_country = 'AE' and r.shipping_method = 'standard' and r.is_active)
         and exists (select 1 from dropship_routes r where r.product_id = dp.id and r.destination_country = 'GB' and r.shipping_method = 'standard' and r.is_active)
       ))
     order by dv.created_at asc
     limit 1
  `);
  ok(Boolean(v1), `fixture: active fast_ship Dropship variant (${v1?.model_no})`);
  if (!v1) throw new Error('No active fast_ship variant found for AE/GB');

  const defW = (await one(`select default_warehouse_code() w`)).w;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const freeAtDef = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (freeAtDef < 50) {
    await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'FIN-010 test stock', $3, null)`, [v1.item_id, 50 - freeAtDef, defW]);
  }

  // Fund wallet for reference wallet-paid order only
  await db.query(
    `select post_journal('FIN-010 test wallet topup', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 200000, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 200000, 'org', $1)
     ), $2, 'topup', 'test', $1)`,
    [org, `fin010-topup-${stamp}`],
  );

  const divRevDS = async () => {
    await as(uAdmin);
    const rows = await all(`select division_code, revenue_converted_minor from division_report(null, null, false)`);
    await owner();
    return Number(rows.find((r) => r.division_code === 'DS')?.revenue_converted_minor ?? 0);
  };
  const streamRevDS = async () => {
    await as(uAdmin);
    const rows = await all(`select stream, sum(net_converted_minor)::bigint net from admin_revenue_by_stream(null, null) where currency = 'USD' group by 1`);
    await owner();
    return Number(rows.find((r) => r.stream === 'dropship')?.net ?? 0);
  };
  const streamRevTotal = async () => {
    await as(uAdmin);
    const rows = await all(`select sum(net_converted_minor)::bigint net from admin_revenue_by_stream(null, null) where currency = 'USD'`);
    await owner();
    return Number(rows[0]?.net ?? 0);
  };
  const vatBal = async () => Number((await one(`select coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint n from ledger_entries le join ledger_accounts la on la.id = le.account_id where la.code = 'vat:output'`)).n);
  const walBal = async () => Number((await one(`select wallet_balance($1, 'USD') v`, [org])).v);

  const intakeAE = async (tag) => {
    await asService();
    const res = await rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [
      org,
      JSON.stringify({
        external_order_id: `FIN10-${tag}-${stamp}`,
        external_order_name: `#${tag}`,
        buyer_name: 'Omar AE',
        buyer_phone: '+971500000001',
        address: { name: 'Omar AE', line1: '1 Marina Walk', city: 'Dubai', country: 'AE' },
        risk: 'low',
        lines: [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 4999 }],
      }),
    ]);
    await owner();
    return res;
  };

  const div0 = await divRevDS();
  const str0 = await streamRevDS();

  // ── 1. Reference Wallet-paid AE order vs Card/Aggregator Pay-now AE order ──
  const rWal = await intakeAE('WAL');
  await as(uMerch, 'aal1');
  await rpc(`select ds_order_charge(array[$1::uuid], 'wallet') r`, [rWal.store_order_id]);
  await owner();
  const soWal = await one(`select * from store_orders where id = $1`, [rWal.store_order_id]);
  const xWal = await one(`select * from dropship_order_intake where store_order_id = $1`, [soWal.id]);
  const linesWal = await all(`select service, cost_centre, description, qty, unit_cents, amount_cents, ref_type from invoice_lines where document_id = $1 order by ref_type, amount_cents, description`, [xWal.invoice_id]);

  const rCard = await intakeAE('CARD1');
  const soCard0 = await one(`select * from store_orders where id = $1`, [rCard.store_order_id]);
  await as(uMerch, 'aal1');
  const chk1 = await rpc(`select create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'card', 'mock', false, $4) r`, [
    org, soCard0.id, soCard0.total_cents, `fin10-chk1-${stamp}`,
  ]);
  await asService();
  const wh1 = await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-1-${stamp}`, chk1.checkout_id, chk1.total_amount_cents, `pay_fin10_1_${stamp}`,
  ]);
  await owner();

  const soCard = await one(`select * from store_orders where id = $1`, [soCard0.id]);
  const xCard = await one(`select * from dropship_order_intake where store_order_id = $1`, [soCard.id]);
  const invsCard = await all(`select * from documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'store_order_id' = $2`, [org, soCard.id]);
  const invCard = invsCard[0];
  const linesCard = invCard ? await all(`select service, cost_centre, description, qty, unit_cents, amount_cents, ref_type from invoice_lines where document_id = $1 order by ref_type, amount_cents, description`, [invCard.id]) : [];
  const capCard = Number((await one(`select ds10_refund_cap($1) c`, [soCard.id])).c);
  const eventsCard = await all(`select kind from dropship_order_events where store_order_id = $1 order by seq asc`, [soCard.id]);
  const stmt = await rpc(`select generate_dropship_weekly_statement($1, now() - interval '1 hour', now() + interval '1 minute') r`, [org]);
  const div1 = await divRevDS();
  const str1 = await streamRevDS();

  ok(soCard.payment_state === 'paid' && wh1.repeated === false, `FIN-010.1a: card checkout settles store_order (${soCard.payment_state})`);
  ok(
    invsCard.length === 1 &&
      /^OCT-DS-/.test(invCard.number) &&
      invCard.status === 'paid' &&
      invCard.payment_option === 'pay_now' &&
      invCard.data?.payment_option === 'aggregator' &&
      Number(invCard.amount_cents) === Number(soCard.total_cents) &&
      Number(invCard.paid_cents) === Number(soCard.total_cents) &&
      Number(invCard.subtotal_cents) === Number(soCard.subtotal_cents) &&
      Number(invCard.vat_cents) === Number(soCard.vat_cents) &&
      invCard.legal_entity_id === xWal.legal_entity_id,
    `FIN-010.1b: exactly 1 OCT-DS- commercial_invoice issued matching VAT & entity (count=${invsCard.length}, num=${invCard?.number}, paid=${invCard?.paid_cents}/${soCard.total_cents}, vat=${invCard?.vat_cents}/${soCard.vat_cents})`,
  );
  ok(
    linesCard.length === linesWal.length &&
      linesCard.length >= 3 &&
      linesCard.every(
        (l, idx) =>
          Number(l.amount_cents) === Number(linesWal[idx]?.amount_cents) &&
          l.service === linesWal[idx]?.service &&
          l.cost_centre === linesWal[idx]?.cost_centre &&
          l.description === linesWal[idx]?.description &&
          l.ref_type === linesWal[idx]?.ref_type,
      ),
    `FIN-010.1c: invoice_lines match wallet-paid order line-for-line (${linesCard.length} vs ${linesWal.length} lines)`,
  );
  ok(
    xCard &&
      xCard.payment_option === 'aggregator' &&
      Number(xCard.charged_cents) === Number(soCard.total_cents) &&
      xCard.charged_at !== null &&
      xCard.charge_journal_id === wh1.journal_id &&
      xCard.invoice_id === invCard?.id &&
      xCard.legal_entity_id === invCard?.legal_entity_id &&
      xCard.hold_code === null,
    `FIN-010.1d: dropship_order_intake populated (opt=${xCard?.payment_option}, charged=${xCard?.charged_cents}, inv=${xCard?.invoice_id}, j=${xCard?.charge_journal_id})`,
  );
  ok(
    eventsCard.some((e) => e.kind === 'charged') && eventsCard.some((e) => e.kind === 'handed_to_warehouse'),
    `FIN-010.1e: dropship_order_events records charged & handed_to_warehouse (${eventsCard.map((e) => e.kind).join(',')})`,
  );
  ok(capCard === Number(soCard.total_cents), `FIN-010.1f: ds10_refund_cap equals charged total (${capCard} === ${soCard.total_cents})`);
  ok(
    Number(stmt.invoice_count) === 2 &&
      Number(stmt.unpaid_cents) === 0 &&
      Number(stmt.total_cents) === Number(soWal.total_cents) + Number(soCard.total_cents),
    `FIN-010.1g: STMT-DS weekly statement includes both wallet and card orders (invoices=${stmt.invoice_count}, total=${stmt.total_cents}, unpaid=${stmt.unpaid_cents})`,
  );
  const expectedSub1 = Number(soWal.subtotal_cents) + Number(soCard.subtotal_cents);
  ok(
    div1 - div0 === expectedSub1 && str1 - str0 === expectedSub1,
    `FIN-010.1h: NO double-counting — division_report (+${div1 - div0}c) & admin_revenue_by_stream (+${str1 - str0}c) both equal 1x subtotal (${expectedSub1}c)`,
  );

  await as(uMerch, 'aal1');
  const detailCard = await rpc(`select ds10_order_detail($1) r`, [soCard.id]);
  const ordersPage = await rpc(`select ds_orders_page() r`);
  await owner();
  const rowCard = (ordersPage.rows ?? []).find((r) => r.id === soCard.id);
  ok(
    detailCard?.payment?.option === 'aggregator' &&
      Number(detailCard?.payment?.charged_cents) === Number(soCard.total_cents) &&
      detailCard?.payment?.invoice_number === invCard?.number &&
      rowCard?.payment_option === 'aggregator' &&
      rowCard?.invoice_number === invCard?.number,
    `FIN-010.1i: ds10_order_detail & ds_orders_page surface aggregator option and OCT-DS invoice (${detailCard?.payment?.option}/${detailCard?.payment?.invoice_number})`,
  );

  // ── 2. Webhook replay idempotency & W3 FIN-012 dual-checkout overpayment guard ──
  await asService();
  const repSame = await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-1-${stamp}`, chk1.checkout_id, chk1.total_amount_cents, `pay_fin10_1_${stamp}`,
  ]);
  const repNewEvt = await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-1-replay-${stamp}`, chk1.checkout_id, chk1.total_amount_cents, `pay_fin10_1_${stamp}`,
  ]);
  await owner();
  const invsCardAfterReplay = await all(`select id from documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'store_order_id' = $2`, [org, soCard.id]);
  const journalsCardAfterReplay = await all(`select id from journals where ref_type = 'store_order' and ref_id = $1 and coalesce(idempotency_key, '') like 'pay-ds-agg:%'`, [soCard.id]);
  const divAfterReplay = await divRevDS();
  ok(
    repSame.repeated === true &&
      repNewEvt.repeated === true &&
      invsCardAfterReplay.length === 1 &&
      journalsCardAfterReplay.length === 1 &&
      divAfterReplay === div1,
    `FIN-010.2a: webhook replays (same & new event_id) create 0 extra invoices/journals and leave division_report unchanged`,
  );

  // Dual-checkout race on a second order (W3 FIN-012 guard preserved)
  const rRace = await intakeAE('RACE');
  const soRace0 = await one(`select * from store_orders where id = $1`, [rRace.store_order_id]);
  await as(uMerch, 'aal1');
  const chkRaceA = await rpc(`select create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'card', 'mock', false, $4) r`, [
    org, soRace0.id, soRace0.total_cents, `fin10-race-a-${stamp}`,
  ]);
  const chkRaceB = await rpc(`select create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'local_transfer', 'mock', false, $4) r`, [
    org, soRace0.id, soRace0.total_cents, `fin10-race-b-${stamp}`,
  ]);
  await owner();
  const walBeforeRace = await walBal();
  await asService();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-race-a-${stamp}`, chkRaceA.checkout_id, chkRaceA.total_amount_cents, `pay_race_a_${stamp}`,
  ]);
  const whRaceB = await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-race-b-${stamp}`, chkRaceB.checkout_id, chkRaceB.total_amount_cents, `pay_race_b_${stamp}`,
  ]);
  await owner();
  const raceInvs = await all(`select id from documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'store_order_id' = $2`, [org, soRace0.id]);
  const raceAlert = await one(`select count(*)::int n from payment_reconciliation_alerts where checkout_id = $1`, [chkRaceB.checkout_id]);
  const walAfterRace = await walBal();
  ok(
    whRaceB.credited_to_wallet === true &&
      raceInvs.length === 1 &&
      raceAlert.n === 1 &&
      walAfterRace - walBeforeRace === Number(soRace0.total_cents),
    `FIN-010.2b: W3 FIN-012 dual-checkout guard intact (1 OCT-DS invoice, 2nd payment credited to wallet + alert)`,
  );

  // ── 3. Pre-pack cancel (ds_order_cancel) on card-paid soCard ──
  const walBeforeCancel = await walBal();
  const vatBeforeCancel = await vatBal();
  const divBeforeCancel = await divRevDS();
  const strBeforeCancel = await streamRevTotal();
  await as(uMerch, 'aal1');
  const cancelRes = await rpc(`select ds_order_cancel($1, 'FIN-010 pre-pack cancel test') r`, [soCard.id]);
  await owner();
  const walAfterCancel = await walBal();
  const vatAfterCancel = await vatBal();
  const divAfterCancel = await divRevDS();
  const strAfterCancel = await streamRevTotal();
  const soCardCancelled = await one(`select * from store_orders where id = $1`, [soCard.id]);
  const xCardCancelled = await one(`select * from dropship_order_intake where store_order_id = $1`, [soCard.id]);
  const cnCancel = await one(`select * from documents where id = $1`, [xCardCancelled?.credit_document_id]);

  ok(
    cancelRes.accepted === true &&
      Number(cancelRes.refund_cents) === Number(soCard.total_cents) &&
      !/Nothing was charged/i.test(cancelRes.message ?? '') &&
      /^CN-DS-/.test(cancelRes.credit_note ?? ''),
    `FIN-010.3a: ds_order_cancel refunds card-paid order (refund=${cancelRes.refund_cents}, cn=${cancelRes.credit_note}, msg=${cancelRes.message})`,
  );
  ok(
    walAfterCancel - walBeforeCancel === Number(soCard.total_cents) &&
      vatBeforeCancel - vatAfterCancel === Number(soCard.vat_cents) &&
      soCardCancelled.payment_state === 'refunded' &&
      Number(xCardCancelled?.refunded_cents) === Number(soCard.total_cents) &&
      cnCancel?.original_document_id === invCard?.id,
    `FIN-010.3b: wallet credited +${walAfterCancel - walBeforeCancel}c, VAT reversed -${vatBeforeCancel - vatAfterCancel}c, CN linked to OCT-DS`,
  );
  ok(
    divBeforeCancel - divAfterCancel === Number(soCard.subtotal_cents) &&
      strBeforeCancel - strAfterCancel === Number(soCard.subtotal_cents),
    `FIN-010.3c: division_report (-${divBeforeCancel - divAfterCancel}c) & admin_revenue_by_stream (-${strBeforeCancel - strAfterCancel}c) reverse 1x subtotal (${soCard.subtotal_cents}c)`,
  );

  // ── 4. Direct store_order (no pre-existing intake row) + surcharge + DS10 claim refund ──
  await db.query(`update payment_provider_settings set fee_mode = 'surcharge', fee_bp = 300, fee_fixed_cents = 0 where provider = 'mock'`);
  await as(uMerch, 'aal1');
  const rDirect = await rpc(
    `select create_dropship_store_order($1, 'manual', $2, '#DS-DIRECT', 'Bob GB', '+447700900001', '{"line1":"10 Fleet St","city":"London","country":"GB"}'::jsonb, 'GB', 'USD', null, 'standard', 'DDP', $3::jsonb) r`,
    [org, `FIN10-DIR-${stamp}`, JSON.stringify([{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 5000 }])],
  );
  await owner();
  const soDir0 = await one(`select * from store_orders where id = $1`, [rDirect.store_order_id]);
  const intakePreDir = await one(`select count(*)::int n from dropship_order_intake where store_order_id = $1`, [soDir0.id]);
  await as(uMerch, 'aal1');
  const chkDir = await rpc(`select create_payment_checkout($1, 'dropship', 'pay_now', 'dropship_order', $2, $3, 'USD', 'card', 'mock', false, $4) r`, [
    org, soDir0.id, soDir0.total_cents, `fin10-dir-${stamp}`,
  ]);
  await asService();
  await rpc(`select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', $4) r`, [
    `evt-fin10-dir-${stamp}`, chkDir.checkout_id, chkDir.total_amount_cents, `pay_dir_${stamp}`,
  ]);
  await owner();

  const xDir = await one(`select * from dropship_order_intake where store_order_id = $1`, [soDir0.id]);
  const invDir = xDir?.invoice_id ? await one(`select * from documents where id = $1`, [xDir.invoice_id]) : null;
  const capDir = Number((await one(`select ds10_refund_cap($1) c`, [soDir0.id])).c);
  ok(
    intakePreDir.n === 0 &&
      Number(chkDir.surcharge_cents) > 0 &&
      xDir?.payment_option === 'aggregator' &&
      Number(xDir?.charged_cents) === Number(soDir0.total_cents) &&
      invDir &&
      /^OCT-DS-/.test(invDir.number) &&
      Number(invDir.amount_cents) === Number(soDir0.total_cents) &&
      capDir === Number(soDir0.total_cents),
    `FIN-010.4a: direct store_order (no prior intake row) + surcharge upserts intake & issues OCT-DS for base_amount (${capDir}c vs ${soDir0.total_cents}c)`,
  );

  // Hand over and trigger DS10 claim refund
  await db.query(`update store_orders set staff_stage = 'handed_over', updated_at = now() where id = $1`, [soDir0.id]);
  const walBeforeDs10 = await walBal();
  await as(uMerch, 'aal1');
  const ds10Claim = await rpc(`select ds10_claim_open($1, 'lost', 'refund', 'Parcel lost in transit during FIN-010 test.', '{}') r`, [soDir0.id]);
  await as(uSupport, 'aal2');
  const ds10Ref = await tryq(`select ds10_case_refund($1, $2, 'Approved full FIN-010 claim') r`, [ds10Claim.id, soDir0.total_cents]);
  await owner();
  const walAfterDs10 = await walBal();
  const capDirAfter = Number((await one(`select ds10_refund_cap($1) c`, [soDir0.id])).c);
  const cnDs10 = ds10Ref.rows[0]?.r?.credit_note
    ? await one(`select * from documents where number = $1`, [ds10Ref.rows[0].r.credit_note])
    : null;
  ok(
    !ds10Ref.err &&
      ds10Ref.rows[0]?.r?.status === 'refunded' &&
      Number(ds10Ref.rows[0]?.r?.refund_cents) === Number(soDir0.total_cents) &&
      walAfterDs10 - walBeforeDs10 === Number(soDir0.total_cents) &&
      capDirAfter === 0 &&
      cnDs10?.original_document_id === invDir?.id,
    `FIN-010.4b: DS10 claim refund succeeds on card-paid order (${ds10Ref.err ?? ds10Ref.rows[0]?.r?.credit_note}, wal +${walAfterDs10 - walBeforeDs10}c, capAfter=${capDirAfter})`,
  );

  // ── 5. Security / ACLs (Migration 278) & Double-entry ledger balance ──
  const privFns = ['confirm_aggregator_webhook(text,text,text,uuid,bigint,text,text,text,text,jsonb)', 'ds_order_charge_core(uuid,text,text)'];
  if (process.env.SEC0A_NO_MIGRATION !== '1') {
    privFns.push(
      'ds_issue_store_order_invoice(uuid,text,bigint,bigint,uuid,timestamptz,integer,text)',
      'ds_finalize_store_order_charge(uuid,text,bigint,uuid,uuid,text,uuid,timestamptz)',
    );
  }
  for (const sig of privFns) {
    const g = await one(
      `select p.prosecdef, pg_get_userbyid(p.proowner) owner,
              has_function_privilege('anon', p.oid, 'execute') a,
              has_function_privilege('authenticated', p.oid, 'execute') u,
              has_function_privilege('service_role', p.oid, 'execute') s
         from pg_proc p where p.oid = $1::regprocedure`,
      [`public.${sig}`],
    );
    ok(
      g.prosecdef && g.owner === 'postgres' && !g.a && !g.u && g.s,
      `FIN-010.5a: ${sig} is SECURITY DEFINER (postgres) and service_role-only (anon=${g.a}, auth=${g.u}, svc=${g.s})`,
    );
  }
  const ledgerDiff = Number((await one(`select coalesce(sum(debit_cents - credit_cents), 0)::bigint d from ledger_entries`)).d);
  ok(ledgerDiff === 0, `FIN-010.5b: double-entry ledger strictly balanced (diff = ${ledgerDiff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\nsec0a-fin010-aggregator-dropship: ${failed} check(s) failed` : '\nsec0a-fin010-aggregator-dropship: all checks passed');
process.exit(failed ? 1 : 0);
