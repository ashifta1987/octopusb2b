// Phase 0A · W4 (SOP-005, FIN-011) — issue_payment_refund maker-checker/step-up/paid_cents cap + paid Dropship sample cancel/claim refunds.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-w4-refunds-samples.test.mjs
// Optional (before fix): SKIP_MIGRATION=1 node supabase/tests/sec0a-w4-refunds-samples.test.mjs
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

const MIG_FILE = '20261101000314_w4_refunds_escrow_wallet.sql';
const MIG_PATH = `supabase/migrations/${MIG_FILE}`;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const mkUser = async (tag, role = null, divs = []) => {
  const email = `w4-ref-${tag}-${stamp}@example.com`;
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

  const cust = await mkUser('cust');
  const finEdit = await mkUser('finedit', 'operations');
  const finMaker = await mkUser('fin1', 'finance');
  const finChecker = await mkUser('fin2', 'finance');
  const admin = await mkUser('adm', 'admin');
  await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of('DS'), 'staff') on conflict do nothing`, [finMaker]);

  const org = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ('W4 Refund Co', 'AE', 'verified', true) returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, cust]);

  const divSRC = (await one(`select division_id_of('SRC') id`)).id;
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  const entity = (await one(`select current_legal_entity_id(now()) id`)).id;

  // ── 1. SOP-005: issue_payment_refund checks paid_cents, step-up 2FA, and two-person approval above $1,000 ──
  // 1a. Unpaid Pay-later commercial_invoice ($500, paid_cents=0)
  const unpaidInv = (await one(
    `insert into documents (org_id, division_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, is_seed)
     values ($1, $2, $3, 'commercial_invoice', $4, 50000, 0, 0, 'Zero-rated export', 50000, 0, 'USD', 'awaiting_payment', 'pay_later', true)
     returning id`,
    [org, divSRC, entity, `OCT-W4-UNPAID-${stamp}`],
  )).id;
  // Post matching AR journal so AR credit works cleanly
  await db.query(
    `select post_journal('W4 unpaid PL invoice AR', jsonb_build_array(
       jsonb_build_object('account', receivable_account($1, 'USD'), 'debit', 50000::bigint, 'credit', 0, 'org', $1::text),
       jsonb_build_object('account', revenue_account('orders', 'USD'), 'debit', 0, 'credit', 50000::bigint)
     ), $2, 'orders', 'document', $3)`,
    [org, `w4-unpaid-ar-${stamp}`, unpaidInv],
  );

  // Attempt refund to 'wallet' on unpaid invoice -> MUST fail INVALID_AMOUNT!
  const walBeforeUnpaid = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  await as(finMaker, 'aal2', true);
  const rUnpaidWal = await tryq(`select issue_payment_refund($1, $2, 50000, 'Trying to cash out unpaid invoice', 'wallet', $3)`, [org, unpaidInv, `w4-ref-unpaid-${stamp}`]);
  await owner();
  const walAfterUnpaid = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  ok(
    /INVALID_AMOUNT/.test(rUnpaidWal.err ?? '') && walAfterUnpaid === walBeforeUnpaid,
    `SOP-005(a) refunding unpaid pay_later invoice to wallet refused (err=${rUnpaidWal.err ?? 'SUCCEEDED'}, walDelta=${walAfterUnpaid - walBeforeUnpaid})`,
  );

  // Refunding unpaid invoice to 'invoice' (AR credit note) IS allowed & reduces AR without adding wallet cash!
  await as(finMaker, 'aal2', true);
  const rUnpaidAr = await tryq(`select issue_payment_refund($1, $2, 20000, 'Partial AR credit on unpaid invoice', 'invoice', $3) r`, [org, unpaidInv, `w4-ref-ar-${stamp}`]);
  await owner();
  const walAfterArCn = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  ok(
    !rUnpaidAr.err && walAfterArCn === walBeforeUnpaid,
    `SOP-005(a2) crediting unpaid invoice to 'invoice' (AR) succeeds with 0 wallet cash created (err=${rUnpaidAr.err})`,
  );

  // Cannot subsequently refund that AR-credited amount to wallet!
  await as(finMaker, 'aal2', true);
  const rLaunder = await tryq(`select issue_payment_refund($1, $2, 10000, 'Launder AR credit to wallet', 'wallet', $3)`, [org, unpaidInv, `w4-ref-launder-${stamp}`]);
  ok(/INVALID_AMOUNT/.test(rLaunder.err ?? ''), `SOP-005(a3) AR-credited portion cannot be refunded to wallet (err=${rLaunder.err ?? 'SUCCEEDED'})`);
  await owner();

  // 1b. Paid large invoice ($8,000 = 800000c): step-up 2FA & two-person approval enforced!
  const bigInv = (await one(
    `insert into documents (org_id, division_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, is_seed)
     values ($1, $2, $3, 'commercial_invoice', $4, 800000, 0, 0, 'Zero-rated export', 800000, 800000, 'USD', 'paid', 'pay_now', true)
     returning id`,
    [org, divSRC, entity, `OCT-W4-BIG-${stamp}`],
  )).id;

  // Stale 2FA (fresh = false) -> STEP_UP_REQUIRED even for small refund ($100)
  await as(finMaker, 'aal2', false);
  const rStale = await tryq(`select issue_payment_refund($1, $2, 10000, 'Stale 2FA attempt', 'wallet', $3)`, [org, bigInv, `w4-stale-${stamp}`]);
  ok(/STEP_UP_REQUIRED/.test(rStale.err ?? ''), `SOP-005(b) stale TOTP session rejected with STEP_UP_REQUIRED (err=${rStale.err ?? 'SUCCEEDED'})`);

  // Fresh 2FA, single Finance user, $1,500 (> $1,000 threshold) without second approver -> SECOND_APPROVER_REQUIRED
  await as(finMaker, 'aal2', true);
  const rNoSecond1500 = await tryq(`select issue_payment_refund($1, $2, 150000, 'Single-user $1,500 refund', 'wallet', $3)`, [org, bigInv, `w4-over1k-${stamp}`]);
  ok(
    /SECOND_APPROVER_REQUIRED/.test(rNoSecond1500.err ?? ''),
    `SOP-005(c) single Finance user cannot execute >$1,000 refund ($1,500) directly (err=${rNoSecond1500.err ?? 'SUCCEEDED'})`,
  );

  // Also test $3,000 (> $2,500 staff_approvals threshold): fails without approval, succeeds after second Finance user approves via staff_approval_request + staff_approval_decide
  const rNoSecond3000 = await tryq(`select issue_payment_refund($1, $2, 300000, 'Single-user $3,000 refund', 'wallet', $3)`, [org, bigInv, `w4-over3k-${stamp}`]);
  ok(
    /SECOND_APPROVER_REQUIRED/.test(rNoSecond3000.err ?? ''),
    `SOP-005(c2) single Finance user cannot execute $3,000 refund directly (err=${rNoSecond3000.err ?? 'SUCCEEDED'})`,
  );

  const reqApp = (await one(`select staff_approval_request('refund', 300000, 'USD', 'Approved big refund test', 'document', $1, $2) r`, [bigInv, org])).r;
  const selfDec = await tryq(`select staff_approval_decide($1, true, 'Self approve')`, [reqApp.id]);
  ok(/MAKER_CANNOT_APPROVE/.test(selfDec.err ?? ''), `SOP-005(d) maker cannot approve own refund request (${selfDec.err})`);

  await as(finChecker, 'aal2', true);
  await db.query(`select staff_approval_decide($1, true, 'Checked by second officer')`, [reqApp.id]);
  const rApproved = await tryq(`select issue_payment_refund($1, $2, 300000, 'Approved big refund test', 'wallet', $3) r`, [org, bigInv, `w4-app3k-${stamp}`]);
  ok(!rApproved.err && rApproved.rows[0]?.r?.credit_note_id, `SOP-005(e) second Finance approver unlocks >$1,000 refund (${rApproved.err ?? rApproved.rows[0]?.r?.credit_note_number})`);
  // Consumed approval cannot be reused for a second refund!
  const rReplay = await tryq(`select issue_payment_refund($1, $2, 300000, 'Reuse consumed approval', 'wallet', $3)`, [org, bigInv, `w4-reuse-${stamp}`]);
  ok(/SECOND_APPROVER_REQUIRED|INVALID_AMOUNT/.test(rReplay.err ?? ''), `SOP-005(f) consumed two-person approval cannot be reused (${rReplay.err ?? 'SUCCEEDED'})`);
  await owner();

  // ── 2. FIN-011: Paid Dropship sample orders support pre-pack cancel refund AND DS10 claim refund ──
  await db.query(`insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`, [org]);
  await db.query(`insert into dropship_markets(org_id, country) values ($1, 'AE') on conflict do nothing`, [org]);
  await db.query(`insert into carriers(code, name, active) values ('yunexpress', 'YunExpress', true) on conflict (code) do nothing`);
  await db.query(`select publish_shipping_rate_card('yunexpress', 'standard', 'W4-AE', 'AE', 400, 50, 5, 8, 30000, 5000, 100, true, false, false, false, 'W4 AE Standard')`);
  await as(finMaker, 'aal2', true);
  const fvId = (await one(`select propose_fee_version(120, 40, 0, 100, 250, 'W4 sample fee') id`)).id;
  await as(finChecker, 'aal2', true);
  await db.query(`select activate_fee_version($1, 'W4 sample fee active')`, [fvId]);
  await owner();

  const sProd = await one(
    `insert into dropship_products(title, weight_g, dimensions_cm, min_order_qty, source_type, fulfilment_type, product_price_cents, origin_country, status)
     values ('W4 Sample Mug', 300, '{"l":15,"w":10,"h":10}'::jsonb, 1, 'own_warehouse', 'fast_ship', 1500, 'CN', 'active') returning id`,
  );
  const sVar = await one(
    `insert into dropship_variants(product_id, options, price_adjust_cents, sort)
     values ($1, '{"Colour":"White"}'::jsonb, 0, 0) returning id, item_id`,
    [sProd.id],
  );
  await db.query(`update item_master set hs_code = '691200', hs_code_source = 'manual' where id = $1`, [sVar.item_id]);
  await db.query(`insert into dropship_routes(product_id, destination_country, shipping_method, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active) values ($1, 'AE', 'standard', 2500, 500, 5, 8, true)`, [sProd.id]);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 40, 'W4 sample stock', default_warehouse_code(), null)`, [sVar.item_id]);

  // Fund org wallet cleanly
  await db.query(
    `select post_journal('W4 sample wallet topup', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 200000::bigint, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 200000::bigint, 'org', $1::text)
     ), $2, 'topup', 'organization', $1)`,
    [org, `w4-smp-topup-${stamp}`],
  );

  // 2a. Pre-pack cancellation of paid sample order must refund full total_cents (incl. VAT) to wallet
  await as(cust, 'aal1');
  const smp1 = (await one(
    `select create_dropship_sample_order($1, 1, 'AE', 'standard', 'Ali Sample', '+97150', '{"line1":"1 Marina","city":"Dubai"}'::jsonb, $2, 'DDP', true) r`,
    [sVar.id, `w4-smp1-${stamp}`],
  )).r;
  await owner();
  const walAfterSmp1 = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  await as(cust, 'aal1');
  const canSmp1 = (await one(`select ds_order_cancel($1, 'Changed mind on sample') r`, [smp1.store_order_id])).r;
  await owner();
  const walAfterCan1 = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  const soSmp1 = await one(`select payment_state from store_orders where id = $1`, [smp1.store_order_id]);
  ok(
    smp1.ok === true &&
      Number(smp1.total_cents) > 0 &&
      canSmp1.accepted === true &&
      Number(canSmp1.refund_cents) === Number(smp1.total_cents) &&
      walAfterCan1 === walAfterSmp1 + Number(smp1.total_cents) &&
      soSmp1.payment_state === 'refunded',
    `FIN-011(a) pre-pack cancel on paid sample refunds full ${smp1.total_cents}c (got refund_cents=${canSmp1.refund_cents}, walDelta=${walAfterCan1 - walAfterSmp1}, state=${soSmp1.payment_state})`,
  );

  // 2b. Handed-over paid sample order lost in transit -> ds10_refund_cap & ds10_case_refund must refund to wallet
  await as(cust, 'aal1');
  const smp2 = (await one(
    `select create_dropship_sample_order($1, 1, 'AE', 'standard', 'Ali Sample 2', '+97150', '{"line1":"2 Marina","city":"Dubai"}'::jsonb, $2, 'DDP', true) r`,
    [sVar.id, `w4-smp2-${stamp}`],
  )).r;
  await owner();
  await db.query(`update store_orders set staff_stage = 'handed_over' where id = $1`, [smp2.store_order_id]);
  const capSmp2 = Number((await one(`select ds10_refund_cap($1) c`, [smp2.store_order_id])).c);
  ok(capSmp2 === Number(smp2.total_cents), `FIN-011(b1) ds10_refund_cap for paid sample equals ${smp2.total_cents}c (got ${capSmp2})`);

  await as(cust, 'aal1');
  const caseSmp2 = (await one(`select ds10_claim_open($1, 'lost', 'refund', 'Sample never arrived', '{}') r`, [smp2.store_order_id])).r;
  await owner();
  const walBeforeDs10Smp = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  await as(finMaker, 'aal2', true);
  const refSmp2 = await tryq(`select ds10_case_refund($1, $2, 'Lost sample refund') r`, [caseSmp2.id, Number(smp2.total_cents)]);
  await owner();
  const walAfterDs10Smp = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
  ok(
    !refSmp2.err && walAfterDs10Smp === walBeforeDs10Smp + Number(smp2.total_cents),
    `FIN-011(b2) ds10_case_refund on paid sample refunds ${smp2.total_cents}c to wallet (err=${refSmp2.err}, walDelta=${walAfterDs10Smp - walBeforeDs10Smp})`,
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
