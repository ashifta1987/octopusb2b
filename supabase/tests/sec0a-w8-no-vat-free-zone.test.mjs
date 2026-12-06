// Phase 0A · W8 — Owner decision (6 Dec 2026): "No VAT for freezone company."
// STAGING ONLY, everything in one rolled-back transaction, acting as users/service_role via JWT claims.
//
// Verifies:
//  1. Schema & ACLs: `legal_entities.charges_vat boolean not null default false`, AE-SANFORD defaults `charges_vat = false`
//     while preserving TRN (`tax_id`), and `is_uae_vat_entity` / `compute_uae_vat` / `uae_vat_json` keep post-311 `service_role`-only grants.
//  2. Default free-zone behaviour (`charges_vat = false`) for a UAE (`country = 'AE'`) customer across:
//     - Service proforma + full wallet payment -> commercial invoice (`issue_service_proforma` + `pay_service_proforma`)
//     - Service / Turnkey fee proforma (`tk_issue_fee_proforma`)
//     - Sourcing order + proforma + commercial invoice (`core_approve_quote` + `record_payment` + `system_transition_order`)
//     - Dropship store order + wallet payment (`create_dropship_store_order` + `ds_order_charge`) & sample order (`create_dropship_sample_order`)
//     - Direct wallet charges (`core_submit_rfq` -> `wallet_charge`, `core_request_service` -> `wallet_charge`, `place_hold` + `capture_hold`)
//     All carry `vat_cents = 0`, `vat_rate_bp = 0`, `vat_label = null`, no `vat_trn`, no `'UAE VAT (5%)'` invoice line, and 0 `vat:output` ledger postings.
//  3. Opt-in reversibility (`charges_vat = true` inside rolled-back tx) restores 5% `'UAE VAT (5%)'` for `AE` buyers and
//     `'Zero-rated export'` (0%) for non-`AE` buyers across proforma, sourcing, and dropship, with balanced ledger.
//
// Run: node supabase/tests/sec0a-w8-no-vat-free-zone.test.mjs
// Prove before-fix failure: SEC0A_NO_MIGRATION=1 node supabase/tests/sec0a-w8-no-vat-free-zone.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_NAME = '20261101000318_no_vat_free_zone_entity.sql';
const MIG_PATH = `supabase/migrations/${MIG_NAME}`;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const as = async (uid, aal = 'aal2', role = 'authenticated') => {
  await db.query('reset role');
  const nowSec = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: nowSec }] }),
  ]);
  await db.query(`set local role ${role}`);
};
const service = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
};
const rpc = async (q, p = []) => (await one(q, p)).r;
const mkUser = async (tag, role = null) => {
  await owner();
  const mail = `sec0a-w8-${tag}-${stamp}@example.com`;
  const id = (
    await one(
      `insert into auth.users(id, email, email_confirmed_at, aud, role, instance_id)
       values (gen_random_uuid(), $1, now(), 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [mail],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `W8 ${tag}`, mail]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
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

  // ── 1. Schema, entity defaults & post-311 ACLs ──
  const col = await one(
    `select data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = 'public' and table_name = 'legal_entities' and column_name = 'charges_vat'`,
  );
  ok(
    Boolean(col) && col.data_type === 'boolean' && col.is_nullable === 'NO' && col.column_default === 'false',
    `W8.1a legal_entities.charges_vat exists as boolean not null default false (${JSON.stringify(col)})`,
  );

  const ent = col
    ? await one(`select id, code, legal_name, tax_id, registered_in, is_default, status, charges_vat from public.legal_entities where code = 'AE-SANFORD'`)
    : await one(`select id, code, legal_name, tax_id, registered_in, is_default, status from public.legal_entities where code = 'AE-SANFORD'`);
  ok(
    Boolean(ent) && ent.is_default === true && ent.status === 'active' && ent.tax_id === '100074493600003' && ent.charges_vat === false,
    `W8.1b AE-SANFORD keeps TRN 100074493600003 and defaults charges_vat = false (got tax_id=${ent?.tax_id}, charges_vat=${ent?.charges_vat})`,
  );

  for (const sig of [
    'is_uae_vat_entity(uuid)',
    'compute_uae_vat(uuid,uuid,bigint)',
    'uae_vat_json(uuid,bigint,integer,bigint,text)',
  ]) {
    const g = await one(
      `select has_function_privilege('public', $1::regprocedure, 'execute') p,
              has_function_privilege('anon', $1::regprocedure, 'execute') a,
              has_function_privilege('authenticated', $1::regprocedure, 'execute') u,
              has_function_privilege('service_role', $1::regprocedure, 'execute') s`,
      [`public.${sig}`],
    );
    ok(!g.p && !g.a && !g.u && g.s, `W8.1c ACL ${sig}: public=${g.p}, anon=${g.a}, auth=${g.u}, service_role=${g.s}`);
  }

  // Enable required platform flags inside rolled-back tx
  await db.query(`insert into site_settings (key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings (key, value, is_public) values ('platform_currency', '"USD"'::jsonb, false) on conflict (key) do update set value = '"USD"'::jsonb`);
  const allFeats = Object.fromEntries(
    ['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list', 'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]),
  );
  await db.query(`insert into site_settings (key, value, is_public) values ('dropship_features', $1::jsonb, true) on conflict (key) do update set value = excluded.value`, [JSON.stringify(allFeats)]);

  const adminUid = await mkUser('adm', 'admin');
  const finUid = await mkUser('fin', 'finance');
  const uAE = await mkUser('ae');
  const uGB = await mkUser('gb');

  const orgAE = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`W8 AE FreeZone ${stamp}`])).id;
  const orgGB = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`W8 GB Buyer ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgAE, uAE, orgGB, uGB]);
  await db.query(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()), ($2, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on'`, [orgAE, orgGB]);
  for (const c of ['AE', 'GB']) {
    await db.query(`insert into dropship_markets(org_id, country, locked_by_staff) values ($1, $2, false), ($3, $2, false) on conflict do nothing`, [orgAE, c, orgGB]);
  }
  await db.query(
    `select post_journal('W8 test fund', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 1000000::bigint, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 1000000::bigint, 'org', $1::text)
     ), $2, 'topup', 'organization', $1)`,
    [orgAE, `w8-fund-${stamp}`],
  );

  // ── 2. Helper functions under default charges_vat = false ──
  const isVatDefault = (await one(`select public.is_uae_vat_entity($1) v`, [ent.id])).v;
  const vatCalcAE = await one(`select * from public.compute_uae_vat($1, $2, 10000)`, [ent.id, orgAE]);
  const vatCalcGB = await one(`select * from public.compute_uae_vat($1, $2, 10000)`, [ent.id, orgGB]);
  ok(
    isVatDefault === false &&
      vatCalcAE.applies === false && Number(vatCalcAE.vat_rate_bp) === 0 && Number(vatCalcAE.vat_cents) === 0 && Number(vatCalcAE.total_cents) === 10000 && vatCalcAE.vat_label === null && vatCalcAE.trn === '100074493600003' &&
      vatCalcGB.applies === false && Number(vatCalcGB.vat_rate_bp) === 0 && Number(vatCalcGB.vat_cents) === 0 && Number(vatCalcGB.total_cents) === 10000 && vatCalcGB.vat_label === null,
    `W8.2 is_uae_vat_entity=false & compute_uae_vat returns 0 VAT + null label for AE & GB while keeping TRN`,
  );

  const vatBal = async () => Number((await one(`select coalesce(sum(credit_cents - debit_cents), 0)::bigint b from ledger_entries where account_id = vat_output_account('USD')`)).b);
  const vat0 = await vatBal();

  // ── 3a. Proforma + Commercial Invoice (issue_service_proforma -> pay_service_proforma) ──
  await service();
  const pfId = (await one(
    `select issue_service_proforma($1, 'brand', 'brand_project', $2, 'W8 Freezone Brand Pack', $3::jsonb, 'USD') id`,
    [orgAE, `MB-W8-${stamp.slice(-4)}`, JSON.stringify([{ description: 'Custom pack', qty: 1, unit_cents: 20000, amount_cents: 20000 }])],
  )).id;
  await owner();
  const pfDoc = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where id = $1`, [pfId]);
  const pfLines = await all(`select description, amount_cents, ref_type from invoice_lines where document_id = $1`, [pfId]);
  await as(uAE, 'aal1');
  const pfPay = await rpc(`select pay_service_proforma($1, $2, 'wallet', null, $3) r`, [pfId, Number(pfDoc.amount_cents), `w8-pfpay-${stamp}`]);
  await owner();
  const pfInv = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where id = $1`, [pfPay.invoice_id]);
  const pfInvLines = await all(`select description, amount_cents, ref_type from invoice_lines where document_id = $1`, [pfPay.invoice_id]);
  ok(
    Number(pfDoc.vat_cents) === 0 && Number(pfDoc.vat_rate_bp) === 0 && pfDoc.vat_label === null && Number(pfDoc.amount_cents) === 20000 &&
      !pfDoc.data?.vat_trn && !pfLines.some((l) => /UAE VAT/i.test(l.description)) &&
      pfPay.fully_paid && Number(pfInv.vat_cents) === 0 && Number(pfInv.vat_rate_bp) === 0 && pfInv.vat_label === null && Number(pfInv.amount_cents) === 20000 &&
      !pfInv.data?.vat_trn && !pfInvLines.some((l) => /UAE VAT/i.test(l.description)),
    `W8.3a AE Service proforma & commercial invoice carry 0 VAT, null vat_label, no vat_trn, no UAE VAT line`,
  );

  // ── 3b. Service fee / Turnkey fee proforma (tk_issue_fee_proforma) ──
  const tkProj = (await one(`insert into tk_client_projects (title, stage, status, org_id) values ('W8 Turnkey AE', 'sourcing', 'open', $1) returning id`, [orgAE])).id;
  const tkPfId = (await one(`select tk_issue_fee_proforma($1, 'sourcing', 'audit', 50000) id`, [tkProj])).id;
  const tkPfDoc = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where id = $1`, [tkPfId]);
  const tkPfLines = await all(`select description from invoice_lines where document_id = $1`, [tkPfId]);
  ok(
    Number(tkPfDoc.vat_cents) === 0 && Number(tkPfDoc.vat_rate_bp) === 0 && tkPfDoc.vat_label === null && Number(tkPfDoc.amount_cents) === 50000 &&
      !tkPfDoc.data?.vat_trn && !tkPfLines.some((l) => /UAE VAT/i.test(l.description)),
    `W8.3b AE Turnkey service fee proforma carries 0 VAT and no UAE VAT label/line`,
  );

  // ── 3c. Sourcing order + proforma + commercial invoice (core_approve_quote -> balance_pending) ──
  let sup = await one(`select id from suppliers where verified and archived_at is null limit 1`);
  if (!sup) sup = await one(`insert into suppliers (code, legal_name, country, verified) values ($1, 'W8 Sup', 'CN', true) returning id`, [`SUP-W8-${stamp.slice(-4)}`]);
  let prod = await one(`select id from products where supplier_id = $1 and status = 'live' limit 1`, [sup.id]);
  if (!prod) {
    const im = (await one(`insert into item_master (weight_g, hs_code) values (250, '7323.99') returning id`)).id;
    prod = await one(`insert into products (external_id, division_id, item_id, slug, title, supplier_id, status, moq, incoterm, unit) values ($1, division_id_of('SRC'), $2, $3, 'W8 SRC Item', $4, 'live', 10, 'FOB', 'pcs') returning id`, [`EXT-W8-${stamp}`, im, `w8-src-${stamp}`, sup.id]);
  }
  await db.query(`insert into terms_versions (version, kind, status, sections, published_at) select 'v1.0', 'general', 'published', '[]'::jsonb, now() where not exists (select 1 from terms_versions where kind = 'general' and status = 'published')`);
  const rfqSrc = (await one(`insert into rfqs (org_id, division_id, product_id, title, quantity, unit, status) values ($1, division_id_of('SRC'), $2, 'W8 AE SRC', 100, 'pcs', 'quoting') returning id`, [orgAE, prod.id])).id;
  const qtSrc = (await one(`insert into quotes (code, rfq_id, supplier_id, unit_price_cents, quantity, shipping_cents, incoterm, currency, status, valid_until) values ($1, $2, $3, 100, 100, 0, 'FOB', 'USD', 'sent', now() + interval '14 days') returning id`, [`QT-W8-${stamp.slice(-4)}`, rfqSrc, sup.id])).id;
  const srcRes = await rpc(`select core_approve_quote($1, $2, null, 'test') r`, [orgAE, qtSrc]);
  const srcOrd = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, deposit_cents, total_cents from orders where id = $1`, [srcRes.order_id]);
  const srcPf = await one(`select vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where order_id = $1 and doc_type = 'proforma_invoice'`, [srcRes.order_id]);
  await as(finUid, 'aal2');
  await db.query(`select record_payment($1, $2, 'wallet', $3)`, [srcRes.order_id, Number(srcOrd.deposit_cents), `W8-DEP-${stamp}`]);
  await owner();
  await db.query(`select system_transition_order($1, 'confirmed', 'dep')`, [srcRes.order_id]);
  await db.query(`select system_transition_order($1, 'in_production', 'prod')`, [srcRes.order_id]);
  await db.query(`select system_transition_order($1, 'balance_pending', 'bal')`, [srcRes.order_id]);
  const srcInv = await one(`select vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [srcRes.order_id]);
  ok(
    Number(srcOrd.vat_cents) === 0 && Number(srcOrd.vat_rate_bp) === 0 && srcOrd.vat_label === null && Number(srcOrd.total_cents) === 10000 &&
      Number(srcPf.vat_cents) === 0 && srcPf.vat_label === null && !srcPf.data?.vat_trn &&
      Number(srcInv.vat_cents) === 0 && Number(srcInv.vat_rate_bp) === 0 && srcInv.vat_label === null && Number(srcInv.amount_cents) === 10000 && !srcInv.data?.vat_trn,
    `W8.3c AE Sourcing order, proforma & commercial invoice carry 0 VAT and null vat_label`,
  );

  // ── 3d. Dropship store order + OCT-DS invoice + sample order ──
  let dv = await one(`
    select v.id, v.model_no, v.item_id
      from dropship_variants v
      join dropship_products p on p.id = v.product_id
      join dropship_routes r on r.product_id = p.id and r.destination_country = 'AE' and r.shipping_method = 'standard' and r.is_active
     where p.status = 'active' and p.visible_to_org_id is null and v.pool_kind = 'public' and dropship_product_supplier_eligible(p)
       and exists (select 1 from shipping_rate_cards rc where rc.country = 'AE' and rc.method = 'standard' and rc.active)
       and exists (select 1 from fee_versions fv where fv.status = 'active')
     limit 1
  `);
  if (!dv) {
    const spRow = (await one(`select id from supplier_products where supplier_id = $1 limit 1`, [sup.id]))
      ?? (await one(`insert into supplier_products (supplier_id, product_id, supplier_model, stock_qty) values ($1, $2, 'M-W8', 100) returning id`, [sup.id, prod.id]));
    await db.query(`insert into supplier_product_prices (supplier_id, product_id, incoterm, moq_tier_min, variant_label, price_minor, currency, valid_from) values ($1, $2, 'EXW', 1, '', 1000, 'USD', current_date - 10) on conflict do nothing`, [sup.id, prod.id]);
    const dp = await one(`insert into dropship_products (model_no, octopus_sku, title, description, category, images, source_type, fulfilment_type, product_price_cents, status) values ($1, $1, 'W8 DS Widget', 'Widget', 'Home', array['https://example.com/w8.jpg'], 'partner_supplier', 'fast_ship', 2000, 'active') returning id`, [`DS-W8-${stamp.slice(-4)}`]);
    const im = (await one(`insert into item_master (weight_g, box_l_cm, box_w_cm, box_h_cm, hs_code) values (300, 20, 15, 5, '7323.99') returning id`)).id;
    await as(adminUid, 'aal2');
    await db.query(`select verify_item_hs_code($1, '7323.99', 'W8 test')`, [im]);
    await owner();
    dv = await one(`insert into dropship_variants (product_id, model_no, item_id, supplier_product_id, options, price_adjust_cents) values ($1, $2, $3, $4, '{"Size":"M"}'::jsonb, 0) returning id, model_no, item_id`, [dp.id, `DS-W8-${stamp.slice(-4)}-01`, im, spRow.id]);
    await db.query(`insert into dropship_routes (product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_days_min, est_days_max, is_active) values ($1, 'AE', 'standard', 'DDP', 2600, 5, 8, true)`, [dp.id]);
    await db.query(`insert into shipping_rate_cards (carrier_code, method, carrier_service_code, service_label, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, allows_battery, active, division_id)
      select 'yunexpress', 'standard', 'AE-W8', 'AE Std', 'AE', 400, 50, 100, 30000, 5000, 4, 8, true, true, division_id_of('3PL') where not exists (select 1 from shipping_rate_cards where country = 'AE' and method = 'standard' and active)`);
    await db.query(`insert into fee_versions (version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days)
      select coalesce(max(version), 0) + 1, 120, 40, 0, 0, 300, 0, 'active', now() - interval '1 day', $1, $2, division_id_of('3PL'), 50, 10, 7 from fee_versions where not exists (select 1 from fee_versions where status = 'active')`, [adminUid, finUid]);
  }
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [dv.item_id]);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 30, 'W8 DS stock', $2, null)`, [dv.item_id, defW]);

  await as(uAE, 'aal1');
  const dsOrd = await rpc(
    `select create_dropship_store_order($1, 'manual', $2, '#W8-DS', 'Omar AE', '+971500000001', '{"line1":"1 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', null, 'standard', 'DDP', $3::jsonb) r`,
    [orgAE, `W8-SO-${stamp}`, JSON.stringify([{ variant_id: dv.id, qty: 1, buyer_unit_price_cents: 5000 }])],
  );
  const dsChg = await rpc(`select ds_order_charge(array[$1]::uuid[], 'wallet') r`, [dsOrd.store_order_id]);
  const smp = await rpc(`select create_dropship_sample_order($1, 1, 'AE', 'standard', 'Omar AE', '+971500000001', '{"line1":"1 Marina","city":"Dubai"}'::jsonb, $2) r`, [dv.id, `w8-smp-${stamp}`]);
  await owner();

  const soRow = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents from store_orders where id = $1`, [dsOrd.store_order_id]);
  const dsInv = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, data from documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'store_order_id' = $2`, [orgAE, dsOrd.store_order_id]);
  const dsInvLines = await all(`select description from invoice_lines where document_id = (select invoice_id from dropship_order_intake where store_order_id = $1)`, [dsOrd.store_order_id]);
  ok(
    Number(dsChg.charged) === 1 &&
      Number(soRow.vat_cents) === 0 && Number(soRow.vat_rate_bp) === 0 && soRow.vat_label === null && Number(soRow.total_cents) === Number(soRow.subtotal_cents) &&
      Number(dsInv.vat_cents) === 0 && Number(dsInv.vat_rate_bp) === 0 && dsInv.vat_label === null && Number(dsInv.amount_cents) === Number(soRow.subtotal_cents) &&
      !dsInv.data?.vat_trn && !dsInvLines.some((l) => /UAE VAT/i.test(l.description)) &&
      smp.ok === true && Number(smp.vat_cents) === 0 && Number(smp.total_cents) === Number(smp.subtotal_cents),
    `W8.3d AE Dropship order, OCT-DS invoice & sample order carry 0 VAT, null vat_label, no UAE VAT line`,
  );

  // ── 3e. Direct wallet charges (core_submit_rfq, core_request_service, capture_hold) ──
  await db.query(`insert into service_prices (service_code, currency, amount_minor, effective_from) values ('rfq', 'USD', 500, now() - interval '1 minute')`);
  const svcRow = await one(`select code from services where active and code <> 'rfq' order by code limit 1`);
  if (svcRow) {
    await db.query(`insert into service_prices (service_code, currency, amount_minor, effective_from) values ($1, 'USD', 1500, now() - interval '1 minute')`, [svcRow.code]);
  }
  await service();
  const rfqFeeId = (await one(`select core_submit_rfq($1, $2, 'W8 Fee RFQ', 100, 'details', null, 'AE', 'Dubai', 1000, 'DDP', $3, 'web') id`, [orgAE, uAE, `w8-rfq-${stamp}`])).id;
  if (svcRow) {
    await db.query(`select core_request_service($1, $2, $3, '{}'::jsonb, null::uuid, $4, 'web')`, [orgAE, uAE, svcRow.code, `w8-svc-${stamp}`]);
  }
  const holdId = (await one(`select place_hold($1, 4000, 'sourcing', 'rfq', $2) id`, [orgAE, `w8-hold-${stamp}`])).id;
  await db.query(`select capture_hold($1, 'service_fees', 4000)`, [holdId]);
  await owner();

  const vatAfterDefault = await vatBal();
  const vatLedgerEntriesDefault = (
    await one(
      `select count(*)::int n
         from ledger_entries le
         join ledger_accounts la on la.id = le.account_id
         join journals j on j.id = le.journal_id
        where la.code like 'vat:%'
          and (j.ref_id in ($1, $2, $3, $4) or le.org_id = $5)`,
      [pfId, srcRes.order_id, dsOrd.store_order_id, rfqFeeId, orgAE],
    )
  ).n;
  ok(
    vatAfterDefault === vat0 && vatLedgerEntriesDefault === 0,
    `W8.3e Wallet charges + all default AE flows produced 0 vat:output postings (vatDelta=${vatAfterDefault - vat0}, vatRows=${vatLedgerEntriesDefault})`,
  );

  // ── 4. Opt-in reversibility: flipping charges_vat = true restores 5% for AE and Zero-rated export for GB ──
  if (col) {
    await db.query(`update public.legal_entities set charges_vat = true where id = $1`, [ent.id]);
    const isVatOn = (await one(`select public.is_uae_vat_entity($1) v`, [ent.id])).v;
    const onAE = await one(`select * from public.compute_uae_vat($1, $2, 10000)`, [ent.id, orgAE]);
    const onGB = await one(`select * from public.compute_uae_vat($1, $2, 10000)`, [ent.id, orgGB]);
    ok(
      isVatOn === true &&
        onAE.applies === true && Number(onAE.vat_rate_bp) === 500 && Number(onAE.vat_cents) === 500 && Number(onAE.total_cents) === 10500 && onAE.vat_label === 'UAE VAT (5%)' &&
        onGB.applies === true && Number(onGB.vat_rate_bp) === 0 && Number(onGB.vat_cents) === 0 && Number(onGB.total_cents) === 10000 && onGB.vat_label === 'Zero-rated export',
      `W8.4a Setting charges_vat = true restores 5% UAE VAT for AE (10000+500=10500) and Zero-rated export for GB`,
    );

    await service();
    const pfOnId = (await one(
      `select issue_service_proforma($1, 'brand', 'brand_project', $2, 'W8 VAT-On Brand', $3::jsonb, 'USD') id`,
      [orgAE, `MB-W8ON-${stamp.slice(-4)}`, JSON.stringify([{ description: 'Brand pack VAT on', qty: 1, unit_cents: 20000, amount_cents: 20000 }])],
    )).id;
    const qtOn = (await one(`insert into quotes (code, rfq_id, supplier_id, unit_price_cents, quantity, shipping_cents, incoterm, currency, status, valid_until) values ($1, $2, $3, 100, 100, 0, 'FOB', 'USD', 'sent', now() + interval '14 days') returning id`, [`QT-W8ON-${stamp.slice(-4)}`, rfqSrc, sup.id])).id;
    const srcOn = await rpc(`select core_approve_quote($1, $2, null, 'test') r`, [orgAE, qtOn]);
    await owner();

    const pfOnDoc = await one(`select vat_cents, vat_label, amount_cents, data from documents where id = $1`, [pfOnId]);
    const srcOnOrd = await one(`select vat_cents, vat_label, total_cents from orders where id = $1`, [srcOn.order_id]);

    await as(uAE, 'aal1');
    const dsOn = await rpc(
      `select create_dropship_store_order($1, 'manual', $2, '#W8-DSON', 'Omar AE', '+971500000001', '{"line1":"1 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', null, 'standard', 'DDP', $3::jsonb) r`,
      [orgAE, `W8-SOON-${stamp}`, JSON.stringify([{ variant_id: dv.id, qty: 1, buyer_unit_price_cents: 5000 }])],
    );
    await rpc(`select ds_order_charge(array[$1]::uuid[], 'wallet') r`, [dsOn.store_order_id]);
    await owner();
    const dsOnSo = await one(`select subtotal_cents, vat_cents, vat_label, total_cents from store_orders where id = $1`, [dsOn.store_order_id]);
    const dsOnExpectedVat = Math.round((Number(dsOnSo.subtotal_cents) * 500) / 10000);
    const vatAfterOn = await vatBal();
    const expectedVatGain = 1000 + 500 + dsOnExpectedVat;
    ok(
      Number(pfOnDoc.vat_cents) === 1000 && pfOnDoc.vat_label === 'UAE VAT (5%)' && pfOnDoc.data?.vat_trn === '100074493600003' &&
        Number(srcOnOrd.vat_cents) === 500 && srcOnOrd.vat_label === 'UAE VAT (5%)' &&
        Number(dsOnSo.vat_cents) === dsOnExpectedVat && dsOnSo.vat_label === 'UAE VAT (5%)' &&
        vatAfterOn - vatAfterDefault === expectedVatGain,
      `W8.4b Opting charges_vat = true restores proforma (1000c), sourcing (500c), dropship (${dsOnExpectedVat}c) & vat:output (+${vatAfterOn - vatAfterDefault}c)`,
    );
  } else {
    ok(false, 'W8.4 skipped because legal_entities.charges_vat column does not exist');
  }

  const diff = (await one(`select coalesce(sum(debit_cents - credit_cents), 0)::text d from ledger_entries`)).d;
  ok(diff === '0', `W8.5 Double-entry ledger balanced across all checks (diff=${diff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\nsec0a-w8-no-vat-free-zone: ${failed} check(s) failed` : '\nsec0a-w8-no-vat-free-zone: all checks passed');
process.exit(failed ? 1 : 0);
