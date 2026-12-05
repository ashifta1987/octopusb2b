// Fee versions for a one-person team (migration 301) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - proposing identical values twice is refused, naming the waiting version (and its id for the link);
//  - the proposer can replace (supersede) or withdraw their own pending proposal; nobody else can withdraw it;
//  - a non-owner can never approve their own proposal — not by activate_fee_version, not by the owner override;
//  - the owner can activate their own proposal only by explicitly invoking the override with a typed reason; it is recorded
//    as owner_override on the row and as 'fee_version.override_approval' in the audit log (a normal approval: second_person /
//    'fee_version.activated');
//  - once a version is active the "No active processing fee schedule" publish blocker clears;
//  - bulk close: own proposals withdrawn, others' rejected, each reported.
// Run: node --env-file=.env.staging supabase/tests/fee-owner-override.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]); await db.query('set local role authenticated'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000301_fee_owner_override.sql';
const propose = (first, extra, supersede = null) => `select propose_fee_version(${first}, ${extra}, 0, 0, 0, 'test', null, null, null, null, ${supersede ? `'${supersede}'` : 'null'}) id`;

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) { await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8')); console.log('  (301 applied inside this transaction)'); }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`fee-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `Fee ${tag}`, `fee-${tag}@test.local`]);
    await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  // a clean slate inside the transaction: no active / pending versions (rolled back at the end)
  await db.query(`alter table fee_versions disable trigger trg_guard_fee_versions`);
  await db.query(`update fee_versions set status = 'superseded', superseded_at = now() where status = 'active'`);
  await db.query(`update fee_versions set status = 'rejected' where status = 'pending_approval'`);
  await db.query(`alter table fee_versions enable trigger trg_guard_fee_versions`);
  const ownerU = await mkUser('owner', 'admin');
  const fin = await mkUser('finance', 'finance');

  // duplicate prevention
  await as(fin);
  const v1 = (await one(propose(50, 0))).id;
  const dup = await tryq(propose(50, 0));
  ok(/DUPLICATE_PENDING: An identical proposal \(version \d+\) is already waiting/.test(dup.err ?? '') && dup.err.includes(v1),
    `identical values twice → refused, naming the waiting version and its id ("${(dup.err ?? '').slice(0, 110)}…")`);

  // supersede / withdraw own
  const v2 = (await one(propose(60, 10, v1))).id;
  await owner();
  const st1 = await one(`select status from fee_versions where id = $1`, [v1]);
  ok(st1.status === 'withdrawn', 'the proposer replaces their pending proposal with new values: the old one is withdrawn (kept as history)');
  await as(ownerU);
  const notMine = await tryq(`select withdraw_fee_version($1, 'x')`, [v2]);
  ok(/NOT_YOURS/.test(notMine.err ?? ''), 'nobody else can withdraw a proposal (they reject it instead)');

  // a non-owner never approves their own
  await as(fin);
  const selfAct = await tryq(`select activate_fee_version($1, null)`, [v2]);
  const selfOverride = await tryq(`select approve_fee_version_as_owner($1, 'I am the only one here today', true)`, [v2]);
  ok(/TWO_PERSON_REQUIRED/.test(selfAct.err ?? '') && /FORBIDDEN/.test(selfOverride.err ?? ''), 'a Finance approver can’t approve their own proposal — not normally, not by the owner override');

  // the owner's own proposal: override needs the explicit invocation and a reason
  await as(ownerU);
  const v3 = (await one(propose(50, 0))).id;
  const plain = await tryq(`select activate_fee_version($1, null)`, [v3]);
  const noAck = await tryq(`select approve_fee_version_as_owner($1, 'Only active user on the team', false)`, [v3]);
  const noReason = await tryq(`select approve_fee_version_as_owner($1, 'ok', true)`, [v3]);
  ok(/TWO_PERSON_REQUIRED/.test(plain.err ?? '') && /OVERRIDE_NOT_INVOKED/.test(noAck.err ?? '') && /REASON_REQUIRED/.test(noReason.err ?? ''),
    'the owner’s own proposal: normal approval still refused; the override needs the explicit invocation and a typed reason');
  await owner();
  const blockedBefore = await one(`select get_dropship_publish_checklist(p.id)::text c from dropship_products p order by p.created_at limit 1`);
  await as(ownerU);
  const ov = (await one(`select approve_fee_version_as_owner($1, 'Only active user on the team; no second approver exists yet', true) r`, [v3])).r;
  await owner();
  const row = await one(`select status, approval_kind, override_reason, approved_by = proposed_by self from fee_versions where id = $1`, [v3]);
  const aud = await one(`select action, details from audit_log where entity_id = $1 and action in ('fee_version.override_approval', 'fee_version.activated')`, [v3]);
  ok(ov.approval_kind === 'owner_override' && row.status === 'active' && row.approval_kind === 'owner_override' && row.self && /no second approver/.test(row.override_reason),
    `owner override: active, recorded on the row as owner_override with the reason (other approvers available: ${ov.other_approvers})`);
  ok(aud && aud.action === 'fee_version.override_approval' && aud.details?.approval_kind === 'owner_override',
    `audit log: "${aud?.action}" — distinct from a normal approval ("fee_version.activated")`);
  const blockedAfter = await one(`select get_dropship_publish_checklist(p.id)::text c from dropship_products p order by p.created_at limit 1`);
  // 307: the fee schedule is no longer a publish check (Warehousing); orders refuse with NO_FEE_VERSION instead
  ok(!/processing fee schedule/i.test(blockedBefore.c) && !/processing fee schedule/i.test(blockedAfter.c),
    'the fee schedule is not a publish blocker before or after activation (307)');

  // a normal second-person approval stays distinguishable
  await as(ownerU);
  await db.query(`select activate_fee_version($1, null)`, [v2]);
  await owner();
  const r2 = await one(`select approval_kind, override_reason from fee_versions where id = $1`, [v2]);
  const a2 = await one(`select action from audit_log where entity_id = $1 and action in ('fee_version.override_approval', 'fee_version.activated')`, [v2]);
  ok(r2.approval_kind === 'second_person' && r2.override_reason === null && a2.action === 'fee_version.activated', 'a normal approval is recorded as second_person / fee_version.activated');
  const forged = await tryq(`update fee_versions set approval_kind = 'owner_override', override_reason = null where id = $1`, [v2]);
  ok(Boolean(forged.err), 'an override can’t be faked or erased afterwards (the row is locked once active)');

  // bulk close
  await as(fin);
  const b1 = (await one(propose(70, 0))).id;
  await as(ownerU);
  const b2 = (await one(propose(80, 0))).id;
  const bulk = (await one(`select close_fee_versions_bulk($1::uuid[], 'duplicates from retries') r`, [[b1, b2]])).r;
  ok(bulk.find((x) => x.id === b1)?.result === 'rejected' && bulk.find((x) => x.id === b2)?.result === 'withdrawn', `bulk close: ${bulk.map((x) => `v${x.version} ${x.result}`).join(', ')}`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nfee-owner-override: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
