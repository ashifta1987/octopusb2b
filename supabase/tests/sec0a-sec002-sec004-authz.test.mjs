// Phase 0A · SEC-002 (DB) & SEC-004 / SOP-003 (DB) — distributor import bypass, deactivated staff JWT bypass,
// and self-update escalation on public.profiles.
// STAGING ONLY, one rolled-back transaction, acting as users via JWT claims.
// Run: node supabase/tests/sec0a-sec002-sec004-authz.test.mjs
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
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows, rowCount: r.rowCount }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [], rowCount: 0 }; }
};
const mkUser = async (tag, role = null) => {
  const email = `sec0a-w5-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
  await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `SEC0A ${tag}`, email]);
  if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
  return { id, email };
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

  const dist = await mkUser('dist', 'distributor');
  const admin = await mkUser('adm', 'admin');
  const staffEdit = await mkUser('staffadm', 'admin');
  const mgr = await mkUser('mgr', 'account_manager');
  const sup = await mkUser('sup', 'support'); // has assistant:view, NOT assistant:reassign, NOT admin
  const cust = await mkUser('cust');
  const stamp = Date.now().toString(36);
  const srcDiv = (await one(`select division_id_of('SRC') id`)).id;
  const whDiv = (await one(`select division_id_of('3PL') id`)).id;
  await db.query(`insert into division_members(user_id, division_id, role) values ($1, $2, 'staff')`, [mgr.id, srcDiv]);
  await db.query(`insert into division_members(user_id, division_id, role) values ($1, $2, 'staff')`, [admin.id, whDiv]);

  const orgVictim = (await one(`insert into organizations(name, country) values ($1, 'AE') returning id`, [`SEC0A TeamB Org ${stamp}`])).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgVictim, cust.id]);
  const sessVictim = (await one(`insert into assistant_sessions(org_id, title, channel) values ($1, 'Confidential TeamB Session', 'page') returning id`, [orgVictim])).id;
  await db.query(`update profiles set team = 'TeamB', out_of_office = true where id = $1`, [mgr.id]);
  await db.query(`insert into account_managers(org_id, staff_user_id, is_primary, team) values ($1, $2, true, 'TeamB')`, [orgVictim, mgr.id]);
  await db.query(`update profiles set team = 'TeamA', totp_required = true where id = $1`, [sup.id]);

  // ── 1. SEC-002: commit_import_run & submit_import_run must reject distributor actors ──
  const runId = (await one(
    `insert into import_runs(name, status, staging, diff, source) values ($1, 'previewed', $2::jsonb, '{}'::jsonb, '{}'::jsonb) returning id`,
    [
      `SEC0A run ${stamp}`,
      JSON.stringify({
        supplier: { external_id: `CN-SEC0A-${stamp}`, legal_name: `SEC0A Factory ${stamp}`, country: 'CN', status: 'ok', name_variants: [], contacts: [] },
        products: [],
        prices: [],
        images: [],
        review: [],
        errors: [],
      }),
    ],
  )).id;

  await as(null, 'aal1', 'service_role');
  const distCommit = await tryq(`select commit_import_run($1, $2, null)`, [runId, dist.id]);
  ok(distCommit.err && /FORBIDDEN/i.test(distCommit.err), `SEC-002: commit_import_run with distributor p_actor refused (${distCommit.err ?? 'SUCCEEDED'})`);
  await owner();

  // Also test submit_import_run on a committed run as distributor
  const committedRunId = (await one(
    `insert into import_runs(name, status, staging, diff, source) values ($1, 'committed', '{"products":[]}'::jsonb, '{}'::jsonb, '{}'::jsonb) returning id`,
    [`SEC0A committed ${stamp}`],
  )).id;
  await as(dist.id);
  const distSubmit = await tryq(`select submit_import_run($1)`, [committedRunId]);
  ok(distSubmit.err && /FORBIDDEN/i.test(distSubmit.err), `SEC002: submit_import_run by distributor refused (${distSubmit.err ?? 'SUCCEEDED'})`);
  await owner();

  // ── 2. SEC-004 / SOP-003: profiles.active = false immediately blocks RBAC & data access even with valid aal2 JWT ──
  await db.query(`update profiles set active = false where id = $1`, [admin.id]);
  await db.query(`update profiles set active = false where id = $1`, [mgr.id]);
  await as(admin.id, 'aal2');
  const aIsStaff = (await one(`select is_staff() v`)).v;
  const aIsAdmin = (await one(`select is_admin() v`)).v;
  const aCanFin = (await one(`select can('finance', 'approve') v`)).v;
  const aCanOrd = (await one(`select can('orders', 'view') v`)).v;
  const aInDiv = (await one(`select in_division($1) v`, [whDiv])).v;
  const aWhRole = (await one(`select wh_role('FS-01') v`)).v;
  const aWhEdit = (await one(`select warehouse_can_edit() v`)).v;
  const aFinOrAdm = (await one(`select is_company_wide_finance_or_admin() v`)).v;
  const aOrders = (await one(`select count(*)::int n from orders`)).n;
  const aSuppliers = (await one(`select count(*)::int n from suppliers`)).n;
  await owner();
  const aHasPerm = (await one(`select has_permission($1, 'orders', 'view') v`, [admin.id])).v;
  const aUserIsStaff = (await one(`select user_is_staff($1) v`, [admin.id])).v;
  ok(
    aIsStaff === false && aIsAdmin === false && aCanFin === false && aCanOrd === false && aHasPerm === false && aUserIsStaff === false
      && aInDiv === false && aWhRole === null && aWhEdit === false && aFinOrAdm === false && aOrders === 0 && aSuppliers === 0,
    `SEC-004/SOP-003: inactive admin JWT blocked across all DB checks (is_staff=${aIsStaff}, is_admin=${aIsAdmin}, can=${aCanFin}/${aCanOrd}, has_perm=${aHasPerm}, user_is_staff=${aUserIsStaff}, in_div=${aInDiv}, wh_role=${aWhRole}, wh_edit=${aWhEdit}, fin_adm=${aFinOrAdm}, orders=${aOrders}, suppliers=${aSuppliers})`,
  );

  await as(mgr.id, 'aal2');
  const mIsMyCust = (await one(`select is_my_customer($1) v`, [orgVictim])).v;
  const mOrgs = (await one(`select count(*)::int n from organizations where id = $1`, [orgVictim])).n;
  ok(mIsMyCust === false && mOrgs === 0, `SOP-003: inactive account_manager cannot access managed customer (is_my_customer=${mIsMyCust}, orgs=${mOrgs})`);

  // ── 3. SEC-004: profiles BEFORE UPDATE guard prevents self-escalation & protects admin-only fields ──
  await as(sup.id, 'aal2');
  // Baseline: TeamA support cannot see TeamB customer's assistant session (assistant_staff_can)
  const sessBefore = (await one(`select count(*)::int n from assistant_sessions where id = $1`, [sessVictim])).n;
  ok(sessBefore === 0, `baseline: TeamA support cannot see TeamB out-of-office assistant session (${sessBefore})`);

  // Attempt to spoof team -> TeamB
  const spoofTeam = await tryq(`update profiles set team = 'TeamB' where id = $1`, [sup.id]);
  const sessAfter = (await one(`select count(*)::int n from assistant_sessions where id = $1`, [sessVictim])).n;
  ok(spoofTeam.err && /FORBIDDEN/i.test(spoofTeam.err) && sessAfter === 0,
    `SEC-004: support staff cannot self-update profiles.team to spoof another team (${spoofTeam.err ?? `SUCCEEDED, sessions=${sessAfter}`})`);

  // Attempt to flip active, totp_required, office, email, out_of_office, invited_by on own profile
  const spoofActive = await tryq(`update profiles set active = false where id = $1`, [sup.id]);
  const spoofTotp = await tryq(`update profiles set totp_required = false where id = $1`, [sup.id]);
  const spoofOffice = await tryq(`update profiles set office = 'HQ' where id = $1`, [sup.id]);
  const spoofEmail = await tryq(`update profiles set email = 'evil@octopusb2b.com' where id = $1`, [sup.id]);
  const spoofOoo = await tryq(`update profiles set out_of_office = true where id = $1`, [sup.id]);
  ok(
    [spoofActive, spoofTotp, spoofOffice, spoofEmail, spoofOoo].every((r) => r.err && /FORBIDDEN/i.test(r.err)),
    `SEC-004: direct self-update of active/totp_required/office/email/out_of_office refused (${[spoofActive, spoofTotp, spoofOffice, spoofEmail, spoofOoo].map((r) => r.err?.slice(0, 30) ?? 'OK').join(' | ')})`,
  );

  // Deactivated user cannot self-reactivate!
  await as(admin.id, 'aal2');
  const selfReactivate = await tryq(`update profiles set active = true where id = $1`, [admin.id]);
  ok(selfReactivate.err && /FORBIDDEN/i.test(selfReactivate.err), `SEC-004: deactivated admin cannot self-reactivate (${selfReactivate.err ?? 'SUCCEEDED'})`);

  // Customer self-update of protected fields refused; full_name & phone allowed
  await as(cust.id, 'aal1');
  const custActive = await tryq(`update profiles set active = false where id = $1`, [cust.id]);
  const custName = await tryq(`update profiles set full_name = 'Updated Buyer', phone = '+971500000001' where id = $1`, [cust.id]);
  ok(custActive.err && /FORBIDDEN/i.test(custActive.err) && !custName.err,
    `SEC-004: customer cannot alter active (${custActive.err ?? 'OK'}), but can update full_name/phone (${custName.err ?? 'ok'})`);

  // Staff legitimate self-actions: full_name, last_workspace, set_out_of_office() still work
  await as(sup.id, 'aal2');
  const staffName = await tryq(`update profiles set full_name = 'Updated Support', last_workspace = 'support' where id = $1`, [sup.id]);
  const staffOoo = await tryq(`select set_out_of_office(true)`);
  ok(!staffName.err && !staffOoo.err, `legitimate staff profile update & set_out_of_office still work (${staffName.err ?? 'ok'} | ${staffOoo.err ?? 'ok'})`);

  // Staff admin (staff:edit) can still reactivate another staff member
  await as(staffEdit.id, 'aal2');
  const admReactivate = await tryq(`update profiles set active = true where id = $1`, [admin.id]);
  ok(!admReactivate.err, `staff:edit admin can reactivate another staff member (${admReactivate.err ?? 'ok'})`);
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nsec0a-sec002-sec004-authz: ${failed} check(s) failed` : '\nsec0a-sec002-sec004-authz: all checks passed');
process.exit(failed ? 1 : 0);
