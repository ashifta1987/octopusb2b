// Phase 0A · SRC-006 — suppliers.verified = true cannot be set by a single user; requires two-person suppliers:approve.
// STAGING ONLY, one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-src006-supplier-verify.test.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const now = () => Math.floor(Date.now() / 1000);
const as = async (uid, aal = 'aal2', role = 'authenticated') => {
  await db.query('reset role');
  const claims = uid
    ? { sub: uid, role, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: now() }] }
    : { role };
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
  await db.query(`set local role ${role}`);
};
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const mkUser = async (tag, role = null) => {
  const email = `sec0a-src006-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SRC006 ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return id;
};

const MIG_BASENAME = fs.readdirSync('supabase/migrations').find((f) => /^20261101000315_.*\.sql$/.test(f));

try {
  await db.query('begin');
  if (MIG_BASENAME && !process.env.SKIP_W5_MIGRATION) {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [MIG_BASENAME])).n;
    if (!applied) {
      await db.query(fs.readFileSync(`supabase/migrations/${MIG_BASENAME}`, 'utf8'));
    }
  }

  const ops1 = await mkUser('ops1', 'operations'); // has suppliers:create, edit, approve
  const ops2 = await mkUser('ops2', 'operations');
  const agent = await mkUser('agent', 'sourcing_agent'); // only suppliers:view

  // ── 1. Direct INSERT/UPDATE with verified = true as single authenticated user must be refused ──
  await as(ops1, 'aal2');
  const dirIns = await tryq(`insert into suppliers(legal_name, country, verified) values ('Direct Verified Co', 'CN', true) returning id`);
  ok(dirIns.err && /SECOND_PERSON_REQUIRED|FORBIDDEN/i.test(dirIns.err), `single user direct INSERT verified=true refused (${dirIns.err ?? 'SUCCEEDED'})`);

  const supRow = await one(`insert into suppliers(legal_name, country, verified) values ('Unverified Factory Ltd', 'CN', false) returning id`);
  const dirUpd = await tryq(`update suppliers set verified = true where id = $1`, [supRow.id]);
  ok(dirUpd.err && /SECOND_PERSON_REQUIRED|FORBIDDEN/i.test(dirUpd.err), `single user direct UPDATE verified=true refused (${dirUpd.err ?? 'SUCCEEDED'})`);

  await owner();
  ok((await one(`select verified from suppliers where id = $1`, [supRow.id])).verified === false, 'supplier remains verified=false after direct attempts');

  // ── 2. Two-person verification workflow ──
  // Sourcing agent (no suppliers:edit/approve) cannot request
  await as(agent, 'aal2');
  const agentReq = await tryq(`select request_supplier_verification($1, 'check docs')`, [supRow.id]);
  ok(agentReq.err && /FORBIDDEN/i.test(agentReq.err), `sourcing_agent cannot request verification (${agentReq.err ?? 'SUCCEEDED'})`);

  // Ops1 requests verification
  await as(ops1, 'aal2');
  const req1 = await tryq(`select request_supplier_verification($1, 'Business licence verified') r`, [supRow.id]);
  ok(!req1.err && req1.rows[0]?.r?.status === 'pending', `ops1 requests supplier verification (${req1.err ?? req1.rows[0]?.r?.status})`);

  // Ops1 cannot self-approve
  const selfApp = await tryq(`select approve_supplier_verification($1, true, 'self approve')`, [supRow.id]);
  ok(selfApp.err && /SECOND_PERSON_REQUIRED|MAKER_CANNOT_APPROVE/i.test(selfApp.err), `ops1 cannot self-approve verification (${selfApp.err ?? 'SUCCEEDED'})`);

  // Ops2 rejects with reason, then Ops1 re-requests and Ops2 approves
  await as(ops2, 'aal2');
  const rej = await tryq(`select approve_supplier_verification($1, false, 'Missing bank doc') r`, [supRow.id]);
  ok(!rej.err && rej.rows[0]?.r?.status === 'rejected', `ops2 can reject verification (${rej.err ?? rej.rows[0]?.r?.status})`);
  await as(ops1, 'aal2');
  const req2 = await tryq(`select request_supplier_verification($1, 'Bank doc attached') r`, [supRow.id]);
  ok(!req2.err, `ops1 re-requests after rejection (${req2.err ?? 'ok'})`);
  await as(ops2, 'aal2');
  const app = await tryq(`select approve_supplier_verification($1, true, 'Docs confirmed') r`, [supRow.id]);
  ok(!app.err && app.rows[0]?.r?.verified === true, `ops2 approves -> supplier verified=true (${app.err ?? JSON.stringify(app.rows[0]?.r)})`);

  // service_role setup still allowed
  await as(null, 'aal1', 'service_role');
  const svcIns = await tryq(`insert into suppliers(legal_name, country, verified) values ('Service Test Sup', 'CN', true) returning id`);
  ok(!svcIns.err, `service_role test insert with verified=true still works (${svcIns.err ?? 'ok'})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-src006-supplier-verify: ${failed} check(s) failed` : '\nsec0a-src006-supplier-verify: all checks passed');
process.exit(failed ? 1 : 0);
