// Shopify tracking recovery + buyer-notify setting (migration 364, on top of 357–359 + 363) — DB checks. STAGING / LOCAL ONLY,
// ONE transaction that is ROLLED BACK at the end: 363 (if missing) and 364 are applied inside it, every fixture is created
// inside it. lock_timeout 3s / statement_timeout 60s. pg_net is never asked to really call anything: on a stub (local
// prodlike) the request is only queued; the vault secrets used here are fake values inserted inside the transaction.
//  0. schedule registered (cron.job 'octopus-shopify-tracking-recovery', */15), column + table + grants.
//  1. recovery job: no-op when nothing is claimable; null (no call) without vault secrets; one pg_net GET to
//     /api/cron/dropship-tracking-wake?source=recovery when a task is claimable.
//  2. rate limit: no second wake in the same window; quiet for 10 min after an event wake; 14 min between recovery wakes.
//  3. back-off: claim honours next_attempt_at; lease doubles per attempt (10 → 20 … 360 min); a reported failure backs off via
//     c1_task_done; 8 claims without a result → failed (MAX_ATTEMPTS) by the claim AND by the job; never woken for.
//  4. notify: column default false; owner/manager can set it, support cannot (ROLE_FORBIDDEN); another organisation can neither
//     read (RLS) nor update (NOT_FOUND) it; the claim returns it, forced false on staging / site_settings switch.
//  5. down script round-trip (inside the transaction), then 364 again.
// Run: DB_ENV=<env file> node supabase/tests/shopify-tracking-recovery.test.mjs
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
let failed = 0;
let passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const asUser = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]); await db.query('set local role authenticated'); };
// run one statement as someone inside a savepoint, so an expected error does not abort the transaction
const attempt = async (who, q, p) => {
  await db.query('savepoint sp');
  try { await who(); const r = await db.query(q, p); await db.query('release savepoint sp'); await owner(); return { rows: r.rows, rowCount: r.rowCount }; }
  catch (e) { await db.query('rollback to savepoint sp'); await owner(); return { error: e.message }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const n = String(Date.now()).slice(-9);
const M363 = '20261101000363_shopify_fulfilment_tracking.sql';
const M364 = '20261101000364_shopify_tracking_recovery_notify.sql';
const UP363 = fs.readFileSync(`supabase/migrations/${M363}`, 'utf8');
const UP364 = fs.readFileSync(`supabase/migrations/${M364}`, 'utf8');
const DOWN364 = fs.readFileSync(`supabase/migrations/down/${M364.replace('.sql', '.down.sql')}`, 'utf8');
const JOB = 'octopus-shopify-tracking-recovery';

try {
  await db.query('begin');
  const tx = (await one(`select txid_current() t`)).t;
  const prereq = (await one(`select count(*)::int n from _migrations where name in ('20261101000357_shopify_tracking_claim.sql', '20261101000358_shopify_order_intake.sql', '20261101000359_shopify_order_intake_store_at_insert.sql')`)).n;
  ok(prereq === 3, `357, 358, 359 are applied (${prereq}/3)`);
  const has363 = (await one(`select count(*)::int n from _migrations where name = $1`, [M363])).n > 0;
  const has364 = (await one(`select count(*)::int n from _migrations where name = $1`, [M364])).n > 0;
  if (!has363) await db.query(UP363);
  if (!has364) await db.query(UP364);
  ok(true, `363 ${has363 ? 'already applied' : 'applied in-transaction'}, 364 ${has364 ? 'already applied' : 'applied in-transaction'} (not recorded, rolled back) — txid ${tx}`);

  // ── 0. schedule, schema, grants ──
  const cronOn = Boolean((await one(`select to_regnamespace('cron') is not null c`)).c);
  const job = cronOn ? await one(`select schedule, command from cron.job where jobname = $1`, [JOB]) : null;
  ok(cronOn && job?.schedule === '*/15 * * * *' && /select public\.job_shopify_tracking_recovery\(\)/.test(job?.command ?? ''),
    `pg_cron job ${JOB} registered: '${job?.schedule}' → ${job?.command}`);
  const col = await one(`select is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'store_connections' and column_name = 'notify_customer_on_fulfilment'`);
  ok(col?.is_nullable === 'NO' && col?.column_default === 'false', `store_connections.notify_customer_on_fulfilment boolean NOT NULL DEFAULT false (${col?.is_nullable}/${col?.column_default})`);
  const tbl = await one(`select c.relrowsecurity rls, has_table_privilege('authenticated', 'public.dropship_app_wakes', 'select') a, has_table_privilege('anon', 'public.dropship_app_wakes', 'select') b
                           from pg_class c where c.oid = 'public.dropship_app_wakes'::regclass`);
  ok(tbl.rls && !tbl.a && !tbl.b, 'dropship_app_wakes: RLS on, no anon / authenticated access');
  const priv = async (role, fn) => (await one(`select has_function_privilege($1, $2, 'execute') x`, [role, fn])).x;
  const svcOnly = ['public.job_shopify_tracking_recovery()', 'public.c1_shopify_tracking_wake_note(text)', 'public.c1_shopify_tracking_wake_status()',
    'public.c1_shopify_tracking_claimable(text)', 'public.c1_shopify_tracking_close_exhausted(text)', 'public.c1_shopify_task_claim(text,text,integer)'];
  let aclOk = true;
  for (const f of svcOnly) aclOk = aclOk && !(await priv('anon', f)) && !(await priv('authenticated', f)) && (await priv('service_role', f));
  ok(aclOk, 'recovery job, wake bookkeeping, claimable, close-exhausted and the claim: service_role only');
  ok(!(await priv('anon', 'public.ds_store_notify_set(uuid,boolean)')) && (await priv('authenticated', 'public.ds_store_notify_set(uuid,boolean)'))
     && (await priv('authenticated', 'public.ds_store_notify_settings()')), 'merchant RPCs: authenticated (checked inside), never anon');

  // ── fixtures ──
  // pre-existing claimable Shopify tracking tasks (if any) are parked inside this transaction so "no tasks" is meaningful
  const parked = (await db.query(`update dropship_channel_tasks set next_attempt_at = now() + interval '1 day' where id in (select id from c1_shopify_tracking_claimable(null))`)).rowCount;
  await db.query(`update dropship_app_wakes set last_wake_at = null, last_recovery_at = null where kind = 'shopify_tracking'`);
  const mkUser = async (tag) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`str-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `STR ${tag}`, `str-${tag}-${stamp}@test.local`]);
    return id;
  };
  const mkOrg = async (tag) => {
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – STR ${tag} ${stamp}`])).id;
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
    return org;
  };
  const orgA = await mkOrg('A');
  const orgB = await mkOrg('B');
  const ownerA = await mkUser('ownerA');
  const supportA = await mkUser('supportA');
  const managerA = await mkUser('managerA');
  const ownerB = await mkUser('ownerB');
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner'), ($1, $3, 'viewer'), ($1, $4, 'buyer'), ($5, $6, 'owner')`, [orgA, ownerA, supportA, managerA, orgB, ownerB]);
  const mkConn = async (org, tag) => (await one(
    `insert into store_connections (org_id, platform, shop_domain, status, connected_at) values ($1, 'shopify', $2, 'active', now()) returning id, shop_domain, notify_customer_on_fulfilment`,
    [org, `str-${tag}-${n}.myshopify.com`]));
  const SA = await mkConn(orgA, 'a');
  const SB = await mkConn(orgB, 'b');
  let k = 0;
  const mkTask = async (org, conn, over = {}) => {
    k++;
    const so = (await one(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, payment_state)
                           values ($1, 'manual', 'Test Buyer', '{"line1":"1 Test Street"}', 'AE', 'USD', 'standard', 'paid') returning id`, [org])).id;
    return (await one(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, detail, attempts, next_attempt_at)
                       values ($1, $2, 'shopify', 'send_tracking', 'waiting_store', $3, jsonb_build_object('tracking_numbers', jsonb_build_array($4::text), 'tracking_token', $5::text), $6, $7) returning id`,
      [so, org, conn, `WS-${n.slice(-6)}${k}`, 'ab'.repeat(16), over.attempts ?? 0, over.next ?? null])).id;
  };
  const queued = async () => (await one(`select count(*)::int n from net.http_request_queue`)).n;
  const runJob = async () => { await service(); const r = (await one(`select public.job_shopify_tracking_recovery() r`)).r; await owner(); return r === null ? null : Number(r); };
  const wakeRow = async () => one(`select last_wake_at, last_source, last_recovery_at, wakes::int from dropship_app_wakes where kind = 'shopify_tracking'`);
  const setWake = async (wakeAgoMin, recAgoMin, source = 'event') => db.query(
    `insert into dropship_app_wakes (kind, last_wake_at, last_source, last_recovery_at) values ('shopify_tracking', now() - make_interval(secs => $1 * 60), $3, now() - make_interval(secs => $2 * 60))
     on conflict (kind) do update set last_wake_at = excluded.last_wake_at, last_source = excluded.last_source, last_recovery_at = excluded.last_recovery_at`, [wakeAgoMin, recAgoMin, source]);
  const claim = async (shop) => { await service(); const x = await all(`select * from c1_shopify_task_claim('str', $1, 50)`, [shop]); await owner(); return x; };
  const taskRow = async (id) => one(`select status, attempts, lease_id, last_error, round(extract(epoch from (next_attempt_at - now())) / 60)::int mins from dropship_channel_tasks where id = $1`, [id]);
  ok(Boolean(SA && SB), `fixture: org A (owner, manager, support) and org B (owner), one Shopify store each${parked ? `; ${parked} pre-existing claimable task(s) parked in-transaction` : ''}`);

  // ── 1. recovery job ──
  const q0 = await queued();
  const r0 = await runJob();
  ok(r0 === 0 && (await queued()) === q0 && !(await wakeRow())?.last_wake_at, `no claimable task → job returns 0, no pg_net call, nothing recorded`);
  const t1 = await mkTask(orgA, SA.id);
  const hadSecrets = (await one(`select count(*)::int n from vault.decrypted_secrets where name in ('octopus_app_url', 'octopus_cron_secret')`)).n;
  if (hadSecrets === 0) {
    const rNull = await runJob();
    ok(rNull === null && (await queued()) === q0 && !(await wakeRow())?.last_wake_at, 'claimable task but no vault secrets → null, no call, nothing recorded (not configured)');
    await db.query(`insert into vault.secrets (name, secret) values ('octopus_app_url', 'https://octopus.test.invalid/'), ('octopus_cron_secret', $1)`, ['t'.repeat(40)]);
  } else {
    ok(true, 'vault secrets exist on this database (not-configured branch skipped)');
  }
  const st1 = await (async () => { await service(); const x = (await one(`select c1_shopify_tracking_wake_status() s`)).s; await owner(); return x; })();
  ok(st1.claimable === 1, `wake status: ${st1.claimable} claimable task`);
  const r1 = await runJob();
  const req1 = await one(`select url, headers from net.http_request_queue order by id desc limit 1`);
  const w1 = await wakeRow();
  ok(r1 > 0 && (await queued()) === q0 + 1 && /\/api\/cron\/dropship-tracking-wake\?source=recovery$/.test(req1?.url ?? '') && /^Bearer .{32,}$/.test(req1?.headers?.Authorization ?? ''),
    `claimable task → ONE pg_net GET ${(req1?.url ?? '').replace(/^https?:\/\/[^/]+/, '{octopus_app_url}')} with the cron Bearer`);
  ok(w1?.last_source === 'recovery' && w1?.last_recovery_at && w1?.wakes >= 1, 'the wake is recorded (source recovery)');

  // ── 2. rate limit ──
  const r2 = await runJob();
  ok(r2 === 0 && (await queued()) === q0 + 1, 'second run in the same window → 0, no call (one recovery wake per window)');
  await setWake(9, 30, 'event');
  ok((await runJob()) === 0 && (await queued()) === q0 + 1, 'event wake 9 min ago → recovery stays quiet');
  await setWake(30, 13, 'recovery');
  ok((await runJob()) === 0 && (await queued()) === q0 + 1, 'last recovery wake 13 min ago → still quiet (14-min recovery gap)');
  await setWake(11, 30, 'event');
  const r3 = await runJob();
  ok(r3 > 0 && (await queued()) === q0 + 2, 'event wake 11 min ago and recovery 30 min ago → wakes');
  await service(); await db.query(`select c1_shopify_tracking_wake_note('event')`); await owner();
  await db.query(`update dropship_app_wakes set last_recovery_at = now() - interval '1 hour' where kind = 'shopify_tracking'`);
  ok((await runJob()) === 0 && (await wakeRow()).last_source === 'event', 'c1_shopify_tracking_wake_note(event) (the immediate path) → recovery skips');
  const badNote = await attempt(service, `select c1_shopify_tracking_wake_note('bogus')`);
  ok(/INVALID_INPUT/.test(badNote.error ?? ''), 'wake note refuses an unknown source');

  // ── 3. back-off and attempt cap ──
  await setWake(60, 60);
  const c1 = await claim(SA.shop_domain);
  let tr = await taskRow(t1);
  ok(c1.length === 1 && c1[0].id === t1 && tr.attempts === 1 && tr.mins === 10, `claim: attempts 1, lease ${tr.mins} min`);
  ok((await claim(SA.shop_domain)).length === 0 && (await runJob()) === 0, 'leased task: not claimable again, and the job does not wake for it (no claimable tasks)');
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t1]);
  await claim(SA.shop_domain);
  tr = await taskRow(t1);
  ok(tr.attempts === 2 && tr.mins === 20, `lease ran out → re-claimed: attempts 2, lease ${tr.mins} min (doubles)`);
  await db.query(`update dropship_channel_tasks set attempts = 5, next_attempt_at = now() - interval '1 second' where id = $1`, [t1]);
  await claim(SA.shop_domain);
  const tr6 = await taskRow(t1);
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t1]);
  const c7 = await claim(SA.shop_domain);
  const tr7 = await taskRow(t1);
  ok(tr6.attempts === 6 && tr6.mins === 320 && tr7.attempts === 7 && tr7.mins === 360, `exponential lease: attempt 6 → ${tr6.mins} min, attempt 7 → ${tr7.mins} min (cap 360)`);
  await service();
  const fail7 = (await one(`select c1_shopify_task_result($1, $2, $3, false, null, 'Shopify said no') r`, [t1, SA.shop_domain, c7[0].lease_id])).r;
  await owner();
  tr = await taskRow(t1);
  ok(fail7.status === 'waiting_store' && tr.mins === 128, `reported failure on attempt 7 → c1_task_done back-off ${tr.mins} min (2^7)`);
  ok((await claim(SA.shop_domain)).length === 0, 'claim honours next_attempt_at (nothing handed out during back-off)');
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t1]);
  const c8 = await claim(SA.shop_domain);
  tr = await taskRow(t1);
  ok(c8.length === 1 && tr.attempts === 8, 'back-off over → claimed for the 8th (last) time');
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t1]);
  const c9 = await claim(SA.shop_domain);
  tr = await taskRow(t1);
  ok(c9.length === 0 && tr.status === 'failed' && /^MAX_ATTEMPTS/.test(tr.last_error ?? '') && tr.lease_id === null,
    `8 claims without a result → never handed out again; closed as ${tr.status} (${(tr.last_error ?? '').split(':')[0]})`);
  const audit = await one(`select count(*)::int n from audit_log where entity_id = $1::text and action = 'channel_task.failed'`, [t1]);
  ok(audit.n === 1, `failure audited once (channel_task.failed: ${audit.n})`);
  const tB = await mkTask(orgB, SB.id, { attempts: 8, next: new Date(Date.now() - 60_000).toISOString() });
  const qB = await queued();
  const rB = await runJob();
  const trB = await taskRow(tB);
  ok(rB === 0 && (await queued()) === qB && trB.status === 'failed' && /^MAX_ATTEMPTS/.test(trB.last_error ?? ''),
    'job: an exhausted task (8 attempts, lease over) on any shop is closed as failed and never woken for');

  // ── 4. notify setting ──
  const t2 = await mkTask(orgA, SA.id);
  const c2 = await claim(SA.shop_domain);
  ok(SA.notify_customer_on_fulfilment === false && c2.length === 1 && c2[0].notify_customer === false, 'new store: notify off; claim returns notify_customer = false');
  const sOwner = await attempt(() => asUser(ownerA), `select ds_store_notify_settings() s`);
  const sStores = sOwner.rows?.[0]?.s?.stores ?? [];
  ok(sOwner.rows?.[0]?.s?.can_edit === true && sStores.length === 1 && sStores[0].id === SA.id && sStores[0].notify_customer_on_fulfilment === false,
    `owner A reads its own Shopify store only (can_edit ${sOwner.rows?.[0]?.s?.can_edit}, ${sStores.length} store)${sOwner.error ? ' ERR ' + sOwner.error : ''}`);
  const setA = await attempt(() => asUser(ownerA), `select ds_store_notify_set($1, true) r`, [SA.id]);
  ok(setA.rows?.[0]?.r?.changed === true && (await one(`select notify_customer_on_fulfilment v from store_connections where id = $1`, [SA.id])).v === true,
    `owner A switches it on${setA.error ? ' ERR ' + setA.error : ''}`);
  const setM = await attempt(() => asUser(managerA), `select ds_store_notify_set($1, true) r`, [SA.id]);
  ok(setM.rows?.[0]?.r?.changed === false, `manager A may set it too (no change: already on)${setM.error ? ' ERR ' + setM.error : ''}`);
  const setS = await attempt(() => asUser(supportA), `select ds_store_notify_set($1, false) r`, [SA.id]);
  const sSupport = await attempt(() => asUser(supportA), `select ds_store_notify_settings() s`);
  ok(/ROLE_FORBIDDEN/.test(setS.error ?? '') && sSupport.rows?.[0]?.s?.can_edit === false, 'support A: ROLE_FORBIDDEN on update; settings say can_edit = false');
  const setB = await attempt(() => asUser(ownerB), `select ds_store_notify_set($1, false) r`, [SA.id]);
  const sB = await attempt(() => asUser(ownerB), `select ds_store_notify_settings() s`);
  const readB = await attempt(() => asUser(ownerB), `select id, notify_customer_on_fulfilment from store_connections where id = $1`, [SA.id]);
  const updB = await attempt(() => asUser(ownerB), `update store_connections set notify_customer_on_fulfilment = false where id = $1`, [SA.id]);
  const updA = await attempt(() => asUser(ownerA), `update store_connections set notify_customer_on_fulfilment = false where id = $1`, [SA.id]);
  const still = (await one(`select notify_customer_on_fulfilment v from store_connections where id = $1`, [SA.id])).v;
  ok(/NOT_FOUND/.test(setB.error ?? '') && !(sB.rows?.[0]?.s?.stores ?? []).some((s) => s.id === SA.id) && readB.rows?.length === 0,
    "org B: cannot update org A's store (NOT_FOUND), does not see it in settings, and RLS hides the row");
  ok((updB.error || updB.rowCount === 0) && (updA.error || updA.rowCount === 0) && still === true,
    'no direct table update for anyone (only the RPC): value unchanged');
  const anonSet = await attempt(async () => { await db.query('reset role'); await db.query('set local role anon'); }, `select ds_store_notify_set($1, false)`, [SA.id]);
  ok(/permission denied/.test(anonSet.error ?? ''), 'anon cannot call the RPC');
  // claim: the setting is returned, but forced off on staging / by the site switch
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t2]);
  const cStg = await claim(SA.shop_domain);
  ok(cStg.length === 1 && cStg[0].notify_customer === false, 'store opted in, database is staging → claim forces notify_customer = false');
  await db.query(`update site_settings set value = '"production"'::jsonb where key = 'app_environment'`);
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t2]);
  const cProd = await claim(SA.shop_domain);
  await db.query(`insert into site_settings (key, value) values ('shopify_notify_customer', 'false'::jsonb) on conflict (key) do update set value = excluded.value`);
  await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 second' where id = $1`, [t2]);
  const cOff = await claim(SA.shop_domain);
  await db.query(`update site_settings set value = '"staging"'::jsonb where key = 'app_environment'`);
  ok(cProd[0]?.notify_customer === true && cOff[0]?.notify_customer === false,
    `(in-transaction, production-marked) claim returns the store setting (${cProd[0]?.notify_customer}); site_settings shopify_notify_customer=false forces it off (${cOff[0]?.notify_customer})`);

  // ── 5. down round-trip ──
  await db.query(DOWN364);
  const gone = await one(`select to_regclass('public.dropship_app_wakes') t, to_regprocedure('public.job_shopify_tracking_recovery()') j, to_regprocedure('public.ds_store_notify_set(uuid,boolean)') s,
                                 (select count(*)::int from information_schema.columns where table_name = 'store_connections' and column_name = 'notify_customer_on_fulfilment') c,
                                 (select count(*)::int from cron.job where jobname = $1) cj,
                                 (select count(*)::int from pg_proc p where p.proname = 'c1_shopify_task_claim' and 'notify_customer' = any(p.proargnames)) nc`, [JOB]);
  const t3 = await mkTask(orgA, SA.id);
  const cDown = await claim(SA.shop_domain);
  ok(!gone.t && !gone.j && !gone.s && gone.c === 0 && gone.cj === 0 && gone.nc === 0 && cDown.some((r) => r.id === t3) && 'lines' in (cDown[0] ?? {}),
    'down: job unscheduled, functions / table / column dropped, 363 claim (lines, no notify_customer) works again');
  await db.query(UP364);
  const back = await one(`select (select count(*)::int from cron.job where jobname = $1) cj, to_regclass('public.dropship_app_wakes') t,
                                 (select notify_customer_on_fulfilment from store_connections where id = $2) v`, [JOB, SA.id]);
  ok(back.cj === 1 && back.t && back.v === false, '364 re-applied after the down: schedule, table and column back (column default false)');

  const leak = (await all(`select url, body::text b from net.http_request_queue order by id desc limit 5`)).filter((r) => /Test Buyer|1 Test Street|@test\.local/.test(`${r.url} ${r.b}`));
  ok(leak.length === 0, 'the wake request carries no personal data (no body, no buyer)');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback').catch(() => {});
  const left = await db.query(`select count(*)::int n from organizations where name like $1`, [`TEST – STR % ${stamp}`]).then((r) => r.rows[0].n).catch(() => -1);
  const job = await db.query(`select count(*)::int n from cron.job where jobname = $1`, [JOB]).then((r) => r.rows[0].n).catch(() => -1);
  console.log(`rolled back: test org rows remaining = ${left}; recovery cron job rows outside the transaction = ${job}`);
  await db.end();
}
console.log(failed ? `\nshopify-tracking-recovery: ${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed (everything rolled back)`);
process.exit(failed ? 1 : 0);
