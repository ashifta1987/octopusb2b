// QA BUG-5 (migration 275): submit_rfq / core_submit_rfq & request_service / core_request_service reject past dates
// using earliest-timezone (now() at time zone 'Etc/GMT+12')::date and accept today, future, and null/empty dates.
// Works both offline in PGlite (via runRequestPastDatesChecks) and on STAGING inside a rolled-back transaction.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function runRequestPastDatesChecks(db, ctx = {}) {
  let failed = 0;
  const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
  const as = async (uid) => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal1' })]);
    await db.query('set local role authenticated');
  };
  const tryQ = async (q, p) => {
    await db.query('savepoint sp');
    try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
    catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
  };

  if (ctx.DOWN && ctx.UP) {
    let runRoundTrip = true;
    if (ctx.staging && ctx.MIG) {
      const { appliedAfter, MAX_UNWIND } = await import('./lib-later-migrations.mjs');
      const later = await appliedAfter(db, ctx.MIG);
      if (later.length > MAX_UNWIND) {
        console.log(`  (down → up check skipped: ${later.length} later migrations are applied — each was round-trip checked at install)`);
        runRoundTrip = false;
      }
    }
    if (runRoundTrip) {
      const snap = async () => JSON.stringify((await db.query(
        `select p.oid::regprocedure::text f, md5(pg_get_functiondef(p.oid)) s, p.proacl::text a
           from pg_proc p
          where p.pronamespace = 'public'::regnamespace
            and p.proname in ('core_submit_rfq', 'submit_rfq', 'core_request_service')
          order by 1`,
      )).rows);
      const up = await snap();
      const runSql = (s) => (typeof db.exec === 'function' ? db.exec(s) : db.query(s));
      await runSql(ctx.DOWN);
      const down = await snap();
      ok(down !== up, 'down: 060/134 functions restored cleanly');
      await runSql(ctx.UP);
      ok((await snap()) === up, 'up again: identical functions and grants');
    }
  }

  await owner();
  const stamp = Date.now().toString(36);
  const mail = `bug5-${stamp}@test.local`;
  const uid = (await one(
    `insert into auth.users(id, email, email_confirmed_at${ctx.staging ? ', aud, role, instance_id' : ''})
     values (gen_random_uuid(), $1, now()${ctx.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''}) returning id`,
    [mail],
  )).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, 'BUG5 Buyer', $2) on conflict (id) do nothing`, [uid, mail]);
  const org = (await one(`insert into organizations(name, country, is_seed) values ($1, 'AE', true) returning id`, [`TEST · BUG5 ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
  await db.query(
    `select post_journal('BUG5 test credit', jsonb_build_array(
       jsonb_build_object('account', cash_account('USD'), 'debit', 500000, 'credit', 0),
       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 500000, 'org', $1)),
     $2, 'topup', 'organization', $1)`,
    [org, `bug5-fund-${stamp}`],
  );
  await db.query(
    `insert into site_settings(key, value) values ('wallet_enabled', 'true'::jsonb), ('platform_currency', '"USD"'::jsonb)
     on conflict (key) do update set value = excluded.value`,
  );
  if (!ctx.staging) {
    await db.query(
      `insert into public.services (code, name, description, unit, active, sort)
       values ('qc', 'QC inspection', 'Pre-shipment quality inspection', 'per inspection', true, 3),
              ('rfq', 'Product sourcing', 'Sourcing RFQ', 'per request', true, 1)
       on conflict (code) do update set active = true`,
    );
  }
  await db.query(`update services set active = true where code in ('rfq', 'qc', 'factory_audit')`);

  const d = await one(`
    select to_char((now() at time zone 'Etc/GMT+12')::date - 1, 'YYYY-MM-DD') past_d,
           to_char((now() at time zone 'Etc/GMT+12')::date, 'YYYY-MM-DD') today_d,
           to_char((now() at time zone 'Etc/GMT+12')::date + 7, 'YYYY-MM-DD') future_d
  `);

  await as(uid);

  // 1. Sourcing (submit_rfq / core_submit_rfq)
  const rfqPast = await tryQ(`select public.submit_rfq('Test RFQ', 500, 'Specs', null, 'AE', 'Dubai', 100, 'FOB', $1, $2::date) id`, [`rfq-past-${stamp}`, d.past_d]);
  ok(/NEEDED_BY_PAST/.test(String(rfqPast.err)), 'submit_rfq: past p_needed_by rejected with NEEDED_BY_PAST');

  const rfqToday = await tryQ(`select public.submit_rfq('Test RFQ today', 500, 'Specs', null, 'AE', 'Dubai', 100, 'FOB', $1, $2::date) id`, [`rfq-today-${stamp}`, d.today_d]);
  const rfqFuture = await tryQ(`select public.submit_rfq('Test RFQ future', 500, 'Specs', null, 'AE', 'Dubai', 100, 'FOB', $1, $2::date) id`, [`rfq-future-${stamp}`, d.future_d]);
  const rfqNone = await tryQ(`select public.submit_rfq('Test RFQ no date', 500, 'Specs', null, 'AE', 'Dubai', 100, 'FOB', $1, null) id`, [`rfq-null-${stamp}`]);
  ok(!rfqToday.err && Boolean(rfqToday.rows[0]?.id), `submit_rfq: earliest today (${d.today_d}) accepted`);
  ok(!rfqFuture.err && Boolean(rfqFuture.rows[0]?.id), `submit_rfq: future (${d.future_d}) accepted`);
  ok(!rfqNone.err && Boolean(rfqNone.rows[0]?.id), 'submit_rfq: null needed_by accepted');

  // Verify rfqs.needed_by column persistence & buyer column grant under RLS
  const todayRow = await one(`select to_char(needed_by, 'YYYY-MM-DD') nb, details from rfqs where id = $1`, [rfqToday.rows[0].id]);
  const futureRow = await one(`select to_char(needed_by, 'YYYY-MM-DD') nb from rfqs where id = $1`, [rfqFuture.rows[0].id]);
  const noneRow = await one(`select needed_by from rfqs where id = $1`, [rfqNone.rows[0].id]);
  ok(todayRow?.nb === d.today_d && todayRow?.details === 'Specs', 'submit_rfq stores p_needed_by in rfqs.needed_by cleanly (without modifying details)');
  ok(futureRow?.nb === d.future_d, 'submit_rfq stores future p_needed_by in rfqs.needed_by');
  ok(noneRow?.needed_by === null, 'submit_rfq stores null when p_needed_by omitted');

  // Legacy 9-arg positional call (e.g. from older callers/tests) still resolves cleanly
  const rfqLegacy = await tryQ(`select public.submit_rfq('Legacy 9-arg', 100, 'Specs') id`, []);
  ok(!rfqLegacy.err && Boolean(rfqLegacy.rows[0]?.id), 'submit_rfq: legacy positional call still resolves cleanly');

  // 2. QC (request_service / core_request_service -> inspection_date)
  const qcPast = await tryQ(
    `select public.request_service('qc', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Mug', inspection_type: 'Pre-shipment inspection', inspection_date: d.past_d }), `qc-past-${stamp}`],
  );
  ok(/NEEDED_BY_PAST/.test(String(qcPast.err)), 'request_service(qc): past inspection_date rejected with NEEDED_BY_PAST');

  const qcBad = await tryQ(
    `select public.request_service('qc', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Mug', inspection_type: 'Pre-shipment inspection', inspection_date: '2026-02-30' }), `qc-bad-${stamp}`],
  );
  ok(/INVALID_DATE/.test(String(qcBad.err)), 'request_service(qc): invalid calendar inspection_date rejected with INVALID_DATE');

  const qcToday = await tryQ(
    `select public.request_service('qc', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Mug', inspection_type: 'Pre-shipment inspection', inspection_date: d.today_d }), `qc-today-${stamp}`],
  );
  const qcFuture = await tryQ(
    `select public.request_service('qc', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Mug', inspection_type: 'Pre-shipment inspection', inspection_date: d.future_d }), `qc-future-${stamp}`],
  );
  const qcNone = await tryQ(
    `select public.request_service('qc', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Mug', inspection_type: 'Pre-shipment inspection' }), `qc-none-${stamp}`],
  );
  ok(!qcToday.err && Boolean(qcToday.rows[0]?.id), 'request_service(qc): today accepted');
  ok(!qcFuture.err && Boolean(qcFuture.rows[0]?.id), 'request_service(qc): future accepted');
  ok(!qcNone.err && Boolean(qcNone.rows[0]?.id), 'request_service(qc): omitted date accepted');

  // 3. Factory audit (request_service / core_request_service -> audit_date)
  const faPast = await tryQ(
    `select public.request_service('factory_audit', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Bolts', audit_type: 'Factory capability audit', factory_location: 'Ningbo', audit_date: d.past_d }), `fa-past-${stamp}`],
  );
  ok(/NEEDED_BY_PAST/.test(String(faPast.err)), 'request_service(factory_audit): past audit_date rejected with NEEDED_BY_PAST');

  const faToday = await tryQ(
    `select public.request_service('factory_audit', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Bolts', audit_type: 'Factory capability audit', factory_location: 'Ningbo', audit_date: d.today_d }), `fa-today-${stamp}`],
  );
  const faFuture = await tryQ(
    `select public.request_service('factory_audit', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Bolts', audit_type: 'Factory capability audit', factory_location: 'Ningbo', audit_date: d.future_d }), `fa-future-${stamp}`],
  );
  const faNone = await tryQ(
    `select public.request_service('factory_audit', $1::jsonb, null, $2) id`,
    [JSON.stringify({ product: 'Bolts', audit_type: 'Factory capability audit', factory_location: 'Ningbo', audit_date: '' }), `fa-none-${stamp}`],
  );
  ok(!faToday.err && Boolean(faToday.rows[0]?.id), 'request_service(factory_audit): today accepted');
  ok(!faFuture.err && Boolean(faFuture.rows[0]?.id), 'request_service(factory_audit): future accepted');
  ok(!faNone.err && Boolean(faNone.rows[0]?.id), 'request_service(factory_audit): empty audit_date accepted');

  await owner();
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
  const MIG = '20261101000275_request_past_dates_rejected.sql';
  const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
  const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace(/\.sql$/, '.down.sql')}`, 'utf8');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await assertStagingDatabase(db);
  let failed = 0;
  try {
    await db.query('begin');
    const applied = await db.query(`select 1 from public._migrations where name = $1`, [MIG]);
    if (applied.rowCount === 0) await db.query(UP);
    failed = await runRequestPastDatesChecks(db, { UP, DOWN, MIG, staging: true });
  } catch (e) {
    console.log('✘ unexpected error:', e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\nrequest-past-dates: ${failed} check(s) failed` : '\nrequest-past-dates: all passed');
  process.exitCode = failed ? 1 : 0;
}
