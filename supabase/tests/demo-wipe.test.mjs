// ADDON-24: wipe_demo_data() + merge_duplicate_org() in ONE ROLLED-BACK transaction — nothing is deleted for real.
// Checks: refuses without the exact confirmation; deletes every is_seed row and the demo users (except the kept admin);
// keeps real customers, categories, settings; ledger balanced, wallets 0; sequences restart at 1001; audit row written;
// dashboards (revenue / geography / wallet RPC + overview counts) read zero for seed data.
import pg from 'pg';
import { STAGING_PROJECT_REF, loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
const one = async (s, p) => (await db.query(s, p)).rows[0];
const ok = (c, m) => { console.log(c ? '✔' : '✘', m); if (!c) process.exitCode = 1; };
const REF = STAGING_PROJECT_REF;

// sequences are NOT transactional (setval/nextval survive a rollback) — snapshot them and put them back afterwards
const seqSnapshot = (await db.query(`select sequencename, last_value from pg_sequences where schemaname = 'public'`)).rows;
await db.query('begin');
try {
  const before = await one(`select (select count(*) from organizations where not is_seed) real_orgs,
    (select count(*) from categories) cats, (select count(*) from content_blocks) blocks, (select count(*) from services) services,
    (select count(*) from auth.users where email not like '%@demo.octopusb2b.com') real_users,
    (select count(*) from wallet_topups where not is_seed) real_topups,
    (select coalesce(sum(w.balance_minor), 0) from wallets w join organizations o on o.id = w.org_id where not o.is_seed) real_wallet_sum`);

  await db.query('savepoint s');
  try { await db.query(`select wipe_demo_data('delete demo data', null)`); ok(false, 'refuses a wrong confirmation (no error!)'); }
  catch (e) { ok(/WIPE_REFUSED/.test(e.message), `refuses without the exact confirmation → ${e.message.slice(0, 60)}`); }
  await db.query('rollback to savepoint s');

  const adminId = (await one(`select id from auth.users where email = 'admin@demo.octopusb2b.com'`)).id;
  // revenue of real (not demo/test) customers, read as the admin before the wipe with the demo lines removed — the
  // dashboard must show exactly this afterwards (staging has a real test company with revenue; live had none)
  await db.query('savepoint rr');
  await db.query(`delete from ledger_entries where is_seed`);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: adminId, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]);
  await db.query('set local role authenticated');
  const realRev = Number((await one(`select coalesce(sum(net_cents), 0) total from admin_revenue_by_stream(null, null)`)).total);
  await db.query('rollback to savepoint rr');

  // Regression fixture (migration 339): synthetic demo org with wallet_adjustments + staff_approvals + billable_events + wallet_mandates
  const synOrg = (await one(`insert into organizations(name, country, is_seed) values ('Synthetic Wallet (demo)', 'AE', true) returning id`)).id;
  const synReq = (await one(`insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at) values (gen_random_uuid(), 'syn-fin@demo.octopusb2b.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()) returning id`)).id;
  const synApp = (await one(`insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at) values (gen_random_uuid(), 'syn-adm@demo.octopusb2b.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()) returning id`)).id;
  const synUnused = (await one(`insert into auth.users(id, email, aud, role, instance_id, email_confirmed_at) values (gen_random_uuid(), 'syn-unused@demo.octopusb2b.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()) returning id`)).id;
  for (const [uid, name, role] of [[synReq, 'Syn Fin', 'finance'], [synApp, 'Syn Adm', 'admin'], [synUnused, 'Syn Unused', null]]) {
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [uid, name, `${name.toLowerCase().replace(/\s+/g, '')}@demo.octopusb2b.com`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [uid, role]);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: synReq, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: nowSec }] })]);
  await db.query('set local role authenticated');
  const synAdj = (await one(`select public.request_wallet_adjustment($1, 200, 'USD', 'credit', 'Synthetic demo wipe regression test') r`, [synOrg])).r;
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: synApp, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: nowSec }] })]);
  await db.query('set local role authenticated');
  await db.query(`select public.decide_wallet_adjustment($1, true, 'Approved in test')`, [synAdj.id]);
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
  await db.query(`insert into site_settings(key, value) values ('wallet_enabled', 'true'::jsonb) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`select public.pay_event($1, $2, 'USD', 'rfq', 100, 'explicit', 'rfq', $2, 'Synthetic demo fee')`, [`syn-ev-${Date.now()}`, synOrg]);
  await db.query(`insert into wallet_mandates(org_id, service_code, currency, status, terms_version, accepted_by) values ($1, 'dropship', 'USD', 'active', 'v1', $2)`, [synOrg, synReq]);
  // real (non-demo) catalogue loaded since launch, e.g. Bowijie OCT-1132 — must survive the wipe
  const real = await one(`select (select count(*) from suppliers where not is_seed) suppliers, (select count(*) from products where not is_seed) products,
    (select coalesce(max(nullif(regexp_replace(code, '\\D', '', 'g'), '')::int), 1000) from suppliers where not is_seed) max_code,
    (select coalesce(max((substring(code from '^ORD-(\\d+)$'))::bigint), 0) from orders where not is_seed) max_ord,
    (select coalesce(max((substring(code from '^RFQ-(\\d+)$'))::bigint), 0) from rfqs where not is_seed) max_rfq,
    (select coalesce(max((substring(code from '^POOL-(\\d+)$'))::bigint), 0) from pools where not is_seed) max_pool,
    (select coalesce(max((substring(code from '^TKT-(\\d+)$'))::bigint), 0) from tickets where not is_seed) max_tkt`);
  const counts = (await one(`select wipe_demo_data($1, $2) c`, [`DELETE DEMO DATA FOR ${REF}`, adminId])).c;
  console.log('  deleted:', JSON.stringify(counts));

  const after = await one(`select
    (select count(*) from organizations where is_seed) + (select count(*) from suppliers where is_seed) + (select count(*) from products where is_seed)
      + (select count(*) from orders where is_seed) + (select count(*) from journals where is_seed) + (select count(*) from ledger_entries where is_seed)
      + (select count(*) from pools where is_seed) + (select count(*) from ad_campaigns where is_seed) + (select count(*) from rfqs where is_seed) seed_left,
    (select count(*) from auth.users where email like '%@demo.octopusb2b.com') demo_users,
    (select string_agg(email, ',') from auth.users where email like '%@demo.octopusb2b.com') demo_left,
    (select count(*) from suppliers) suppliers, (select count(*) from products) products, (select count(*) from orders) orders,
    (select coalesce(sum(debit_cents - credit_cents), 0) from ledger_entries) ledger_sum,
    (select coalesce(sum(balance_minor), 0) from wallets) wallet_sum,
    (select count(*) from organizations where not is_seed) real_orgs, (select count(*) from categories) cats,
    (select count(*) from content_blocks) blocks, (select count(*) from services) services,
    (select count(*) from auth.users where email not like '%@demo.octopusb2b.com') real_users,
    (select count(*) from wallet_topups) topups`);
  ok(Number(after.seed_left) === 0, 'every is_seed row is gone');
  // migration 219: demo users who proposed/approved a fee schedule are kept (fee_versions is append-only two-person history)
  const keptFee = (await db.query(`select email from auth.users u where email like '%@demo.octopusb2b.com' and email <> 'admin@demo.octopusb2b.com'
    and (exists (select 1 from fee_versions f where f.proposed_by = u.id or f.approved_by = u.id)
      -- migration 236: people in the append-only stock ledger (reserved / picked / moved stock) are kept too
      or exists (select 1 from warehouse_stock_movements m where m.actor_id = u.id)
      -- migration 339: people in append-only staff_approvals (or non-seed wallet_adjustments/wallet_mandates) are kept too
      or exists (select 1 from staff_approvals sa where sa.requested_by = u.id or sa.approved_by = u.id or sa.executed_by = u.id)
      or exists (select 1 from wallet_adjustments wa join organizations o on o.id = wa.org_id where not o.is_seed and (wa.requested_by = u.id or wa.approved_by = u.id))
      or exists (select 1 from wallet_mandates wm join organizations o on o.id = wm.org_id where not o.is_seed and wm.accepted_by = u.id)) order by email`)).rows.map((r) => r.email);
  const synCheck = await one(`select
    (select count(*)::int from organizations where id = $1) orgs_left,
    (select count(*)::int from wallet_adjustments where id = $2) adj_left,
    (select count(*)::int from billable_events where org_id = $1) ev_left,
    (select count(*)::int from wallet_mandates where org_id = $1) man_left,
    (select count(*)::int from auth.users where id = $3) unused_left,
    (select count(*)::int from staff_approvals where id = $4 and org_id is null) sa_kept`,
    [synOrg, synAdj.id, synUnused, synAdj.staff_approval_id]);
  ok(synCheck.orgs_left === 0 && synCheck.adj_left === 0 && synCheck.ev_left === 0 && synCheck.man_left === 0 && synCheck.unused_left === 0 && synCheck.sa_kept === 1,
    `synthetic demo org with wallet adjustment, billable event, mandate wiped; append-only staff_approval preserved with org_id=null (${JSON.stringify(synCheck)})`);
  const expectedLeft = ['admin@demo.octopusb2b.com', ...keptFee].sort().join(',');
  const actualLeft = (after.demo_left ?? '').split(',').sort().join(',');
  ok(Number(after.demo_users) === 1 + keptFee.length && actualLeft === expectedLeft,
    `demo staff + demo buyer removed; only the kept admin${keptFee.length ? ` + ${keptFee.length} fee-history approver(s) / stock-ledger actor(s)` : ''} remain (${after.demo_left})`);
  ok(Number(after.suppliers) === Number(real.suppliers) && Number(after.products) === Number(real.products) && Number(after.orders) === 0,
    `only real suppliers/products remain (${after.suppliers} suppliers, ${after.products} products), no orders`);
  ok(Number(after.ledger_sum) === 0 && Number(after.wallet_sum) === Number(before.real_wallet_sum), `ledger balanced; demo wallets gone, real customers' balances unchanged (${after.wallet_sum})`);
  ok(after.real_orgs === before.real_orgs && after.real_users === before.real_users, `real customers kept (${after.real_orgs} companies, ${after.real_users} users)`);
  ok(after.cats === before.cats && after.blocks === before.blocks && after.services === before.services, 'categories, CMS content and services untouched');
  ok(after.topups === before.real_topups, 'real customers\' top-ups kept, demo top-up removed');

  const seqs = await one(`select nextval('seq_supplier_code') sup, nextval('seq_order') ord, nextval('seq_rfq') rfq, nextval('seq_pool') pool, nextval('seq_ticket') tkt`);
  const nextSup = Math.max(1001, Number(real.max_code) + 1);
  const nextOrd = Math.max(1001, Number(real.max_ord) + 1);
  const nextRfq = Math.max(1001, Number(real.max_rfq) + 1);
  const nextPool = Math.max(1001, Number(real.max_pool) + 1);
  const nextTkt = Math.max(1001, Number(real.max_tkt) + 1);
  ok(Number(seqs.sup) === nextSup && Number(seqs.ord) === nextOrd && Number(seqs.rfq) === nextRfq && Number(seqs.pool) === nextPool && Number(seqs.tkt) === nextTkt,
    `next codes: after real rows or 1001 (OCT-${seqs.sup}, ORD-${seqs.ord}, RFQ-${seqs.rfq}, POOL-${seqs.pool}, TKT-${seqs.tkt})`);

  const audit = await one(`select count(*) n from audit_log where action = 'demo_data_wiped' and actor_id = $1`, [adminId]);
  ok(Number(audit.n) === 1, 'audit_log "demo_data_wiped" written with the operator');
  const banner = await one(`select value from site_settings where key = 'demo_wipe'`);
  ok(!!banner?.value?.at, 'site_settings.demo_wipe set (drives the /admin banner)');
  const st = await one(`select (select value->>'amount_minor' from site_settings where key='wallet_credit_default') credit,
    (select value from site_settings where key='supplier_portal_enabled') portal, (select value from site_settings where key='pool_enabled') pools,
    (select count(*) from categories where name ~ '^[a-z]') lower_cats`);
  ok(st.credit === '0' && st.portal === false && st.pools === true && Number(st.lower_cats) === 0, 'launch defaults: wallet credit 0, supplier portal off, pools on, category names capitalised');

  // overview / dashboard queries read zero
  // revenue RPC as the (kept) admin, inside a savepoint
  await db.query('savepoint r');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: adminId, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]);
  await db.query('set local role authenticated');
  const rev = await one(`select count(*) n, coalesce(sum(net_cents), 0) total from admin_revenue_by_stream(null, null)`).catch((e) => ({ n: 'err', total: e.message.slice(0, 40) }));
  await db.query('rollback to savepoint r');
  await db.query('reset role');
  ok(Number(rev.total) === realRev, `revenue dashboard shows only real customers' revenue after the wipe (${rev.n} rows, total ${rev.total}, real ${realRev})`);
  const ov = await one(`select (select count(*) from orders where not is_seed and status <> 'cancelled') orders,
    (select coalesce(sum(total_cents), 0) from orders where not is_seed and status <> 'cancelled') gmv,
    (select count(*) from pools where not is_seed and status = 'open') open_pools`);
  ok(Number(ov.orders) === 0 && Number(ov.gmv) === 0 && Number(ov.open_pools) === 0, `overview figures read 0 (orders, GMV, open pools; revenue rows ${rev.n})`);

  // idempotent: a second run deletes nothing and still verifies
  const again = (await one(`select wipe_demo_data($1, $2) c`, [`DELETE DEMO DATA FOR ${REF}`, adminId])).c;
  ok(Object.entries(again).every(([k, v]) => k === 'demo_users_kept_fee_history' || Number(v) === 0), 'running the wipe again deletes nothing (idempotent)');

  // merge duplicate companies (using SOUTHFIELD if present, otherwise two temporary duplicate orgs inside this rolled-back tx)
  const sf = (await db.query(`select o.id, (select string_agg(u.email, ',') from org_members m join auth.users u on u.id = m.user_id where m.org_id = o.id) members
    from organizations o where name = 'SOUTHFIELD BIOCHEM PVT LTD' order by buyer_code`)).rows;
  if (sf.length === 2) {
    const moved = (await one(`select merge_duplicate_org($1, $2) m`, [sf[0].id, sf[1].id])).m;
    const m = await one(`select count(*) n, (select string_agg(u.email, ',' order by u.email) from org_members om join auth.users u on u.id = om.user_id where om.org_id = $1) members
      from organizations where name = 'SOUTHFIELD BIOCHEM PVT LTD'`, [sf[0].id]);
    ok(Number(m.n) === 1 && m.members.includes('ashifta1987@gmail.com') && m.members.includes('ashifta@gmail.com'), `SOUTHFIELD merged into one company with both users (${m.members}; moved ${JSON.stringify(moved)})`);
  } else {
    // not exactly two SOUTHFIELD rows (staging's duplicates were already merged): use two temporary duplicates
    const o1 = (await one(`insert into organizations(name, country) values ('DUPE TEST ORG', 'AE') returning id`)).id;
    const o2 = (await one(`insert into organizations(name, country) values ('DUPE TEST ORG', 'AE') returning id`)).id;
    const u1 = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), 'dupe1@example.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`)).id;
    const u2 = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), 'dupe2@example.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`)).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [o1, u1, o2, u2]);
    // new orgs get default company_services rows (177) which share (org_id, service) PK; clear o2's defaults so merge_duplicate_org(149) can move org rows
    await db.query(`delete from company_services where org_id = $1`, [o2]);
    const moved = (await one(`select merge_duplicate_org($1, $2) m`, [o1, o2])).m;
    const m = await one(`select count(*) n, (select string_agg(u.email, ',' order by u.email) from org_members om join auth.users u on u.id = om.user_id where om.org_id = $1) members
      from organizations where id in ($1, $2)`, [o1, o2]);
    ok(Number(m.n) === 1 && m.members === 'dupe1@example.com,dupe2@example.com', `duplicate org merged into one company with both users (${m.members}; moved ${JSON.stringify(moved)})`);
  }
} catch (e) {
  ok(false, 'unexpected: ' + e.message);
} finally {
  await db.query('rollback').catch(() => {});
  // sequences are not transactional: put them back even if the connection above dropped (a lost connection once
  // left seq_rfq / seq_journal / seq_service_request reset on staging) — use a fresh connection for the restore
  const fix = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await fix.connect();
  try {
    await assertStagingDatabase(fix);
    for (const r of seqSnapshot) {
      if (r.last_value == null) await fix.query(`select setval($1, 1, false)`, [r.sequencename]);
      else await fix.query(`select setval($1, $2, true)`, [r.sequencename, r.last_value]);
    }
    const still = (await fix.query(`select (select count(*) from products) p, (select count(*) from auth.users) u`)).rows[0];
    ok(Number(still.p) > 0 && Number(still.u) > 1, `rolled back — production data untouched (${still.p} products, ${still.u} users)`);
  } finally {
    await fix.end();
    await db.end().catch(() => {});
  }
}
