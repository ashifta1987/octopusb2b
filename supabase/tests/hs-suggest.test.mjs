// AI-suggested HS codes (migration 293) — DB checks. STAGING ONLY, one rolled-back transaction.
//  1. the HS 2022 reference is loaded (5,613 six-digit subheadings) and has 8414.51 / 8414.59;
//  2. accepting the top candidate records who/when/rank/confidence and raises no flag;
//  3. accepting a LOWER-confidence, LOWER-duty candidate raises the owner flag + an owner notification (no block);
//  4. accepting never writes item_master.hs_code and never sets hs_verified;
//  5. the audit row keeps all candidates (the rejected alternatives too); a second accept is recorded, not lost;
//  6. the short-codes report lists items whose HS code is shorter than 6 digits.
// Run: node --env-file=.env.staging supabase/tests/hs-suggest.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };

try {
  await db.query('begin');
  const nom = await one(`select count(*) filter (where level = 6)::int n6, max(description) filter (where code = '841451') a, max(description) filter (where code = '841459') b from hs_nomenclature`);
  ok(nom.n6 === 5613 && /125W/.test(nom.a) && /n\.e\.c/.test(nom.b), `HS 2022 reference loaded: ${nom.n6} six-digit subheadings; 8414.51 "${nom.a.slice(0, 60)}…"`);

  const editor = (await one(`select user_id from user_roles where role_code = 'admin' limit 1`)).user_id;
  const item = await one(`select im.id, im.hs_code, im.hs_verified from item_master im join dropship_variants dv on dv.item_id = im.id limit 1`);
  const prod = (await one(`select dv.product_id from dropship_variants dv where dv.item_id = $1 limit 1`, [item.id])).product_id;
  const cands = [
    { code: '841451', confidence: 'high', reason: 'Self-contained 10 W motor fan.', question: 'Is the motor output over 125 W?', duties: [{ country: 'US', code: '841451', duty_bp: 470 }] },
    { code: '841459', confidence: 'medium', reason: 'Fan not of the table/floor kind.', question: 'Is it a table/floor/wall fan or handheld?', duties: [{ country: 'US', code: '841459', duty_bp: 470 }] },
    { code: '850980', confidence: 'low', reason: 'Domestic electro-mechanical appliance.', question: 'Is it mainly a domestic appliance?', duties: [{ country: 'US', code: '850980', duty_bp: 0 }] },
  ];
  const run = async () => (await one(`insert into hs_suggestion_runs (product_id, item_id, candidates, prompt_version, model, model_version, created_by)
    values ($1, $2, $3::jsonb, 'hs-suggest-test', 'gpt-4.1', 'gpt-4.1-2025-04-14', $4) returning id`, [prod, item.id, JSON.stringify(cands), editor])).id;

  const r1 = await run();
  await as(editor);
  const a1 = (await one(`select ds_hs_accept_suggestion($1, 0) r`, [r1])).r;
  await owner();
  const row1 = await one(`select accepted_index, accepted_code, accepted_rank, accepted_confidence, accepted_by, accepted_at, owner_flag, jsonb_array_length(candidates) n, model, model_version, prompt_version from hs_suggestion_runs where id = $1`, [r1]);
  ok(a1.owner_flag === false && row1.accepted_code === '841451' && row1.accepted_rank === 1 && row1.accepted_confidence === 'high' && row1.accepted_by === editor && !!row1.accepted_at && row1.n === 3 && row1.model_version && row1.prompt_version,
    'accepting the top candidate records code, rank 1, confidence, user, time; all 3 candidates + model/prompt versions kept; no flag');

  const r2 = await run();
  const notifBefore = Number((await one(`select count(*) n from staff_notifications where kind = 'hs_review'`)).n);
  await as(editor);
  const a2 = (await one(`select ds_hs_accept_suggestion($1, 2) r`, [r2])).r;
  await owner();
  const row2 = await one(`select owner_flag, owner_flag_reason, accepted_rank from hs_suggestion_runs where id = $1`, [r2]);
  const notifAfter = Number((await one(`select count(*) n from staff_notifications where kind = 'hs_review'`)).n);
  ok(a2.owner_flag === true && row2.owner_flag && /lower confidence AND lower duty/.test(row2.owner_flag_reason) && row2.accepted_rank === 3 && notifAfter === notifBefore + 1,
    `a low-confidence, lower-duty pick is accepted (not blocked) but flagged for owner review: "${row2.owner_flag_reason}"`);

  const r3 = await run();
  await as(editor);
  const a3 = (await one(`select ds_hs_accept_suggestion($1, 1) r`, [r3])).r;
  await owner();
  ok(a3.owner_flag === false, 'lower confidence but the SAME duty → no flag');

  const itemAfter = await one(`select hs_code, hs_verified from item_master where id = $1`, [item.id]);
  ok(itemAfter.hs_code === item.hs_code && itemAfter.hs_verified === item.hs_verified, 'accepting never writes item_master.hs_code and never touches hs_verified');

  await as(editor);
  const authWrite = await db.query(`savepoint s2`).then(() => db.query(`update hs_suggestion_runs set owner_flag = false where id = $1`, [r2]).then(() => null, (e) => e.message));
  await db.query('rollback to savepoint s2');
  await owner();
  ok(/permission denied/.test(authWrite ?? ''), 'staff cannot rewrite the audit (no UPDATE grant): ' + authWrite);

  await as(editor);
  const rep = (await db.query(`select * from ds_hs_short_codes_report()`)).rows;
  await owner();
  const shortCount = Number((await one(`select count(*) n from item_master where length(regexp_replace(coalesce(hs_code,''), '[^0-9]', '', 'g')) between 1 and 5`)).n);
  ok(rep.length === shortCount && rep.every((r) => r.digits < 6), `short-codes report lists all ${shortCount} items with an HS code under 6 digits`);
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
