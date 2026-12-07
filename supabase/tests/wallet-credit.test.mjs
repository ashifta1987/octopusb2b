// Wallet credit facility (FIN-007: legacy wallet overdraft credit retired in migration 314) — inside one rolled-back transaction; nothing persists.
import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';
config({ path: '.env.local', quiet: true });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const id = async (e) => (await db.query('select id from profiles where email=$1', [e])).rows[0].id;
const [admin, fin, buyer] = await Promise.all(['admin', 'finance', 'buyer'].map((u) => id(`${u}@demo.octopusb2b.com`)));
const as = async (uid) => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims',$1,true)`, [
    JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] }),
  ]);
  await db.query('set local role authenticated');
};
const one = async (s, p) => (await db.query(s, p)).rows[0];
const ok = (c, m) => { console.log(c ? '✔' : '✘', m); if (!c) process.exitCode = 1; };
const expectErr = async (fn, code, m) => {
  await db.query('savepoint s');
  try { await fn(); ok(false, m + ' (no error)'); }
  catch (e) { ok(e.message.includes(code), `${m} → ${e.message.slice(0, 90)}`); }
  await db.query('rollback to savepoint s');
};
const idem = () => 'credit-test-' + Math.random().toString(36).slice(2);
const MIG = '20261101000314_w4_refunds_escrow_wallet.sql';

await db.query('begin');
try {
  await db.query('reset role');
  const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG])).n;
  if (applied === 0 && fs.existsSync(`supabase/migrations/${MIG}`)) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
  }

  const cur = (await one('select current_platform_currency() v')).v;
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  // Even if legacy wallet_credit_default or wallet_credit_limits rows exist, wallet_available() ignores them (FIN-007)
  await db.query(`update site_settings set value = '{"amount_minor":100000,"currency":"${cur}","verified_only":true}'::jsonb where key = 'wallet_credit_default'`);
  const org = (await one('select org_id from org_members where user_id=$1', [buyer])).org_id;
  await db.query(`update organizations set kyc_status = 'verified' where id = $1`, [org]);
  await db.query(
    `insert into wallet_credit_limits(org_id, limit_minor, currency, note) values ($1, 200000, $2, 'legacy test')
     on conflict (org_id) do update set limit_minor = excluded.limit_minor, currency = excluded.currency`,
    [org, cur],
  );

  await as(buyer);
  const w = await one('select * from my_wallet_credit()');
  const bal = Number(w.balance_minor);
  ok(
    Number(w.credit_limit_minor) === 0 && Number(w.available_minor) === Math.max(0, bal),
    `buyer sees balance ${bal}, credit 0, available ${w.available_minor} (legacy overdraft ignored)`,
  );
  await expectErr(() => db.query('select wallet_credit_limit($1)', [org]), 'permission denied', 'customer cannot call wallet_credit_limit directly');
  await expectErr(() => db.query(`insert into wallet_credit_limits(org_id, limit_minor, currency) values ($1, 999999, 'USD')`, [org]), 'permission denied', 'customer cannot write their own limit (no table privilege)');
  await expectErr(() => db.query('select admin_set_wallet_credit($1, 999999)', [org]), 'FORBIDDEN', 'customer cannot raise their own limit via RPC');

  // spending beyond real wallet balance is refused (wallets cannot go negative)
  await db.query('reset role');
  await expectErr(() => db.query(`select wallet_charge($1, $2, 'credit test', 'service_fees', $3)`, [org, Math.max(0, bal) + 1, idem()]), 'WALLET_INSUFFICIENT', 'charge beyond real wallet balance is refused');

  // admin_set_wallet_credit & admin_set_wallet_credit_default refuse new positive limits; finance still FORBIDDEN
  await as(fin);
  await expectErr(() => db.query('select admin_set_wallet_credit($1, 500000)', [org]), 'FORBIDDEN', 'finance cannot change credit limits');
  await expectErr(() => db.query(`select admin_set_wallet_credit_default(200000, $1, true)`, [cur]), 'FORBIDDEN', 'finance cannot change the default');
  await as(admin);
  await expectErr(() => db.query(`select admin_set_wallet_credit($1, 500000, $2, 'test raise')`, [org, cur]), 'DEPRECATED', 'admin cannot grant new positive wallet overdraft limit');
  await expectErr(() => db.query(`select admin_set_wallet_credit_default(200000, $1, true)`, [cur]), 'DEPRECATED', 'admin cannot set positive default wallet overdraft');
  await db.query('select admin_set_wallet_credit($1, 0)', [org]);
  await db.query('select admin_set_wallet_credit($1, null)', [org]);
  await db.query(`select admin_set_wallet_credit_default(0, $1, true)`, [cur]);
  ok((await one(`select count(*) n from audit_log where action = 'wallet.credit_limit_set' and entity_id = $1`, [org])).n >= 2, 'clearing legacy limits is audited');

  await db.query('reset role');
  const unbalanced = (await one(`select count(*) n from (select le.journal_id, la.currency from ledger_entries le join ledger_accounts la on la.id = le.account_id group by 1,2 having sum(debit_cents)<>sum(credit_cents)) x`)).n;
  ok(Number(unbalanced) === 0, 'every journal balances per currency');
  const fns = await one(`select bool_and(pg_get_functiondef(p.oid) like '%wallet_available%' or (p.proname = 'record_ad_click' and pg_get_functiondef(p.oid) like '%wallet_charge_billable_event%')) v from pg_proc p where p.proname in ('wallet_charge','record_payment','record_ad_click','join_pool','pay_event')`);
  ok(fns.v === true, 'all wallet spending paths enforce wallet_available() (directly or via pay_event)');
} catch (e) {
  ok(false, 'unexpected: ' + e.message);
} finally {
  await db.query('rollback');
  await db.end();
}
