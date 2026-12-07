// Pricing v2 · Migration 336 (PV2-Fix) — Regression tests for:
//   1. _pricing_apply_payload effective_timezone validation in draft create/update RPCs
//   2. pricing_calculations & revenue_leakage_findings FK ON DELETE SET NULL vs immutability triggers
//
// STAGING ONLY, strictly inside one rolled-back transaction, zero commercial values.
// Before-state (expects failure): PV2_NO_MIGRATION=1 node supabase/tests/pv2-fixes.test.mjs
// After-state  (expects pass):    node supabase/tests/pv2-fixes.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}`);
  if (!cond) failed++;
};
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const as = async (uid, { aal = 'aal2', amrMethod = 'totp', amrAgeSec = 0 } = {}) => {
  const ts = Math.floor(Date.now() / 1000) - amrAgeSec;
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: uid,
      role: 'authenticated',
      aal,
      amr: amrMethod ? [{ method: amrMethod, timestamp: ts }] : [],
    }),
  ]);
  await db.query('set local role authenticated');
};
const tryq = async (q, p) => {
  await db.query('savepoint sp_pv2_fix');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_pv2_fix');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_pv2_fix');
    return { err: e.message, rows: [] };
  }
};

function resolveMigrationPath(file) {
  for (const dir of ['supabase/migrations', 'docs/pricing-v2/wip']) {
    const p = path.resolve(dir, file);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Migration file not found: ${file}`);
}

const TARGET_MIG = '20261101000336_pv2_fixes.sql';

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [TARGET_MIG])).n;
    if (!applied) {
      const p = resolveMigrationPath(TARGET_MIG);
      await db.query(fs.readFileSync(p, 'utf8'));
      console.log(`  (loaded ${TARGET_MIG} inside transaction)`);
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 336)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2fix-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email, active) values ($1, $2, $3, true) on conflict (id) do update set active = true`, [
      id,
      `PV2 Fix ${tag}`,
      email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const finA = await mkUser('fina', 'finance');
  const custA = await mkUser('custa');

  // ── 1. _pricing_apply_payload: effective_timezone in draft create/update ──
  await as(finA);
  const validCreate = await tryq(
    `select public.pricing_create_draft('service_rate_versions', $1::jsonb, $2, 'valid tz', false) id`,
    [JSON.stringify({ service_code: 'qc', rate_status: 'UNSET', effective_timezone: 'Asia/Dubai' }), `tz-ok-${stamp}`],
  );
  let draftRow = null;
  if (!validCreate.err) {
    await owner();
    draftRow = await one(`select id, effective_timezone from public.service_rate_versions where id = $1`, [validCreate.rows[0].id]);
    await as(finA);
  }
  ok(!validCreate.err && draftRow?.effective_timezone === 'Asia/Dubai',
    `pricing_create_draft accepts valid IANA timezone in payload (err=${validCreate.err ?? 'none'}, tz=${draftRow?.effective_timezone})`);

  const validUpdate = validCreate.err
    ? { err: validCreate.err }
    : await tryq(
        `select public.pricing_update_draft('service_rate_versions', $1, $2::jsonb, 'update tz') r`,
        [validCreate.rows[0].id, JSON.stringify({ effective_timezone: 'America/New_York' })],
      );
  let updatedRow = null;
  if (!validUpdate.err) {
    await owner();
    updatedRow = await one(`select effective_timezone from public.service_rate_versions where id = $1`, [validCreate.rows[0].id]);
    await as(finA);
  }
  ok(!validUpdate.err && updatedRow?.effective_timezone === 'America/New_York',
    `pricing_update_draft updates valid IANA timezone in payload (err=${validUpdate.err ?? 'none'}, tz=${updatedRow?.effective_timezone})`);

  const invalidCreate = await tryq(
    `select public.pricing_create_draft('service_rate_versions', $1::jsonb, $2, 'bad tz', false) id`,
    [JSON.stringify({ service_code: 'qc', rate_status: 'UNSET', effective_timezone: 'Mars/Olympus' }), `tz-bad-${stamp}`],
  );
  ok(Boolean(invalidCreate.err) && /INVALID_TIMEZONE/i.test(invalidCreate.err) && !/operator does not exist/i.test(invalidCreate.err),
    `invalid IANA timezone rejected with INVALID_TIMEZONE (got: ${invalidCreate.err})`);

  const invalidUpdate = validCreate.err
    ? { err: validCreate.err }
    : await tryq(
        `select public.pricing_update_draft('service_rate_versions', $1, $2::jsonb, 'bad tz update') r`,
        [validCreate.rows[0].id, JSON.stringify({ effective_timezone: 'Not/A_Zone' })],
      );
  ok(Boolean(invalidUpdate.err) && /INVALID_TIMEZONE/i.test(invalidUpdate.err),
    `pricing_update_draft rejects invalid IANA timezone with INVALID_TIMEZONE (got: ${invalidUpdate.err})`);

  const defaultCreate = await tryq(
    `select public.pricing_create_draft('service_rate_versions', null, $1, 'default tz', false) id`,
    [`tz-null-${stamp}`],
  );
  const explicitNullCreate = await tryq(
    `select public.pricing_create_draft('service_rate_versions', '{"effective_timezone": null}'::jsonb, $1, 'explicit null tz', false) id`,
    [`tz-json-null-${stamp}`],
  );
  let defaultRow = null;
  let explicitNullRow = null;
  if (!defaultCreate.err) {
    await owner();
    defaultRow = await one(`select effective_timezone from public.service_rate_versions where id = $1`, [defaultCreate.rows[0].id]);
  }
  if (!explicitNullCreate.err) {
    await owner();
    explicitNullRow = await one(`select effective_timezone from public.service_rate_versions where id = $1`, [explicitNullCreate.rows[0].id]);
  }
  ok(!defaultCreate.err && defaultRow?.effective_timezone === 'UTC' && !explicitNullCreate.err && explicitNullRow?.effective_timezone === 'UTC',
    `NULL/omitted and explicit JSON null effective_timezone keep default UTC (omitted=${defaultRow?.effective_timezone}, json_null=${explicitNullRow?.effective_timezone})`);

  // Verify ACL preserved on _pricing_apply_payload
  await owner();
  const aclCheck = await one(`
    select
      not has_function_privilege('public', 'public._pricing_apply_payload(text, uuid, jsonb)', 'execute') as no_pub,
      not has_function_privilege('anon', 'public._pricing_apply_payload(text, uuid, jsonb)', 'execute') as no_anon,
      not has_function_privilege('authenticated', 'public._pricing_apply_payload(text, uuid, jsonb)', 'execute') as no_auth,
      has_function_privilege('service_role', 'public._pricing_apply_payload(text, uuid, jsonb)', 'execute') as yes_svc
  `);
  ok(aclCheck.no_pub && aclCheck.no_anon && aclCheck.no_auth && aclCheck.yes_svc,
    'M278 ACL preserved on _pricing_apply_payload (service_role only)');

  // ── 2a. pricing_calculations: org delete sets org_id = NULL while immutability holds ──
  const orgCalc = (
    await one(
      `insert into public.organizations (name, country, kyc_status, is_seed)
       values ($1, 'AE', 'verified', false) returning id`,
      [`pv2fix-calc-${stamp}`],
    )
  ).id;
  await db.query(`insert into public.org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [orgCalc, custA]);

  await as(custA, { aal: 'aal1' });
  const calcRes = (
    await one(
      `select public.pricing_customer_quote($1::jsonb) r`,
      [JSON.stringify({ calc_type: 'event', org_id: orgCalc, service_code: 'certification', currency: 'USD', persist: true })],
    )
  ).r;
  const calcId = calcRes.calculation_id;
  const targetId = (await one(`select gen_random_uuid() id`)).id;
  const freezeRes = (await one(`select public.pricing_freeze_from_calculation($1, 'quote', $2) r`, [calcId, targetId])).r;
  const reacceptRes = (await one(`select public.pricing_reaccept_quote_freeze('quote', $1, $2) r`, [targetId, calcId])).r;
  ok(Boolean(calcId) && freezeRes.ok === true && reacceptRes.ok === true, 'saved pricing_calculations + freeze + acceptance created');

  await owner();
  const calcBefore = await one(`select * from public.pricing_calculations where id = $1`, [calcId]);

  // Direct updates/deletes must still fail BEFORE org delete (including setting org_id = NULL directly!)
  const updTotalBefore = await tryq(`update public.pricing_calculations set total_minor = 999 where id = $1`, [calcId]);
  const updLinesBefore = await tryq(`update public.pricing_calculations set lines = '[]'::jsonb where id = $1`, [calcId]);
  const updHashBefore = await tryq(`update public.pricing_calculations set output_hash = 'tampered' where id = $1`, [calcId]);
  const updOrgNullDirect = await tryq(`update public.pricing_calculations set org_id = null where id = $1`, [calcId]);
  const delCalcBefore = await tryq(`delete from public.pricing_calculations where id = $1`, [calcId]);
  ok(
    /PRICING_CALCULATION_IMMUTABLE/.test(updTotalBefore.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(updLinesBefore.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(updHashBefore.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(updOrgNullDirect.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(delCalcBefore.err ?? ''),
    'direct UPDATE (any column incl. org_id=NULL while org exists) and DELETE on pricing_calculations raise PRICING_CALCULATION_IMMUTABLE',
  );

  // Deleting the synthetic organization MUST succeed via ON DELETE SET NULL
  const delOrgCalc = await tryq(`delete from public.organizations where id = $1`, [orgCalc]);
  const calcAfter = await one(`select * from public.pricing_calculations where id = $1`, [calcId]);
  const freezeAfter = await one(`select id, calculation_id from public.pricing_quote_freezes where id = $1`, [freezeRes.freeze_id]);
  const acceptAfter = await one(`select count(*)::int n from public.pricing_quote_acceptances where freeze_id = $1`, [freezeRes.freeze_id]);
  ok(
    !delOrgCalc.err &&
      calcAfter &&
      calcAfter.org_id === null &&
      JSON.stringify(calcAfter.inputs) === JSON.stringify(calcBefore.inputs) &&
      JSON.stringify(calcAfter.lines) === JSON.stringify(calcBefore.lines) &&
      calcAfter.inputs_hash === calcBefore.inputs_hash &&
      calcAfter.scope_hash === calcBefore.scope_hash &&
      calcAfter.output_hash === calcBefore.output_hash &&
      freezeAfter?.calculation_id === calcId &&
      acceptAfter?.n === 2,
    `deleting org with saved pricing_calculations succeeds (err=${delOrgCalc.err ?? 'none'}), sets org_id=NULL, preserves payload/hashes/freezes/acceptances`,
  );

  // Direct updates/deletes AFTER org delete must STILL raise PRICING_CALCULATION_IMMUTABLE
  const updAfterOrgDel = await tryq(`update public.pricing_calculations set total_minor = 1 where id = $1`, [calcId]);
  const updOrgAfterDel = await tryq(`update public.pricing_calculations set org_id = null where id = $1`, [calcId]);
  const delAfterOrgDel = await tryq(`delete from public.pricing_calculations where id = $1`, [calcId]);
  ok(
    /PRICING_CALCULATION_IMMUTABLE/.test(updAfterOrgDel.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(updOrgAfterDel.err ?? '') &&
      /PRICING_CALCULATION_IMMUTABLE/.test(delAfterOrgDel.err ?? ''),
    'after org deletion, direct UPDATE and DELETE on orphaned pricing_calculations still raise PRICING_CALCULATION_IMMUTABLE',
  );

  // ── 2b. revenue_leakage_findings: org delete sets org_id = NULL while immutability & dismissal hold ──
  const orgLeak = (
    await one(
      `insert into public.organizations (name, country, kyc_status, is_seed)
       values ($1, 'AE', 'verified', false) returning id`,
      [`pv2fix-leak-${stamp}`],
    )
  ).id;
  const runId = (
    await one(
      `insert into public.revenue_leakage_runs (trigger_source, status, finding_count, scoped_org_id)
       values ('manual', 'findings_found', 1, $1) returning id`,
      [orgLeak],
    )
  ).id;
  const findingId = (
    await one(
      `insert into public.revenue_leakage_findings (run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id, summary)
       values ($1, $2, 'completed_without_billing', 'medium', 'SRC', $3, 'service_request', $4, 'Synthetic fix test finding')
       returning id`,
      [runId, `fix-key-${stamp}`, orgLeak, targetId],
    )
  ).id;

  const updFindingDirect = await tryq(`update public.revenue_leakage_findings set summary = 'tamper' where id = $1`, [findingId]);
  const updFindingOrgNullDirect = await tryq(`update public.revenue_leakage_findings set org_id = null where id = $1`, [findingId]);
  const delFindingDirect = await tryq(`delete from public.revenue_leakage_findings where id = $1`, [findingId]);
  ok(
    /REVENUE_LEAKAGE_IMMUTABLE/.test(updFindingDirect.err ?? '') &&
      /REVENUE_LEAKAGE_IMMUTABLE/.test(updFindingOrgNullDirect.err ?? '') &&
      /REVENUE_LEAKAGE_FINDINGS_NO_DELETE/.test(delFindingDirect.err ?? ''),
    'direct UPDATE (incl. org_id=NULL while org exists) and DELETE on revenue_leakage_findings rejected',
  );

  const delOrgLeak = await tryq(`delete from public.organizations where id = $1`, [orgLeak]);
  const runAfter = await one(`select scoped_org_id from public.revenue_leakage_runs where id = $1`, [runId]);
  const findingAfter = await one(`select org_id, finding_key, summary, status from public.revenue_leakage_findings where id = $1`, [findingId]);
  ok(
    !delOrgLeak.err &&
      runAfter?.scoped_org_id === null &&
      findingAfter?.org_id === null &&
      findingAfter?.finding_key === `fix-key-${stamp}` &&
      findingAfter?.summary === 'Synthetic fix test finding',
    `deleting org with revenue_leakage_findings succeeds (err=${delOrgLeak.err ?? 'none'}), sets org_id=NULL and preserves finding`,
  );

  await as(finA);
  const dismissRes = await tryq(`select public.dismiss_revenue_leakage_finding($1, 'Verified synthetic test dismissal') r`, [findingId]);
  ok(!dismissRes.err && dismissRes.rows[0]?.r?.status === 'dismissed',
    `dismiss_revenue_leakage_finding still works after org deletion (err=${dismissRes.err ?? 'none'})`);

  await owner();
  const guardAcl = await one(`
    select
      not has_function_privilege('authenticated', 'public.guard_pricing_calculations()', 'execute') as calc_no_auth,
      has_function_privilege('service_role', 'public.guard_pricing_calculations()', 'execute') as calc_yes_svc,
      not has_function_privilege('authenticated', 'public.guard_revenue_leakage_findings_immutable()', 'execute') as leak_no_auth,
      has_function_privilege('service_role', 'public.guard_revenue_leakage_findings_immutable()', 'execute') as leak_yes_svc
  `);
  ok(guardAcl.calc_no_auth && guardAcl.calc_yes_svc && guardAcl.leak_no_auth && guardAcl.leak_yes_svc,
    'M278 ACL preserved on guard_pricing_calculations and guard_revenue_leakage_findings_immutable');
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(`\n${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`}`);
process.exit(failed === 0 ? 0 : 1);
