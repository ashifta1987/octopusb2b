// Phase 0A · W1 — SECURITY DEFINER hardening, SEC-001, DS-007, SEC-006 (DB), SEC-012 (0-policy tables & anon grants), WH-004 check.
// STAGING ONLY, one rolled-back transaction, acting as anon / outsider / dropship merchant / staff / service_role via JWT claims.
// Run:
//   node supabase/tests/sec0a-w1-definer-hardening.test.mjs                (loads migration 311 inside rolled-back tx if unapplied)
//   node supabase/tests/sec0a-w1-definer-hardening.test.mjs --no-migration (runs against current DB state; proves failures before fix)
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_BASENAME = '20261101000311_sec_definer_hardening.sql';
const MIG_PATH = `supabase/migrations/${MIG_BASENAME}`;
const NO_MIG = process.argv.includes('--no-migration');

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;

const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  const now = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: now }] }),
  ]);
  await db.query('set local role authenticated');
};
const asAnon = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
  await db.query('set local role anon');
};
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  await db.query('set local role service_role');
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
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
const mkUser = async (email, role) => {
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

try {
  await db.query('begin');

  if (!NO_MIG) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
    if (!applied) {
      await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
      console.log(`(loaded ${MIG_BASENAME} inside rolled-back tx)`);
    }
  } else {
    console.log('(running with --no-migration against current DB state)');
  }

  // ── Setup synthetic actors & victim fixtures ──
  const ts = Date.now();
  const outsider = await mkUser(`w1-outsider-${ts}@example.com`);
  const merchantUser = await mkUser(`w1-merch-${ts}@example.com`);
  const staffAdmin = await mkUser(`w1-admin-${ts}@example.com`, 'admin');

  const outsiderOrg = (await one(`insert into organizations(name, country) values ('W1 Outsider Co', 'US') returning id`)).id;
  const merchOrg = (await one(`insert into organizations(name, country) values ('W1 Merchant Co', 'GB') returning id`)).id;
  const victimOrg = (await one(`insert into organizations(name, country, kyc_status) values ('W1 Victim Co', 'AE', 'verified') returning id`)).id;

  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [outsiderOrg, outsider, merchOrg, merchantUser]);
  await db.query(`insert into company_services(org_id, service, status, division_id) values ($1, 'dropship', 'on', division_id_of('DS'))`, [merchOrg]);
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'US')`, [merchOrg]);

  const sup = (await one(`insert into suppliers(code, legal_name, country, verified) values ($1, 'W1 Verified Supplier', 'CN', true) returning id`, [`W1S-${String(ts).slice(-4)}`])).id;
  const imPublic = (await one(`insert into item_master(origin_country, weight_g, box_l_cm, box_w_cm, box_h_cm, hs_code) values ('CN', 200, 10, 10, 10, '851830') returning id`)).id;
  const imPriv = (await one(`insert into item_master(origin_country, weight_g, box_l_cm, box_w_cm, box_h_cm, hs_code) values ('CN', 250, 10, 10, 10, '851830') returning id`)).id;
  const imDraft = (await one(`insert into item_master(origin_country, weight_g, box_l_cm, box_w_cm, box_h_cm, hs_code) values ('CN', 250, 10, 10, 10, '851830') returning id`)).id;

  // Give imPublic fast_ship stock so sellable_qty > 0
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 120, 'W1 test stock', default_warehouse_code(), null)`, [imPublic]);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 50, 'W1 private stock', default_warehouse_code(), null)`, [imPriv]);

  const sfx = String(ts).slice(-5);
  const mPub = `DS-91${sfx}`;
  const mPriv = `DS-92${sfx}`;
  const mDraft = `DS-93${sfx}`;
  const dsPub = (await one(`insert into dropship_products(model_no, title, category, fulfilment_type, status, source_type, origin_country, weight_g, division_id, is_test)
    values ($1, 'W1 Public Fast Product', 'Audio', 'fast_ship', 'active', 'own_warehouse', 'CN', 200, division_id_of('DS'), true) returning id`, [mPub])).id;
  const dsPriv = (await one(`insert into dropship_products(model_no, title, category, fulfilment_type, status, source_type, origin_country, weight_g, visible_to_org_id, division_id, is_test)
    values ($1, 'W1 Victim Private Product', 'Audio', 'fast_ship', 'active', 'own_warehouse', 'CN', 250, $2, division_id_of('DS'), true) returning id`, [mPriv, victimOrg])).id;
  const dsDraft = (await one(`insert into dropship_products(model_no, title, category, fulfilment_type, status, source_type, origin_country, weight_g, division_id, is_test)
    values ($1, 'W1 Draft Product', 'Audio', 'fast_ship', 'draft', 'own_warehouse', 'CN', 250, division_id_of('DS'), true) returning id`, [mDraft])).id;

  const varPub = (await one(`insert into dropship_variants(product_id, model_no, item_id, buffer_qty, sort) values ($1, $2, $3, 5, 1) returning id`, [dsPub, `${mPub}-01`, imPublic])).id;
  const varPriv = (await one(`insert into dropship_variants(product_id, model_no, item_id, buffer_qty, sort) values ($1, $2, $3, 5, 1) returning id`, [dsPriv, `${mPriv}-01`, imPriv])).id;
  const varDraft = (await one(`insert into dropship_variants(product_id, model_no, item_id, buffer_qty, sort) values ($1, $2, $3, 5, 1) returning id`, [dsDraft, `${mDraft}-01`, imDraft])).id;

  await db.query(`insert into dropship_routes(product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_days_min, est_days_max, is_active, division_id)
    values ($1, 'US', 'standard', 'DDP', 1500, 7, 12, true, division_id_of('DS'))`, [dsPub]);

  const srcProd = (await one(`insert into products(external_id, division_id, item_id, slug, title, supplier_id, status, moq, incoterm, unit, listing_status)
    values ($1, division_id_of('SRC'), $2, $3, 'W1 Draft Sourcing Product', $4, 'draft', 10, 'FOB', 'pcs', 'needs_quote') returning id`, [`W1EXT-${ts}`, imPublic, `w1-src-${ts}`, sup])).id;
  const bpId = (await one(`insert into brand_projects(org_id, ref, status, method, division_id) values ($1, $2, 'submitted', 'pad', division_id_of('MMB')) returning id`, [victimOrg, `MB-W1-${sfx}`])).id;
  const docId = (await one(`insert into documents(org_id, doc_type, number, amount_cents, division_id) values ($1, 'proforma_invoice', $2, 5000, division_id_of('TK')) returning id`, [victimOrg, `PF-W1-${String(ts).slice(-6)}`])).id;
  const curEnt = (await one(`select current_legal_entity_id(now()) id`)).id;

  // ── 1. SEC-001: setting(), setting_bool(), compute_uae_vat(), is_uae_vat_entity(), uae_vat_json() ──
  const sec001Fns = [
    'setting(text)',
    'setting_bool(text)',
    'compute_uae_vat(uuid,uuid,bigint)',
    'is_uae_vat_entity(uuid)',
    'uae_vat_json(uuid,bigint,integer,bigint,text)',
  ];
  for (const sig of sec001Fns) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(!g.a && !g.u && g.s, `SEC-001 ${sig}: anon=${g.a}, auth=${g.u}, service_role=${g.s} (expected false/false/true)`);
  }
  await asAnon();
  ok(/permission denied/i.test((await tryq(`select public.setting('staff_security')`)).err ?? ''), 'SEC-001 anon setting(staff_security) refused');
  ok(/permission denied/i.test((await tryq(`select public.setting_bool('supplier_sees_contacts_after_paid')`)).err ?? ''), 'SEC-001 anon setting_bool() refused');
  ok(/permission denied/i.test((await tryq(`select * from public.compute_uae_vat($1, $2, 10000)`, [curEnt, victimOrg])).err ?? ''), 'SEC-001 anon compute_uae_vat(victimOrg) refused');
  await as(outsider);
  ok(/permission denied/i.test((await tryq(`select public.setting('dropship.shipping_markup_pct')`)).err ?? ''), 'SEC-001 outsider setting(dropship.shipping_markup_pct) refused');
  ok(/permission denied/i.test((await tryq(`select * from public.compute_uae_vat($1, $2, 10000)`, [curEnt, victimOrg])).err ?? ''), 'SEC-001 outsider compute_uae_vat(victimOrg) refused');
  ok((await one(`select public.staff_aal_ok() ok`)).ok !== null, 'SEC-001 legitimate staff_aal_ok() still works for authenticated');
  await asService();
  ok((await one(`select public.setting_bool('wallet_enabled') v`)).v !== null, 'SEC-001 service_role setting_bool() still works');
  ok((await one(`select buyer_country from public.compute_uae_vat($1, $2, 10000)`, [curEnt, victimOrg])).buyer_country === 'AE', 'SEC-001 service_role compute_uae_vat() still works');

  // ── 2. DS-007: get_dropship_variant_stock ──
  await as(outsider);
  const dsOut = await one(`select public.get_dropship_variant_stock($1) s`, [varPub]);
  ok(dsOut.s === null, `DS-007 non-dropship outsider gets null (got ${JSON.stringify(dsOut.s)})`);
  await as(merchantUser);
  const dsPrivRes = await one(`select public.get_dropship_variant_stock($1) s`, [varPriv]);
  const dsDraftRes = await one(`select public.get_dropship_variant_stock($1) s`, [varDraft]);
  const dsPubRes = await one(`select public.get_dropship_variant_stock($1) s`, [varPub]);
  ok(dsPrivRes.s === null, `DS-007 merchant gets null for another org's private variant (got ${JSON.stringify(dsPrivRes.s)})`);
  ok(dsDraftRes.s === null, `DS-007 merchant gets null for draft variant (got ${JSON.stringify(dsDraftRes.s)})`);
  ok(
    dsPubRes.s && dsPubRes.s.stock_status === 'in_stock' && dsPubRes.s.stock_tracked === true
      && !('sellable_qty' in dsPubRes.s) && !('on_hand_qty' in dsPubRes.s) && !('available_qty' in dsPubRes.s),
    `DS-007 merchant gets label-only stock without sellable_qty (got ${JSON.stringify(dsPubRes.s)})`,
  );
  const catRows = await all(`select product_id, stock_status, variants from public.get_dropship_catalogue('US', null, null, 1)`);
  const catHit = catRows.find((r) => r.product_id === dsPub);
  ok(!!catHit && catHit.stock_status === 'in_stock', 'DS-007 legitimate get_dropship_catalogue still returns stock_status label');
  await as(staffAdmin);
  const dsStaff = await one(`select public.get_dropship_variant_stock($1) s`, [varPub]);
  ok(dsStaff.s && typeof dsStaff.s.sellable_qty === 'number' && dsStaff.s.sellable_qty === 115, `DS-007 staff still sees exact stock breakdown (sellable_qty=${dsStaff.s?.sellable_qty})`);

  // ── 3. SEC-006 (DB part): public site_settings white-label exposure ──
  await asAnon();
  const leakedSettings = await all(`select key from public.site_settings where key in ('pricing.default_markup_pct', 'demo_wipe', 'shipping.carrier_public_label')`);
  ok(leakedSettings.length === 0, `SEC-006 anon cannot read markup/wipe/carrier settings (${leakedSettings.map((r) => r.key).join(', ') || 'none'})`);
  const pubKeys = await all(`select key from public.site_settings where key in ('platform_currency', 'deposit_pct', 'shipping.carrier_test_passed')`);
  ok(pubKeys.length === 3, `SEC-006 public storefront settings remain readable by anon (${pubKeys.length}/3)`);
  await as(outsider);
  const custLeaked = await all(`select key from public.site_settings where key in ('pricing.default_markup_pct', 'demo_wipe', 'shipping.carrier_public_label')`);
  ok(custLeaked.length === 0, 'SEC-006 customer cannot read markup/wipe/carrier settings');
  await as(staffAdmin);
  const staffSeesMarkup = await all(`select key from public.site_settings where key in ('pricing.default_markup_pct', 'demo_wipe', 'shipping.carrier_public_label')`);
  ok(staffSeesMarkup.length === 3, `SEC-006 staff still reads all 3 settings (${staffSeesMarkup.length}/3)`);

  // ── 4. Probe-confirmed internal helpers & staff RPCs ──
  const closedHelpers = [
    'process_dropship_domain_events(integer)',
    'protection_hold_account(uuid,text)',
    'vat_output_account(text)',
    'user_is_staff(uuid)',
    'product_submit_blocker(uuid)',
    'brand_project_paid(uuid)',
    'tk_fee_is_paid(uuid)',
    'ds_product_delete_blockers(uuid)',
    'calc_billed_weight_g(uuid,numeric,integer)',
    'resolve_dropship_status_mapping(text,text)',
    'stock_owner_octopus()',
    'payment_division_for_service(text,uuid)',
    'next_dropship_import_job_code()',
    'next_ds_product_model_no()',
    'next_store_order_number()',
    'dropship_feature_on(text)',
    'dropship_product_supplier_eligible(dropship_products)',
    'pool_setting_int(text,integer)',
    'pool_unit_price(uuid,integer,text,uuid)',
    'current_legal_entity_id(timestamp with time zone)',
    'division_of_order(orders)',
    'division_of_document(documents)',
  ];
  for (const sig of closedHelpers) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(!g.a && !g.u && g.s, `internal ${sig}: anon=${g.a}, auth=${g.u}, service_role=${g.s} (expected false/false/true)`);
  }

  await as(outsider);
  ok(/permission denied/i.test((await tryq(`select public.process_dropship_domain_events(10)`)).err ?? ''), 'outsider process_dropship_domain_events() refused');
  ok(/permission denied/i.test((await tryq(`select public.protection_hold_account($1, 'USD')`, [victimOrg])).err ?? ''), 'outsider protection_hold_account(victimOrg) refused');
  ok(/permission denied/i.test((await tryq(`select public.vat_output_account('USD')`)).err ?? ''), 'outsider vat_output_account() refused');
  ok(/permission denied/i.test((await tryq(`select public.user_is_staff($1)`, [staffAdmin])).err ?? ''), 'outsider user_is_staff(staffAdmin) refused');
  ok(/permission denied/i.test((await tryq(`select public.product_submit_blocker($1)`, [srcProd])).err ?? ''), 'outsider product_submit_blocker() refused');
  ok(/permission denied/i.test((await tryq(`select public.brand_project_paid($1)`, [bpId])).err ?? ''), 'outsider brand_project_paid() refused');
  ok(/permission denied/i.test((await tryq(`select public.tk_fee_is_paid($1)`, [docId])).err ?? ''), 'outsider tk_fee_is_paid() refused');
  ok(/permission denied/i.test((await tryq(`select public.ds_product_delete_blockers($1)`, [dsPub])).err ?? ''), 'outsider ds_product_delete_blockers() refused');
  ok(/permission denied/i.test((await tryq(`select public.calc_billed_weight_g($1)`, [imPublic])).err ?? ''), 'outsider calc_billed_weight_g() refused');
  ok(/permission denied/i.test((await tryq(`select public.resolve_dropship_status_mapping('3pl_shipment', 'picked_up')`)).err ?? ''), 'outsider resolve_dropship_status_mapping() refused');
  ok(/permission denied/i.test((await tryq(`select public.stock_owner_octopus()`)).err ?? ''), 'outsider stock_owner_octopus() refused');

  // Staff-UI RPCs: outsider & anon refused, staff & service_role allowed
  const staffRpcs = [
    ['fee_other_approvers()', `select public.fee_other_approvers()`],
    ['backup_overdue()', `select public.backup_overdue()`],
    ['product_publish_blocker(uuid)', `select public.product_publish_blocker('${srcProd}')`],
    ['tk_deposit_pct()', `select public.tk_deposit_pct()`],
    ['tk_am_waiver_threshold_cents()', `select public.tk_am_waiver_threshold_cents()`],
    ['tk_passport_retention_days()', `select public.tk_passport_retention_days()`],
  ];
  await asAnon();
  for (const [sig, sql] of staffRpcs) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a`, [`public.${sig}`]);
    const r = await tryq(sql);
    ok(!g.a && /permission denied|FORBIDDEN/i.test(r.err ?? ''), `anon ${sig} refused (${r.err ?? 'SUCCEEDED'})`);
  }
  await as(outsider);
  for (const [sig, sql] of staffRpcs) {
    const r = await tryq(sql);
    ok(/FORBIDDEN|permission denied/i.test(r.err ?? ''), `outsider ${sig} refused (${r.err ?? 'SUCCEEDED'})`);
  }
  await as(staffAdmin);
  for (const [sig, sql] of staffRpcs) {
    const r = await tryq(sql);
    ok(!r.err, `staff admin ${sig} succeeds (${r.err ?? 'ok'})`);
  }
  await asService();
  ok((await one(`select public.user_is_staff($1) v`, [staffAdmin])).v === true, 'service_role user_is_staff(staffAdmin) still works');
  ok(!(await tryq(`select public.process_dropship_domain_events(5)`)).err, 'service_role process_dropship_domain_events() still works');

  // ── 5. SEC-012: 0-policy tables & legacy anon grants ──
  const zeroTables = ['_migrations', 'dropship_compliance_requests', 'freed_supplier_codes', 'idempotency_keys'];
  for (const t of zeroTables) {
    const g = await one(`
      select bool_or(has_table_privilege('anon', format('public.%I', $1::text), p)) a,
             bool_or(has_table_privilege('authenticated', format('public.%I', $1::text), p)) u,
             bool_or(has_table_privilege('service_role', format('public.%I', $1::text), p)) s
      from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
    `, [t]);
    ok(!g.a && !g.u && g.s, `SEC-012 table ${t}: anon=${g.a}, auth=${g.u}, service_role=${g.s} (expected false/false/true)`);
  }

  const noAnonFns = [
    'payment_supports_currency(text)',
    'current_service_price(text,text)',
    'round_minor(numeric,text)',
  ];
  for (const sig of noAnonFns) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u`, [`public.${sig}`]);
    ok(!g.a && g.u, `SEC-012 ${sig}: anon=${g.a}, auth=${g.u} (expected false/true)`);
  }
  await asAnon();
  // integration review: current_platform_currency() and convert_amount() stay public (platform currency + public FX only)
  ok(!(await tryq(`select public.convert_amount(100, 'USD', 'USD', null)`)).err && !(await tryq(`select public.current_platform_currency()`)).err,
    'anon convert_amount() / current_platform_currency() still work (public FX helpers, kept open in 311)');
  ok(!(await tryq(`select * from public.service_price_info('rfq', 'USD')`)).err, 'SEC-012 public storefront service_price_info() still works for anon');
  ok(!(await tryq(`select public.current_fx_rate_id()`)).err, 'SEC-012 public storefront current_fx_rate_id() still works for anon');
  ok(!(await tryq(`select public.public_dropship_processing_fee()`)).err, 'SEC-012 public storefront public_dropship_processing_fee() still works for anon');

  // ── 6. WH-004 (duplicate of FIN-006, fixed by 310) ──
  for (const sig of ['issue_pay_later_shipment_invoice(uuid)', 'post_document_receivable(uuid)']) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(!g.a && !g.u && g.s, `WH-004 ${sig}: anon=${g.a}, auth=${g.u}, service_role=${g.s} (expected false/false/true)`);
  }

  // ── 7. Caller/trigger continuity under 311 ──
  await as(merchantUser);
  const dpDetail = await one(`select public.get_dropship_product($1, 'US') d`, [dsPub]);
  ok(dpDetail.d && dpDetail.d.stock_status === 'in_stock' && !JSON.stringify(dpDetail.d).includes('sellable_qty'),
    'get_dropship_product() still works for merchant and omits sellable_qty');
  await asService();
  ok((await one(`select public.ds_variant_stock_label($1) l`, [varPub])).l === 'in_stock', 'ds_variant_stock_label() still works for service_role');
  await as(staffAdmin);
  const subTrg = await tryq(`update public.products set status = 'submitted' where id = $1`, [srcProd]);
  ok(/SUBMIT_BLOCKED/.test(subTrg.err ?? ''), `guard_submit_requirements trigger still calls product_submit_blocker (${subTrg.err})`);
  const pubTrg = await tryq(`update public.products set status = 'live' where id = $1`, [srcProd]);
  ok(/IMPORT_PUBLISH_BLOCKED/.test(pubTrg.err ?? ''), `guard_import_publish trigger still calls product_publish_blocker (${pubTrg.err})`);
  await as(outsider);
  const topupRes = await tryq(`select public.request_topup(5000, 'bank_transfer', $1) id`, [`W1-TOP-${sfx}`]);
  ok(!topupRes.err && !!topupRes.rows[0]?.id, `outsider request_topup() still calls setting_bool('wallet_enabled') (${topupRes.err ?? 'ok'})`);
  await owner();
  const w1Rfq = (await one(`insert into public.rfqs(org_id, title, quantity, status, division_id) values ($1, 'W1 Trigger RFQ', 1, 'submitted', division_id_of('SRC')) returning id`, [victimOrg])).id;
  const divTrg = await tryq(`insert into public.orders(org_id, rfq_id, title, quantity, unit_price_cents, total_cents, deposit_cents, currency, status)
    values ($1, $2, 'W1 Trigger Order', 1, 1000, 1000, 300, 'USD', 'deposit_pending')`, [victimOrg, w1Rfq]);
  ok(!divTrg.err, `set_division_id trigger still calls division_of_order (${divTrg.err ?? 'ok'})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
