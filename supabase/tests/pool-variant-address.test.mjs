// QA BUG-2 + BUG-4 (migration 274): variant required on join_pool/open_pool; delivery address stays optional + direct RLS pledge reads.
// Works both offline in PGlite (via runPoolVariantAddressChecks) and on STAGING inside a rolled-back transaction.
// Run on staging: node --env-file=.env.staging supabase/tests/pool-variant-address.test.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function runPoolVariantAddressChecks(db, ctx = {}) {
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
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('join_pool', 'open_pool') order by 1`,
      )).rows);
      const up = await snap();
      const runSql = (s) => (typeof db.exec === 'function' ? db.exec(s) : db.query(s));
      await runSql(ctx.DOWN);
      const down = await snap();
      ok(down !== up, 'down: 269 join_pool / open_pool restored');
      await runSql(ctx.UP);
      ok((await snap()) === up, 'up again: identical functions and grants');
    }
  }

  const stamp = Date.now().toString(36);
  const mkBuyer = async (tag) => {
    await owner();
    const mail = `pva-${tag}-${stamp}@test.local`;
    const uid = (await one(
      `insert into auth.users(id, email, email_confirmed_at${ctx.staging ? ', aud, role, instance_id' : ''})
       values (gen_random_uuid(), $1, now()${ctx.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''}) returning id`,
      [mail],
    )).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [uid, `PVA ${tag}`, mail]);
    const org = (await one(`insert into organizations(name, country, is_seed) values ($1, 'AE', true) returning id`, [`TEST · PVA ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    const addr = (await one(`insert into addresses(org_id, label, line1, city, postal_code, country, is_default) values ($1, 'WH', 'Jebel Ali 5', 'Dubai', '00000', 'AE', true) returning id`, [org])).id;
    await db.query(
      `select post_journal($1, jsonb_build_array(
         jsonb_build_object('account', cash_account('USD'), 'debit', 500000, 'credit', 0),
         jsonb_build_object('account', wallet_account($2, 'USD'), 'debit', 0, 'credit', 500000, 'org', $2)),
       $3, 'topup', 'organization', $2)`,
      [`PVA fund ${tag}`, org, `pva-fund-${tag}-${stamp}`],
    );
    return { uid, org, addr };
  };

  await owner();
  await db.query(
    `insert into site_settings(key, value) values ('pool_enabled', 'true'::jsonb), ('wallet_enabled', 'true'::jsonb), ('platform_currency', '"USD"'::jsonb)
     on conflict (key) do update set value = excluded.value`,
  );

  const A = await mkBuyer('a');
  const B = await mkBuyer('b');

  let prod = await one(`select id from products where status = 'live' and archived_at is null and supplier_listings_live(supplier_id) order by created_at limit 1`);
  if (!prod && !ctx.staging) {
    const sup = (await one(`insert into suppliers(legal_name, country, verified) values ('Test Sup PVA', 'CN', true) returning id`)).id;
    prod = await one(`insert into products(supplier_id, title, slug, moq, unit, currency, status) values ($1, 'PVA Test Item', $2, 100, 'pcs', 'USD', 'live') returning id`, [sup, `pva-${stamp}`]);
    await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 100, 500, 'USD'), ($1, 500, 400, 'USD')`, [prod.id]);
  }
  await db.query(`update products set moq = 100, currency = 'USD' where id = $1`, [prod.id]);
  await db.query(`delete from price_tiers where product_id = $1`, [prod.id]);
  await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, 100, 500, 'USD'), ($1, 500, 400, 'USD')`, [prod.id]);

  // open_pool requires variant whenever starter pledges (p_qty not null); delivery address is optional, but supplied address must belong to org
  await as(A.uid);
  const openNoVar = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, $2, 100, 'wallet', null, 450, true)`, [prod.id, A.addr]);
  const openBlankVar = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, $2, 100, 'wallet', '   ', 450, true)`, [prod.id, A.addr]);
  const openOtherAddr = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, $2, 100, 'wallet', 'Black / EU')`, [prod.id, B.addr]);
  ok(/VARIANT_REQUIRED/.test(String(openNoVar.err)) && /VARIANT_REQUIRED/.test(String(openBlankVar.err)), 'open_pool: missing/blank variant → VARIANT_REQUIRED');
  ok(/INVALID_ADDRESS/.test(String(openOtherAddr.err)), 'open_pool: another org address → INVALID_ADDRESS');

  const openNoAddrOk = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, null, 100, 'wallet', 'Black / EU plug', 425, true) id`, [prod.id]);
  const poolId = openNoAddrOk.rows[0]?.id;
  ok(!openNoAddrOk.err && Boolean(poolId), `open_pool with variant and no address succeeds (${poolId ?? openNoAddrOk.err})`);

  // join_pool requires variant; delivery address is optional, and another org's address → INVALID_ADDRESS
  await as(B.uid);
  const joinNoVar = await tryQ(`select join_pool($1, 100, $2, 'wallet', null, null)`, [poolId, B.addr]);
  const joinOtherAddr = await tryQ(`select join_pool($1, 100, $2, 'wallet', null, 'White / US plug')`, [poolId, A.addr]);
  ok(/VARIANT_REQUIRED/.test(String(joinNoVar.err)), 'join_pool: missing variant → VARIANT_REQUIRED');
  ok(/INVALID_ADDRESS/.test(String(joinOtherAddr.err)), 'join_pool: another org address → INVALID_ADDRESS');

  const joinNoAddrOk = await tryQ(`select join_pool($1, 150, null, 'wallet', null, 'White / US plug', 390, false) id`, [poolId]);
  const bPledgeId = joinNoAddrOk.rows[0]?.id;
  ok(!joinNoAddrOk.err && Boolean(bPledgeId), `join_pool with variant and no address succeeds (${bPledgeId ?? joinNoAddrOk.err})`);

  // Verify stored values (null address allowed) & direct RLS read (pledges_own)
  const bRead = await one(
    `select variant, address_id, max_unit_price_minor, rollover_next from pool_pledges where id = $1`,
    [bPledgeId],
  );
  ok(
    bRead?.variant === 'White / US plug' &&
      bRead?.address_id === null &&
      Number(bRead?.max_unit_price_minor) === 390 &&
      bRead?.rollover_next === false,
    'buyer reads own pledge variant, null address_id, max_unit_price_minor, rollover_next under RLS',
  );

  // Also test open_pool + join_pool WITH an explicit own address cleanly
  const openWithAddr = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, $2, 100, 'wallet', 'Silver / UK plug', 410, false) id`, [prod.id, B.addr]);
  ok(!openWithAddr.err && Boolean(openWithAddr.rows[0]?.id), `open_pool with variant + own address succeeds`);

  // Another buyer cannot read B's pledge (RLS)
  await as(A.uid);
  const aLeak = (await db.query(`select id, variant, address_id from pool_pledges where id = $1`, [bPledgeId])).rows;
  ok(aLeak.length === 0, 'RLS: buyer A cannot read buyer B pledge');

  const aOwn = await one(`select variant, address_id, max_unit_price_minor, rollover_next from pool_pledges where pool_id = $1 and org_id = $2`, [poolId, A.org]);
  ok(
    aOwn?.variant === 'Black / EU plug' &&
      aOwn?.address_id === null &&
      Number(aOwn?.max_unit_price_minor) === 425 &&
      aOwn?.rollover_next === true,
    'starter pledge with null address stored all fields cleanly',
  );

  // Existing legacy pledge without a variant stays null / intact
  await owner();
  const legId = (await one(
    `insert into pool_pledges(pool_id, org_id, buyer_user_id, qty, deposit_minor, currency, pay_source, status, variant)
     values ($1, $2, $3, 50, 1000, 'USD', 'card', 'withdrawn', null) returning id`,
    [poolId, B.org, B.uid],
  )).id;
  await as(B.uid);
  const legRead = await one(`select variant from pool_pledges where id = $1`, [legId]);
  ok(legRead?.variant === null, 'legacy pledge with missing variant remains null');

  // Card availability check (migration 274): 'card' refused while no enabled provider supports 'card'; accepted once enabled
  const C = await mkBuyer('c');
  await owner();
  await db.query(`update payment_provider_settings set enabled = false where 'card' = any(methods)`);
  await as(C.uid);
  const openCardOff = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, null, 100, 'card', 'Black / EU') id`, [prod.id]);
  const joinCardOff = await tryQ(`select join_pool($1, 100, null, 'card', null, 'Black / EU') id`, [poolId]);
  ok(/CARD_PAYMENTS_UNAVAILABLE/.test(String(openCardOff.err)), 'open_pool: card refused with CARD_PAYMENTS_UNAVAILABLE when no card provider is enabled');
  ok(/CARD_PAYMENTS_UNAVAILABLE/.test(String(joinCardOff.err)), 'join_pool: card refused with CARD_PAYMENTS_UNAVAILABLE when no card provider is enabled');

  await owner();
  await db.query(
    `insert into payment_provider_settings (provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents)
     values ('mock', 'Mock (test)', true, array['card', 'local_transfer']::text[], 1, current_legal_entity_id(), 'absorb', 290, 30)
     on conflict (provider) do update set enabled = true, methods = array['card', 'local_transfer']::text[]`,
  );
  await as(C.uid);
  const joinCardOn = await tryQ(`select join_pool($1, 100, null, 'card', null, 'Silver / US') id`, [poolId]);
  const openCardOn = await tryQ(`select open_pool($1, 500, now() + interval '7 days', 50, null, 100, 'card', 'Silver / US') id`, [prod.id]);
  ok(!joinCardOn.err && Boolean(joinCardOn.rows[0]?.id), `join_pool: card accepted once a card provider is enabled (${joinCardOn.err ?? joinCardOn.rows[0]?.id})`);
  ok(!openCardOn.err && Boolean(openCardOn.rows[0]?.id), `open_pool: card accepted once a card provider is enabled (${openCardOn.err ?? openCardOn.rows[0]?.id})`);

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
  const MIG = '20261101000274_pool_variant_address_required.sql';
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
    failed = await runPoolVariantAddressChecks(db, { UP, DOWN, MIG, staging: true });
  } catch (e) {
    console.log('✘ unexpected error:', e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\npool-variant-address: ${failed} check(s) failed` : '\npool-variant-address: all passed');
  process.exitCode = failed ? 1 : 0;
}
