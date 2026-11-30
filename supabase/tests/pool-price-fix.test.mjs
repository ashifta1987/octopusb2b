// Pool price tier recomputation checks (migration 270).
// Verifies:
//  1. Down-then-up migration symmetry on run_credit_and_saas_overdue_check().
//  2. join_pool() updates pools.pool_price_minor upwards across quantity tiers.
//  3. withdraw_pledge() recomputes pools.pool_price_minor back down when filled_qty drops below tier thresholds.
//  4. run_credit_and_saas_overdue_check() recomputes pools.pool_price_minor when unpaid pending pledges expire.
// Run: node --env-file=.env.staging supabase/tests/pool-price-fix.test.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function runPoolPriceFixChecks(db, ctx) {
  let failed = 0;
  const ok = (c, m) => {
    console.log(`${c ? '✔' : '✘'} ${m}`);
    if (!c) failed++;
  };
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const owner = async () => {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', '', true)`);
  };
  const as = async (uid) => {
    await db.query('reset role');
    const claims = JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal1' });
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
    await db.query('set local role authenticated');
  };

  if (ctx?.DOWN && ctx?.UP) {
    const beforeDef = (await one(`select pg_get_functiondef('public.run_credit_and_saas_overdue_check()'::regprocedure) d`)).d;
    await db.query(ctx.DOWN);
    const downDef = (await one(`select pg_get_functiondef('public.run_credit_and_saas_overdue_check()'::regprocedure) d`)).d;
    ok(!downDef.includes('pool_unit_price'), 'down migration restores pre-270 run_credit_and_saas_overdue_check()');
    await db.query(ctx.UP);
    const upDef = (await one(`select pg_get_functiondef('public.run_credit_and_saas_overdue_check()'::regprocedure) d`)).d;
    ok(upDef === beforeDef && upDef.includes('pool_unit_price'), 'up migration restores identical 270 definition');
  }

  const stamp = Date.now().toString(36);
  const mkBuyer = async (tag) => {
    await owner();
    const mail = `poolprice-${tag}-${stamp}@test.local`;
    const uid = (
      await one(
        `insert into auth.users(id, email, email_confirmed_at${ctx?.staging ? ', aud, role, instance_id' : ''})
         values (gen_random_uuid(), $1, now()${ctx?.staging ? ", 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'" : ''}) returning id`,
        [mail],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [uid, `PoolPrice ${tag}`, mail]);
    const org = (await one(`insert into organizations(name, country, is_seed) values ($1, 'AE', true) returning id`, [`TEST · PoolPrice ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    const addr = (await one(`insert into addresses(org_id, label, line1, city, country, is_default) values ($1, 'WH', 'Plot 1', 'Dubai', 'AE', true) returning id`, [org])).id;
    await db.query(
      `select post_journal($1, jsonb_build_array(
         jsonb_build_object('account', cash_account('USD'), 'debit', 200000, 'credit', 0),
         jsonb_build_object('account', wallet_account($2, 'USD'), 'debit', 0, 'credit', 200000, 'org', $2)),
       $3, 'topup', 'organization', $2)`,
      [`PoolPrice fund ${tag}`, org, `ppfix-fund-${tag}-${stamp}`],
    );
    return { uid, org, addr };
  };

  await owner();
  await db.query(`update site_settings set value = 'true'::jsonb where key in ('pool_enabled', 'wallet_enabled')`);
  await db.query(`update site_settings set value = '"USD"'::jsonb where key = 'platform_currency'`);

  const A = await mkBuyer('a');
  const B = await mkBuyer('b');
  const C = await mkBuyer('c');

  const prod = await one(
    `select p.id from products p where p.status = 'live' and p.archived_at is null and supplier_listings_live(p.supplier_id) order by p.created_at limit 1`,
  );
  ok(Boolean(prod?.id), 'fixture: live product available');

  await db.query(`update products set moq = 1000, currency = 'USD' where id = $1`, [prod.id]);
  await db.query(`delete from price_tiers where product_id = $1`, [prod.id]);
  for (const [minQty, cents] of [
    [100, 500],
    [1000, 300],
    [5000, 200],
  ]) {
    await db.query(`insert into price_tiers(product_id, min_qty, unit_price_cents, currency) values ($1, $2, $3, 'USD')`, [
      prod.id,
      minQty,
      cents,
    ]);
  }

  await as(A.uid);
  const poolId = (await one(`select public.open_pool($1, 6000, now() + interval '7 days', 100, null, null, 'wallet') id`, [prod.id])).id;
  await owner();
  let state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 0 && Number(state.pool_price_minor) === 500, `open_pool initializes filled_qty=0, pool_price_minor=500 (${state.pool_price_minor})`);

  // Cross tier 2 (1000 -> 300c) and tier 3 (5000 -> 200c)
  await as(A.uid);
  const pA = (await one(`select public.join_pool($1, 1000, $2, 'wallet', null, 'Standard') id`, [poolId, A.addr])).id;
  await owner();
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 1000 && Number(state.pool_price_minor) === 300, `join_pool(1000) drops price to tier 2 = 300c (${state.pool_price_minor})`);

  await as(B.uid);
  const pB = (await one(`select public.join_pool($1, 4000, $2, 'wallet', null, 'Standard') id`, [poolId, B.addr])).id;
  await owner();
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 5000 && Number(state.pool_price_minor) === 200, `join_pool(+4000=5000) drops price to tier 3 = 200c (${state.pool_price_minor})`);

  // Withdraw back below tier 3 -> 300c, then back to 0 -> 500c
  await as(B.uid);
  await db.query(`select public.withdraw_pledge($1)`, [pB]);
  await owner();
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 1000 && Number(state.pool_price_minor) === 300, `withdraw_pledge(4000) recomputes filled_qty=1000, pool_price_minor=300c (${state.pool_price_minor})`);

  await as(A.uid);
  await db.query(`select public.withdraw_pledge($1)`, [pA]);
  await owner();
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 0 && Number(state.pool_price_minor) === 500, `withdraw_pledge(1000) recomputes filled_qty=0, pool_price_minor=500c (${state.pool_price_minor})`);

  // Expire unpaid pending pledge via run_credit_and_saas_overdue_check(): filled_qty drops 1000->0 AND pool_price_minor drops 300->500c
  await owner();
  await db.query(
    `insert into payment_provider_settings (provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents)
     values ('mock', 'Mock (test)', true, array['card', 'local_transfer']::text[], 1, current_legal_entity_id(), 'absorb', 290, 30)
     on conflict (provider) do update set enabled = true, methods = array['card', 'local_transfer']::text[]`,
  );
  await as(C.uid);
  const pC = (await one(`select public.join_pool($1, 1000, $2, 'card', null, 'Standard') id`, [poolId, C.addr])).id;
  await owner();
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  ok(Number(state.filled_qty) === 1000 && Number(state.pool_price_minor) === 300, `pending join_pool(1000) sets filled_qty=1000, pool_price_minor=300c`);

  await db.query(`update pool_pledges set joined_at = now() - make_interval(mins => coalesce((select (value #>> '{}')::int from site_settings where key = 'payments.pool_pledge_expiry_minutes'), 60) + 10) where id = $1`, [pC]);
  const res = (await one(`select public.run_credit_and_saas_overdue_check() r`)).r;
  state = await one(`select filled_qty, pool_price_minor from pools where id = $1`, [poolId]);
  const pCRow = await one(`select status::text from pool_pledges where id = $1`, [pC]);
  ok(
    Number(res.expired_pledges) >= 1 && pCRow.status === 'withdrawn' && Number(state.filled_qty) === 0 && Number(state.pool_price_minor) === 500,
    `run_credit_and_saas_overdue_check() expires pending pledge & recomputes pool_price_minor=500c (qty=${state.filled_qty}, price=${state.pool_price_minor})`,
  );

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
  const MIG = '20261101000270_pool_expiry_price_recompute.sql';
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
    failed = await runPoolPriceFixChecks(db, { UP, DOWN, MIG, staging: true });
  } catch (e) {
    console.log('✘ unexpected error: ' + e.message);
    failed++;
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
  console.log(failed ? `\npool-price-fix: ${failed} check(s) failed` : '\npool-price-fix: all passed');
  process.exitCode = failed ? 1 : 0;
}
