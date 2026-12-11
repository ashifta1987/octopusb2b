// Buyer personal data retention + access (migration 366) — DB checks. STAGING / production-shaped test DB only, one
// rolled-back transaction; every fixture is created inside it. Acting as each user / the service role through JWT claims.
//  1. Retention: only terminal (delivered / cancelled / refunded) orders idle for longer than the setting are redacted;
//     recent, non-terminal and open-case orders stay; the warehouse copy of a shipped order is redacted; batch_size bounds
//     a run; enabled=false touches nothing; completed compliance payloads are cleared by age (row kept); one counts-only
//     audit row per run; job is service-role only.
//  2. Access: PCD columns no longer selectable from the table by any signed-in user (other columns still are);
//     ds_order_buyer_contact allows the order's merchant, DS operational staff, warehouse packers and admins; denies other
//     organisations, finance-only and support-only staff and the public key; every allowed read = exactly one log row
//     without personal data; the log is admin-only.
//  3. Down → up round trip.
// Run: DB_ENV=<env file> node supabase/tests/buyer-pii-retention-access.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
await db.query(`set lock_timeout = '3s'`);
await db.query(`set statement_timeout = '60s'`);
let failed = 0, passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const as = async (uid, aal = 'aal2') => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })]); await db.query('set local role authenticated'); };
const asAnon = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'anon' })]); await db.query('set local role anon'); };
const tryq = async (q, p) => { await db.query('savepoint s'); try { const r = await db.query(q, p); await db.query('release savepoint s'); return { err: null, rows: r.rows }; } catch (e) { await db.query('rollback to savepoint s'); return { err: e.message, rows: [] }; } };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000366_buyer_pii_retention_and_access.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace('.sql', '.down.sql')}`, 'utf8');
const PII = /Buyer S366|\+97150|Marina Walk/;

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  if (!applied) await db.query(UP);
  ok(true, `366 ${applied ? 'already applied' : 'applied inside the transaction'}`);
  const cfg = (await one(`select value from site_settings where key = 'buyer_pii_retention'`)).value;
  ok(cfg.enabled === true && cfg.store_order_days_after_close === 180 && cfg.compliance_request_days === 730, `default setting present: ${JSON.stringify(cfg)}`);
  const setCfg = async (v) => db.query(`update site_settings set value = $1::jsonb where key = 'buyer_pii_retention'`, [JSON.stringify(v)]);

  const mkOrg = async (tag) => {
    const id = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`TEST – S366 ${tag} ${stamp}`])).id;
    await db.query(`insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`, [id]);
    return id;
  };
  let seq = 0;
  const mkOrder = async (org, tag) => (await one(
    `insert into store_orders (org_id, channel, external_order_id, buyer_name, buyer_phone, shipping_address, destination_country, buyer_currency, shipping_method)
     values ($1, 'manual', $2, $3, '+971500000000', '{"line1":"12 Marina Walk","city":"Dubai"}'::jsonb, 'AE', 'USD', 'standard') returning id`,
    [org, `s366-${stamp}-${++seq}`, `Buyer S366 ${tag}`])).id;
  // stage + last activity (created/updated/delivered/cancelled all set to `at`)
  const age = async (id, stage, at) => db.query(
    `update store_orders set staff_stage = $2, created_at = $3, updated_at = $3,
            delivered_at = case when $2 = 'delivered' then $3::timestamptz end, cancelled_at = case when $2 = 'cancelled' then $3::timestamptz end,
            cancel_reason = case when $2 = 'cancelled' then 'test' end
      where id = $1`, [id, stage, at]);
  const state = async (id) => one(`select buyer_name, buyer_phone, shipping_address from store_orders where id = $1`, [id]);
  const redacted = (s) => s.buyer_name === '[redacted]' && s.buyer_phone === null && JSON.stringify(s.shipping_address) === '{}';
  const run = async () => { await service(); const r = await one(`select public.job_buyer_pii_retention() r`); await owner(); return r.r; };
  const auditCount = async () => (await one(`select count(*)::int n from audit_log where action = 'buyer_pii_retention_run'`)).n;

  // ───── 1. retention ─────
  const org = await mkOrg('A');
  const old1 = await mkOrder(org, 'old-delivered'); await age(old1, 'delivered', '2000-01-01');
  const old2 = await mkOrder(org, 'old-cancelled'); await age(old2, 'cancelled', '2000-01-02');
  const old3 = await mkOrder(org, 'old-refunded'); await age(old3, 'refunded', '2000-01-03');
  const recent = await mkOrder(org, 'recent-delivered'); await age(recent, 'delivered', new Date(Date.now() - 30 * 86400e3).toISOString());
  const live = await mkOrder(org, 'old-handed-over'); await age(live, 'handed_over', '2000-01-01');
  const excp = await mkOrder(org, 'old-exception'); await age(excp, 'exception', '2000-01-01');
  const withCase = await mkOrder(org, 'old-open-case'); await age(withCase, 'delivered', '2000-01-01');
  await db.query(`insert into dropship_cases (store_order_id, org_id, kind, status, merchant_choice, description) values ($1, $2, 'lost', 'reported', 'refund', 'never arrived')`, [withCase, org]);
  const wh = (await one(`select code from warehouses order by code limit 1`)).code;
  // warehouse copy of old1 (shipped); constraint for shipped needs packing evidence → insert as cancelled with a reason
  const whRow = (await one(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_phone, ship_address, ship_country, status, cancel_reason, code)
                            values ($1, 'dropship', $2, 'Buyer S366 wh', '+971500000000', '{"line1":"12 Marina Walk"}'::jsonb, 'AE', 'cancelled', 'test', $3) returning id`,
                           [wh, old1, `S366-${stamp}`.slice(0, 30)])).id;

  // compliance requests
  const shop = `s366-${stamp}.myshopify.com`.toLowerCase();
  const mkReq = async (tag, completed) => (await one(
    `insert into dropship_compliance_requests (event_id, topic, shop_domain, org_id, payload, received_at, completed_at, orders_affected)
     values ($1, 'customers/redact', $2, $3, '{"customer":{"id":7},"orders_to_redact":[1]}'::jsonb, coalesce($4::timestamptz, now()), $4::timestamptz, 1) returning id`,
    [`s366-${tag}-${stamp}`, shop, org, completed])).id;
  const reqOld = await mkReq('old', '2000-01-01');
  const reqRecent = await mkReq('recent', new Date(Date.now() - 10 * 86400e3).toISOString());
  const reqOpen = (await one(`insert into dropship_compliance_requests (event_id, topic, shop_domain, org_id, payload, received_at) values ($1, 'customers/redact', $2, $3, '{"customer":{"id":8}}', '2000-01-01') returning id`, [`s366-open-${stamp}`, shop, org])).id;
  const payload = async (id) => JSON.stringify((await one(`select payload from dropship_compliance_requests where id = $1`, [id])).payload);

  // disabled → nothing
  await setCfg({ ...cfg, enabled: false });
  const a0 = await auditCount();
  const r0 = await run();
  ok(r0.enabled === false && !redacted(await state(old1)) && (await payload(reqOld)) !== '{}' && (await auditCount()) === a0, `enabled=false → nothing touched, no audit (${JSON.stringify(r0)})`);

  // batch bound
  await setCfg({ ...cfg, enabled: true, batch_size: 2 });
  const r1 = await run();
  ok(r1.store_orders_redacted === 2 && r1.batch_full === true, `batch_size=2 → 2 orders this run (${r1.store_orders_redacted})`);
  ok(redacted(await state(old1)) && redacted(await state(old2)) && !redacted(await state(old3)), 'the two oldest terminal orders first; the third waits');
  const whS = await one(`select ship_name, ship_phone, ship_address from wh_orders where id = $1`, [whRow]);
  ok(whS.ship_name === '[redacted]' && whS.ship_phone === null && JSON.stringify(whS.ship_address) === '{}' && r1.warehouse_orders_redacted === 1, 'warehouse copy of a redacted order redacted');
  ok(r1.compliance_payloads_cleared === 1 && (await payload(reqOld)) === '{}', 'completed compliance request older than 730 days → payload {}');
  ok((await payload(reqRecent)) !== '{}' && (await payload(reqOpen)) !== '{}', 'recent completed and never-completed requests keep their payload');
  ok(!!(await one(`select 1 x from dropship_compliance_requests where id = $1 and topic = 'customers/redact' and orders_affected = 1 and completed_at is not null`, [reqOld])), 'request row kept as evidence');
  ok((await auditCount()) === a0 + 1, 'exactly one audit row for the run');
  const au = await one(`select details from audit_log where action = 'buyer_pii_retention_run' order by id desc limit 1`);
  const keys = Object.keys(au.details).sort().join(',');
  ok(!PII.test(JSON.stringify(au.details)) && keys === 'batch_full,batch_size,compliance_payloads_cleared,compliance_request_days,enabled,store_order_days_after_close,store_orders_redacted,warehouse_orders_redacted',
     `audit details are counts/settings only: ${JSON.stringify(au.details)}`);

  const r2 = await run();
  ok(r2.store_orders_redacted === 1 && redacted(await state(old3)), `next run takes the remaining old terminal order (${r2.store_orders_redacted})`);
  ok(!redacted(await state(recent)) && !redacted(await state(live)) && !redacted(await state(excp)) && !redacted(await state(withCase)),
     'recent terminal, non-terminal (handed_over, exception) and open-case orders untouched');
  const a2 = await auditCount();
  const r3 = await run();
  ok(r3.store_orders_redacted === 0 && r3.compliance_payloads_cleared === 0 && (await auditCount()) === a2, 'nothing left → no change, no audit row');

  // shorter window from settings
  await setCfg({ ...cfg, store_order_days_after_close: 7 });
  const r4 = await run();
  ok(r4.store_orders_redacted === 1 && redacted(await state(recent)) && r4.store_order_days_after_close === 7, 'store_order_days_after_close=7 → the 30-day-old delivered order is now redacted');
  await setCfg(cfg);

  // ───── 2. access ─────
  const user = async (email, role, divisions = []) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do update set full_name = excluded.full_name`, [id, `T ${email}`, email]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    for (const [code, r] of divisions) await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of($2), $3)`, [id, code, r]);
    return id;
  };
  const e = (t) => `s366-${t}-${stamp}@example.com`;
  const merchant = await user(e('m1'));
  const otherMerchant = await user(e('m2'));
  const dsStaff = await user(e('ds'), 'operations', [['DS', 'staff']]);
  const finance = await user(e('fin'), 'finance');
  const dsFinance = await user(e('dsfin'), 'operations', [['DS', 'finance']]);
  const support = await user(e('sup'), 'support');
  const packer = await user(e('pack'), 'warehouse');
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, $2, 'packer')`, [packer, wh]);
  const admin = await user(e('adm'), 'admin');
  const org2 = await mkOrg('B');
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org2, otherMerchant]);
  const target = await mkOrder(org, 'access');
  const logCount = async () => { await owner(); return (await one(`select count(*)::int n from buyer_pii_access_log where store_order_id = $1`, [target])).n; };
  const read = async (uid) => { await as(uid); const r = await tryq(`select public.ds_order_buyer_contact($1) r`, [target]); await owner(); return r; };

  // direct table reads
  for (const [label, uid] of [['merchant', merchant], ['DS staff', dsStaff], ['finance', finance]]) {
    await as(uid);
    const pii = await tryq(`select buyer_name from store_orders where id = $1`, [target]);
    const addr = await tryq(`select shipping_address from store_orders where id = $1`, [target]);
    const base = await tryq(`select order_number, merchant_status from store_orders where id = $1`, [target]);
    await owner();
    ok(/permission denied/.test(pii.err ?? '') && /permission denied/.test(addr.err ?? '') && !base.err && base.rows.length === 1,
       `${label}: PCD columns not selectable from the table; other columns still readable`);
  }

  const allowed = [['merchant of the order', merchant, 'merchant'], ['DS operational staff', dsStaff, 'staff'], ['warehouse packer', packer, 'staff'], ['admin', admin, 'staff']];
  for (const [label, uid, kind] of allowed) {
    const before = await logCount();
    const r = await read(uid);
    const after = await logCount();
    const mine = (await db.query(`select * from buyer_pii_access_log where store_order_id = $1 and actor = $2`, [target, uid])).rows;
    const last = mine[0];
    ok(!r.err && mine.length === 1 && r.rows[0].r.buyer_name === 'Buyer S366 access' && r.rows[0].r.shipping_address.city === 'Dubai' && after === before + 1
       && last.actor === uid && last.actor_kind === kind && last.purpose === 'order_view' && !PII.test(JSON.stringify(last)),
       `${label}: allowed, exactly one log row (actor_kind=${last?.actor_kind}) without personal data${r.err ? ' — ' + r.err : ''}`);
  }
  const denied = [['other organisation', otherMerchant], ['finance-only staff', finance], ['DS division finance member', dsFinance], ['support-only staff', support]];
  for (const [label, uid] of denied) {
    const before = await logCount();
    const r = await read(uid);
    ok(/NOT_FOUND/.test(r.err ?? '') && (await logCount()) === before, `${label}: denied (NOT_FOUND), nothing logged`);
  }
  { await as(dsStaff, 'aal1'); const r = await tryq(`select public.ds_order_buyer_contact($1) r`, [target]); await owner(); ok(/NOT_FOUND/.test(r.err ?? ''), 'DS staff without 2FA (aal1): denied'); }
  { await asAnon(); const r = await tryq(`select public.ds_order_buyer_contact($1) r`, [target]); await owner(); ok(/permission denied/.test(r.err ?? ''), 'public key: permission denied'); }
  { await as(dsStaff); const r = await tryq(`select public.ds_order_buyer_contact($1, 'Call buyer +971') r`, [target]); await owner(); ok(/INVALID_INPUT/.test(r.err ?? ''), 'free-text purpose rejected (no personal data in the log)'); }
  { await as(merchant); const r = await tryq(`select public.ds_order_buyer_contact(gen_random_uuid()) r`); await owner(); ok(/NOT_FOUND/.test(r.err ?? ''), 'unknown order: NOT_FOUND'); }
  { const before = await logCount(); await service(); const r = await tryq(`select public.ds_order_buyer_contact($1, 'compliance_export') r`, [target]); await owner();
    const svc = (await db.query(`select actor, actor_kind, purpose from buyer_pii_access_log where store_order_id = $1 and actor is null`, [target])).rows;
    ok(!r.err && (await logCount()) === before + 1 && svc.length === 1 && svc[0].actor_kind === 'service' && svc[0].purpose === 'compliance_export', 'service role: allowed and logged (actor_kind=service)'); }

  const cols = (await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'buyer_pii_access_log' order by ordinal_position`)).rows.map((r) => r.column_name).join(',');
  ok(cols === 'id,store_order_id,actor,actor_kind,purpose,at', `log has identifier columns only: ${cols}`);
  await as(admin); const la = (await one(`select count(*)::int n from buyer_pii_access_log where store_order_id = $1`, [target])).n; await owner();
  await as(dsStaff); const ld = (await one(`select count(*)::int n from buyer_pii_access_log where store_order_id = $1`, [target])).n; await owner();
  await as(finance); const lf = (await one(`select count(*)::int n from buyer_pii_access_log where store_order_id = $1`, [target])).n; await owner();
  await as(dsStaff); const ins = await tryq(`insert into buyer_pii_access_log (store_order_id, actor_kind, purpose) values ($1, 'staff', 'x')`, [target]); await owner();
  ok(la === 5 && ld === 0 && lf === 0 && /permission denied/.test(ins.err ?? ''), `log readable by admins only (admin ${la}, DS ${ld}, finance ${lf}); not writable by users`);
  ok((await one(`select relrowsecurity r from pg_class where oid = 'public.buyer_pii_access_log'::regclass`)).r, 'RLS on the log');

  const g = await one(`select has_function_privilege('anon', 'public.ds_order_buyer_contact(uuid,text)', 'execute') fa,
                              has_function_privilege('authenticated', 'public.ds_order_buyer_contact(uuid,text)', 'execute') fu,
                              has_function_privilege('service_role', 'public.ds_order_buyer_contact(uuid,text)', 'execute') fs,
                              has_function_privilege('anon', 'public.job_buyer_pii_retention()', 'execute') ja,
                              has_function_privilege('authenticated', 'public.job_buyer_pii_retention()', 'execute') ju,
                              has_function_privilege('service_role', 'public.job_buyer_pii_retention()', 'execute') js,
                              has_column_privilege('authenticated', 'public.store_orders', 'buyer_phone', 'select') cp,
                              has_column_privilege('authenticated', 'public.store_orders', 'order_number', 'select') co`);
  ok(!g.fa && g.fu && g.fs, 'ds_order_buyer_contact: authenticated + service role, not anon');
  ok(!g.ja && !g.ju && g.js, 'job_buyer_pii_retention: service role only');
  ok(!g.cp && g.co, 'column grants: buyer_phone revoked, order_number kept');
  { await as(admin); const r = await tryq(`select public.job_buyer_pii_retention()`); await owner(); ok(/permission denied/.test(r.err ?? ''), 'a signed-in admin cannot run the job directly'); }
  if ((await one(`select to_regnamespace('cron') is not null c`)).c) {
    const j = await one(`select schedule, command from cron.job where jobname = 'octopus-buyer-pii-retention'`);
    ok(j?.command === 'select public.job_buyer_pii_retention()', `pg_cron job scheduled daily (${j?.schedule})`);
  } else ok(true, 'no pg_cron here — schedule skipped');

  // ───── 3. down → up ─────
  await db.query(DOWN);
  const d = await one(`select to_regprocedure('public.ds_order_buyer_contact(uuid,text)') f, to_regprocedure('public.job_buyer_pii_retention()') j, to_regclass('public.buyer_pii_access_log') t,
                              has_column_privilege('authenticated', 'public.store_orders', 'buyer_name', 'select') c,
                              (select count(*)::int from site_settings where key = 'buyer_pii_retention') s`);
  const dj = (await one(`select to_regnamespace('cron') is not null c`)).c ? (await one(`select count(*)::int n from cron.job where jobname = 'octopus-buyer-pii-retention'`)).n : 0;
  ok(!d.f && !d.j && !d.t && d.c && d.s === 0 && dj === 0, 'down: functions, log, setting, cron job gone; 212 column grant back');
  ok(redacted(await state(old1)), 'down: redactions stay');
  await db.query(UP);
  const u = await one(`select to_regprocedure('public.ds_order_buyer_contact(uuid,text)') f, has_column_privilege('authenticated', 'public.store_orders', 'buyer_name', 'select') c,
                              (select value from site_settings where key = 'buyer_pii_retention') s`);
  ok(!!u.f && !u.c && u.s?.store_order_days_after_close === 180, 'up re-applies cleanly');
  { await as(merchant); const r = await tryq(`select public.ds_order_buyer_contact($1) r`, [target]); await owner(); ok(!r.err, 'merchant read works after re-apply'); }
} catch (err) {
  ok(false, `unexpected: ${err.message}`);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
