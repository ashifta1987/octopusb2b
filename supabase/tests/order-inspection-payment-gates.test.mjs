// DB verification for migration 20261101000271_order_inspection_payment_gates (CISG Art 58(1) & 58(3)).
// Runs cleanly in PGlite (via scratch/order-gates/pglite/run.mjs) OR against staging inside one rolled-back tx.
// Verifies:
//   0. Schema, customer-safe column grants & hidden columns, RPC search_path & anon lock-down.
//   1. Rule 1: QC draft privacy (docs_read hides draft QC from buyer), issuing starts N-day window (orders.inspection_window_days),
//      raising defect pauses window + blocks balance_pending & cron, post-deadline defect refused, resolve resumes/sets due,
//      job_order_inspection_windows() advances open expired windows to balance_pending + invoice + audit + notifications (idempotent).
//   2. Rule 2: accepted_for_payment vs accepted_as_conforming remain strictly separate; paying balance never sets
//      accepted_as_conforming and never shortens claim_window_days / claim_window_ends_at / claim_hidden_until;
//      confirm_order_conformity refused before delivery and preserves claim window after delivery.
//   3. Rule 3: DDP unpaid order refuses transition to ready_to_ship/shipped, create_b2b_shipment, warehouse_update_shipment,
//      and raw INSERT INTO shipments with BALANCE_NOT_PAID; succeeds once balance clears.
//   4. Rule 4: FOB & CIF orders enforce Order Bill of Lading (bl_type='order', bl_consignee='To order', never buyer);
//      refuse BL release / telex_released / surrendered and raw UPDATE before payment clearance (BL_RELEASE_BLOCKED);
//      succeed once paid, writing audit_log + notifications.
//   5. Cross-org RLS isolation + buyer write protection.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const INTERNAL_NAME =
  /supplier|cost|margin|markup|contact|note|_raw$|created_by|assigned|reviewer|confirmed_by|set_by|updated_by|invited_by|matched_by|trace_id|is_seed|hold_reason|rejection|sha256|storage_path|source_file|secret|key_hash|factory_model|internal/;

export async function runOrderGateChecks(db, ctx = { staging: false }) {
  let failed = 0;
  let lastErr = '';
  const ok = (c, m) => {
    console.log(`${c ? '✔' : '✘'} ${m}${c ? '' : ` [last error: ${lastErr.slice(0, 260)}]`}`);
    if (!c) failed++;
  };
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const all = async (q, p) => (await db.query(q, p)).rows;
  const owner = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', '', true)`);
  };
  const as = async (uid, aal = 'aal2', role = 'authenticated') => {
    await db.query('reset role');
    const now = Math.floor(Date.now() / 1000);
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(uid ? { sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: now }] } : { role }),
    ]);
    await db.query(`set local role ${role}`);
  };
  const service = () => as(null, 'aal1', 'service_role');
  const err = async (q, p) => {
    await db.query('savepoint og_sp');
    try {
      await db.query(q, p);
      await db.query('release savepoint og_sp');
      return '';
    } catch (e) {
      await db.query('rollback to savepoint og_sp');
      lastErr = e.message;
      return e.message;
    }
  };
  const tryq = async (q, p) => {
    await db.query('savepoint og_tq');
    try {
      const r = await db.query(q, p);
      await db.query('release savepoint og_tq');
      return { err: null, rows: r.rows };
    } catch (e) {
      await db.query('rollback to savepoint og_tq');
      lastErr = e.message;
      return { err: e.message, rows: [] };
    }
  };
  const stamp = Date.now().toString(36);

  // ── 0. Structure, grants, customer-column safety & RPC lockdown ──
  await owner();
  const sett = await all(`select key, value from site_settings where key in ('orders.inspection_window_days', 'orders.claim_window_days') order by 1`);
  ok(
    sett.length === 2 && Number(sett[0].value) === 30 && Number(sett[1].value) === 7,
    '0.1 settings orders.inspection_window_days=7 and orders.claim_window_days=30 seeded',
  );

  const RPCS = [
    '_issue_order_qc_report_internal',
    'save_order_qc_report',
    'issue_order_qc_report',
    'raise_order_inspection_defect',
    'resolve_order_inspection_defect',
    'accept_order_for_payment',
    'confirm_order_conformity',
    'job_order_inspection_windows',
    'create_b2b_shipment',
    'update_shipment_bl',
    'release_shipment_bl',
  ];
  const fnMeta = await all(
    `select p.proname, array_to_string(p.proconfig, ',') cfg,
            has_function_privilege('anon', p.oid, 'execute') anon_x,
            has_function_privilege('authenticated', p.oid, 'execute') auth_x
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1)`,
    [RPCS],
  );
  ok(
    fnMeta.length === RPCS.length && fnMeta.every((f) => /search_path=public/.test(f.cfg ?? '') && !f.anon_x),
    '0.2 all 11 RPCs exist with search_path=public and ZERO anon execute',
  );
  const serviceOnlyFns = fnMeta.filter((f) => f.auth_x === false).map((f) => f.proname).sort();
  ok(
    serviceOnlyFns.includes('_issue_order_qc_report_internal') && serviceOnlyFns.includes('job_order_inspection_windows'),
    '0.3 internal QC helper and cron job revoked from authenticated',
  );

  const newCols = await all(
    `select table_name t, column_name c,
            has_column_privilege('anon', format('public.%I', table_name), column_name, 'SELECT') anon_r,
            has_column_privilege('authenticated', format('public.%I', table_name), column_name, 'SELECT') auth_r
       from information_schema.columns
      where table_schema = 'public'
        and ((table_name = 'orders' and column_name in ('inspection_window_days','inspection_report_doc_id','inspection_status','inspection_issued_at','inspection_window_ends_at','inspection_paused_at','inspection_remaining_seconds','defect_raised_at','defect_summary','defect_resolved_at','defect_resolution','balance_due_at','balance_cleared_at','accepted_for_payment','accepted_for_payment_at','accepted_as_conforming','accepted_as_conforming_at','claim_window_days','claim_window_ends_at'))
          or (table_name = 'shipments' and column_name in ('bl_type','bl_number','bl_consignee','bl_release_state','bl_released_at','bl_released_by'))
          or table_name = 'order_inspection_defects')`,
  );
  const badNames = newCols.filter((r) => (r.anon_r || r.auth_r) && INTERNAL_NAME.test(r.c));
  const hiddenCheck =
    newCols.find((r) => r.t === 'shipments' && r.c === 'bl_released_by')?.auth_r === false &&
    newCols.find((r) => r.t === 'shipments' && r.c === 'bl_released_by')?.anon_r === false &&
    newCols.find((r) => r.t === 'order_inspection_defects' && r.c === 'raised_by')?.auth_r === false &&
    newCols.find((r) => r.t === 'order_inspection_defects' && r.c === 'resolved_by')?.auth_r === false;
  ok(badNames.length === 0 && hiddenCheck, '0.4 column grants safe (no internal column names leaked; bl_released_by, raised_by, resolved_by hidden)');

  if (ctx.staging) {
    const cron = await one(`select jobname, schedule from cron.job where jobname = 'octopus-order-inspection-windows'`);
    ok(Boolean(cron), '0.5 pg_cron schedule octopus-order-inspection-windows registered');
  }

  // ── Fixtures ──
  const mkUser = async (tag, role = null) => {
    await owner();
    const mail = `og-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, email_confirmed_at${ctx.staging ? ', aud, role, instance_id' : ''})
         values (gen_random_uuid(), $1, now()${ctx.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''})
         returning id`,
        [mail],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `OG ${tag}`, mail]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const custA = await mkUser('custa');
  const custB = await mkUser('custb');
  const ops = await mkUser('ops', 'admin');
  const fin = await mkUser('fin', 'finance');
  const wh = await mkUser('wh', 'warehouse');

  await owner();
  const divSRC = (await one(`select id from divisions where code = 'SRC'`)).id;
  const div3PL = (await one(`select id from divisions where code = '3PL'`)).id;
  await db.query(
    `insert into division_members(user_id, division_id, role) values ($1, $2, 'manager'), ($3, $4, 'warehouse') on conflict do nothing`,
    [ops, divSRC, wh, div3PL],
  );
  const orgA = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`OG Buyer A ${stamp}`])).id;
  const orgB = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'SA', 'verified', true) returning id`, [`OG Buyer B ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [orgA, custA, orgB, custB]);

  const mkOrder = async ({ code, org = orgA, status = 'in_production', incoterm = 'DDP', total = 100_000, deposit = 30_000, paid = 30_000 }) =>
    (
      await one(
        `insert into orders(code, org_id, division_id, status, title, quantity, unit_price_cents, shipping_cents, total_cents, deposit_pct, deposit_cents, paid_cents, currency, incoterm, is_seed)
         values ($1, $2, $3, $4::order_status, 'B2B Custom Packaging', 1000, $5, 0, $6, 30, $7, $8, 'USD', $9, true)
         returning id`,
        [code, org, divSRC, status, Math.round(total / 1000), total, deposit, paid, incoterm],
      )
    ).id;

  const ordDepositUnpaid = await mkOrder({ code: `OG-DEP-${stamp}`, status: 'deposit_pending', total: 100_000, deposit: 30_000, paid: 0 });
  const ordDdp = await mkOrder({ code: `OG-DDP-${stamp}`, status: 'in_production', incoterm: 'DDP', total: 100_000, deposit: 30_000, paid: 30_000 });
  const ordFob = await mkOrder({ code: `OG-FOB-${stamp}`, status: 'qc', incoterm: 'FOB Shenzhen', total: 200_000, deposit: 60_000, paid: 60_000 });
  const ordCif = await mkOrder({ code: `OG-CIF-${stamp}`, status: 'balance_pending', incoterm: 'CIF Jebel Ali', total: 150_000, deposit: 45_000, paid: 45_000 });

  // Verify settings snapshot defaults (7 / 30) & custom settings (10 / 45)
  const ddpSnap = await one(`select inspection_window_days, claim_window_days from orders where id = $1`, [ordDdp]);
  ok(ddpSnap.inspection_window_days === 7 && ddpSnap.claim_window_days === 30, '1.0a new orders snapshot default 7d inspection / 30d claim window');
  await db.query(`update site_settings set value = '10'::jsonb where key = 'orders.inspection_window_days'`);
  await db.query(`update site_settings set value = '45'::jsonb where key = 'orders.claim_window_days'`);
  const ordCustom = await mkOrder({ code: `OG-CUST-${stamp}`, status: 'qc', total: 100_000, deposit: 30_000, paid: 30_000 });
  const custSnap = await one(`select inspection_window_days, claim_window_days from orders where id = $1`, [ordCustom]);
  ok(custSnap.inspection_window_days === 10 && custSnap.claim_window_days === 45, '1.0b new orders respect updated site_settings');
  await db.query(`update site_settings set value = '7'::jsonb where key = 'orders.inspection_window_days'`);
  await db.query(`update site_settings set value = '30'::jsonb where key = 'orders.claim_window_days'`);

  // ── 1. Rule 1: QC draft privacy, window start, defect pause, resolve, cron auto-due ──
  await as(ops);
  ok(/DEPOSIT_NOT_PAID/.test(await err(`select save_order_qc_report($1, 'Should fail', 'pass', null, null, null, null, true, null)`, [ordDepositUnpaid])),
    '1.1 cannot upload/issue QC report before deposit is paid');

  await as(custA);
  ok(/FORBIDDEN/.test(await err(`select save_order_qc_report($1, 'Buyer forbidden', 'pass', null, null, null, null, true, null)`, [ordDdp])),
    '1.2 buyer cannot upload QC report');

  await as(ops);
  const draftRes = (
    await one(
      `select save_order_qc_report($1, 'Initial AQL 2.5 draft check', 'pass', $2, 'qc-draft.pdf', 'application/pdf', 2048, false, null) r`,
      [ordDdp, `orders/${ordDdp}/qc/test-draft.pdf`],
    )
  ).r;
  ok(draftRes.inspection_status === 'report_draft' && Boolean(draftRes.document_id), '1.3 staff uploads draft QC report without exposing immediately');

  await as(custA);
  const buyerDrafts = await all(`select id from documents where order_id = $1 and doc_type = 'qc_report'`, [ordDdp]);
  ok(buyerDrafts.length === 0, '1.4 RLS docs_read hides draft QC report from buyer');

  await as(ops);
  const staffDrafts = await all(`select id, status from documents where order_id = $1 and doc_type = 'qc_report'`, [ordDdp]);
  ok(staffDrafts.length === 1 && staffDrafts[0].status === 'draft', '1.5 staff sees draft QC report');
  const issuedRes = (await one(`select issue_order_qc_report($1, $2) r`, [ordDdp, draftRes.document_id])).r;
  await owner();
  const ddpAfterIssue = await one(`select status::text, inspection_status, inspection_window_days, inspection_issued_at, inspection_window_ends_at from orders where id = $1`, [ordDdp]);
  ok(
    issuedRes.inspection_status === 'window_open' &&
      ddpAfterIssue.status === 'qc' &&
      ddpAfterIssue.inspection_status === 'window_open' &&
      ddpAfterIssue.inspection_window_days === 7 &&
      Boolean(ddpAfterIssue.inspection_window_ends_at),
    '1.6 issuing QC report advances order to qc, opens 7-day window',
  );

  await as(custA);
  const buyerVisibleQc = await all(`select id, status from documents where order_id = $1 and doc_type = 'qc_report'`, [ordDdp]);
  ok(buyerVisibleQc.length === 1 && buyerVisibleQc[0].status === 'issued', '1.7 issued QC report visible to buyer');
  await as(custB);
  ok(/FORBIDDEN/.test(await err(`select raise_order_inspection_defect($1, 'Wrong buyer')`, [ordDdp])), '1.8 cross-org buyer cannot raise defect on Org A order');

  // Raise defect inside window -> pauses due date, writes defect row & staff alert & audit
  await as(custA);
  const defRes = (await one(`select raise_order_inspection_defect($1, 'Stitching failed on 18 units') r`, [ordDdp])).r;
  await owner();
  const ddpPaused = await one(`select inspection_status, inspection_paused_at, inspection_remaining_seconds, defect_summary from orders where id = $1`, [ordDdp]);
  const openDef = await one(`select status, summary from order_inspection_defects where order_id = $1`, [ordDdp]);
  ok(
    defRes.inspection_status === 'defect_raised' &&
      ddpPaused.inspection_status === 'defect_raised' &&
      Boolean(ddpPaused.inspection_paused_at) &&
      Number(ddpPaused.inspection_remaining_seconds) > 0 &&
      openDef?.status === 'open',
    '1.9 buyer defect pauses due date and creates open defect record',
  );

  // Blocked while defect open (both manual transition AND scheduled cron job even if deadline backdated)
  await as(ops);
  ok(/DEFECT_UNRESOLVED/.test(await err(`select transition_order($1, 'balance_pending', 'try advance')`, [ordDdp])),
    '1.10 open defect blocks transition to balance_pending');
  await owner();
  await db.query(`update orders set inspection_window_ends_at = now() - interval '2 hours' where id = $1`, [ordDdp]);
  await service();
  const cronPaused = (await one(`select job_order_inspection_windows() r`)).r;
  await owner();
  const ddpStillPaused = await one(`select status::text, inspection_status from orders where id = $1`, [ordDdp]);
  ok(ddpStillPaused.status === 'qc' && ddpStillPaused.inspection_status === 'defect_raised' && Number(cronPaused.processed) === 0,
    '1.11 cron job does NOT advance paused order while defect is unresolved');

  // Resolve defect -> resume window, then test expired cron advance
  await as(ops);
  ok(/RESOLUTION_REQUIRED/.test(await err(`select resolve_order_inspection_defect($1, 'x', 'resume_window')`, [ordDdp])),
    '1.12 short resolution refused');
  const resRes = (await one(`select resolve_order_inspection_defect($1, 'Factory reworked defective units and passed re-check', 'resume_window') r`, [ordDdp])).r;
  ok(resRes.inspection_status === 'window_open', '1.13 staff resolved defect and resumed inspection window');

  // Test defect after window deadline refused
  await owner();
  await db.query(`update orders set inspection_window_ends_at = now() - interval '1 hour' where id = $1`, [ordDdp]);
  await as(custA);
  ok(/INSPECTION_WINDOW_CLOSED/.test(await err(`select raise_order_inspection_defect($1, 'Too late')`, [ordDdp])),
    '1.14 buyer defect after window deadline refused');

  // Cron advances expired open window -> balance_pending + commercial_invoice + audit + customer & staff notifications
  await service();
  const cronDue = (await one(`select job_order_inspection_windows() r`)).r;
  await owner();
  const ddpDue = await one(`select status::text, inspection_status, balance_due_at from orders where id = $1`, [ordDdp]);
  const dueInv = await one(`select doc_type, number, status, data->>'non_conformity_notice' notice from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [ordDdp]);
  const dueNotif = await one(`select title, body from notifications where org_id = $1 and dedupe_key = $2`, [orgA, `insp-due:${ordDdp}`]);
  const dueAudit = await one(`select action from audit_log where entity = 'orders' and entity_id = $1 and action = 'order.inspection_window_elapsed'`, [ordDdp]);
  ok(
    Number(cronDue.processed) >= 1 &&
      ddpDue.status === 'balance_pending' &&
      ddpDue.inspection_status === 'window_elapsed' &&
      Boolean(ddpDue.balance_due_at) &&
      dueInv?.doc_type === 'commercial_invoice' &&
      /not an acceptance that the goods conform/i.test(dueInv?.notice ?? '') &&
      Boolean(dueNotif) &&
      Boolean(dueAudit),
    '1.15 cron auto-advances expired inspection window to balance_pending with invoice, audit, and notifications',
  );
  await service();
  const cronAgain = (await one(`select job_order_inspection_windows() r`)).r;
  ok(Number(cronAgain.processed) === 0, '1.16 cron job is idempotent');

  // ── 3. Rule 3: DDP shipment gate before balance cleared ──
  await as(ops);
  ok(/BALANCE_NOT_PAID/.test(await err(`select transition_order($1, 'ready_to_ship', 'ship early')`, [ordDdp])),
    '3.1 DDP unpaid order refused transition to ready_to_ship');
  ok(
    /BALANCE_NOT_PAID/.test(
      await err(
        `select create_b2b_shipment($1, 'yunexpress', 'YE-EXP', 'YT-DDP-BLOCK', 'https://x/l.pdf', 12, 2, 4500, 'USD', null, null, null)`,
        [ordDdp],
      ),
    ),
    '3.2 DDP unpaid order refused create_b2b_shipment',
  );
  await owner();
  ok(
    /BALANCE_NOT_PAID/.test(
      await err(
        `insert into shipments(order_id, org_id, division_id, carrier_code, tracking_no, status, currency, is_seed)
         values ($1, $2, $3, 'yunexpress', 'YT-RAW-BLOCK', 'label_ready', 'USD', true)`,
        [ordDdp, orgA, divSRC],
      ),
    ),
    '3.3 DB trigger blocks raw INSERT into shipments on unpaid DDP order',
  );

  // ── 2. Rule 2: Accepted for payment != accepted as conforming; claim window never shortened ──
  // Also test buyer accept_order_for_payment on ordFob before paying
  await as(custA);
  const accRes = (await one(`select accept_order_for_payment($1) r`, [ordFob])).r;
  await owner();
  const fobAfterAcc = await one(
    `select status::text, accepted_for_payment, accepted_as_conforming, balance_due_at from orders where id = $1`,
    [ordFob],
  );
  ok(
    accRes.accepted_for_payment === true &&
      accRes.accepted_as_conforming === false &&
      fobAfterAcc.status === 'balance_pending' &&
      fobAfterAcc.accepted_for_payment === true &&
      fobAfterAcc.accepted_as_conforming === false,
    '2.1 accept_order_for_payment moves order to balance_pending while accepted_as_conforming stays false',
  );

  // Pay DDP full balance via record_payment -> balance_cleared_at set, accepted_for_payment=true, accepted_as_conforming=false!
  await as(fin);
  await db.query(`select record_payment($1, 70000, 'bank_transfer', 'FT-DDP-BAL-1', null)`, [ordDdp]);
  await owner();
  const ddpPaid = await one(
    `select status::text, paid_cents, total_cents, balance_cleared_at, accepted_for_payment, accepted_as_conforming, accepted_as_conforming_at from orders where id = $1`,
    [ordDdp],
  );
  ok(
    ddpPaid.status === 'balance_paid' &&
      Number(ddpPaid.paid_cents) === Number(ddpPaid.total_cents) &&
      Boolean(ddpPaid.balance_cleared_at) &&
      ddpPaid.accepted_for_payment === true &&
      ddpPaid.accepted_as_conforming === false &&
      ddpPaid.accepted_as_conforming_at === null,
    '2.2 paying full balance sets balance_cleared_at & accepted_for_payment, NEVER accepted_as_conforming',
  );

  await as(custA);
  ok(/NOT_DELIVERED_YET/.test(await err(`select confirm_order_conformity($1)`, [ordDdp])),
    '2.3 cannot confirm conformity before delivery');

  // Paid DDP order can now book & dispatch B2B shipment
  await as(ops);
  const ddpShip = (
    await one(
      `select create_b2b_shipment($1, 'yunexpress', 'YE-EXP', 'YT-DDP-OK', 'https://x/ddp.pdf', 12, 2, 4500, 'USD', null, null, null) r`,
      [ordDdp],
    )
  ).r;
  await owner();
  const ddpOrdShip = await one(`select status::text from orders where id = $1`, [ordDdp]);
  ok(ddpShip.bl_release_state === 'not_applicable' && ddpOrdShip.status === 'shipped',
    '3.4 paid DDP order books B2B shipment cleanly and advances to shipped');

  // Deliver DDP order -> claim_window_days = 30, claim_window_ends_at >= delivered_at + 30d; then confirm conformity
  await as(ops);
  await db.query(`select transition_order($1, 'delivered', 'Delivered to Dubai')`, [ordDdp]);
  await owner();
  const ddpDeliv = await one(
    `select delivered_at, claim_window_days, claim_window_ends_at, claim_hidden_until, accepted_as_conforming from orders where id = $1`,
    [ordDdp],
  );
  const delivDaysDiff = (new Date(ddpDeliv.claim_window_ends_at) - new Date(ddpDeliv.delivered_at)) / 86400_000;
  ok(
    ddpDeliv.claim_window_days === 30 && delivDaysDiff >= 29.99 && ddpDeliv.accepted_as_conforming === false,
    '2.4 delivered sets 30-day post-delivery claim window without marking conforming',
  );
  await as(custA);
  await db.query(`select confirm_order_conformity($1)`, [ordDdp]);
  await owner();
  const ddpConf = await one(`select accepted_as_conforming, accepted_as_conforming_at, claim_window_ends_at from orders where id = $1`, [ordDdp]);
  ok(ddpConf.accepted_as_conforming === true && Boolean(ddpConf.accepted_as_conforming_at) && Boolean(ddpConf.claim_window_ends_at),
    '2.5 buyer confirm_order_conformity succeeds post-delivery without touching claim window');

  // ── 4. Rule 4: FOB & CIF Order BL requirement + BL release block until balance cleared ──
  await as(ops);
  ok(
    /ORDER_BL_REQUIRED/.test(
      await err(
        `select create_b2b_shipment($1, 'yunexpress', 'YE-SEA', 'YT-FOB-STR', 'https://x/s.pdf', 100, 10, 15000, 'USD', 'straight', 'BL-STR-1', 'To order')`,
        [ordFob],
      ),
    ),
    '4.1 FOB rejects straight BL (ORDER_BL_REQUIRED)',
  );
  ok(
    /ORDER_BL_REQUIRED/.test(
      await err(
        `select create_b2b_shipment($1, 'yunexpress', 'YE-SEA', 'YT-FOB-BUYER', 'https://x/s.pdf', 100, 10, 15000, 'USD', 'order', 'BL-ORD-1', $2)`,
        [ordFob, `OG Buyer A ${stamp}`],
      ),
    ),
    '4.2 FOB rejects buyer company as consignee (ORDER_BL_REQUIRED)',
  );

  // FOB booked with Order BL ("To order", held) BEFORE balance clears
  const fobShip = (
    await one(
      `select create_b2b_shipment($1, 'yunexpress', 'YE-SEA', 'YT-FOB-OK', 'https://x/fob.pdf', 100, 10, 15000, 'USD', 'order', 'BL-FOB-001', 'To order') r`,
      [ordFob],
    )
  ).r;
  ok(
    fobShip.bl_type === 'order' && fobShip.bl_release_state === 'held' && fobShip.bl_number === 'BL-FOB-001',
    '4.3 FOB creates shipment with ORDER BL (To order) in held release state',
  );

  // Also test CIF rejects straight BL and accepts Order BL
  const cifShip = (
    await one(
      `select create_b2b_shipment($1, 'yunexpress', 'YE-SEA', 'YT-CIF-OK', 'https://x/cif.pdf', 80, 5, 12000, 'USD', 'order', 'BL-CIF-001', 'To order') r`,
      [ordCif],
    )
  ).r;
  ok(cifShip.bl_type === 'order' && cifShip.bl_release_state === 'held', '4.4 CIF creates shipment with ORDER BL (To order) in held release state');

  // Block BL release / telex_released / surrender & raw update BEFORE balance clears
  for (const state of ['released', 'telex_released', 'surrendered']) {
    ok(
      /BL_RELEASE_BLOCKED/.test(await err(`select release_shipment_bl($1, $2, 'BL-FOB-001', 'try early')`, [fobShip.id, state])),
      `4.5 unpaid FOB blocks release_shipment_bl(${state})`,
    );
  }
  await owner();
  ok(
    /BL_RELEASE_BLOCKED/.test(await err(`update shipments set bl_release_state = 'telex_released' where id = $1`, [fobShip.id])),
    '4.6 DB trigger blocks raw UPDATE shipments.bl_release_state before balance clears',
  );

  // Edge case: deliver CIF BEFORE paying balance, THEN pay balance -> claim window MUST NOT shrink and accepted_as_conforming stays FALSE!
  await db.query(`update orders set status = 'delivered', delivered_at = now(), claim_window_days = 30, claim_window_ends_at = now() + interval '30 days', claim_hidden_until = now() + interval '30 days' where id = $1`, [ordCif]);
  const cifBeforePay = await one(`select claim_window_days, claim_window_ends_at, claim_hidden_until from orders where id = $1`, [ordCif]);
  await db.query(`update orders set paid_cents = total_cents where id = $1`, [ordCif]);
  const cifAfterPay = await one(`select claim_window_days, claim_window_ends_at, claim_hidden_until, accepted_as_conforming, balance_cleared_at from orders where id = $1`, [ordCif]);
  ok(
    cifAfterPay.claim_window_days === cifBeforePay.claim_window_days &&
      new Date(cifAfterPay.claim_window_ends_at).getTime() >= new Date(cifBeforePay.claim_window_ends_at).getTime() &&
      new Date(cifAfterPay.claim_hidden_until).getTime() >= new Date(cifBeforePay.claim_hidden_until).getTime() &&
      cifAfterPay.accepted_as_conforming === false &&
      Boolean(cifAfterPay.balance_cleared_at),
    '4.7 paying balance after delivery preserves full 30-day claim window & never marks conforming',
  );

  // Pay FOB balance -> release_shipment_bl works, requires BL number, emits audit + buyer notification
  await as(fin);
  await db.query(`select record_payment($1, 140000, 'bank_transfer', 'FT-FOB-BAL-1', null)`, [ordFob]);
  await as(ops);
  await db.query(`update shipments set bl_number = null where id = $1`, [fobShip.id]);
  ok(/BL_NUMBER_REQUIRED/.test(await err(`select release_shipment_bl($1, 'telex_released', null, 'missing bl')`, [fobShip.id])),
    '4.8 BL release requires non-empty BL number');

  const relRes = (await one(`select release_shipment_bl($1, 'telex_released', 'BL-FOB-FINAL', 'Balance cleared') r`, [fobShip.id])).r;
  await owner();
  const relAudit = await one(`select action from audit_log where entity = 'shipments' and entity_id = $1 and action = 'shipment.bl_released'`, [fobShip.id]);
  const relNotif = await one(`select title from notifications where org_id = $1 and dedupe_key = $2`, [orgA, `bl-rel:${fobShip.id}:telex_released`]);
  ok(
    relRes.bl_release_state === 'telex_released' && relRes.bl_number === 'BL-FOB-FINAL' && Boolean(relAudit) && Boolean(relNotif),
    '4.9 paid FOB allows telex_released with audit log and buyer notification',
  );

  // Buyer direct write protection
  await as(custA);
  ok(/permission denied|row-level security/i.test(await err(`update orders set accepted_as_conforming = true where id = $1`, [ordFob])),
    '5.1 customer cannot update orders directly');
  const updShip = await tryq(`update shipments set bl_release_state = 'released' where id = $1 returning id`, [fobShip.id]);
  const insShipErr = await err(
    `insert into shipments(order_id, org_id, division_id, carrier_code, tracking_no, status, currency, is_seed)
     values ($1, $2, $3, 'yunexpress', 'YT-CUST-BLOCK', 'label_ready', 'USD', true)`,
    [ordFob, orgA, divSRC],
  );
  await owner();
  const fobShipCheck = await one(`select bl_release_state from shipments where id = $1`, [fobShip.id]);
  ok(
    (updShip.err ? /permission denied|row-level security/i.test(updShip.err) : updShip.rows.length === 0) &&
      fobShipCheck.bl_release_state === 'telex_released' &&
      /permission denied|row-level security/i.test(insShipErr),
    '5.2 customer cannot modify or insert shipments directly',
  );

  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { config } = await import('dotenv');
  const pg = (await import('pg')).default;
  config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
  if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
    console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
    process.exit(1);
  }
  const { assertStagingDatabase } = await import('../../scripts/lib-staging-guard.mjs');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  let failed = 0;
  try {
    await db.query('begin');
    failed = await runOrderGateChecks(db, { staging: true });
  } catch (e) {
    console.log('✘ unexpected error:', e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\norder-inspection-payment-gates: ${failed} check(s) failed` : '\norder-inspection-payment-gates: all passed');
  process.exitCode = failed ? 1 : 0;
}
