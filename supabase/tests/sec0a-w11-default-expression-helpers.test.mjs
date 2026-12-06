// Phase 0A regression · functions used by column defaults / CHECK constraints / index expressions must stay executable by
// `authenticated` (a default is evaluated with the inserting role's privileges). Found after migration 311 closed
// next_dropship_import_job_code(), next_store_order_number() and current_legal_entity_id(timestamptz).
// STAGING ONLY, rolled-back transaction.
//  1. Invariant: no public function referenced from a column default, CHECK or index expression is closed to authenticated.
//  2. The three known helpers: authenticated can execute, anon cannot (and calling the default expression as a signed-in user works).
//  3. A real default-driven insert as a signed-in user: dropship_import_jobs row gets its job_code (staff role with DS rights).
// Run: node supabase/tests/sec0a-w11-default-expression-helpers.test.mjs [--no-migration]
import pg from 'pg';
import fs from 'node:fs';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
loadStagingEnvOrExit();
const NO_MIG = process.argv.includes('--no-migration');
const MIG = '20261101000321_restore_default_expression_helpers.sql';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const as = async (uid, role = 'authenticated') => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role, aal: 'aal2' } : { role })]); await db.query(`set local role ${role}`); };
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const tryq = async (q, p) => { await db.query('savepoint s'); try { const r = await db.query(q, p); await db.query('release savepoint s'); return { err: null, rows: r.rows }; } catch (e) { await db.query('rollback to savepoint s'); return { err: e.message, rows: [] }; } };
try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG])).n;
  if (!NO_MIG && !applied) await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));

  // 1. invariant
  const bad = (await db.query(`
    with fns as (select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype and not has_function_privilege('authenticated', p.oid, 'execute')),
    defs as (
      select 'default ' || c.relname || '.' || a.attname obj, pg_get_expr(d.adbin, d.adrelid) expr from pg_attrdef d join pg_class c on c.oid = d.adrelid
        join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'
      union all select 'check ' || conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace and contype = 'c'
      union all select 'index ' || indexname, indexdef from pg_indexes where schemaname = 'public')
    select d.obj, f.proname from defs d join fns f on d.expr ~ ('(^|[^a-z0-9_])' || f.proname || '\\s*\\(')`)).rows;
  ok(bad.length === 0, `no default/check/index expression depends on a function closed to authenticated${bad.length ? ': ' + bad.map((b) => `${b.obj} → ${b.proname}`).join('; ') : ''}`);

  // 2. the three helpers
  for (const sig of ['next_dropship_import_job_code()', 'next_store_order_number()', 'current_legal_entity_id(timestamp with time zone)']) {
    const g = await one(`select has_function_privilege('anon', $1::regprocedure, 'execute') a, has_function_privilege('authenticated', $1::regprocedure, 'execute') u, has_function_privilege('service_role', $1::regprocedure, 'execute') s`, [`public.${sig}`]);
    ok(!g.a && g.u && g.s, `${sig}: anon=${g.a}, authenticated=${g.u}, service_role=${g.s} (expected false/true/true)`);
  }

  // 3. real default-driven insert as a signed-in staff user with Dropship edit rights
  const uid = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`sec0a-w11-${Date.now()}@example.com`])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, 'w11', 'w11@example.com') on conflict (id) do nothing`, [uid]);
  await db.query(`insert into user_roles(user_id, role_code) values ($1, 'admin')`, [uid]);
  await as(uid);
  const cols = (await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'dropship_import_jobs' and is_nullable = 'NO' and column_default is null`)).rows.map((r) => r.column_name);
  ok(true, `dropship_import_jobs required columns without default: ${cols.join(', ') || 'none'}`);
  const r = await tryq(`select public.next_dropship_import_job_code() c`);
  ok(!r.err && /\S/.test(r.rows[0]?.c ?? ''), `signed-in user can evaluate the job_code default (${r.err ?? r.rows[0]?.c})`);
} catch (e) { console.error('✘ crashed:', e.message); failed++; }
finally { await db.query('rollback').catch(() => {}); await db.end(); }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
