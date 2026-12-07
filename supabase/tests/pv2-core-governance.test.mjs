// Pricing v2 · W1 (PV2-Core) — Migrations 324, 325, 326 DB checks.
// STAGING ONLY, everything inside one rolled-back transaction, transient non-commercial numbers only.
// Run: node supabase/tests/pv2-core-governance.test.mjs
// Optional: PV2_NO_MIGRATION=1 node supabase/tests/pv2-core-governance.test.mjs (expects failure before 324-326)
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
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
};
const asAnon = async () => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'anon' })]);
  await db.query('set local role anon');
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
  await db.query('savepoint sp_pv2');
  try {
    const r = await db.query(q, p);
    await db.query('release savepoint sp_pv2');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint sp_pv2');
    return { err: e.message, rows: [] };
  }
};

function resolveMigrationPath(file) {
  const prod = path.resolve('supabase/migrations', file);
  if (fs.existsSync(prod)) return prod;
  const wip = path.resolve('docs/pricing-v2/wip', file);
  if (fs.existsSync(wip)) return wip;
  throw new Error(`Migration file not found in supabase/migrations or wip: ${file}`);
}

const MIG_FILES = [
  '20261101000324_pv2_status_governance.sql',
  '20261101000325_pv2_readiness_registry.sql',
  '20261101000326_pv2_department_switches.sql',
];

const FORBIDDEN_VALUE_KEYS = new Set([
  'amount_minor',
  'amount_cents',
  'unit_price_cents',
  'rate_bp',
  'rate_bps',
  'price_cents',
  'from_cents',
  'fee_bp',
  'base_cents',
  'min_cpc_cents',
  'pick_pack_first_cents',
  'pick_pack_extra_cents',
  'sourcing_commission_bp',
  'ds_markup_bp',
]);

function assertNoValueColumns(obj, label) {
  const found = [];
  const walk = (v, p = '') => {
    if (Array.isArray(v)) {
      v.forEach((x, idx) => walk(x, `${p}[${idx}]`));
    } else if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (FORBIDDEN_VALUE_KEYS.has(k)) found.push(`${p}.${k}`);
        walk(val, p ? `${p}.${k}` : k);
      }
    }
  };
  walk(obj);
  ok(found.length === 0, `${label}: zero rate-value columns returned${found.length ? ' — FOUND: ' + found.join(', ') : ''}`);
}

try {
  await db.query('begin');

  if (process.env.PV2_NO_MIGRATION !== '1') {
    for (const f of MIG_FILES) {
      const applied = (await one(`select count(*)::int n from public._migrations where name = $1`, [f])).n;
      if (!applied) {
        const p = resolveMigrationPath(f);
        await db.query(fs.readFileSync(p, 'utf8'));
        console.log(`  (loaded ${f} inside transaction)`);
      }
    }
  } else {
    console.log('  (PV2_NO_MIGRATION=1: running without loading 324–326)');
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mkUser = async (tag, role = null) => {
    const email = `pv2-${tag}-${stamp}@test.local`;
    const id = (
      await one(
        `insert into auth.users(id, email, aud, role, instance_id)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
         returning id`,
        [email],
      )
    ).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [
      id,
      `PV2 ${tag}`,
      email,
    ]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };

  const adminU = await mkUser('admin', 'admin');
  const finA = await mkUser('finA', 'finance');
  const finB = await mkUser('finB', 'finance');
  const supportU = await mkUser('support', 'support');
  const custU = await mkUser('cust');

  // ── 1. Enum & Classification & Negative Checks ──
  const enumLabels = (await all(`select e.enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='pricing_rate_status' order by e.enumsortorder`)).map((r) => r.enumlabel);
  const expectedEnum = ['UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED', 'FIXED', 'USAGE', 'PERCENTAGE', 'TIERED', 'PASS_THROUGH', 'INTERNAL_COST'];
  ok(
    JSON.stringify(enumLabels) === JSON.stringify(expectedEnum) && !enumLabels.includes('FREE'),
    `pricing_rate_status has exact 10 states and no FREE enum member (${enumLabels.join(',')})`,
  );

  const cls = await one(`
    select
      public.pricing_classify(null, null) as c_null_null,
      public.pricing_classify(null, 'UNSET') as c_null_unset,
      public.pricing_classify(null, 'FIXED') as c_null_fixed,
      public.pricing_classify(0, 'FIXED') as c_zero_fixed,
      public.pricing_classify(0, 'USAGE') as c_zero_usage,
      public.pricing_classify(0, null) as c_zero_null,
      public.pricing_classify(250, 'FIXED') as c_pos_fixed,
      public.pricing_classify(250, null) as c_pos_null,
      public.pricing_classify(null, 'QUOTE_REQUIRED') as c_qr,
      public.pricing_classify(null, 'DISABLED') as c_dis,
      public.pricing_classify(null, 'INCLUDED') as c_inc,
      public.pricing_classify(null, 'INTERNAL_COST') as c_int
  `);
  ok(
    cls.c_null_null === 'UNSET' &&
      cls.c_null_unset === 'UNSET' &&
      cls.c_null_fixed === 'UNSET' &&
      cls.c_zero_fixed === 'FREE' &&
      cls.c_zero_usage === 'FREE' &&
      cls.c_zero_null === 'FREE' &&
      cls.c_pos_fixed === 'CHARGEABLE' &&
      cls.c_pos_null === 'CHARGEABLE' &&
      cls.c_qr === 'QUOTE_REQUIRED' &&
      cls.c_dis === 'DISABLED' &&
      cls.c_inc === 'INCLUDED' &&
      cls.c_int === 'INTERNAL_COST',
    'pricing_classify handles NULL->UNSET, 0->FREE, >0->CHARGEABLE, and special statuses accurately',
  );

  const negClassify = await tryq(`select public.pricing_classify(-1, 'FIXED')`);
  ok(Boolean(negClassify.err) && /INVALID_RATE_VALUE/.test(negClassify.err), 'pricing_classify rejects negative value');

  const shapeCheck = await one(`
    select
      public.pricing_rate_shape_valid('UNSET', null, null, null, null, null, false) as ok_unset,
      public.pricing_rate_shape_valid('UNSET', 0, null, 'USD', null, null, false) as bad_unset_val,
      public.pricing_rate_shape_valid('FIXED', 0, null, 'USD', null, null, true) as ok_free,
      public.pricing_rate_shape_valid('FIXED', null, null, 'USD', null, null, false) as bad_fixed_null,
      public.pricing_rate_shape_valid('FIXED', -5, null, 'USD', null, null, false) as bad_fixed_neg,
      public.pricing_rate_shape_valid('PERCENTAGE', null, 150, null, null, null, false) as ok_pct,
      public.pricing_rate_shape_valid('PERCENTAGE', null, null, null, null, null, false) as bad_pct_null,
      public.pricing_rate_shape_valid('INTERNAL_COST', 100, null, 'USD', null, null, true) as bad_int_pub,
      public.pricing_rate_shape_valid('INTERNAL_COST', 100, null, 'USD', null, null, false) as ok_int_unpub
  `);
  ok(
    shapeCheck.ok_unset &&
      !shapeCheck.bad_unset_val &&
      shapeCheck.ok_free &&
      !shapeCheck.bad_fixed_null &&
      !shapeCheck.bad_fixed_neg &&
      shapeCheck.ok_pct &&
      !shapeCheck.bad_pct_null &&
      !shapeCheck.bad_int_pub &&
      shapeCheck.ok_int_unpub,
    'pricing_rate_shape_valid enforces §2.1 CHECK invariants',
  );

  const authExec = await one(`
    select
      has_function_privilege('authenticated', 'public.pricing_classify(bigint, public.pricing_rate_status)', 'execute') as a_cls,
      has_function_privilege('authenticated', 'public.pricing_round_half_up(numeric)', 'execute') as a_rnd1,
      has_function_privilege('authenticated', 'public.pricing_round_half_up(numeric, text)', 'execute') as a_rnd2,
      has_function_privilege('anon', 'public.pricing_classify(bigint, public.pricing_rate_status)', 'execute') as anon_cls,
      has_function_privilege('authenticated', 'public.pricing_activate_scheduled_versions(timestamptz)', 'execute') as auth_job
  `);
  ok(
    authExec.a_cls && authExec.a_rnd1 && authExec.a_rnd2 && !authExec.anon_cls && !authExec.auth_job,
    'M278/M321 grants: authenticated can run pure helpers (CHECK/DEFAULT safe), anon & scheduled job closed',
  );

  // ── 2. Half-up rounding & money precision helpers ──
  const rnd = await one(`
    select
      public.pricing_round_half_up(0.5) as r05,
      public.pricing_round_half_up(0.49999999) as r49,
      public.pricing_round_half_up(1.5) as r15,
      public.pricing_round_half_up(2.5) as r25,
      public.pricing_round_half_up(-0.5) as rm05,
      public.pricing_round_half_up(-1.5) as rm15,
      public.pricing_round_half_up(2.5, 'USD') as r_usd,
      public.pricing_round_half_up(2.5, 'KWD') as r_kwd,
      public.pricing_round_half_up(2.5, 'JPY') as r_jpy,
      public.pricing_major_to_minor(12.345, 'USD') as m2m_usd,
      public.pricing_major_to_minor(12.345, 'KWD') as m2m_kwd,
      public.pricing_major_to_minor(12.5, 'JPY') as m2m_jpy,
      public.pricing_minor_to_major(12345, 'KWD') as m2maj_kwd,
      public.pricing_apply_bp(1005, 50, 'USD') as bp_half_down,
      public.pricing_apply_bp(100, 50, 'USD') as bp_half_up,
      public.pricing_convert_minor_intermediate(100, 'USD', 'JPY', 150)::numeric(12,2) as fx_jpy
  `);
  ok(
    Number(rnd.r05) === 1 &&
      Number(rnd.r49) === 0 &&
      Number(rnd.r15) === 2 &&
      Number(rnd.r25) === 3 &&
      Number(rnd.rm05) === -1 &&
      Number(rnd.rm15) === -2 &&
      Number(rnd.r_usd) === 3 &&
      Number(rnd.r_kwd) === 3 &&
      Number(rnd.r_jpy) === 3 &&
      Number(rnd.m2m_usd) === 1235 &&
      Number(rnd.m2m_kwd) === 12345 &&
      Number(rnd.m2m_jpy) === 13 &&
      Number(rnd.m2maj_kwd) === 12.345 &&
      Number(rnd.bp_half_down) === 5 &&
      Number(rnd.bp_half_up) === 1 &&
      Number(rnd.fx_jpy) === 150,
    'pricing_round_half_up boundaries and currency precision helpers behave accurately',
  );

  // ── 3. Version Governance Lifecycle ──
  // Negative commercial field rejected by CHECK
  await as(finA);
  const negVer = await tryq(`select public.pricing_create_draft('commercial_rule_versions', '{"sourcing_commission_bp": -10}'::jsonb)`);
  ok(Boolean(negVer.err) && /check/i.test(negVer.err), 'negative value in commercial_rule_versions rejected by DB CHECK');

  // INTERNAL_COST cannot be published
  const intPub = await tryq(`select public.pricing_create_draft('commercial_rule_versions', '{"rate_status": "INTERNAL_COST"}'::jsonb, 'default', 'internal', true)`);
  ok(Boolean(intPub.err), 'INTERNAL_COST cannot be created as published');

  // Step-up required: stale totp refused
  await as(finA, { aal: 'aal2', amrMethod: 'password' });
  const noStepUp = await tryq(`select public.pricing_create_draft('commercial_rule_versions', '{"sourcing_commission_bp": 250}'::jsonb)`);
  ok(Boolean(noStepUp.err) && /STEP_UP_REQUIRED/.test(noStepUp.err), 'step-up required on pricing_create_draft');

  // Finance A creates v1 draft with fresh 2FA
  await as(finA);
  const v1 = (
    await one(
      `select public.pricing_create_draft('commercial_rule_versions', '{"rate_status": "PERCENTAGE", "sourcing_commission_bp": 250, "ds_markup_bp": 0}'::jsonb, 'default', '=HYPERLINK("bad")') id`,
    )
  ).id;
  await owner();
  const v1Row = await one(`select version, status, published, pool_markup_bp, late_fee_enabled from public.commercial_rule_versions where id = $1`, [v1]);
  ok(
    v1Row.version === 1 && v1Row.status === 'draft' && v1Row.published === false && v1Row.pool_markup_bp === null && v1Row.late_fee_enabled === false,
    'v1 created as draft, published=false, unset fields default NULL, late_fee_enabled=false',
  );

  // Update draft
  await as(finA);
  await db.query(`select public.pricing_update_draft('commercial_rule_versions', $1, '{"pool_markup_bp": 150}'::jsonb, '=cmd|calc')`, [v1]);
  // Submit v1
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1, 'submit v1')`, [v1]);
  // Editing submitted version refused
  const editSub = await tryq(`select public.pricing_update_draft('commercial_rule_versions', $1, '{"pool_markup_bp": 999}'::jsonb)`, [v1]);
  ok(Boolean(editSub.err) && /PRICING_NOT_DRAFT/.test(editSub.err), 'submitted version amounts are immutable');

  // Direct SQL update/delete refused by trigger
  await owner();
  const directUpd = await tryq(`update public.commercial_rule_versions set pool_markup_bp = 999 where id = $1`, [v1]);
  const directDel = await tryq(`delete from public.commercial_rule_versions where id = $1`, [v1]);
  ok(Boolean(directUpd.err) && Boolean(directDel.err), 'direct UPDATE/DELETE on commercial_rule_versions refused by trigger');

  // Maker != checker (non-admin cannot self-approve or override)
  await as(finA);
  const selfApp = await tryq(`select public.pricing_approve_version('commercial_rule_versions', $1, 'self', null, 'UTC', true, false, null)`, [v1]);
  const selfOv = await tryq(`select public.pricing_approve_version('commercial_rule_versions', $1, 'self', null, 'UTC', true, true, 'Non admin override attempt')`, [v1]);
  ok(
    /TWO_PERSON_REQUIRED/.test(selfApp.err ?? '') && /FORBIDDEN/.test(selfOv.err ?? ''),
    'proposer cannot self-approve and non-admin cannot use owner override',
  );

  // Finance B approves and activates v1
  await as(finB);
  const app1 = (
    await one(`select public.pricing_approve_version('commercial_rule_versions', $1, 'approved by finB', null, 'UTC', true, false, null) r`, [v1])
  ).r;
  ok(app1.status === 'active' && app1.approval_kind === 'second_person', 'second-person approval activates v1');

  // Frozen accepted-quote hook
  const synthQuoteId = (await one(`select gen_random_uuid() id`)).id;
  const freezeId = (
    await one(
      `select public.pricing_freeze_calculation('quote', $1, 'A', array[$2::uuid], $2, null, 'USD', '{"qty": 10}'::jsonb, '{"calc": "transient"}'::jsonb) id`,
      [synthQuoteId, v1],
    )
  ).id;
  await owner();
  const freezeMut = await tryq(`update public.pricing_quote_freezes set calc_code = 'B' where id = $1`, [freezeId]);
  ok(Boolean(freezeId) && Boolean(freezeMut.err), 'pricing_quote_freezes locks accepted quote calculation and is immutable');

  // Copy v1 -> v2, submit, schedule for future activation
  await as(finA);
  const v2 = (await one(`select public.pricing_copy_version('commercial_rule_versions', $1, '{"sourcing_commission_bp": 400}'::jsonb, 'copy to v2') id`, [v1])).id;
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1)`, [v2]);
  await as(finB);
  const futTs = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const app2 = (
    await one(`select public.pricing_approve_version('commercial_rule_versions', $1, 'schedule v2', $2::timestamptz, 'Asia/Dubai', false, false, null) r`, [v2, futTs])
  ).r;
  ok(app2.status === 'scheduled' && app2.effective_timezone === 'Asia/Dubai', 'v2 approved and scheduled in Asia/Dubai');

  // Scheduled activation job before effective_from does NOT activate
  await owner();
  const jobEarly = (await one(`select public.pricing_activate_scheduled_versions(now()) r`)).r;
  const v2StillSched = (await one(`select status from public.commercial_rule_versions where id = $1`, [v2])).status;
  ok(jobEarly.activated_count === 0 && v2StillSched === 'scheduled', 'scheduled job before effective_from leaves v2 scheduled');

  // Scheduled activation job AFTER effective_from activates v2 and supersedes v1
  const jobDue = (await one(`select public.pricing_activate_scheduled_versions(now() + interval '3 hours') r`)).r;
  const stAfterJob = await one(`
    select
      (select status from public.commercial_rule_versions where id = $1) as st1,
      (select superseded_at is not null from public.commercial_rule_versions where id = $1) as sup1,
      (select status from public.commercial_rule_versions where id = $2) as st2
  `, [v1, v2]);
  ok(
    jobDue.activated_count === 1 && stAfterJob.st1 === 'superseded' && stAfterJob.sup1 && stAfterJob.st2 === 'active',
    'scheduled activation at future time activates v2 and supersedes v1',
  );

  // Owner override pattern (M301)
  await as(adminU);
  const v3 = (await one(`select public.pricing_copy_version('commercial_rule_versions', $1, '{"sourcing_commission_bp": 550}'::jsonb, 'v3 owner test') id`, [v2])).id;
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1)`, [v3]);
  const admPlain = await tryq(`select public.pricing_approve_version('commercial_rule_versions', $1, 'plain', null, 'UTC', true, false, null)`, [v3]);
  const admShort = await tryq(`select public.pricing_approve_version('commercial_rule_versions', $1, 'short', null, 'UTC', true, true, 'short')`, [v3]);
  const app3 = (
    await one(`select public.pricing_approve_version('commercial_rule_versions', $1, 'override', null, 'UTC', true, true, 'Owner override test: emergency change without second approver') r`, [v3])
  ).r;
  ok(
    /TWO_PERSON_REQUIRED/.test(admPlain.err ?? '') &&
      /REASON_REQUIRED/.test(admShort.err ?? '') &&
      app3.status === 'active' &&
      app3.approval_kind === 'owner_override',
    'owner override requires explicit flag + >=10 char reason and activates v3 superseding v2',
  );

  // Diff & Impact list & Export
  const diffRes = (await one(`select public.pricing_diff_versions('commercial_rule_versions', $1, $2) r`, [v1, v2])).r;
  const impactRes = (await one(`select public.pricing_version_impact('commercial_rule_versions', $1) r`, [v1])).r;
  const exportCsv = (await one(`select public.pricing_export_versions('commercial_rule_versions', 'csv', 'default') c`)).c;
  ok(
    diffRes.change_count >= 1 && diffRes.changes.some((c) => c.field === 'sourcing_commission_bp'),
    `pricing_diff_versions detects changed fields (${diffRes.change_count})`,
  );
  ok(
    impactRes.counts && impactRes.affected_ids && impactRes.counts.frozen_quotes_unaffected >= 1 && impactRes.affected_ids.frozen_quote_ids.includes(synthQuoteId),
    'pricing_version_impact returns counts + IDs including frozen quote reference',
  );
  assertNoValueColumns(impactRes, 'pricing_version_impact');
  ok(exportCsv.includes('version') && !exportCsv.includes('"=cmd|calc"') && !exportCsv.includes('"=HYPERLINK'), 'pricing_export_versions sanitises CSV formula cells');

  // Reject, Withdraw, Publish & Cancel flows
  await as(finA);
  const vRej = (await one(`select public.pricing_create_draft('commercial_rule_versions', '{"ds_markup_bp": 111}'::jsonb) id`)).id;
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1)`, [vRej]);
  await as(finB);
  const rejOk = (await one(`select public.pricing_reject_version('commercial_rule_versions', $1, 'Rejected in test') r`, [vRej])).r;
  await as(finA);
  const vWd = (await one(`select public.pricing_create_draft('commercial_rule_versions', '{"ds_markup_bp": 222}'::jsonb) id`)).id;
  const wdOk = (await one(`select public.pricing_withdraw_version('commercial_rule_versions', $1, 'Withdrawn in test') r`, [vWd])).r;

  // Publish gate: publish/unpublish active v3; refuse INTERNAL_COST publish; cancel pre-active approved version
  await as(finB);
  const pubOn = (await one(`select public.pricing_publish_version('commercial_rule_versions', $1, true, 'Publish v3') r`, [v3])).r;
  const pubOff = (await one(`select public.pricing_publish_version('commercial_rule_versions', $1, false, 'Unpublish v3') r`, [v3])).r;
  await as(finA);
  const vInt = (await one(`select public.pricing_create_draft('commercial_rule_versions', '{"rate_status": "INTERNAL_COST", "internal_cost_only_note": "staff cost only"}'::jsonb) id`)).id;
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1)`, [vInt]);
  await as(finB);
  const pubInt = await tryq(`select public.pricing_publish_version('commercial_rule_versions', $1, true, 'Cannot publish internal cost')`, [vInt]);
  const vCanc = (await one(`select public.pricing_create_draft('commercial_rule_versions', '{"ds_markup_bp": 333}'::jsonb) id`)).id;
  await db.query(`select public.pricing_submit_version('commercial_rule_versions', $1)`, [vCanc]);
  await as(finA);
  await db.query(`select public.pricing_approve_version('commercial_rule_versions', $1, 'Approve before cancel', null, 'UTC', false, false, null)`, [vCanc]);
  const cancOk = (await one(`select public.pricing_cancel_version('commercial_rule_versions', $1, 'Cancelled pre-active') r`, [vCanc])).r;
  ok(
    rejOk.status === 'rejected' &&
      wdOk.status === 'withdrawn' &&
      pubOn.published === true &&
      pubOff.published === false &&
      Boolean(pubInt.err) &&
      /INTERNAL_COST_UNPUBLISHABLE/.test(pubInt.err) &&
      cancOk.status === 'cancelled',
    'reject, withdraw, publish/unpublish gate, INTERNAL_COST unpublishable, and pre-active cancel flows work',
  );

  // Rollback creates NEW superseding version restoring v1 values; v1 untouched; frozen quote untouched
  await as(finB);
  const rb = (await one(`select public.pricing_rollback_to_version('commercial_rule_versions', $1, 'Rollback test restoring v1 parameters') r`, [v1])).r;
  await owner();
  const rbState = await one(`
    select
      (select status from public.commercial_rule_versions where id = $1) as v1_status,
      (select status from public.commercial_rule_versions where id = $2) as v3_status,
      (select status from public.commercial_rule_versions where id = $3) as v4_status,
      (select version from public.commercial_rule_versions where id = $3) as v4_ver,
      (select sourcing_commission_bp from public.commercial_rule_versions where id = $3) as v4_comm,
      (select rollback_of_version_id from public.commercial_rule_versions where id = $3) as v4_rb_of,
      (select commercial_rule_version_id from public.pricing_quote_freezes where id = $4) as frozen_ref
  `, [v1, v3, rb.new_version_id, freezeId]);
  ok(
    rb.new_version_id !== v1 &&
      rbState.v1_status === 'superseded' &&
      rbState.v3_status === 'superseded' &&
      rbState.v4_status === 'active' &&
      rbState.v4_comm === 250 &&
      rbState.v4_rb_of === v1 &&
      rbState.frozen_ref === v1,
    'rollback creates NEW active version restoring v1 values without mutating v1 or frozen quotes',
  );

  // History immutable
  const evMut = await tryq(`update public.pricing_version_events set reason = 'tampered' where version_id = $1`, [v1]);
  const evDel = await tryq(`delete from public.pricing_version_events where version_id = $1`, [v1]);
  const evCount = (await one(`select count(*)::int n from public.pricing_version_events where target_table = 'commercial_rule_versions'`)).n;
  ok(Boolean(evMut.err) && Boolean(evDel.err) && evCount >= 8, `pricing_version_events is immutable (${evCount} events logged)`);

  // ── 4. Readiness Registry Seed, Redaction & Permission Refusal ──
  const regCounts = await one(`
    select
      (select count(*)::int from public.pricing_registry) as reg_n,
      (select count(*)::int from public.pricing_registry_gaps) as gap_n,
      (select count(*)::int from public.pricing_registry_sources) as src_n
  `);
  ok(regCounts.reg_n === 219 && regCounts.gap_n === 219 && regCounts.src_n > 30, `registry seeded with exact 219 CSV rows (reg=${regCounts.reg_n}, gaps=${regCounts.gap_n}, sources=${regCounts.src_n})`);

  const leakScan = await one(`
    select count(*)::int n
      from public.pricing_registry
     where coalesce(required_fix, '') ~* '([$€£¥]\\s*\\d|\\d+(?:\\.\\d+)?%|\\b\\d+(?:\\.\\d+)?\\s*(?:usd|cny|aed|cents?|minor|bps?)\\b)'
        or coalesce(department_raw, '') ~* '([$€£¥]\\s*\\d|\\d+(?:\\.\\d+)?%)'
        or coalesce(test_id, '') ~* '([$€£¥]\\s*\\d|\\d+(?:\\.\\d+)?%)'
  `);
  ok(leakScan.n === 0, 'registry seed contains zero numeric commercial-looking tokens');

  // Anon & non-staff & unauthorized staff permission refusal
  await asAnon();
  for (const fn of [
    `select public.pricing_readiness_counts()`,
    `select * from public.pricing_readiness_list('all')`,
    `select public.pricing_readiness_summary()`,
    `select public.pricing_launch_checks('DS')`,
    `select * from public.pricing_list_department_switches()`,
  ]) {
    const r = await tryq(fn);
    ok(Boolean(r.err) && /permission denied/i.test(r.err), `anon refused on ${fn.slice(0, 50)}`);
  }
  for (const tbl of ['pricing_registry', 'pricing_registry_gaps', 'pricing_registry_sources', 'commercial_rule_versions', 'pricing_version_events', 'pricing_quote_freezes', 'pricing_department_switches']) {
    const r = await tryq(`select count(*) from public.${tbl}`);
    ok(Boolean(r.err) && /permission denied/i.test(r.err), `anon refused direct SELECT on ${tbl}`);
  }

  for (const [label, uid, aal] of [
    ['customer', custU, 'aal1'],
    ['support staff', supportU, 'aal2'],
    ['finance without 2FA (aal1)', finA, 'aal1'],
  ]) {
    await as(uid, { aal });
    const rCounts = await tryq(`select public.pricing_readiness_counts()`);
    const rList = await tryq(`select * from public.pricing_readiness_list('all')`);
    const rChecks = await tryq(`select public.pricing_launch_checks('DS')`);
    const rTbl = await tryq(`select count(*)::int n from public.pricing_registry`);
    ok(
      Boolean(rCounts.err) && Boolean(rList.err) && Boolean(rChecks.err) && (Boolean(rTbl.err) || rTbl.rows[0]?.n === 0),
      `${label} refused access to readiness counts, list, launch checks, and registry table`,
    );
  }

  // ── 5. Live Readiness Counts & No Value Columns ──
  await as(finA);
  const cBefore = (await one(`select public.pricing_readiness_counts() r`)).r;
  const listBefore = await all(`select * from public.pricing_readiness_list('all')`);
  const requiredCountKeys = [
    'configured',
    'unconfigured',
    'explicitly_free',
    'quote_required',
    'disabled',
    'pending_approval',
    'active_versions',
    'missing_db_fields',
    'missing_calculators',
    'missing_billing_integrations',
    'missing_wallet_integrations',
    'hardcoded_pricing',
    'ignored_settings',
    'commercial_launch_blockers',
  ];
  ok(
    requiredCountKeys.every((k) => typeof cBefore[k] === 'number') && cBefore.total_items === 219 && listBefore.length === 219,
    'pricing_readiness_counts returns all 14 live numeric counts and total_items=219',
  );
  assertNoValueColumns(cBefore, 'pricing_readiness_counts');
  assertNoValueColumns(listBefore.slice(0, 10), 'pricing_readiness_list');

  // Insert transient wh_rate_versions (pending then active) + transient service_prices zero row -> counts must update LIVE
  await owner();
  const whPendingId = (
    await one(
      `insert into public.wh_rate_versions (plan_code, version, receiving_per_carton_cents, status, proposed_by)
       values ('standard', 9901, 150, 'pending_approval', $1) returning id`,
      [finA],
    )
  ).id;

  await as(finA);
  const cPend = (await one(`select public.pricing_readiness_counts() r`)).r;
  ok(cPend.pending_approval === cBefore.pending_approval + 1, `live pending_approval count incremented (${cBefore.pending_approval} -> ${cPend.pending_approval})`);

  await owner();
  await db.query(
    `update public.wh_rate_versions
        set status = 'active', approved_by = $1, effective_from = now(), returns_per_item_cents = 0
      where id = $2`,
    [finB, whPendingId],
  );

  await as(finA);
  const cMid = (await one(`select public.pricing_readiness_counts() r`)).r;
  ok(
    cMid.active_versions === cBefore.active_versions + 1 &&
      cMid.configured > cBefore.configured &&
      cMid.explicitly_free > cBefore.explicitly_free &&
      cMid.unconfigured < cBefore.unconfigured,
    `live counts updated on active wh_rate_versions insert (conf ${cBefore.configured}->${cMid.configured}, free ${cBefore.explicitly_free}->${cMid.explicitly_free}, unconf ${cBefore.unconfigured}->${cMid.unconfigured})`,
  );

  await owner();
  await db.query(
    `insert into public.service_prices (service_code, amount_minor, currency, effective_from, created_by)
     values ('rfq', 0, 'USD', now(), $1)`,
    [finA],
  );

  await as(finA);
  const cAfter = (await one(`select public.pricing_readiness_counts() r`)).r;
  const freeRows = await all(`select coverage_id, sub_id from public.pricing_readiness_list('explicitly_free')`);
  ok(
    cAfter.explicitly_free === cMid.explicitly_free + 1 &&
      cAfter.configured === cMid.configured - 1 &&
      freeRows.some((x) => x.sub_id === '01a-rfq-fee') &&
      freeRows.some((x) => x.sub_id === '27'),
    `live counts updated on transient service_prices 0 row (conf ${cMid.configured}->${cAfter.configured}, free ${cMid.explicitly_free}->${cAfter.explicitly_free})`,
  );

  // Verify clickable list length matches live state count for all 5 rate states + 7 gap flags
  let listMismatch = [];
  for (const f of [
    'configured',
    'unconfigured',
    'explicitly_free',
    'quote_required',
    'disabled',
    'missing_db_fields',
    'missing_calculators',
    'missing_billing_integrations',
    'missing_wallet_integrations',
    'hardcoded_pricing',
    'ignored_settings',
    'commercial_launch_blockers',
  ]) {
    const lRows = await all(`select registry_id from public.pricing_readiness_list($1)`, [f]);
    if (lRows.length !== cAfter[f]) listMismatch.push(`${f}: list=${lRows.length} != count=${cAfter[f]}`);
  }
  ok(listMismatch.length === 0, `all clickable readiness lists match live count exactly${listMismatch.length ? ' — ' + listMismatch.join('; ') : ''}`);

  // ── 6. Department Switches & Launch Checks ──
  await as(finA);
  const switches = await all(`select * from public.pricing_list_department_switches()`);
  ok(
    switches.length === 10 &&
      switches.every((s) => s.enabled === false && s.published === false && s.auto_debit_enabled === false && s.live_billing_enabled === false),
    'all 10 pricing_department_switches default OFF (enabled/published/auto_debit/live_billing all false)',
  );

  // Direct mutation refused
  await owner();
  const directSw = await tryq(`update public.pricing_department_switches set enabled = true where department = 'DS'`);
  ok(Boolean(directSw.err), 'direct UPDATE on pricing_department_switches refused by trigger');

  await as(finA);
  const lcDs = (await one(`select public.pricing_launch_checks('DS') r`)).r;
  assertNoValueColumns(lcDs, 'pricing_launch_checks');
  ok(
    lcDs.can_enable === false && lcDs.blocking_count > 0 && lcDs.findings.every((f) => typeof f.code === 'string' && typeof f.count === 'number'),
    `pricing_launch_checks('DS') returns counts + codes only (blocking=${lcDs.blocking_count})`,
  );

  const walletBefore = await one(`select value from public.site_settings where key = 'wallet_enabled'`);
  const swReqId = (await one(`select public.pricing_propose_department_switch('DS', true, true, null, 'Launch DS test') id`)).id;

  // Proposer cannot approve own switch request
  const swSelf = await tryq(`select public.pricing_approve_department_switch($1, false, null, false, null)`, [swReqId]);
  // Finance B cannot approve while blocking checks exist without admin override
  await as(finB);
  const swBlocked = await tryq(`select public.pricing_approve_department_switch($1, false, null, false, null)`, [swReqId]);
  const swNonAdmOv = await tryq(`select public.pricing_approve_department_switch($1, false, null, true, 'Non admin blocking override attempt')`, [swReqId]);
  ok(
    /TWO_PERSON_REQUIRED/.test(swSelf.err ?? '') &&
      /LAUNCH_CHECKS_BLOCKING/.test(swBlocked.err ?? '') &&
      /LAUNCH_CHECKS_BLOCKING/.test(swNonAdmOv.err ?? ''),
    'department switch refuses self-approval, refuses while launch checks block, and refuses non-admin blocking override',
  );

  // Admin with step-up & explicit audited blocking override succeeds AND never enables wallet debits / live billing
  await as(adminU);
  const swApp = (
    await one(
      `select public.pricing_approve_department_switch($1, false, null, true, 'Staging test explicit audited blocking override') r`,
      [swReqId],
    )
  ).r;
  await owner();
  const swDsAfter = await one(`select * from public.pricing_department_switches where department = 'DS'`);
  const walletAfter = await one(`select value from public.site_settings where key = 'wallet_enabled'`);
  const swAud = await one(`select action from public.audit_log where entity = 'pricing_department_switches' and entity_id = 'DS' order by created_at desc limit 1`);
  ok(
    swApp.enabled === true &&
      swDsAfter.enabled === true &&
      swDsAfter.blocking_override === true &&
      swDsAfter.auto_debit_enabled === false &&
      swDsAfter.live_billing_enabled === false &&
      JSON.stringify(walletAfter?.value) === JSON.stringify(walletBefore?.value) &&
      swAud?.action === 'pricing.dept_switch.blocking_override',
    'audited admin blocking override enables DS switch with audit while keeping auto_debit/live_billing/wallet_enabled OFF',
  );

  // Rollback department switch
  await as(finB);
  const swRb = (await one(`select public.pricing_rollback_department_switch('DS', 'Emergency rollback of DS switch in test') r`)).r;
  await owner();
  const swDsRolled = await one(`select enabled, published from public.pricing_department_switches where department = 'DS'`);
  const freezeStillThere = await one(`select commercial_rule_version_id from public.pricing_quote_freezes where id = $1`, [freezeId]);
  ok(
    swRb.enabled === false && !swDsRolled.enabled && !swDsRolled.published && freezeStillThere.commercial_rule_version_id === v1,
    'department switch rollback turns DS OFF without affecting frozen accepted quotes',
  );
} catch (e) {
  console.error('✘ crashed:', e.message);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}

console.log(failed ? `\npv2-core-governance: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
