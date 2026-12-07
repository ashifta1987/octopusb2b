// UAE Legal Entity (Sanford Middle East DWC LLC) & 5% UAE VAT DB test suite (migration 272 + switch script).
// Works BOTH offline in PGlite (imported via runUaeEntityVatChecks) and against STAGING in a rolled-back transaction.
// Run on staging: node supabase/tests/uae-entity-vat.test.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { applyUaeEntitySwitch, UAE_BANK, UAE_ENTITY, SZ_ENTITY_ID } from '../../scripts/switch-to-uae-entity.mjs';

export async function runUaeEntityVatChecks(db, ctx = {}) {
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
      JSON.stringify(uid ? { sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: nowSec }] } : { role }),
    ]);
    await db.query(`set local role ${role}`);
  };
  const service = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]);
  };
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  await owner();
  if (ctx.staging && fs.existsSync('supabase/migrations/20261101000312_w2_revenue_reporting_and_paylater.sql')) {
    const applied312 = (await one(`select count(*)::int n from public._migrations where name = '20261101000312_w2_revenue_reporting_and_paylater.sql'`)).n;
    if (!applied312) {
      await db.query(fs.readFileSync('supabase/migrations/20261101000312_w2_revenue_reporting_and_paylater.sql', 'utf8'));
    }
  }
  if (ctx.staging && fs.existsSync('supabase/migrations/20261101000318_no_vat_free_zone_entity.sql')) {
    const applied318 = (await one(`select count(*)::int n from public._migrations where name = '20261101000318_no_vat_free_zone_entity.sql'`)).n;
    if (!applied318) {
      await db.query(fs.readFileSync('supabase/migrations/20261101000318_no_vat_free_zone_entity.sql', 'utf8'));
    }
  }

  // ── 1. Schema columns, defaults & grants ──
  const cols = await all(`
    select table_name, column_name
      from information_schema.columns
     where table_schema = 'public'
       and ((table_name = 'legal_entities' and column_name in ('legal_name_ar', 'phone'))
         or (table_name = 'company_profile' and column_name = 'legal_name_ar')
         or (table_name in ('orders', 'proforma_invoices', 'documents', 'payment_checkouts', 'store_orders')
             and column_name in ('subtotal_cents', 'vat_rate_bp', 'vat_cents', 'vat_label')))
  `);
  ok(cols.length === 23, `VAT & entity columns present (${cols.length}/23)`);

  const docAnonGrants = await all(`
    select distinct column_name from information_schema.column_privileges
     where table_schema = 'public' and table_name = 'documents' and grantee = 'anon' and privilege_type = 'SELECT'
       and column_name in ('subtotal_cents', 'vat_rate_bp', 'vat_cents', 'vat_label')
  `);
  const authVatGrants = await all(`
    select table_name, count(distinct column_name)::int n from information_schema.column_privileges
     where table_schema = 'public' and grantee = 'authenticated' and privilege_type = 'SELECT'
       and table_name in ('orders', 'proforma_invoices', 'documents', 'payment_checkouts', 'store_orders')
       and column_name in ('subtotal_cents', 'vat_rate_bp', 'vat_cents', 'vat_label')
     group by 1
  `);
  ok(
    docAnonGrants.length === 4 && authVatGrants.length === 5 && authVatGrants.every((r) => Number(r.n) === 4),
    'customer-safe column grants: documents selectable by anon & authenticated; 5 tables selectable by authenticated',
  );

  // Enable test settings needed across flows (in rolled-back tx)
  await db.query(`insert into site_settings (key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings (key, value, is_public) values ('app_environment', '"staging"'::jsonb, false) on conflict (key) do update set value = '"staging"'::jsonb`);
  const allFeats = Object.fromEntries(
    ['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list', 'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]),
  );
  await db.query(`insert into site_settings (key, value, is_public) values ('dropship_features', $1::jsonb, true) on conflict (key) do update set value = excluded.value`, [JSON.stringify(allFeats)]);
  await db.query(`update payment_option_settings set enabled = true where option in ('pay_now', 'payment_protection', 'pay_later')`);

  const mkUser = async (tag, role = null, div = null) => {
    await owner();
    const mail = `uae-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, email_confirmed_at${ctx.staging ? ', aud, role, instance_id' : ''})
         values (gen_random_uuid(), $1, now()${ctx.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''}) returning id`,
        [mail],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `UAE Test ${tag}`, mail]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    if (div) await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), 'staff')`, [id, div]);
    return id;
  };

  const adminUid = await mkUser('admin', 'admin');
  const finUid = await mkUser('fin', 'finance');
  const fin2Uid = await mkUser('fin2', 'finance');
  const whUid = await mkUser('wh', 'warehouse');

  const mkBuyer = async (tag, country) => {
    await owner();
    const uid = await mkUser(`buyer-${tag}`);
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, $2, 'verified', true) returning id`, [`TEST UAE ${tag} ${stamp}`, country])).id;
    await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on'`, [org]);
    for (const c of ['AE', 'GB', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
    return { uid, org };
  };

  const orgAE = await mkBuyer('ae', 'AE');
  const orgGB = await mkBuyer('gb', 'GB');

  // Seed legacy USD bank row before switch to verify it stays in table as active = false
  await db.query(
    `insert into company_bank_accounts (currency, bank_name, account_holder, account_number, swift, active, legal_entity_id)
     select 'USD', 'Legacy Test Bank', 'Shenzhen Octopus Trading Co., Ltd.', '999-000111-222', 'TESTHKHHXXX', true, $1
      where not exists (select 1 from company_bank_accounts where currency = 'USD' and active)`,
    [SZ_ENTITY_ID],
  );

  // ── 2. Pre-switch (if SZ-OCTOPUS is still default): AE buyer gets 0% VAT, no vat_label, legal_entity_id = SZ ──
  const preEntity = (await one(`select current_legal_entity_id(now()) id`)).id;
  let legacyDocId = null;
  if (preEntity === SZ_ENTITY_ID) {
    await service();
    const prePf = (await one(`select issue_service_proforma($1, 'brand', 'brand_project', 'MB-PRE', 'Pre-switch brand', $2::jsonb, 'USD') id`, [
      orgAE.org,
      JSON.stringify([{ description: 'Pre-switch line', qty: 1, unit_cents: 10000, amount_cents: 10000 }]),
    ])).id;
    await owner();
    const preDoc = await one(`select legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents from documents where id = $1`, [prePf]);
    legacyDocId = prePf;
    ok(
      preDoc.legal_entity_id === SZ_ENTITY_ID && Number(preDoc.vat_cents) === 0 && Number(preDoc.vat_rate_bp) === 0 && preDoc.vat_label === null && Number(preDoc.amount_cents) === 10000,
      'pre-switch (SZ-OCTOPUS): AE buyer has 0 VAT and SZ entity stamped',
    );
  } else {
    ok(true, 'pre-switch skipped (UAE entity already default before test)');
  }

  // Ensure pages.about exists with Shenzhen reference to test idempotent rewrite
  await db.query(
    `insert into pages (slug, title, body, status, is_legal, published_at)
     values ('about', 'About Octopus B2B', 'Octopus B2B is operated by Shenzhen Octopus Trading Co., Ltd.', 'published', false, now())
     on conflict (slug) do update set body = 'Octopus B2B is operated by Shenzhen Octopus Trading Co., Ltd.'`,
  );

  // ── 3. Run UAE Entity Switch TWICE (idempotent) ──
  const sw1 = await applyUaeEntitySwitch(db, { env: 'staging', dryRun: false, writeSnapshot: false, manageTx: false });
  const sw2 = await applyUaeEntitySwitch(db, { env: 'staging', dryRun: false, writeSnapshot: false, manageTx: false });

  const curAfter = (await one(`select current_legal_entity_id(now()) id`)).id;
  const uaeEntRow = await one(`select * from legal_entities where id = $1`, [UAE_ENTITY.id]);
  const szEntRow = await one(`select * from legal_entities where id = $1`, [SZ_ENTITY_ID]);
  const activeUsdBanks = await all(`select * from company_bank_accounts where currency = 'USD' and active = true`);
  const allUsdBanks = await all(`select id, active from company_bank_accounts where currency = 'USD'`);
  const cp = await one(`select * from company_profile where id = 1`);
  const aboutPage = await one(`select body from pages where slug = 'about'`);
  const switchAudit = await one(`select count(*)::int n from audit_log where action = 'legal_entity.switched_to_uae' and entity_id = $1`, [UAE_ENTITY.id]);

  ok(
    curAfter === UAE_ENTITY.id && uaeEntRow.code === 'AE-SANFORD' && uaeEntRow.is_default === true && uaeEntRow.status === 'active'
      && uaeEntRow.legal_name === 'Sanford Middle East DWC LLC' && uaeEntRow.legal_name_ar === UAE_ENTITY.legal_name_ar
      && uaeEntRow.tax_id === '100074493600003' && uaeEntRow.registration_no === 'Licence 1156, Dubai Aviation City Corporation'
      && uaeEntRow.phone === '+971 52 195 2552',
    'entity switch: AE-SANFORD is default active entity with exact Arabic name, Licence 1156, TRN 100074493600003, UAE address & phone',
  );
  ok(szEntRow && szEntRow.is_default === false && szEntRow.status === 'active', 'SZ-OCTOPUS kept active (is_default = false, never deleted)');
  if (legacyDocId) {
    const legacyAfter = await one(`select legal_entity_id, vat_cents from documents where id = $1`, [legacyDocId]);
    ok(legacyAfter.legal_entity_id === SZ_ENTITY_ID && Number(legacyAfter.vat_cents) === 0, 'historical pre-switch document keeps SZ-OCTOPUS & 0 VAT');
  }
  ok(
    activeUsdBanks.length === 1 && activeUsdBanks[0].bank_name === UAE_BANK.bank_name && activeUsdBanks[0].account_number === UAE_BANK.account_number
      && activeUsdBanks[0].swift === UAE_BANK.swift && activeUsdBanks[0].routing_code === UAE_BANK.routing_code
      && activeUsdBanks[0].legal_entity_id === UAE_ENTITY.id && allUsdBanks.some((b) => !b.active),
    'ADCB is the sole active USD bank account linked to AE-SANFORD; old USD accounts kept inactive',
  );
  ok(
    cp.legal_name === UAE_ENTITY.legal_name && cp.legal_name_ar === UAE_ENTITY.legal_name_ar && cp.tax_id === UAE_ENTITY.tax_id
      && cp.registration_no === UAE_ENTITY.registration_no && cp.legal_name_cn === null && cp.address_cn === null
      && aboutPage.body.includes(UAE_ENTITY.legal_name) && aboutPage.body.includes(UAE_ENTITY.tax_id) && !/Shenzhen Octopus/i.test(aboutPage.body)
      && sw2.alreadySwitched === true && Number(switchAudit.n) >= 1 && !sw1.after?.pages_about?.body?.includes('100074493600003100074493600003'),
    'company_profile & pages.about updated, switch script is idempotent on replay, audit row written',
  );

  // Migration 318 (owner decision 6 Dec 2026): free-zone AE-SANFORD defaults charges_vat = false; explicitly enable inside rolled-back tx to verify VAT machinery
  const hasChargesVatCol = (await one(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = 'legal_entities' and column_name = 'charges_vat'`)).n > 0;
  if (hasChargesVatCol) {
    ok(uaeEntRow.charges_vat === false, 'AE-SANFORD defaults charges_vat = false (free-zone entity)');
    await db.query(`update public.legal_entities set charges_vat = true where id = $1`, [UAE_ENTITY.id]);
  }

  // ── 4. Top-up prepayment (confirm_bank_transfer): 0 VAT ──
  await as(orgAE.uid, 'aal1');
  const topupReq = (await one(`select submit_bank_transfer(1000000, $1 || '/slip.pdf', 'TT-UAE-1') id`, [orgAE.org])).id;
  if ((await one(`select to_regclass('public.staff_approvals') t`)).t) {
    await as(finUid, 'aal2');
    const req = (await one(`select staff_approval_request('payment', 1000000, 'USD', 'UAE top-up test', 'wallet_topup', $1, $2, '{}'::jsonb, null) x`, [topupReq, orgAE.org])).x;
    if (req?.id) {
      await as(adminUid, 'aal2');
      await db.query(`select staff_approval_decide($1, true, 'confirmed', null)`, [req.id]);
    }
  }
  await as(adminUid, 'aal2');
  const topupReceiptId = (await one(`select confirm_bank_transfer($1, 1000000, 'AE-REF-001', null) id`, [topupReq])).id;
  await owner();
  const topupDoc = await one(`select doc_type, number, legal_entity_id, vat_cents, amount_cents from documents where id = $1`, [topupReceiptId]);
  const topupVatEntry = await one(`select count(*)::int n from ledger_entries le join ledger_accounts la on la.id = le.account_id where la.code like 'vat:%' and le.journal_id in (select id from journals where ref_id = $1)`, [topupReq]);
  ok(
    topupDoc.doc_type === 'receipt' && topupDoc.legal_entity_id === UAE_ENTITY.id && Number(topupDoc.vat_cents) === 0
      && Number(topupDoc.amount_cents) === 1000000 && Number(topupVatEntry.n) === 0,
    `wallet top-up prepayment: ${topupDoc.number} under AE-SANFORD with 0 VAT and 0 vat:output ledger entries`,
  );

  // Also fund GB buyer wallet directly
  await db.query(
    `select post_journal('UAE test GB wallet fund', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 1000000, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 1000000, 'org', $1)
     ), $2, 'topup', 'organization', $1)`,
    [orgGB.org, `uae-gb-fund-${stamp}`],
  );

  // Baseline UAE VAT output balance before revenue flows
  const vatBal = async () => Number((await one(`select coalesce(sum(credit_cents - debit_cents), 0)::bigint b from ledger_entries where account_id = vat_output_account('USD')`)).b);
  const vat0 = await vatBal();

  // Ensure at least one supplier, sourcing product, fee version, AE/GB rate cards, and dropship variant exist (self-contained in PGlite too)
  let sup = await one(`select id from suppliers where verified and archived_at is null limit 1`);
  if (!sup) {
    sup = await one(`insert into suppliers (code, legal_name, country, verified) values ($1, 'UAE Test Supplier Ltd', 'CN', true) returning id`, [`SUP-U-${stamp.slice(-4)}`]);
  }
  let prod = await one(`select id from products where supplier_id = $1 limit 1`, [sup.id]);
  if (!prod) {
    const srcIm = (await one(`insert into item_master (weight_g, hs_code) values (250, '7323.99') returning id`)).id;
    prod = await one(`insert into products (external_id, division_id, item_id, slug, title, supplier_id, status, moq, incoterm, unit) values ($1, division_id_of('SRC'), $2, $3, 'UAE Test Sourcing Item', $4, 'live', 10, 'FOB', 'pcs') returning id`, [`EXT-S-${stamp}`, srcIm, `uae-src-${stamp}`, sup.id]);
  }
  const mkSourcing = async (buyerOrg, tag) => {
    await owner();
    const rfqId = (await one(`insert into rfqs (org_id, division_id, product_id, title, quantity, unit, status) values ($1, division_id_of('SRC'), $2, $3, 100, 'pcs', 'quoting') returning id`, [buyerOrg, prod.id, `UAE Sourcing ${tag}`])).id;
    const qtId = (await one(`insert into quotes (code, rfq_id, supplier_id, unit_price_cents, quantity, shipping_cents, incoterm, currency, status, valid_until) values ($1, $2, $3, 100, 100, 0, 'FOB', 'USD', 'sent', now() + interval '14 days') returning id`, [`QT-U-${tag}-${stamp.slice(-4)}`, rfqId, sup.id])).id;
    await db.query(`insert into terms_versions (version, kind, status, sections, published_at) select 'v1.0', 'general', 'published', '[]'::jsonb, now() where not exists (select 1 from terms_versions where kind = 'general' and status = 'published')`);
    return (await one(`select core_approve_quote($1, $2, null, 'test') r`, [buyerOrg, qtId])).r;
  };
  const srcAE = await mkSourcing(orgAE.org, 'ae');
  const srcGB = await mkSourcing(orgGB.org, 'gb');
  const ordAE = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents from orders where id = $1`, [srcAE.order_id]);
  const ordGB = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents from orders where id = $1`, [srcGB.order_id]);
  const pfDocAE = await one(`select id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents from documents where order_id = $1 and doc_type = 'proforma_invoice'`, [srcAE.order_id]);
  ok(
    Number(ordAE.subtotal_cents) === 10000 && Number(ordAE.vat_rate_bp) === 500 && Number(ordAE.vat_cents) === 500
      && ordAE.vat_label === 'UAE VAT (5%)' && Number(ordAE.total_cents) === 10500 && pfDocAE.legal_entity_id === UAE_ENTITY.id && Number(pfDocAE.vat_cents) === 500,
    'Sourcing AE order & proforma: 10,000 + 500 UAE VAT (5%) = 10,500',
  );
  ok(
    Number(ordGB.subtotal_cents) === 10000 && Number(ordGB.vat_rate_bp) === 0 && Number(ordGB.vat_cents) === 0
      && ordGB.vat_label === 'Zero-rated export' && Number(ordGB.total_cents) === 10000,
    'Sourcing GB order & proforma: 10,000 + 0 Zero-rated export = 10,000',
  );

  // Pay AE sourcing deposit, move through workflow to balance_pending -> issues Tax Invoice with VAT
  await as(finUid, 'aal2');
  await db.query(`select record_payment($1, 3150, 'wallet', 'UAE-SRC-DEP')`, [srcAE.order_id]);
  await owner();
  await db.query(`select system_transition_order($1, 'confirmed', 'dep')`, [srcAE.order_id]);
  await db.query(`select system_transition_order($1, 'in_production', 'prod')`, [srcAE.order_id]);
  await db.query(`select system_transition_order($1, 'balance_pending', 'bal')`, [srcAE.order_id]);
  const srcInvAE = await one(`select id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [srcAE.order_id]);
  ok(srcInvAE && srcInvAE.legal_entity_id === UAE_ENTITY.id && Number(srcInvAE.subtotal_cents) === 10000 && Number(srcInvAE.vat_cents) === 500 && Number(srcInvAE.amount_cents) === 10500,
    'Sourcing AE Tax Invoice on balance_pending preserves 5% VAT (10,000 + 500 = 10,500)');

  // ── 6. Service Proforma + Partial/Full Payment ──
  await service();
  const spfAE = (await one(`select issue_service_proforma($1, 'brand', 'brand_project', 'MB-UAE-1', 'Brand Pack AE', $2::jsonb, 'USD') id`, [
    orgAE.org,
    JSON.stringify([{ description: 'Custom mould & design', qty: 1, unit_cents: 20000, amount_cents: 20000 }]),
  ])).id;
  await owner();
  const spfAEDoc = await one(`select subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents from documents where id = $1`, [spfAE]);
  const spfLines = await all(`select description, amount_cents, ref_type from invoice_lines where document_id = $1 order by created_at`, [spfAE]);
  await as(orgAE.uid, 'aal1');
  const pPart = (await one(`select pay_service_proforma($1, 10500, 'wallet', null, 'uae-spf-1') r`, [spfAE])).r;
  const pFinal = (await one(`select pay_service_proforma($1, 10500, 'wallet', null, 'uae-spf-2') r`, [spfAE])).r;
  await owner();
  const sTaxAE = await one(`select subtotal_cents, vat_cents, vat_label, amount_cents, legal_entity_id from documents where id = $1`, [pFinal.invoice_id]);
  ok(
    Number(spfAEDoc.subtotal_cents) === 20000 && Number(spfAEDoc.vat_cents) === 1000 && Number(spfAEDoc.amount_cents) === 21000
      && spfLines.some((l) => l.description === 'UAE VAT (5%)' && Number(l.amount_cents) === 1000)
      && !pPart.invoice_id && pFinal.fully_paid && Number(sTaxAE.vat_cents) === 1000 && Number(sTaxAE.amount_cents) === 21000 && sTaxAE.legal_entity_id === UAE_ENTITY.id,
    'Service Proforma AE: 20,000 + 1,000 VAT = 21,000 with separate VAT line; final payment issues matching Tax Invoice',
  );

  // ── 7. Turnkey Proforma + Void ──
  const tkProj = (await one(`insert into tk_client_projects (title, stage, status, org_id) values ('UAE Turnkey Store', 'sourcing', 'open', $1) returning id`, [orgAE.org])).id;
  const tkPfId = (await one(`select tk_issue_fee_proforma($1, 'sourcing', 'audit', 50000) id`, [tkProj])).id;
  const tkPfDoc = await one(`select subtotal_cents, vat_cents, amount_cents from documents where id = $1`, [tkPfId]);
  const vatBeforeVoid = await vatBal();
  await db.query(`select tk_void_fee_document($1)`, [tkPfId]);
  const vatAfterVoid = await vatBal();
  ok(
    Number(tkPfDoc.subtotal_cents) === 50000 && Number(tkPfDoc.vat_cents) === 2500 && Number(tkPfDoc.amount_cents) === 52500
      && vatBeforeVoid - vatAfterVoid === 2500,
    'Turnkey AE fee proforma adds 2,500 VAT (total 52,500); voiding reverses 2,500 vat:output liability cleanly',
  );

  // ── 8. MOQ Pool Settlement (AE 5% vs GB 0%) ──
  const poolIm = (await one(`insert into item_master (weight_g, hs_code) values (250, '7323.99') returning id`)).id;
  const pTierProd = (await one(`insert into products (external_id, division_id, item_id, slug, title, supplier_id, status, moq, incoterm, unit) values ($1, division_id_of('POOL'), $2, $3, 'UAE Pool Item', $4, 'live', 10, 'FOB', 'pcs') returning id`, [`EXT-P-${stamp}`, poolIm, `uae-pool-${stamp}`, sup.id])).id;
  await db.query(`insert into price_tiers (product_id, min_qty, unit_price_cents, currency) values ($1, 10, 1000, 'USD')`, [pTierProd]);
  const poolId = (await one(`insert into pools (code, product_id, supplier_id, division_id, status, target_qty, filled_qty, min_pledge, max_buyers, deadline_at, pool_price_minor, currency, deposit_pct, is_seed) values ($1, $2, $3, division_id_of('POOL'), 'open', 20, 20, 10, 10, now() + interval '5 days', 1000, 'USD', 30, true) returning id`, [`POOL-U-${stamp.slice(-4)}`, pTierProd, sup.id])).id;
  await db.query(`insert into pool_pledges (pool_id, org_id, division_id, qty, deposit_minor, currency, pay_source, status, is_seed) values ($1, $2, division_id_of('POOL'), 10, 3000, 'USD', 'wallet', 'paid', true), ($1, $3, division_id_of('POOL'), 10, 3000, 'USD', 'wallet', 'paid', true)`, [poolId, orgAE.org, orgGB.org]);
  await db.query(`select post_journal('Pool escrow prefill', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 6000, 'credit', 0), jsonb_build_object('account', escrow_account('USD'), 'debit', 0, 'credit', 6000)), $1, 'pools', 'pool', $2)`, [`uae-pool-esc-${stamp}`, poolId]);
  await db.query(`select settle_pool($1)`, [poolId]);
  const poolDocAE = await one(`select subtotal_cents, vat_cents, vat_label, amount_cents from documents where org_id = $1 and doc_type = 'proforma_invoice' and data ->> 'pool' is not null`, [orgAE.org]);
  const poolDocGB = await one(`select subtotal_cents, vat_cents, vat_label, amount_cents from documents where org_id = $1 and doc_type = 'proforma_invoice' and data ->> 'pool' is not null`, [orgGB.org]);
  ok(
    Number(poolDocAE.subtotal_cents) === 10000 && Number(poolDocAE.vat_cents) === 500 && poolDocAE.vat_label === 'UAE VAT (5%)'
      && Number(poolDocGB.subtotal_cents) === 10000 && Number(poolDocGB.vat_cents) === 0 && poolDocGB.vat_label === 'Zero-rated export',
    'MOQ pool settle_pool: AE buyer charged 5% UAE VAT; GB buyer Zero-rated export (0% VAT)',
  );

  // ── 9. Warehouse 3PL Monthly Invoice (wh_invoice_issue) ──
  await db.query(`insert into wh_clients (org_id, plan_code, preferred_warehouse, created_at) values ($1, 'custom', 'FS-01', '2025-01-01') on conflict (org_id) do nothing`, [orgAE.org]);
  await db.query(`insert into wh_rate_versions (plan_code, warehouse_code, version, receiving_per_carton_cents, storage_per_pallet_month_cents, pick_pack_first_cents, pick_pack_extra_cents, returns_per_item_cents, min_monthly_cents, status, proposed_by, approved_by, effective_from) select 'custom', null, coalesce(max(version), 0) + 1, 100, 3000, 150, 50, 80, 100000, 'superseded', $1, $2, '2025-01-01+08'::timestamptz from wh_rate_versions where plan_code = 'custom'`, [adminUid, finUid]);
  await db.query(`insert into wh_asns (org_id, warehouse_code, source, expected_date, cartons, status, received_at, created_at) values ($1, 'FS-01', 'client', '2025-02-05', 10, 'received', '2025-02-05 10:00+08'::timestamptz, '2025-02-02 10:00+08'::timestamptz)`, [orgAE.org]);
  await as(adminUid, 'aal2');
  const whRes = (await one(`select wh_invoice_issue($1, '2025-02-01'::date) r`, [orgAE.org])).r;
  await owner();
  const whRow = await one(`select total_cents from wh_invoices where id = $1`, [whRes.id]);
  const whDoc = await one(`select subtotal_cents, vat_cents, vat_label, amount_cents, legal_entity_id from documents where id = $1`, [whRes.document_id]);
  ok(
    Number(whRow.total_cents) === 100000 && Number(whDoc.subtotal_cents) === 100000 && Number(whDoc.vat_cents) === 5000
      && Number(whDoc.amount_cents) === 105000 && whDoc.vat_label === 'UAE VAT (5%)' && whDoc.legal_entity_id === UAE_ENTITY.id,
    '3PL warehouse AE invoice: wh_invoices keeps ex-VAT 100,000 while document carries +5,000 VAT = 105,000 total',
  );

  // ── 10. SaaS Subscription + Refund / Credit Note ──
  await db.query(`
    insert into saas_plans (code, name, service, division_id, billing_interval, price_cents, active, is_test)
    values ('dropship_growth_monthly', 'Dropship Growth', 'dropship', division_id_of('SRC'), 'monthly', 2900, true, true)
    on conflict (code) do update set active = true
  `);
  await as(orgAE.uid, 'aal1');
  const saasAE = (await one(`select subscribe_saas_plan($1, 'dropship_growth_monthly', 'pay_now', 'wallet', $2) r`, [orgAE.org, `uae-saas-ae-${stamp}`])).r;
  await owner();
  const saasInv = await one(`select subtotal_cents, vat_cents, vat_label, amount_cents, legal_entity_id from documents where id = $1`, [saasAE.invoice_id]);
  const expectedSaasVat = Math.round((Number(saasInv.subtotal_cents) * 500) / 10000);
  ok(
    Number(saasInv.vat_cents) === expectedSaasVat && Number(saasInv.amount_cents) === Number(saasInv.subtotal_cents) + expectedSaasVat
      && saasInv.vat_label === 'UAE VAT (5%)' && saasInv.legal_entity_id === UAE_ENTITY.id,
    `SaaS subscription AE: subtotal ${saasInv.subtotal_cents} + VAT ${saasInv.vat_cents} = ${saasInv.amount_cents}`,
  );

  // Partial 50% refund on SaaS AE Tax Invoice -> Credit Note with proportional VAT & vat:output debit
  const vatBeforeCn = await vatBal();
  const halfGross = Math.floor(Number(saasInv.amount_cents) / 2);
  await as(adminUid, 'aal2');
  const refRes = (await one(`select issue_payment_refund($1, $2, $3, 'UAE partial refund', 'wallet', $4) r`, [orgAE.org, saasAE.invoice_id, halfGross, `uae-ref-${stamp}`])).r;
  await owner();
  const cnDoc = await one(`select legal_entity_id, subtotal_cents, vat_cents, vat_label, amount_cents from documents where id = $1`, [refRes.credit_note_id]);
  const vatAfterCn = await vatBal();
  ok(
    cnDoc.legal_entity_id === UAE_ENTITY.id && Number(cnDoc.vat_cents) > 0
      && Number(cnDoc.subtotal_cents) + Number(cnDoc.vat_cents) === halfGross
      && vatBeforeCn - vatAfterCn === Number(cnDoc.vat_cents),
    `Tax Credit Note AE: credits ${halfGross} (${cnDoc.subtotal_cents} net + ${cnDoc.vat_cents} VAT), reducing vat:output by ${cnDoc.vat_cents}`,
  );

  // ── 11. Dropshipping Orders (Wallet, Cancel VAT CN, Payment Protection Release, Sample, Reweigh, Billing) ──
  let dv = await one(`
    select v.id, v.model_no, v.item_id
      from dropship_variants v
      join dropship_products p on p.id = v.product_id
      join dropship_routes r on r.product_id = p.id and r.destination_country = 'AE' and r.shipping_method = 'standard' and r.is_active
     where p.status = 'active' and p.visible_to_org_id is null
       and dropship_product_supplier_eligible(p)
     limit 1
  `);
  if (!dv) {
    const spRow = (await one(`select id from supplier_products where supplier_id = $1 limit 1`, [sup.id]))
      ?? (await one(`insert into supplier_products (supplier_id, product_id, supplier_model, stock_qty) values ($1, $2, 'M-UAE', 100) returning id`, [sup.id, prod.id]));
    await db.query(`insert into supplier_product_prices (supplier_id, product_id, incoterm, moq_tier_min, variant_label, price_minor, currency, valid_from) values ($1, $2, 'EXW', 1, '', 1000, 'USD', current_date - 10) on conflict do nothing`, [sup.id, prod.id]);
    const dsNum = String(900000 + Math.floor(Math.random() * 90000));
    const dp = await one(`insert into dropship_products (model_no, octopus_sku, title, description, category, images, source_type, fulfilment_type, product_price_cents, status) values ($1, $1, 'UAE Dropship Widget', 'Widget', 'Home', array['https://example.com/w.jpg'], 'partner_supplier', 'fast_ship', 2000, 'active') returning id`, [`DS-${dsNum}`]);
    const im = await one(`insert into item_master (weight_g, box_l_cm, box_w_cm, box_h_cm, hs_code) values (300, 20, 15, 5, '7323.99') returning id`);
    await as(adminUid, 'aal2');
    await db.query(`select verify_item_hs_code($1, '7323.99', 'UAE test')`, [im.id]);
    await owner();
    const vNew = await one(`insert into dropship_variants (product_id, model_no, item_id, supplier_product_id, options, price_adjust_cents) values ($1, $2, $3, $4, '{"Size":"M"}'::jsonb, 0) returning id, model_no, item_id`, [dp.id, `DS-${dsNum}-01`, im.id, spRow.id]);
    await db.query(`insert into dropship_routes (product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_days_min, est_days_max, is_active) values ($1, 'AE', 'standard', 'DDP', 2600, 5, 8, true), ($1, 'GB', 'standard', 'DAP', 2500, 6, 10, true)`, [dp.id]);
    await db.query(`insert into shipping_rate_cards (carrier_code, method, carrier_service_code, service_label, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, allows_battery, active, division_id)
      select 'yunexpress', 'standard', 'AE-U', 'AE Std', 'AE', 400, 50, 100, 30000, 5000, 4, 8, true, true, division_id_of('3PL') where not exists (select 1 from shipping_rate_cards where country = 'AE' and method = 'standard' and active)`);
    await db.query(`insert into shipping_rate_cards (carrier_code, method, carrier_service_code, service_label, country, base_cents, per_100g_cents, step_g, max_weight_g, volumetric_divisor, days_min, days_max, allows_battery, active, division_id)
      select 'yunexpress', 'standard', 'GB-U', 'GB Std', 'GB', 400, 50, 100, 30000, 5000, 5, 9, true, true, division_id_of('3PL') where not exists (select 1 from shipping_rate_cards where country = 'GB' and method = 'standard' and active)`);
    await db.query(`insert into fee_versions (version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days)
      select coalesce(max(version), 0) + 1, 120, 40, 0, 0, 300, 0, 'active', now() - interval '1 day', $1, $2, division_id_of('3PL'), 50, 10, 7 from fee_versions where not exists (select 1 from fee_versions where status = 'active')`, [adminUid, finUid]);
    dv = vNew;
  }
  await db.query(`insert into dropship_routes (product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_days_min, est_days_max, is_active) select v.product_id, 'GB', 'standard', 'DAP', 2500, 6, 10, true from dropship_variants v where v.id = $1 on conflict (product_id, destination_country, shipping_method) do nothing`, [dv.id]);
  if (dv) {
    const defW = (await one(`select default_warehouse_code() c`)).c;
    await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [dv.item_id]);
    await db.query(`select record_warehouse_stock_movement($1, 'inbound', 30, 'UAE VAT test stock', $2, null)`, [dv.item_id, defW]);

    // 11a. Store Order AE (wallet) + GB (DAP)
    await as(orgAE.uid, 'aal1');
    const dsOrdAE = (await one(`select create_dropship_store_order($1, 'manual', $2, '#DS-AE', 'Omar AE', '+971500000001', '{"line1":"1 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', null, 'standard', 'DDP', $3::jsonb) r`, [
      orgAE.org,
      `UAE-SO-AE-${stamp}`,
      JSON.stringify([{ variant_id: dv.id, qty: 1, buyer_unit_price_cents: 5000 }]),
    ])).r;
    const chDsAE = (await one(`select ds_order_charge(array[$1]::uuid[], 'wallet') r`, [dsOrdAE.store_order_id])).r;

    await as(orgGB.uid, 'aal1');
    const dsOrdGB = (await one(`select create_dropship_store_order($1, 'manual', $2, '#DS-GB', 'Bob GB', '+447700000000', '{"line1":"10 Fleet St","city":"London","country":"GB"}'::jsonb, 'GB', 'USD', null, 'standard', 'DAP', $3::jsonb) r`, [
      orgGB.org,
      `UAE-SO-GB-${stamp}`,
      JSON.stringify([{ variant_id: dv.id, qty: 1, buyer_unit_price_cents: 5000 }]),
    ])).r;
    await owner();
    const soRowAE = await one(`select * from store_orders where id = $1`, [dsOrdAE.store_order_id]);
    const soRowGB = await one(`select * from store_orders where id = $1`, [dsOrdGB.store_order_id]);
    const dsInvAE = await one(`select id, legal_entity_id, subtotal_cents, vat_cents, amount_cents from documents where org_id = $1 and doc_type = 'commercial_invoice' and data ->> 'store_order_id' = $2`, [orgAE.org, soRowAE.id]);
    const dsVatExpected = Math.round((Number(soRowAE.subtotal_cents) * 500) / 10000);
    ok(
      Number(soRowAE.vat_cents) === dsVatExpected && Number(soRowAE.total_cents) === Number(soRowAE.subtotal_cents) + dsVatExpected
        && Number(chDsAE.charged) === 1 && Number(dsInvAE.vat_cents) === dsVatExpected && dsInvAE.legal_entity_id === UAE_ENTITY.id
        && Number(soRowGB.vat_cents) === 0 && soRowGB.vat_label === 'Zero-rated export',
      `Dropship store order: AE charged ${dsVatExpected}¢ 5% VAT on OCT-DS invoice; GB Zero-rated export`,
    );

    // 11a-bis. Reweigh AE charge (5% VAT) + Dispute refund (reverses vat:output)
    await as(orgAE.uid, 'aal1');
    await db.query(`select create_mandate('dropship', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
    await owner();
    const fvWithTol = await one(`select id from fee_versions where weigh_tolerance_g is not null order by version desc limit 1`);
    const rwFvId = fvWithTol?.id
      ?? (await one(`insert into fee_versions (version, pick_pack_first_cents, pick_pack_extra_cents, packaging_cents, storage_per_cbm_day_cents, return_handling_cents, insurance_bp, status, effective_from, proposed_by, approved_by, division_id, weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days)
           select coalesce(max(version), 0) + 2, 120, 40, 0, 0, 300, 0, 'superseded', now(), $1, $2, division_id_of('3PL'), 50, 10, 7 from fee_versions returning id`, [adminUid, finUid])).id;
    await db.query(`update store_orders set fee_version_id = $1 where id = $2`, [rwFvId, soRowAE.id]);
    const rwBox = (await one(`insert into wh_boxes (warehouse_code, code, name, length_mm, width_mm, height_mm, tare_g) values ($1, $2, 'UAE RW Box', 100, 100, 100, 50) returning id`, [defW, `URW${stamp.slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`])).id;
    await db.query(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, box_id, expected_weight_g, tolerance_g, measured_weight_g, packed_at)
       values ($1, 'dropship', $2, 'Omar AE', '{"line1":"1 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'packed', $3, $4, 10, $4, now())
       on conflict do nothing`, [defW, soRowAE.id, rwBox, Number(soRowAE.billed_weight_g) + 500]);
    await as(adminUid, 'aal2');
    const rwCh = (await one(`select ds10_reweigh_decide($1, 'charge') r`, [soRowAE.id])).r;
    await owner();
    const rwRow = await one(`select id, invoice_id, amount_cents from dropship_reweighs where store_order_id = $1`, [soRowAE.id]);
    const rwInv = await one(`select subtotal_cents, vat_cents, amount_cents, legal_entity_id from documents where id = $1`, [rwRow.invoice_id]);
    await as(orgAE.uid, 'aal1');
    await db.query(`select ds10_reweigh_dispute($1, 'Check parcel weight photo please')`, [rwRow.id]);
    const vatBeforeRwRef = await (async () => { await owner(); return vatBal(); })();
    await as(adminUid, 'aal2');
    await db.query(`select ds10_reweigh_dispute_decide($1, true, 'Verified extra carton; refunded in full')`, [rwRow.id]);
    await owner();
    const vatAfterRwRef = await vatBal();
    ok(
      rwCh.decision === 'charge' && rwInv.legal_entity_id === UAE_ENTITY.id && Number(rwInv.vat_cents) > 0
        && Number(rwInv.subtotal_cents) + Number(rwInv.vat_cents) === Number(rwInv.amount_cents)
        && vatBeforeRwRef - vatAfterRwRef === Number(rwInv.vat_cents),
      `Dropship reweigh AE: invoice VAT ${rwInv.vat_cents}¢ charged & reversed cleanly on dispute`,
    );

    // 11b. Dropship Payment Protection hold + release -> OCT-DS with 5% VAT + vat:output journal
    await as(orgAE.uid, 'aal1');
    const dsProtOrd = (await one(`select create_dropship_store_order($1, 'manual', $2, '#DS-PR', 'Omar Prot', '+971500000001', '{"line1":"1 Marina","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', null, 'standard', 'DDP', $3::jsonb) r`, [
      orgAE.org,
      `UAE-SO-PROT-${stamp}`,
      JSON.stringify([{ variant_id: dv.id, qty: 1, buyer_unit_price_cents: 5000 }]),
    ])).r;
    await owner();
    const protRow = await one(`select * from store_orders where id = $1`, [dsProtOrd.store_order_id]);
    await as(orgAE.uid, 'aal1');
    const hProtId = (await one(`select pay_with_protection_wallet('dropship', 'dropship_order', $1, $2, 'USD', $3) ->> 'hold_id' id`, [protRow.id, protRow.total_cents, `uae-prot-${stamp}`])).id;
    await as(adminUid, 'aal2');
    await db.query(`select finance_act_on_escrow_hold($1::uuid, 'release', $2::bigint, 'UAE protection release', 'wallet')`, [hProtId, protRow.total_cents]);
    await owner();
    const protInv = await one(`select subtotal_cents, vat_cents, amount_cents from documents where id = (select invoice_id from escrow_holds where id = $1)`, [hProtId]);
    ok(Number(protInv.vat_cents) === Number(protRow.vat_cents) && Number(protInv.amount_cents) === Number(protRow.total_cents),
      'Dropship payment protection release issues OCT-DS Tax Invoice with exact 5% VAT & posts vat:output');

    // 11c. Dropship Sample Order + Weekly Statement
    await as(orgAE.uid, 'aal1');
    const smpAE = (await one(`select create_dropship_sample_order($1, 1, 'AE', 'standard', 'Omar AE', '+971500000001', '{"line1":"1 Marina","city":"Dubai"}'::jsonb, $2) r`, [dv.id, `uae-smp-${stamp}`])).r;
    await owner();
    const smpVat = Math.round((Number(smpAE.subtotal_cents) * 500) / 10000);
    const stmtAE = (await one(`select generate_dropship_weekly_statement($1, now() - interval '1 hour', now() + interval '1 minute') r`, [orgAE.org])).r;
    const stmtDocAE = await one(`select legal_entity_id, amount_cents from documents where id = $1`, [stmtAE.statement_id]);
    ok(smpAE.ok === true && Number(smpAE.vat_cents) === smpVat && stmtDocAE.legal_entity_id === UAE_ENTITY.id && Number(stmtAE.total_cents) > 0,
      'Dropship sample order & STMT-DS statement under AE-SANFORD include UAE 5% VAT accurately');

    // 11d. Dropship Billing Plan Charge (ds_billing_charge)
    await as(orgAE.uid, 'aal1');
    await db.query(`select create_mandate('saas', 'USD', 'v1.0', true, null, null, null, null, null, null, null)`);
    await owner();
    const saasCur = await one(`select enabled from saas_billing_settings where id = 1`);
    if (!saasCur?.enabled) {
      await as(adminUid, 'aal2');
      await db.query(`select saas_switch_propose(true, null, 'UAE VAT test enable SaaS billing')`);
      await as(finUid, 'aal2');
      await db.query(`select saas_switch_decide(true, 'Approved')`);
      await owner();
    }
    await db.query(`insert into dropship_plans (code, name, price_cents, active) values ('uae_test_plan', 'UAE Plan', 4000, true) on conflict (code) do update set price_cents = 4000, active = true`);
    await db.query(`insert into dropship_plan_subscriptions (org_id, status, plan_code, plan_approved_at) values ($1, 'trial', 'uae_test_plan', now()) on conflict (org_id) do update set status = 'trial', plan_code = 'uae_test_plan', plan_approved_at = now()`, [orgAE.org]);
    const billRes = (await one(`select ds_billing_charge($1) r`, [orgAE.org])).r;
    ok(billRes.ok === true && Number(billRes.subtotal_cents) === 4000 && Number(billRes.vat_cents) === 200 && Number(billRes.amount_cents) === 4200,
      'Dropship monthly plan ds_billing_charge AE: 4,000 + 200 VAT = 4,200');
  } else {
    ok(false, 'fixture: active Dropship variant with AE route required for Dropship VAT checks');
  }

  // ── 12. Division Report Ex-VAT Check & Double-Entry Ledger Balance ──
  await as(adminUid, 'aal2');
  const repRows = await all(`select * from division_report(null, null, true)`);
  const repTotal = repRows.reduce((s, r) => s + Number(r.revenue_converted_minor), 0);
  await owner();
  const NOT_PF = `coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
    and not (j.ref_type = 'document' and exists (select 1 from documents x where x.id = j.ref_id and (x.doc_type = 'proforma_invoice' or (x.doc_type in ('commercial_invoice', 'credit_note') and coalesce(x.status, '') not in ('void', 'cancelled')))))
    and not (j.ref_type = 'order' and exists (select 1 from documents x where x.order_id = j.ref_id and x.doc_type = 'commercial_invoice' and coalesce(x.status, '') not in ('void', 'cancelled')))
    and not (j.ref_type = 'store_order' and (
      (coalesce(j.idempotency_key, '') ~ '^(ds-charge|ds-paylater-ar|pay-ds-agg):' and exists (select 1 from dropship_order_intake x join documents d on d.id = x.invoice_id where x.store_order_id = j.ref_id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')))
      or (coalesce(j.idempotency_key, '') ~ '^ds-refund:' and exists (select 1 from dropship_order_intake x join documents d on d.id = x.credit_document_id where x.store_order_id = j.ref_id and d.doc_type = 'credit_note' and coalesce(d.status, '') not in ('void', 'cancelled')))
      or (coalesce(j.idempotency_key, '') ~ '^ds10-reweigh:' and exists (select 1 from dropship_reweighs rw join documents d on d.id = rw.invoice_id where rw.store_order_id = j.ref_id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')))
      or (coalesce(j.idempotency_key, '') ~ '^ds10-reweigh-refund:' and exists (select 1 from dropship_reweighs rw join documents d on d.id = rw.credit_document_id where rw.store_order_id = j.ref_id and d.doc_type = 'credit_note' and coalesce(d.status, '') not in ('void', 'cancelled')))
    ))
    and not (j.ref_type = 'wallet_hold' and exists (select 1 from escrow_holds h join documents d on d.id = h.invoice_id where h.id = j.ref_id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')))
    and not (j.ref_type = 'dropship_plan_charge' and exists (select 1 from dropship_plan_charges c join documents d on d.id = c.invoice_id where c.id = j.ref_id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')))
    and not (j.ref_type = 'payment' and (
      exists (select 1 from payment_checkouts chk join documents d on d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled') and chk.target_type = 'saas_subscription' and d.data ->> 'subscription_id' = chk.target_id::text where chk.id = j.ref_id)
      or exists (select 1 from payments p join documents d on d.order_id = p.order_id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled') where p.id = j.ref_id)
    ))`;
  const PAID_B2B_ORD = `o.status <> 'cancelled' and o.total_cents > 0 and o.paid_cents >= o.total_cents
    and not exists (select 1 from documents d where d.order_id = o.id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled'))
    and not exists (select 1 from payments p join journals j on j.ref_type = 'payment' and j.ref_id = p.id join ledger_entries le on le.journal_id = j.id join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue' where p.order_id = o.id)
    and not exists (select 1 from journals j join ledger_entries le on le.journal_id = j.id join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue' where j.ref_type = 'order' and j.ref_id = o.id and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|paylater-ar|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):')`;
  const DOC_NET = `coalesce(subtotal_cents, greatest(0::bigint, coalesce(amount_cents, 0) - coalesce(vat_cents, 0)), 0)`;
  const ORD_NET = `coalesce(o.subtotal_cents, greatest(0::bigint, coalesce(o.total_cents, 0) - coalesce(o.vat_cents, 0)), 0)`;
  const expExVatRev = Number((await one(`
    select coalesce((select sum(convert_amount((le.credit_cents - le.debit_cents)::bigint, la.currency, current_platform_currency()))
      from ledger_entries le join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
      join journals j on j.id = le.journal_id where ${NOT_PF}), 0)
    + coalesce((select sum(convert_amount(case doc_type when 'credit_note' then -(${DOC_NET}) else (${DOC_NET}) end, coalesce(currency, 'USD'), current_platform_currency()))
      from documents where doc_type in ('commercial_invoice', 'credit_note') and coalesce(status, '') not in ('void', 'cancelled')), 0)
    + coalesce((select sum(convert_amount(${ORD_NET}, coalesce(o.currency, 'USD'), current_platform_currency()))
      from orders o where ${PAID_B2B_ORD}), 0) n
  `)).n);
  const netVatLiability = await vatBal();
  const ledgerDiff = (await one(`select coalesce(sum(debit_cents - credit_cents), 0)::text diff from ledger_entries`)).diff;

  ok(repTotal === expExVatRev && netVatLiability > vat0,
    `division_report excludes UAE VAT output (ex-VAT rev ${repTotal}, net vat:output liability +${netVatLiability - vat0}¢)`);
  ok(ledgerDiff === '0', `double-entry ledger strictly balanced across all UAE VAT postings (diff=${ledgerDiff})`);

  void fin2Uid; void whUid;
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { config } = await import('dotenv');
  const pg = (await import('pg')).default;
  const { assertStagingDatabase } = await import('../../scripts/lib-staging-guard.mjs');
  config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
  if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
    console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
    process.exit(1);
  }
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  let failed = 0;
  try {
    await db.query('begin');
    failed = await runUaeEntityVatChecks(db, { staging: true });
  } catch (e) {
    console.error('✘ unexpected error:', e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\nuae-entity-vat: ${failed} check(s) failed` : '\nuae-entity-vat: all passed');
  process.exitCode = failed ? 1 : 0;
}
