#!/usr/bin/env node
/**
 * Post-migration PostgREST RPC signature & schema-cache probe (--staging | --live).
 *
 * Read-only safety & why `{}` is NOT enough:
 *  - Sending an empty `{}` body to `POST /rest/v1/rpc/<fn>` only looks up a zero-argument signature in PostgREST.
 *    Parameterized RPCs return `404 PGRST202` on `{}` even when healthy, and `{}` cannot detect whether a newly added
 *    optional parameter (like `p_needed_by` on `submit_rfq` or `p_variant` on `join_pool`) is present in PostgREST's cache.
 *  - Sending the full expected **named parameter keys** with dummy/null values using ONLY the `anon` key forces PostgREST
 *    to resolve the exact parameter names against its cached schema FIRST:
 *      · `404 / PGRST202` => PostgREST schema cache is stale or the migration's RPC signature did not load (FAIL).
 *      · `401 / 42501 ("permission denied for function ...")` => PostgREST resolved every named parameter cleanly and
 *        Postgres blocked `anon` before a single line of PL/pgSQL ran (PASS, zero rows created!).
 *      · `2xx` => Misconfigured `anon` grant on an authenticated/service_role RPC (FAIL!).
 *
 * Also checks `pg_proc` argument lists and `public.rfqs.needed_by` column + `authenticated` SELECT grant inside `BEGIN READ ONLY`.
 * Usage:
 *   node scripts/probe-rpc-signatures.mjs --staging
 *   node scripts/probe-rpc-signatures.mjs --live
 */
import pg from 'pg';
import {
  assertLiveDatabase,
  assertStagingDatabase,
  loadLiveEnvOrExit,
  loadStagingEnvOrExit,
} from './lib-staging-guard.mjs';

const args = process.argv.slice(2);
const isStaging = args.includes('--staging');
const isLive = args.includes('--live');

if (isStaging === isLive) {
  console.error('✘ Pass exactly one of --staging or --live');
  process.exit(1);
}

if (isStaging) loadStagingEnvOrExit();
else loadLiveEnvOrExit(process.argv);

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '');
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
if (!supabaseUrl || !anonKey) {
  console.error('✘ Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY');
  process.exit(1);
}

const UUID0 = '00000000-0000-0000-0000-000000000000';

const RPC_PROBES = [
  {
    fn: 'submit_rfq',
    payload: {
      p_title: 'probe',
      p_quantity: 1,
      p_details: 'probe',
      p_product: null,
      p_destination_country: null,
      p_destination_city: null,
      p_target_price_cents: null,
      p_incoterm: null,
      p_idem: null,
      p_needed_by: null,
    },
    expectedArgs: ['p_title text', 'p_quantity integer', 'p_details text', 'p_needed_by date'],
  },
  {
    fn: 'request_service',
    payload: {
      p_service: 'qc',
      p_details: {},
      p_product: null,
      p_idem: null,
    },
    expectedArgs: ['p_service text', 'p_details jsonb', 'p_product uuid', 'p_idem text'],
  },
  {
    fn: 'join_pool',
    payload: {
      p_pool: UUID0,
      p_qty: 1,
      p_address: null,
      p_pay_source: 'wallet',
      p_terms: null,
      p_variant: null,
      p_max_unit_price_minor: null,
      p_rollover_next: false,
    },
    expectedArgs: ['p_pool uuid', 'p_qty integer', 'p_variant text', 'p_max_unit_price_minor bigint', 'p_rollover_next boolean'],
  },
  {
    fn: 'open_pool',
    payload: {
      p_product: UUID0,
      p_target_qty: null,
      p_deadline: null,
      p_min_pledge: null,
      p_address: null,
      p_qty: null,
      p_pay_source: 'wallet',
      p_variant: null,
      p_max_unit_price_minor: null,
      p_rollover_next: false,
    },
    expectedArgs: ['p_product uuid', 'p_variant text', 'p_max_unit_price_minor bigint', 'p_rollover_next boolean'],
  },
  {
    fn: 'create_brand_project',
    payload: { p: {} },
    expectedArgs: ['p jsonb'],
  },
];

let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}`);
  if (!cond) failed++;
};

// 1. Live PostgREST schema cache probe (named parameters + anon key => 401/42501, fails on 404/PGRST202 or 2xx)
for (const probe of RPC_PROBES) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${probe.fn}`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(probe.payload),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const code = typeof body?.code === 'string' ? body.code : '';
  const passed = res.status === 401 && code === '42501';
  ok(
    passed,
    `PostgREST /rpc/${probe.fn} (${Object.keys(probe.payload).length} named args) → HTTP ${res.status} code=${code || 'none'}${
      passed ? '' : ` (${body?.message ?? 'unexpected response'})`
    }`,
  );
}

// 2. Direct Postgres read-only verification of pg_proc & rfqs.needed_by column + grant
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  if (isStaging) await assertStagingDatabase(db);
  else await assertLiveDatabase(db);

  await db.query('begin read only');
  await db.query(`set local statement_timeout = '30s'`);

  for (const probe of RPC_PROBES) {
    const r = await db.query(
      `select pg_get_function_arguments(p.oid) args
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname = $1`,
      [probe.fn],
    );
    const argsList = r.rows.map((row) => String(row.args));
    const single = r.rowCount === 1;
    const hasExpected = single && probe.expectedArgs.every((needle) => argsList[0].includes(needle));
    ok(hasExpected, `pg_proc public.${probe.fn}: ${r.rowCount} overload(s)${argsList[0] ? ` (${argsList[0]})` : ''}`);
  }

  const col = (
    await db.query(
      `select data_type, has_column_privilege('authenticated', 'public.rfqs', 'needed_by', 'SELECT') can_select
         from information_schema.columns
        where table_schema = 'public' and table_name = 'rfqs' and column_name = 'needed_by'`,
    )
  ).rows[0];
  ok(col?.data_type === 'date' && col?.can_select === true, `public.rfqs.needed_by type=${col?.data_type ?? 'missing'} authenticated_select=${Boolean(col?.can_select)}`);

  await db.query('commit');
} catch (e) {
  await db.query('rollback').catch(() => {});
  console.error('✘ Postgres read-only check failed:', e.message);
  failed++;
} finally {
  await db.end();
}

console.log(failed ? `\nprobe-rpc-signatures (${isStaging ? 'staging' : 'live'}): ${failed} check(s) failed` : `\nprobe-rpc-signatures (${isStaging ? 'staging' : 'live'}): all passed`);
process.exitCode = failed ? 1 : 0;
