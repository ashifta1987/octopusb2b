// Phase 0A · FIN-006 (also WH-004) — internal finance functions must not be callable by signed-in users.
// issue_pay_later_shipment_invoice(uuid) and post_document_receivable(uuid) are SECURITY DEFINER helpers with no caller
// check. They are only meant to run from other definer functions / triggers (trg_orders_pay_later_lifecycle,
// issue_service_proforma, tk_issue_*_proforma, wh_invoice_issue). Migration 310 closes them to service_role only.
// STAGING ONLY, everything in one rolled-back transaction, acting as users via JWT claims.
//  1. Exploit attempt: an outsider (signed-in customer of another company) calls issue_pay_later_shipment_invoice on
//     company A's order with a reserved pay-later reservation → must be refused (permission denied), no invoice, reservation
//     stays 'reserved'. Same outsider calls post_document_receivable on a service proforma → refused.
//  2. Grants: neither function is executable by anon / authenticated; service_role still can.
//  3. Legitimate path still works: the order trigger (status → shipped) as the database owner issues the invoice, and the
//     definer callers keep working (callers are SECURITY DEFINER owned by postgres).
// Run: node supabase/tests/sec0a-fin006-internal-finance-fns.test.mjs
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const tryq = async (q, p) => { await db.query('savepoint s'); try { const r = await db.query(q, p); await db.query('release savepoint s'); return { err: null, rows: r.rows }; } catch (e) { await db.query('rollback to savepoint s'); return { err: e.message, rows: [] }; } };
const user = async (email) => {
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, email, email]);
  return id;
};
const FNS = ['issue_pay_later_shipment_invoice(uuid)', 'post_document_receivable(uuid)'];
try {
  await db.query('begin');
  // ── 2. grants
  for (const f of FNS) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${f}`]);
    ok(!g.a && !g.u && g.s, `${f}: anon ${g.a}, authenticated ${g.u}, service_role ${g.s} (expected false/false/true)`);
  }
  // ── setup: company A (victim) with an order + reserved pay-later reservation; company B (outsider)
  const ua = await user(`sec0a-a-${Date.now()}@example.com`);
  const ub = await user(`sec0a-b-${Date.now()}@example.com`);
  const admin = await user(`sec0a-adm-${Date.now()}@example.com`);
  await db.query(`insert into user_roles(user_id, role_code) values ($1, 'admin')`, [admin]);
  const orgA = (await one(`insert into organizations(name) values ('SEC0A victim co') returning id`)).id;
  const orgB = (await one(`insert into organizations(name) values ('SEC0A outsider co') returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id) values ($1, $2), ($3, $4)`, [orgA, ua, orgB, ub]);
  const div = (await one(`select division_id_of('SRC') id`)).id;
  const order = (await one(`insert into orders(org_id, division_id, title, quantity, unit_price_cents, total_cents, deposit_cents, currency, status)
      values ($1, $2, 'SEC0A order', 1, 10000, 10000, 0, 'USD', 'in_production') returning id`, [orgA, div])).id;
  const terms = (await one(`insert into customer_credit_terms(org_id, credit_limit_cents, proposed_by, approved_by, status, net_days, currency)
      values ($1, 100000, $2, $3, 'active', 30, 'USD') returning id`, [orgA, ua, admin])).id;
  const resv = (await one(`insert into credit_reservations(org_id, division_id, credit_terms_id, service, target_type, target_id, order_id, amount_cents, net_days, idempotency_key, status)
      values ($1, $2, $3, 'sourcing', 'order', $4, $4, 10000, 30, 'sec0a-' || gen_random_uuid(), 'reserved') returning id`, [orgA, div, terms, order])).id;
  const pf = await one(`select id from documents where doc_type = 'proforma_invoice' and order_id is null and coalesce(amount_cents,0) > 0 limit 1`);

  // ── 1. exploit attempts as the outsider
  await as(ub);
  const r1 = await tryq(`select public.issue_pay_later_shipment_invoice($1) v`, [order]);
  ok(r1.err && /permission denied/i.test(r1.err), `outsider → issue_pay_later_shipment_invoice(victim order) refused (${r1.err ?? 'SUCCEEDED: ' + JSON.stringify(r1.rows)})`);
  if (pf) {
    const r2 = await tryq(`select public.post_document_receivable($1) v`, [pf.id]);
    ok(r2.err && /permission denied/i.test(r2.err), `outsider → post_document_receivable(service proforma) refused (${r2.err ?? 'SUCCEEDED'})`);
  } else ok(true, 'no service proforma on staging to probe post_document_receivable (grant check above covers it)');
  // the victim themselves cannot call it either (only the shipment trigger may)
  await as(ua);
  const r3 = await tryq(`select public.issue_pay_later_shipment_invoice($1) v`, [order]);
  ok(r3.err && /permission denied/i.test(r3.err), `order owner → issue_pay_later_shipment_invoice refused too (${r3.err ?? 'SUCCEEDED'})`);
  await owner();
  const st = await one(`select status, invoice_id from credit_reservations where id = $1`, [resv]);
  const inv = await one(`select count(*)::int n from documents where order_id = $1 and doc_type = 'commercial_invoice'`, [order]);
  ok(st.status === 'reserved' && !st.invoice_id && inv.n === 0, `after the attempts: reservation still reserved, no invoice (status ${st.status}, invoices ${inv.n})`);

  // ── 3. the legitimate path (shipment trigger, definer, runs as owner) still issues the invoice
  const r4 = await tryq(`select public.issue_pay_later_shipment_invoice($1) v`, [order]);
  ok(!r4.err && r4.rows[0]?.v, `database owner / internal path still issues the invoice (${r4.err ?? 'invoice ' + r4.rows[0]?.v})`);
  const st2 = await one(`select status from credit_reservations where id = $1`, [resv]);
  ok(st2.status === 'invoiced', `reservation → invoiced by the internal path (${st2.status})`);
  const callers = (await db.query(`select p.proname, p.prosecdef, pg_get_userbyid(p.proowner) o from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and (p.prosrc ~ 'issue_pay_later_shipment_invoice\\(' or p.prosrc ~ 'post_document_receivable\\(')`)).rows;
  ok(callers.length >= 5 && callers.every((c) => c.prosecdef && c.o === 'postgres'), `every caller is SECURITY DEFINER owned by postgres (${callers.map((c) => c.proname).join(', ')})`);
} catch (e) {
  console.error('✘ crashed:', e.message); failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
