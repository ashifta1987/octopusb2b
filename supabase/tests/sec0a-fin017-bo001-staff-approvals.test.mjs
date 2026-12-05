// Phase 0A · BO-001 / FIN-017 / SOP-006 — staff_approvals US$2,500 two-person gate enforced at DB level
// for record_payment, confirm_bank_transfer, confirm_topup, and pay_service_proforma.
// STAGING ONLY, one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-fin017-bo001-staff-approvals.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const now = () => Math.floor(Date.now() / 1000);
const as = async (uid, aal = 'aal2', fresh = true, role = 'authenticated') => {
  await db.query('reset role');
  const ts = now() - (fresh ? 0 : 7200);
  const claims = uid
    ? { sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: ts }] }
    : { role };
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
  await db.query(`set local role ${role}`);
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const mkUser = async (tag, role = null) => {
  const email = `sec0a-fin17-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `FIN17 ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

const MIG_BASENAME = fs.readdirSync('supabase/migrations').find((f) => /^20261101000315_.*\.sql$/.test(f));

try {
  await db.query('begin');
  if (MIG_BASENAME && !process.env.SKIP_W5_MIGRATION) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
    if (!applied) {
      await db.query(fs.readFileSync(`supabase/migrations/${MIG_BASENAME}`, 'utf8'));
    }
  }

  // Ensure wallet enabled and limit = 250000 ($2,500) inside txn
  await db.query(`insert into site_settings (key, value) values ('wallet_enabled', 'true'::jsonb) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`insert into site_settings (key, value) values ('office.second_approver_over_cents', '250000'::jsonb) on conflict (key) do update set value = '250000'::jsonb`);

  const F1 = await mkUser('fin1', 'finance');
  const F2 = await mkUser('fin2', 'finance');
  const buyer = await mkUser('buyer');
  const stamp = Date.now().toString(36);
  const org = (await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`SEC0A FIN17 ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, buyer]);
  const div = (await one(`select division_id_of('SRC') id`)).id;

  // Fund buyer wallet with $20,000 for customer self-wallet tests
  await db.query(
    `select post_journal('SEC0A fund wallet', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 2000000, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 2000000, 'org', $1)
     ), $2, 'topup', 'organization', $1)`,
    [org, `sec0a-fund-${stamp}`],
  );

  // Fixtures:
  // 1) Order ($20,000 total)
  const ord = (await one(
    `insert into orders(org_id, division_id, title, quantity, unit_price_cents, total_cents, deposit_cents, currency, status)
     values ($1, $2, 'Large Sourcing Order', 200, 10000, 2000000, 300000, 'USD', 'deposit_pending') returning id`,
    [org, div],
  )).id;
  // 2) Pending bank transfer topup ($3,000)
  await as(buyer, 'aal1');
  const bt1 = (await one(`select submit_bank_transfer(300000, $1 || '/slip1.pdf', 'TT-BIG-1') id`, [org])).id;
  // 3) Pending wallet topup ($3,000) + webhook topup ($3,000) + under-limit topup ($2,000)
  await owner();
  const wt1 = (await one(`insert into wallet_topups(org_id, amount_cents, method, reference, status, currency) values ($1, 300000, 'bank_transfer', 'TOP-BIG-1', 'pending', 'USD') returning id`, [org])).id;
  const wtHook = (await one(`insert into wallet_topups(org_id, amount_cents, method, reference, status, currency) values ($1, 300000, 'card', 'TOP-HOOK-1', 'pending', 'USD') returning id`, [org])).id;
  const wtSmall = (await one(`insert into wallet_topups(org_id, amount_cents, method, reference, status, currency) values ($1, 200000, 'bank_transfer', 'TOP-SML-1', 'pending', 'USD') returning id`, [org])).id;
  // 4) Service proforma ($15,000)
  await as(null, 'aal1', true, 'service_role');
  const spf = (await one(`select issue_service_proforma($1, 'brand', 'project', 'MB-SEC0A', 'Large proforma', '[{"description":"Turnkey fee","amount_cents":1500000}]'::jsonb) id`, [org])).id;
  await owner();

  // ── 1. Exploit attempts: single Finance user F1 directly calls all 4 RPCs for $3,000 (> $2,500) without approval ──
  await as(F1, 'aal2', true);
  const rPay = await tryq(`select record_payment($1, 300000, 'bank_transfer', 'BYPASS-ORD-1', null)`, [ord]);
  const rBt = await tryq(`select confirm_bank_transfer($1, 300000, 'BYPASS-BT-1', null)`, [bt1]);
  const rTop = await tryq(`select confirm_topup($1, null)`, [wt1]);
  const rSpf = await tryq(`select pay_service_proforma($1, 300000, 'bank_transfer', 'BYPASS-SPF-1', null)`, [spf]);

  ok(rPay.err && /SECOND_APPROVER_REQUIRED|APPROVAL_REQUIRED/i.test(rPay.err), `record_payment > $2,500 without approval refused (${rPay.err ?? 'SUCCEEDED'})`);
  ok(rBt.err && /SECOND_APPROVER_REQUIRED|APPROVAL_REQUIRED/i.test(rBt.err), `confirm_bank_transfer > $2,500 without approval refused (${rBt.err ?? 'SUCCEEDED'})`);
  ok(rTop.err && /SECOND_APPROVER_REQUIRED|APPROVAL_REQUIRED/i.test(rTop.err), `confirm_topup > $2,500 without approval refused (${rTop.err ?? 'SUCCEEDED'})`);
  ok(rSpf.err && /SECOND_APPROVER_REQUIRED|APPROVAL_REQUIRED/i.test(rSpf.err), `pay_service_proforma > $2,500 without approval refused (${rSpf.err ?? 'SUCCEEDED'})`);

  // ── 2. Under/at limit ($2,000 and $2,500) works without staff_approvals ──
  const rPaySmall = await tryq(`select record_payment($1, 250000, 'bank_transfer', 'OK-ORD-SMALL', null)`, [ord]);
  const rTopSmall = await tryq(`select confirm_topup($1, null)`, [wtSmall]);
  ok(!rPaySmall.err && !rTopSmall.err, `at/under limit ($2,500 / $2,000) succeeds without second approver (${rPaySmall.err ?? 'ok'} | ${rTopSmall.err ?? 'ok'})`);

  // ── 3. Two-person approval flow works end-to-end and prevents self-approval & replay ──
  const reqOrd = (await one(`select staff_approval_request('payment', 300000, 'USD', 'Order deposit transfer', 'order', $1, $2, '{}'::jsonb, null) x`, [ord, org])).x;
  const reqBt = (await one(`select staff_approval_request('payment', 300000, 'USD', 'Bank transfer slip', 'wallet_topup', $1, $2, '{}'::jsonb, null) x`, [bt1, org])).x;
  const reqTop = (await one(`select staff_approval_request('payment', 300000, 'USD', 'Topup match', 'wallet_topup', $1, $2, '{}'::jsonb, null) x`, [wt1, org])).x;
  const reqSpf = (await one(`select staff_approval_request('payment', 300000, 'USD', 'Proforma wire', 'document', $1, $2, '{}'::jsonb, null) x`, [spf, org])).x;

  // F1 cannot self-approve
  const selfApp = await tryq(`select staff_approval_decide($1, true, 'self', null)`, [reqOrd.id]);
  ok(selfApp.err && /MAKER_CANNOT_APPROVE/.test(selfApp.err), `maker F1 cannot self-approve (${selfApp.err ?? 'SUCCEEDED'})`);

  // F2 approves all 4
  await as(F2, 'aal2', true);
  await db.query(`select staff_approval_decide($1, true, 'verified statement', null)`, [reqOrd.id]);
  await db.query(`select staff_approval_decide($1, true, 'verified statement', null)`, [reqBt.id]);
  await db.query(`select staff_approval_decide($1, true, 'verified statement', null)`, [reqTop.id]);
  await db.query(`select staff_approval_decide($1, true, 'verified statement', null)`, [reqSpf.id]);

  // F1 executes all 4
  await as(F1, 'aal2', true);
  const okPay = await tryq(`select record_payment($1, 300000, 'bank_transfer', 'APPR-ORD-1', null)`, [ord]);
  const okBt = await tryq(`select confirm_bank_transfer($1, 300000, 'APPR-BT-1', null)`, [bt1]);
  const okTop = await tryq(`select confirm_topup($1, null)`, [wt1]);
  const okSpf = await tryq(`select pay_service_proforma($1, 300000, 'bank_transfer', 'APPR-SPF-1', null)`, [spf]);
  ok(!okPay.err && !okBt.err && !okTop.err && !okSpf.err,
    `approved by F2 -> all 4 large payments succeed (${[okPay, okBt, okTop, okSpf].map((r) => r.err ?? 'ok').join(' | ')})`);

  // Approval was consumed atomically: replaying record_payment / pay_service_proforma with same approval must fail!
  const replayPay = await tryq(`select record_payment($1, 300000, 'bank_transfer', 'REPLAY-ORD-2', null)`, [ord]);
  ok(replayPay.err && /SECOND_APPROVER_REQUIRED|APPROVAL_REQUIRED/i.test(replayPay.err),
    `replaying a second $3,000 payment reuses no old approval (${replayPay.err ?? 'SUCCEEDED'})`);

  // ── 4. Customer self-wallet payment (> $2,500) & service_role webhook still work without staff_approvals ──
  await as(buyer, 'aal1');
  const custWalletOrder = await tryq(`select record_payment($1, 300000, 'wallet', 'CUST-WAL-1', null)`, [ord]);
  const custWalletSpf = await tryq(`select pay_service_proforma($1, 300000, 'wallet', null, $2)`, [spf, `cust-spf-${stamp}`]);
  ok(!custWalletOrder.err && !custWalletSpf.err,
    `customer self-service wallet payments > $2,500 remain unaffected (${custWalletOrder.err ?? 'ok'} | ${custWalletSpf.err ?? 'ok'})`);

  await as(null, 'aal1', true, 'service_role');
  const hookTop = await tryq(`select confirm_topup($1, 'evt-sec0a-1')`, [wtHook]);
  ok(!hookTop.err, `service_role webhook confirm_topup > $2,500 unaffected (${hookTop.err ?? 'ok'})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-fin017-bo001-staff-approvals: ${failed} check(s) failed` : '\nsec0a-fin017-bo001-staff-approvals: all checks passed');
process.exit(failed ? 1 : 0);
