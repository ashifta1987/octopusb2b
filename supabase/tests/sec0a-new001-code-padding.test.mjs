// Phase 0A · W7 (NEW-001) — sequence/counter code padding must not truncate above 10^width - 1.
// STAGING ONLY, everything in one rolled-back transaction (sequences restored afterwards via lib-seq-guard + exact reset).
// Run:
//   node supabase/tests/sec0a-new001-code-padding.test.mjs                (loads migration 317 inside rolled-back tx if unapplied)
//   node supabase/tests/sec0a-new001-code-padding.test.mjs --no-migration (runs against current DB state; proves failures before fix)
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
import { snapshotSequences, restoreSequences } from './lib-seq-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_BASENAME = '20261101000317_new001_code_padding.sql';
const MIG_PATH = `supabase/migrations/${MIG_BASENAME}`;
const NO_MIG = process.argv.includes('--no-migration');

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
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
const as = async (uid, aal = 'aal2') => {
  await db.query('reset role');
  const now = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal, amr: [{ method: 'totp', timestamp: now }] }),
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
const mkUser = async (email, role) => {
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

const TOUCHED_SEQS = [
  'seq_export', 'seq_dropship_case', 'dropship_partner_seq', 'seq_journal',
  'seq_buyer_code', 'seq_pool', 'seq_restore', 'seq_service_request',
  'seq_staff_approval', 'seq_tk_client_project', 'seq_turnkey_lead',
  'seq_wh_application', 'seq_wh_asn', 'seq_wh_dispatch', 'seq_wh_exception',
  'seq_wh_freight', 'seq_wh_lot', 'seq_wh_order', 'seq_wh_pallet',
  'seq_wh_return', 'seq_wh_shipment', 'seq_wh_stock_count', 'seq_wh_disposal',
  'seq_wh_transfer', 'seq_store_order', 'brand_project_seq',
  'seq_dropship_import_job', 'seq_invoice',
];

const seqSnap = await snapshotSequences(db);
const exactSeqSnap = [];
for (const s of TOUCHED_SEQS) {
  const r = await one(`select last_value, is_called from public.${s}`);
  exactSeqSnap.push({ sequencename: s, last_value: r.last_value, is_called: r.is_called });
}

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
  if (!NO_MIG && !applied) {
    await db.query(fs.readFileSync(MIG_PATH, 'utf8'));
  }

  // ── 1. Helper existence, immutability, ACLs, and boundary behavior ──
  const padInfo = await tryq(`
    select p.provolatile,
           has_function_privilege('anon', p.oid, 'execute') anon_x,
           has_function_privilege('authenticated', p.oid, 'execute') auth_x,
           has_function_privilege('service_role', p.oid, 'execute') svc_x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.oid = to_regprocedure('public.pad_code(bigint, integer)')
  `);
  const pi = padInfo.rows[0];
  ok(!!pi && pi.provolatile === 'i' && !pi.anon_x && pi.auth_x && pi.svc_x,
    `pad_code(bigint,integer) exists, immutable, anon=${pi?.anon_x}, auth=${pi?.auth_x}, service_role=${pi?.svc_x}`);

  const padSamples = await tryq(`
    select public.pad_code(1, 4) p1,
           public.pad_code(42, 4) p42_4,
           public.pad_code(42, 5) p42_5,
           public.pad_code(42, 6) p42_6,
           public.pad_code(9, 2) p9_2,
           public.pad_code(9999, 4) p9999,
           public.pad_code(10000, 4) p10000,
           public.pad_code(10041, 4) p10041,
           public.pad_code(100000, 5) p100000,
           public.pad_code(1000000, 6) p1000000,
           public.pad_code(100, 2) p100_2
  `);
  const ps = padSamples.rows[0];
  ok(!padSamples.err
      && ps?.p1 === '0001' && ps?.p42_4 === '0042' && ps?.p42_5 === '00042' && ps?.p42_6 === '000042' && ps?.p9_2 === '09'
      && ps?.p9999 === '9999' && ps?.p10000 === '10000' && ps?.p10041 === '10041'
      && ps?.p100000 === '100000' && ps?.p1000000 === '1000000' && ps?.p100_2 === '100',
    `pad_code preserves zero-padding & avoids truncation (${padSamples.err ?? JSON.stringify(ps)})`);

  // Replaced functions preserve intended ACLs (Migration 278 / W1 hardening; 321 restored authenticated on column-default helpers)
  const expectedAcls = [
    ['next_store_order_number()', false, true, true],
    ['next_dropship_import_job_code()', false, true, true],
    ['create_brand_project(jsonb)', false, true, true],
    ['confirm_bank_transfer(uuid,bigint,text,text,text,text)', false, true, true],
    ['dropship_variant_model_no_and_item_guard()', false, false, true],
  ];
  for (const [sig, exAnon, exAuth, exSvc] of expectedAcls) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(g.a === exAnon && g.u === exAuth && g.s === exSvc,
      `ACL ${sig}: anon=${g.a}/${exAnon}, auth=${g.u}/${exAuth}, service_role=${g.s}/${exSvc}`);
  }

  // ── 2. Shared synthetic fixtures ──
  const stamp = Date.now();
  const custUser = await mkUser(`sec0a-new001-cust-${stamp}@example.com`, null);
  const adminUser = await mkUser(`sec0a-new001-adm-${stamp}@example.com`, 'admin');

  const base = await one(`
    select (select code from warehouses where status = 'active' limit 1) wh,
           (select id from item_master limit 1) item_id,
           (select public.stock_item_owner((select id from item_master limit 1))) item_owner_id,
           (select id from fx_rates limit 1) fx_id,
           (select id from products where status = 'live' limit 1) prod_id,
           (select id from suppliers where verified and archived_at is null limit 1) supp_id,
           (select code from services limit 1) service_code,
           (select id from divisions where code = 'SRC') div_src,
           (select id from divisions where code = 'POOL') div_pool,
           (select id from divisions where code = 'DS') div_ds,
           (select id from divisions where code = 'TK') div_tk,
           (select id from fee_versions limit 1) fv_id,
           (select id from shipping_rate_cards limit 1) src_id,
           (select code from tk_stages limit 1) tk_stage,
           (select project_id from turnkey_projects limit 1) tk_proj
  `);

  const orgMain = (await one(`insert into organizations(name, country, is_seed) values ('NEW001 Fixture Org', 'AE', true) returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id) values ($1, $2)`, [orgMain, custUser]);
  await db.query(`insert into warehouses(code, name, city, status) values ('TS-01', 'NEW001 Test WH', 'Shenzhen', 'active') on conflict (code) do nothing`);
  const backupId = (await one(`insert into backups(kind, status, trigger, retention_class) values ('database', 'completed', 'manual', 'daily') returning id`)).id;
  const accId = (await one(`insert into wh_carrier_accounts(warehouse_code, carrier, name, mode) values ($1, 'yunexpress', 'NEW001 Test Carrier', 'sandbox') returning id`, [base.wh])).id;
  const svcId = (await one(`insert into wh_carrier_services(account_id, warehouse_code, code, name, level) values ($1, $2, 'new001-std', 'NEW001 Std', 'standard') returning id`, [accId, base.wh])).id;
  const storeOrdMain = (await one(`insert into store_orders(org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_cents, shipping_method) values ($1, 'manual', 'NEW001 Buyer', '{"line1":"1 Main","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', 1000, 'standard') returning id`, [orgMain])).id;
  const whOrdMain = (await one(`insert into wh_orders(warehouse_code, source, org_id, ship_name, ship_address, ship_country) values ($1, 'client_portal', $2, 'NEW001 Ship', '{"line1":"1 Main","city":"Dubai","country":"AE"}'::jsonb, 'AE') returning id`, [base.wh, orgMain])).id;
  const whParcelMain = (await one(`insert into wh_parcels(order_id, warehouse_code, seq) values ($1, $2, 1) returning id`, [whOrdMain, base.wh])).id;

  // Helper to run short-pad + boundary-crossing (10^W - 1 -> 10^W -> 10^W + 1) check
  const checkGenerator = async (label, seqName, width, prefix, insertFn) => {
    const bound = 10 ** width - 2; // nextval produces 10^W - 1, 10^W, 10^W + 1
    const shortPad = String(42).padStart(width, '0');
    await db.query(`select setval($1, 41, true)`, [seqName]);
    const rShort = await insertFn('short');
    await db.query(`select setval($1, $2, true)`, [seqName, bound]);
    const r1 = await insertFn('b1');
    const r2 = await insertFn('b2');
    const r3 = await insertFn('b3');
    const cShort = `${prefix}${shortPad}`;
    const c1 = `${prefix}${bound + 1}`;
    const c2 = `${prefix}${bound + 2}`;
    const c3 = `${prefix}${bound + 3}`;
    const passed = !rShort.err && !r1.err && !r2.err && !r3.err
      && rShort.code === cShort && r1.code === c1 && r2.code === c2 && r3.code === c3;
    ok(passed, `${label}: short=${rShort.code ?? rShort.err} (exp ${cShort}), crossing=[${r1.code ?? r1.err}, ${r2.code ?? r2.err}, ${r3.code ?? r3.err}] (exp ${c1}, ${c2}, ${c3})`);
  };

  // ── 3. All 24 column defaults ──
  const year = (await one(`select to_char(now(), 'YYYY') y`)).y;
  let shipN = 0;

  await checkGenerator('organizations.buyer_code', 'seq_buyer_code', 4, 'BUYER-', async (tag) => {
    const r = await tryq(`insert into organizations(name, country, is_seed) values ($1, 'AE', true) returning buyer_code code`, [`NEW001 Org ${tag}`]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('pools.code', 'seq_pool', 4, 'POOL-', async () => {
    const r = await tryq(`insert into pools(product_id, supplier_id, target_qty, min_pledge, deadline_at, currency, division_id) values ($1, $2, 10, 1, now() + interval '7 days', 'USD', $3) returning code`, [base.prod_id, base.supp_id, base.div_pool]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('service_requests.code', 'seq_service_request', 4, 'SRV-', async () => {
    const r = await tryq(`insert into service_requests(org_id, service_code, division_id) values ($1, $2, $3) returning code`, [orgMain, base.service_code, base.div_src]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('data_exports.code', 'seq_export', 4, 'EX-', async (tag) => {
    const r = await tryq(`insert into data_exports(title, modules, format) values ($1, array['orders'], 'csv') returning code`, [`NEW001 Exp ${tag}`]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('restore_requests.code', 'seq_restore', 4, 'RS-', async () => {
    const r = await tryq(`insert into restore_requests(backup_id, restore_type, target, reason, requested_by) values ($1, 'drill', 'scratch', 'NEW001 test', $2) returning code`, [backupId, adminUser]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('dropship_partners.code', 'dropship_partner_seq', 4, 'PTR-', async (tag) => {
    const r = await tryq(`insert into dropship_partners(name, contact_email) values ($1, $2) returning code`, [`NEW001 Partner ${tag}`, `ptr-${tag}-${stamp}@example.com`]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_applications.code', 'seq_wh_application', 4, 'APP-', async (tag) => {
    const r = await tryq(`insert into wh_applications(company, contact_name, email, sells, orders_band, stock_route) values ($1, 'Test', $2, 'Goods', 'under_100', 'octopus_b2b') returning code`, [`NEW001 Co ${tag}`, `app-${tag}-${stamp}@example.com`]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_asns.code', 'seq_wh_asn', 4, 'ASN-', async () => {
    const r = await tryq(`insert into wh_asns(warehouse_code, source, org_id, expected_date, cartons) values ($1, 'client', $2, current_date + 7, 1) returning code`, [base.wh, orgMain]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_returns.code', 'seq_wh_return', 4, 'RT-', async () => {
    const r = await tryq(`insert into wh_returns(org_id, warehouse_code) values ($1, $2) returning code`, [orgMain, base.wh]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_transfers.code', 'seq_wh_transfer', 4, 'TRF-', async () => {
    const r = await tryq(`insert into wh_transfers(from_wh, to_wh) values ($1, 'TS-01') returning code`, [base.wh]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('dropship_cases.code', 'seq_dropship_case', 5, 'DSC-', async () => {
    const so = (await one(`insert into store_orders(org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_cents, shipping_method) values ($1, 'manual', 'NEW001 Case', '{"line1":"1 Main","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', 1000, 'standard') returning id`, [orgMain])).id;
    const r = await tryq(`insert into dropship_cases(store_order_id, org_id, kind, merchant_choice, description) values ($1, $2, 'lost', 'refund', 'NEW001 lost item test') returning code`, [so, orgMain]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('staff_approvals.code', 'seq_staff_approval', 5, 'APR-', async (tag) => {
    const r = await tryq(`insert into staff_approvals(kind, amount_minor, currency, amount_usd_minor, limit_usd_minor, reason, ref_type, ref_id, requested_by) values ('payment', 1000, 'USD', 1000, 1000, 'NEW001', 'order', $1, $2) returning code`, [`ref-${tag}`, adminUser]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('tk_client_projects.code', 'seq_tk_client_project', 5, 'TKP-', async (tag) => {
    const r = await tryq(`insert into tk_client_projects(title, org_id, division_id, stage, catalogue_project_id) values ($1, $2, $3, $4, $5) returning code`, [`NEW001 TKP ${tag}`, orgMain, base.div_tk, base.tk_stage, base.tk_proj]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_lots.lot_code', 'seq_wh_lot', 5, 'LOT-', async () => {
    const r = await tryq(`insert into wh_lots(warehouse_code, item_id, qty, status, org_id, owner_id) values ($1, $2, 1, 'released', $3, $4) returning lot_code code`, [base.wh, base.item_id, orgMain, base.item_owner_id]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_pallets.code', 'seq_wh_pallet', 5, 'PAL-', async () => {
    const r = await tryq(`insert into wh_pallets(warehouse_code, org_id) values ($1, $2) returning code`, [base.wh, orgMain]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_stock_counts.code', 'seq_wh_stock_count', 5, 'SC-', async () => {
    const itId = (await one(`insert into item_master default values returning id`)).id;
    const r = await tryq(`insert into wh_stock_counts(warehouse_code, item_id, system_qty, counted_qty, reason_code) values ($1, $2, 10, 9, 'miscount') returning code`, [base.wh, itId]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_stock_disposals.code', 'seq_wh_disposal', 5, 'DSP-', async () => {
    const r = await tryq(`insert into wh_stock_disposals(kind, warehouse_code, item_id, qty, reason_code) values ('written_off', $1, $2, 1, 'damaged') returning code`, [base.wh, base.item_id]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  // turnkey_leads has trg_turnkey_leads_frozen; verify frozen AND evaluate live column_default expression directly
  const tkFrozen = await tryq(`insert into turnkey_leads(kind, project_id, company_name, contact_name, email, country, division_id) values ('quote', $1, 'Co', 'Name', 'tk@example.com', 'AE', $2)`, [base.tk_proj, base.div_tk]);
  ok(/TURNKEY_LEADS_FROZEN/.test(tkFrozen.err ?? ''), `turnkey_leads remains frozen by trigger (${tkFrozen.err ?? 'SUCCEEDED'})`);
  const tkDef = (await one(`select column_default d from information_schema.columns where table_schema='public' and table_name='turnkey_leads' and column_name='reference'`)).d;
  await checkGenerator('turnkey_leads.reference (catalog default expr)', 'seq_turnkey_lead', 5, `TK-${year}-`, async () => {
    const r = await tryq(`select (${tkDef}) code`);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('journals.number', 'seq_journal', 6, 'JRN-', async (tag) => {
    const r = await tryq(`insert into journals(memo, division_id) values ($1, $2) returning number code`, [`NEW001 journal ${tag}`, base.div_src]);
    return { err: r.err, code: r.rows[0]?.code };
  });
  // Restore seq_journal to pre-test value so downstream confirm_bank_transfer journal insertion tests seq_invoice cleanly
  const jrnSnap = exactSeqSnap.find((s) => s.sequencename === 'seq_journal');
  await db.query(`select setval('seq_journal', $1, $2)`, [jrnSnap.last_value, jrnSnap.is_called]);

  await checkGenerator('wh_dispatches.code', 'seq_wh_dispatch', 6, 'DP-', async () => {
    const r = await tryq(`insert into wh_dispatches(warehouse_code, account_id, status, cancel_reason) values ($1, $2, 'cancelled', 'NEW001 test') returning code`, [base.wh, accId]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_exceptions.code', 'seq_wh_exception', 6, 'EX-', async () => {
    const r = await tryq(`insert into wh_exceptions(warehouse_code, kind, title) values ($1, 'other', 'NEW001 test') returning code`, [base.wh]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_freight_pallets.code', 'seq_wh_freight', 6, 'FP-', async () => {
    const r = await tryq(`insert into wh_freight_pallets(warehouse_code, destination) values ($1, 'AE') returning code`, [base.wh]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_orders.code', 'seq_wh_order', 6, 'WO-', async () => {
    const r = await tryq(`insert into wh_orders(warehouse_code, source, org_id, ship_name, ship_address, ship_country) values ($1, 'client_portal', $2, 'NEW001', '{"line1":"1","city":"DXB","country":"AE"}'::jsonb, 'AE') returning code`, [base.wh, orgMain]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('wh_shipments.code', 'seq_wh_shipment', 6, 'WS-', async () => {
    shipN += 1;
    const pId = (await one(`insert into wh_parcels(order_id, warehouse_code, seq) values ($1, $2, $3) returning id`, [whOrdMain, base.wh, shipN + 1])).id;
    const tno = `SBXNEW001${shipN}`;
    const r = await tryq(`insert into wh_shipments(order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox) values ($1, $2, $3, $4, $5, 'yunexpress', 'new001-std', 'NEW001 Std', $6, $7, true) returning code`, [whOrdMain, pId, base.wh, accId, svcId, tno, `FS-01/TEST/P1-${tno}.pdf`]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  // ── 4. Fixed functions ──
  await checkGenerator('next_store_order_number() via store_orders', 'seq_store_order', 6, 'DSO-', async () => {
    const r = await tryq(`insert into store_orders(org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_cents, shipping_method) values ($1, 'manual', 'NEW001 Buyer', '{"line1":"1 Main","city":"Dubai","country":"AE"}'::jsonb, 'AE', 'USD', 1000, 'standard') returning order_number code`, [orgMain]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('next_dropship_import_job_code() via dropship_import_jobs', 'seq_dropship_import_job', 4, 'IMP-', async () => {
    const r = await tryq(`insert into dropship_import_jobs(source_type, file_name, status, total_rows, error_count, warning_count, created_by) values ('csv', 'new001.csv', 'running', 0, 0, 0, $1) returning job_code code`, [adminUser]);
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('create_brand_project(jsonb)', 'brand_project_seq', 4, 'MB-', async () => {
    await as(custUser);
    const payload = JSON.stringify({
      product_link: 'https://example.com/item',
      brand_name: 'NEW001 Brand',
      artwork_route: 'logo_only',
      method: 'pad',
      packaging: 'standard',
      stock_destination: 'warehouse',
      logo_paths: [],
      markets: ['AE'],
      stores: [],
    });
    const r = await tryq(`select (public.create_brand_project($1::jsonb) ->> 'ref') code`, [payload]);
    await owner();
    return { err: r.err, code: r.rows[0]?.code };
  });

  await checkGenerator('confirm_bank_transfer(...)', 'seq_invoice', 5, `RCT-W-${year}-`, async (tag) => {
    const tpId = (await one(`insert into wallet_topups(org_id, amount_cents, currency, status, reference) values ($1, 50000, 'USD', 'pending', $2) returning id`, [orgMain, `TP-NEW001-${tag}-${stamp}`])).id;
    await as(adminUser, 'aal2');
    const r = await tryq(`select public.confirm_bank_transfer($1, 50000, $2, null) doc_id`, [tpId, `BANK-${tag}-${stamp}`]);
    await owner();
    if (r.err) return { err: r.err, code: undefined };
    const doc = await one(`select number code from public.documents where id = $1`, [r.rows[0]?.doc_id]);
    return { err: null, code: doc?.code };
  });

  // dropship_variant_model_no_and_item_guard(): width 2 (99 -> 100 -> 101)
  const dsProd = (await one(`insert into dropship_products(title, model_no, status, last_variant_seq) values ('NEW001 DS Prod', 'DS-999991', 'draft', 8) returning id`)).id;
  const dvShort = await tryq(`insert into dropship_variants(product_id) values ($1) returning model_no`, [dsProd]);
  await db.query(`update dropship_products set last_variant_seq = 98 where id = $1`, [dsProd]);
  const dv1 = await tryq(`insert into dropship_variants(product_id) values ($1) returning model_no`, [dsProd]);
  const dv2 = await tryq(`insert into dropship_variants(product_id) values ($1) returning model_no`, [dsProd]);
  const dv3 = await tryq(`insert into dropship_variants(product_id) values ($1) returning model_no`, [dsProd]);
  ok(!dvShort.err && !dv1.err && !dv2.err && !dv3.err
      && dvShort.rows[0]?.model_no === 'DS-999991-09'
      && dv1.rows[0]?.model_no === 'DS-999991-99'
      && dv2.rows[0]?.model_no === 'DS-999991-100'
      && dv3.rows[0]?.model_no === 'DS-999991-101',
    `dropship_variant_model_no_and_item_guard(): short=${dvShort.rows[0]?.model_no ?? dvShort.err}, crossing=[${dv1.rows[0]?.model_no ?? dv1.err}, ${dv2.rows[0]?.model_no ?? dv2.err}, ${dv3.rows[0]?.model_no ?? dv3.err}]`);

  // ── 5. Role tests: service_role direct inserts work above boundary; authenticated/anon direct inserts refused; RPCs work ──
  await db.query(`select setval('seq_buyer_code', 10009, true)`);
  await db.query(`select setval('seq_export', 10009, true)`);
  await db.query(`select setval('seq_restore', 10009, true)`);
  await db.query(`select setval('seq_pool', 10009, true)`);
  await db.query(`select setval('seq_service_request', 10009, true)`);
  await asService();
  const srOrg = await tryq(`insert into organizations(name, country, is_seed) values ('NEW001 Service Org', 'AE', true) returning buyer_code`);
  const srExp = await tryq(`insert into data_exports(title, modules, format) values ('NEW001 Svc Exp', array['orders'], 'csv') returning code`);
  const srRes = await tryq(`insert into restore_requests(backup_id, restore_type, target, reason, requested_by) values ($1, 'drill', 'scratch', 'NEW001 svc', $2) returning code`, [backupId, adminUser]);
  const srPool = await tryq(`insert into pools(product_id, supplier_id, target_qty, min_pledge, deadline_at, currency, division_id) values ($1, $2, 10, 1, now() + interval '7 days', 'USD', $3) returning code`, [base.prod_id, base.supp_id, base.div_pool]);
  const srSrv = await tryq(`insert into service_requests(org_id, service_code, division_id) values ($1, $2, $3) returning code`, [orgMain, base.service_code, base.div_src]);
  ok(!srOrg.err && srOrg.rows[0]?.buyer_code === 'BUYER-10010'
      && !srExp.err && srExp.rows[0]?.code === 'EX-10010'
      && !srRes.err && srRes.rows[0]?.code === 'RS-10010'
      && !srPool.err && srPool.rows[0]?.code === 'POOL-10010'
      && !srSrv.err && srSrv.rows[0]?.code === 'SRV-10010',
    `service_role direct inserts succeed at 10010 (${[srOrg.err ?? srOrg.rows[0]?.buyer_code, srExp.err ?? srExp.rows[0]?.code, srRes.err ?? srRes.rows[0]?.code, srPool.err ?? srPool.rows[0]?.code, srSrv.err ?? srSrv.rows[0]?.code].join(', ')})`);

  await as(custUser);
  for (const [tbl, q, p] of [
    ['organizations', `insert into organizations(name) values ('Auth Blocked')`, []],
    ['pools', `insert into pools(product_id, supplier_id, target_qty, min_pledge, deadline_at, currency, division_id) values ($1, $2, 10, 1, now() + interval '7 days', 'USD', $3)`, [base.prod_id, base.supp_id, base.div_pool]],
    ['service_requests', `insert into service_requests(org_id, service_code, division_id) values ($1, $2, $3)`, [orgMain, base.service_code, base.div_src]],
    ['data_exports', `insert into data_exports(title, modules, format) values ('Auth Blocked', array['orders'], 'csv')`, []],
    ['restore_requests', `insert into restore_requests(backup_id, restore_type, target, reason, requested_by) values ($1, 'drill', 'scratch', 'blocked', $2)`, [backupId, custUser]],
  ]) {
    const r = await tryq(q, p);
    ok(/permission denied|row-level security/i.test(r.err ?? ''), `authenticated direct insert into ${tbl} refused (${r.err ?? 'SUCCEEDED'})`);
  }

  // Legitimate authenticated SECURITY DEFINER RPC still creates BUYER-10011 via complete_onboarding
  const freshUser = await (async () => {
    await owner();
    const u = await mkUser(`sec0a-onb-${stamp}@example.com`, null);
    await as(u);
    return u;
  })();
  const onb = await tryq(`select public.complete_onboarding('Ops User', 'NEW001 Onb Co', 'AE', '+971500000000', 'retailer', 'Dubai') r`);
  await owner();
  const onbOrg = freshUser && onb.rows[0]?.r
    ? await one(`select buyer_code from organizations where id = $1`, [onb.rows[0].r])
    : null;
  // a refused direct insert above may already have drawn a sequence value (defaults run before RLS refuses the row),
  // so assert a full 5-digit, untruncated code past the boundary rather than one exact number
  const onbNum = Number((onbOrg?.buyer_code ?? '').replace(/^BUYER-/, ''));
  ok(!onb.err && /^BUYER-\d{5}$/.test(onbOrg?.buyer_code ?? '') && onbNum >= 10011,
    `authenticated complete_onboarding() creates ${onbOrg?.buyer_code ?? onb.err} (expected BUYER-1001x, not truncated)`);

  await asAnon();
  for (const [tbl, q, p] of [
    ['organizations', `insert into organizations(name) values ('Anon Blocked')`, []],
    ['pools', `insert into pools(product_id, supplier_id, target_qty, min_pledge, deadline_at, currency, division_id) values ($1, $2, 10, 1, now() + interval '7 days', 'USD', $3)`, [base.prod_id, base.supp_id, base.div_pool]],
    ['service_requests', `insert into service_requests(org_id, service_code, division_id) values ($1, $2, $3)`, [orgMain, base.service_code, base.div_src]],
    ['data_exports', `insert into data_exports(title, modules, format) values ('Anon Blocked', array['orders'], 'csv')`, []],
    ['restore_requests', `insert into restore_requests(backup_id, restore_type, target, reason, requested_by) values ($1, 'drill', 'scratch', 'blocked', $2)`, [backupId, custUser]],
  ]) {
    const r = await tryq(q, p);
    ok(/permission denied|row-level security/i.test(r.err ?? ''), `anon direct insert into ${tbl} refused (${r.err ?? 'SUCCEEDED'})`);
  }

  // Legitimate anon SECURITY DEFINER RPC (wh_submit_application) crosses/exceeds boundary cleanly
  await owner();
  await db.query(`select setval('seq_wh_application', 10008, true)`);
  await asAnon();
  const wa1 = await tryq(`select (public.wh_submit_application('Anon Co 1', 'Ali', 'ali1@example.com', null, 'AE', 'Goods', 'under_100', array['shopify'], 'octopus_b2b', false, false, null) ->> 'code') c`);
  const wa2 = await tryq(`select (public.wh_submit_application('Anon Co 2', 'Ali', 'ali2@example.com', null, 'AE', 'Goods', 'under_100', array['shopify'], 'octopus_b2b', false, false, null) ->> 'code') c`);
  await owner();
  ok(!wa1.err && !wa2.err
      && wa1.rows[0]?.c === 'APP-10009' && wa2.rows[0]?.c === 'APP-10010',
    `anon wh_submit_application() generates unique >4-digit codes: [${wa1.rows[0]?.c ?? wa1.err}, ${wa2.rows[0]?.c ?? wa2.err}]`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
  // lib-seq-guard restores backwards moves; also restore forward-bumped test sequences to exact pre-test state
  await restoreSequences(seqSnap).catch((e) => console.error('restoreSequences failed:', e.message));
  const fix = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await fix.connect();
  try {
    await assertStagingDatabase(fix);
    for (const s of exactSeqSnap) {
      await fix.query(`select setval($1, $2, $3)`, [s.sequencename, s.last_value, s.is_called]);
    }
  } finally {
    await fix.end();
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
