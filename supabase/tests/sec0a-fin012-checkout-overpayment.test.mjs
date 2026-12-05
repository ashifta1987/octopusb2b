// Phase 0A · FIN-012 — overpayment & duplicate-checkout guards in create_payment_checkout and confirm_aggregator_webhook.
// STAGING ONLY, one rolled-back transaction.
// Run: node supabase/tests/sec0a-fin012-checkout-overpayment.test.mjs
// Prove before-fix failure: SEC0A_NO_MIGRATION=1 node supabase/tests/sec0a-fin012-checkout-overpayment.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

const MIG_NAME = '20261101000313_sec_w3_payments_pools.sql';
const MIG_PATH = `supabase/migrations/${MIG_NAME}`;

let failed = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✘'} ${m}`);
  if (!c) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const as = async (uid, aal = 'aal1') => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal }),
  ]);
  await db.query('set local role authenticated');
};
const asService = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ role: 'service_role' }),
  ]);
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
const mkUser = async (email) => {
  const id = (
    await one(
      `insert into auth.users(id, email, aud, role, instance_id)
       values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [email],
    )
  ).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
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

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const uA = await mkUser(`sec0a-fin12-a-${stamp}@example.com`);
  const uB = await mkUser(`sec0a-fin12-b-${stamp}@example.com`);

  const orgA = (
    await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [
      `TEST · FIN012 A ${stamp}`,
    ])
  ).id;
  const orgB = (
    await one(`insert into organizations(name, country, kyc_status, is_seed) values ($1, 'DE', 'verified', true) returning id`, [
      `TEST · FIN012 B ${stamp}`,
    ])
  ).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [
    orgA,
    uA,
    orgB,
    uB,
  ]);

  await db.query(
    `insert into payment_provider_settings (provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents)
     values ('mock', 'Mock (test)', true, array['card', 'local_transfer']::text[], 1, current_legal_entity_id(), 'absorb', 0, 0)
     on conflict (provider) do update set enabled = true, methods = array['card', 'local_transfer']::text[], fee_mode = 'absorb', fee_bp = 0, fee_fixed_cents = 0`,
  );

  const divSRC = (await one(`select id from divisions where code = 'SRC'`)).id;
  const divMMB = (await one(`select id from divisions where code = 'MMB'`)).id;

  // ── 1. create_payment_checkout rejects overpayments, foreign proforma, and dedupes concurrent pending checkouts ──
  const ord1 = (
    await one(
      `insert into orders (org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
       values ($1, $2, 'FIN012 Order 1', 'pi_issued', 100, 500, 5000, 55000, 55000, 0, 100, 'USD', true) returning id`,
      [orgA, divSRC],
    )
  ).id;

  await as(uA);
  const overOrderChk = await tryq(
    `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 60000, 'USD', 'card', 'mock', false, $3) r`,
    [orgA, ord1, `fin12-over-${stamp}`],
  );
  ok(
    Boolean(overOrderChk.err) && /INVALID_AMOUNT|OVERPAYMENT/.test(overOrderChk.err),
    `FIN-012: create_payment_checkout rejects amount > order remaining balance (${overOrderChk.err ?? 'ACCEPTED'})`,
  );

  // Dedupe: two calls with DIFFERENT idempotency keys while active pending checkout exists reuse the same checkout_id
  const d1 = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 55000, 'USD', 'card', 'mock', false, $3) r`,
      [orgA, ord1, `fin12-dedupe-1-${stamp}`],
    )
  ).r;
  const d2 = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 55000, 'USD', 'card', 'mock', false, $3) r`,
      [orgA, ord1, `fin12-dedupe-2-${stamp}`],
    )
  ).r;
  await owner();
  const pendingCount = Number((await one(`select count(*)::int n from payment_checkouts where target_type = 'order' and target_id = $1 and status = 'pending'`, [ord1])).n);
  ok(
    d1.checkout_id === d2.checkout_id && d2.repeated === true && pendingCount === 1,
    `FIN-012: concurrent pending checkout calls with distinct keys reuse single checkout (${d1.checkout_id} === ${d2.checkout_id}, rows=${pendingCount})`,
  );

  // Foreign proforma must be refused
  const pf1 = (
    await one(
      `insert into documents (org_id, division_id, doc_type, number, amount_cents, paid_cents, currency, status, is_seed)
       values ($1, $2, 'proforma_invoice', $3, 40000, 0, 'USD', 'awaiting_payment', true) returning id`,
      [orgA, divMMB, `PF-FIN12-1-${stamp.slice(-5)}`],
    )
  ).id;
  await as(uB);
  const crossPfChk = await tryq(
    `select create_payment_checkout($1, 'brand', 'pay_now', 'proforma', $2, 40000, 'USD', 'card', 'mock', false, $3) r`,
    [orgB, pf1, `fin12-pf-cross-${stamp}`],
  );
  ok(
    Boolean(crossPfChk.err) && /DOCUMENT_NOT_FOUND|FORBIDDEN/.test(crossPfChk.err),
    `FIN-012: cross-org proforma checkout refused (${crossPfChk.err ?? 'ACCEPTED'})`,
  );
  await owner();

  // ── 2. Dual-checkout overpayment guard in confirm_aggregator_webhook (Order: pay_now + pay_now via different method) ──
  const ord2 = (
    await one(
      `insert into orders (org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
       values ($1, $2, 'FIN012 Dual Order', 'pi_issued', 100, 550, 0, 55000, 55000, 0, 100, 'USD', true) returning id`,
      [orgA, divSRC],
    )
  ).id;
  await as(uA);
  const cOrdA = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 55000, 'USD', 'card', 'mock', false, $3) r`,
      [orgA, ord2, `fin12-o2-a-${stamp}`],
    )
  ).r;
  const cOrdB = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 55000, 'USD', 'local_transfer', 'mock', false, $3) r`,
      [orgA, ord2, `fin12-o2-b-${stamp}`],
    )
  ).r;
  await owner();

  const walBeforeOrd2 = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_o2_a')`,
    [`evt_f12_o2_a_${stamp}`, cOrdA.checkout_id, cOrdA.total_amount_cents],
  );
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_o2_b')`,
    [`evt_f12_o2_b_${stamp}`, cOrdB.checkout_id, cOrdB.total_amount_cents],
  );
  await owner();

  const ord2After = await one(`select paid_cents from orders where id = $1`, [ord2]);
  const ord2Pays = await one(`select count(*)::int n from payments where order_id = $1`, [ord2]);
  const walAfterOrd2 = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  const ord2Alert = await one(`select count(*)::int n from payment_reconciliation_alerts where checkout_id = $1`, [cOrdB.checkout_id]);

  ok(
    Number(ord2After.paid_cents) === 55000 &&
      ord2Pays.n === 1 &&
      walAfterOrd2 - walBeforeOrd2 === 55000 &&
      ord2Alert.n === 1,
    `FIN-012: dual order checkouts keep paid_cents=55000 (${ord2After.paid_cents}), 1 payment (${ord2Pays.n}), route 2nd to wallet (+${walAfterOrd2 - walBeforeOrd2}), raise alert (${ord2Alert.n})`,
  );

  // ── 3. Dual Payment-protection checkouts on same order must create ONLY ONE escrow hold ──
  const ord3 = (
    await one(
      `insert into orders (org_id, division_id, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, paid_cents, deposit_pct, currency, is_seed)
       values ($1, $2, 'FIN012 Dual Hold Order', 'pi_issued', 100, 300, 0, 30000, 30000, 0, 100, 'USD', true) returning id`,
      [orgA, divSRC],
    )
  ).id;
  await as(uA);
  const cHoldA = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'payment_protection', 'order', $2, 30000, 'USD', 'card', 'mock', false, $3) r`,
      [orgA, ord3, `fin12-o3-a-${stamp}`],
    )
  ).r;
  const cHoldB = (
    await one(
      `select create_payment_checkout($1, 'sourcing', 'payment_protection', 'order', $2, 30000, 'USD', 'local_transfer', 'mock', false, $3) r`,
      [orgA, ord3, `fin12-o3-b-${stamp}`],
    )
  ).r;
  await owner();

  const walBeforeOrd3 = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_o3_a')`,
    [`evt_f12_o3_a_${stamp}`, cHoldA.checkout_id, cHoldA.total_amount_cents],
  );
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_o3_b')`,
    [`evt_f12_o3_b_${stamp}`, cHoldB.checkout_id, cHoldB.total_amount_cents],
  );
  await owner();

  const ord3Holds = await one(`select count(*)::int n from escrow_holds where order_id = $1`, [ord3]);
  const walAfterOrd3 = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  ok(
    ord3Holds.n === 1 && walAfterOrd3 - walBeforeOrd3 === 30000,
    `FIN-012: dual payment_protection checkouts create 1 escrow hold (${ord3Holds.n}) and route 2nd to wallet (+${walAfterOrd3 - walBeforeOrd3})`,
  );

  // ── 4. Dual Proforma checkouts must issue ONLY ONE OCT- commercial_invoice ──
  await as(uA);
  const cPfA = (
    await one(
      `select create_payment_checkout($1, 'brand', 'pay_now', 'proforma', $2, 40000, 'USD', 'card', 'mock', false, $3) r`,
      [orgA, pf1, `fin12-pf-a-${stamp}`],
    )
  ).r;
  const cPfB = (
    await one(
      `select create_payment_checkout($1, 'brand', 'pay_now', 'proforma', $2, 40000, 'USD', 'local_transfer', 'mock', false, $3) r`,
      [orgA, pf1, `fin12-pf-b-${stamp}`],
    )
  ).r;
  await owner();

  const walBeforePf = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  await asService();
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_pf_a')`,
    [`evt_f12_pf_a_${stamp}`, cPfA.checkout_id, cPfA.total_amount_cents],
  );
  await db.query(
    `select confirm_aggregator_webhook('mock', $1, 'payment.succeeded', $2, $3, 'USD', 'pay_f12_pf_b')`,
    [`evt_f12_pf_b_${stamp}`, cPfB.checkout_id, cPfB.total_amount_cents],
  );
  await owner();

  const pfAfter = await one(`select paid_cents, status from documents where id = $1`, [pf1]);
  const pfInvs = await one(`select count(*)::int n from documents where from_proforma_id = $1 and doc_type = 'commercial_invoice'`, [pf1]);
  const walAfterPf = Number((await one(`select wallet_balance($1, 'USD') v`, [orgA])).v);
  ok(
    Number(pfAfter.paid_cents) === 40000 &&
      pfInvs.n === 1 &&
      walAfterPf - walBeforePf === 40000,
    `FIN-012: dual proforma checkouts keep paid_cents=40000 (${pfAfter.paid_cents}), 1 OCT- invoice (${pfInvs.n}), route 2nd to wallet (+${walAfterPf - walBeforePf})`,
  );

  // Subsequent create_payment_checkout on already-paid order/proforma refused
  await as(uA);
  const afterPaidOrdChk = await tryq(
    `select create_payment_checkout($1, 'sourcing', 'pay_now', 'order', $2, 1000, 'USD', 'card', 'mock', false, $3) r`,
    [orgA, ord2, `fin12-after-paid-o-${stamp}`],
  );
  const afterPaidPfChk = await tryq(
    `select create_payment_checkout($1, 'brand', 'pay_now', 'proforma', $2, 1000, 'USD', 'card', 'mock', false, $3) r`,
    [orgA, pf1, `fin12-after-paid-pf-${stamp}`],
  );
  ok(
    Boolean(afterPaidOrdChk.err) && Boolean(afterPaidPfChk.err),
    `FIN-012: new checkouts on already-paid order/proforma refused (${afterPaidOrdChk.err} / ${afterPaidPfChk.err})`,
  );

  await owner();
  const ledgerDiff = Number((await one(`select coalesce(sum(debit_cents - credit_cents), 0)::bigint d from ledger_entries`)).d);
  ok(ledgerDiff === 0, `Double-entry ledger balanced (diff = ${ledgerDiff})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\nsec0a-fin012-checkout-overpayment: ${failed} check(s) failed` : '\nsec0a-fin012-checkout-overpayment: all checks passed');
process.exit(failed ? 1 : 0);
