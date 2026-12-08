import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

/**
 * FX rate approval (migration 351) + 5-minute scheduled-rate check, acceptance criteria against STAGING. One transaction,
 * always rolled back: no row survives. Run: pnpm test:integration -- fx-rate-approval
 */
const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const results: { name: string; pass: boolean; detail: string }[] = [];
const ok = (name: string, pass: boolean, detail = '') => { results.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 300) }); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = async (sql: string, args: unknown[] = []): Promise<any> => (await c.query(sql, args)).rows[0];
const sys = () => c.query("select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true)");
const as = (uid: string, fresh = true) => c.query(`select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`,
  [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2', ...(fresh ? { amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] } : {}) })]);
async function expectError(name: string, sql: string, args: unknown[], re: RegExp) {
  await c.query('savepoint s');
  try { await c.query(sql, args); await c.query('rollback to savepoint s'); ok(name, false, 'no error raised'); }
  catch (e) { await c.query('rollback to savepoint s'); ok(name, re.test((e as Error).message), (e as Error).message); }
}
const waiting = () => one("select * from staff_approvals where kind = 'fx_rate_change' and status = 'waiting'");
const docsHash = () => one(`select md5(concat_ws('|',
  (select coalesce(string_agg(o::text, ',' order by o.id), '') from orders o), (select coalesce(string_agg(q::text, ',' order by q.id), '') from quotes q),
  (select coalesce(string_agg(x::text, ',' order by x.id), '') from proforma_invoices x), (select coalesce(string_agg(p::text, ',' order by p.id), '') from pools p),
  (select coalesce(string_agg(s::text, ',' order by s.id), '') from service_requests s))) h`);

beforeAll(async () => {
  await c.connect();
  await c.query('begin');
  const admins = (await c.query("select r.user_id id from user_roles r join profiles p on p.id = r.user_id where r.role_code = 'admin' and p.active order by r.user_id limit 2")).rows;
  const [A, B] = admins.map((x: { id: string }) => x.id);
  const nonAdmin = (await one("select r.user_id id from user_roles r where user_is_staff(r.user_id) and not exists (select 1 from user_roles a where a.user_id = r.user_id and a.role_code = 'admin') limit 1")).id;

  // grants
  const g = await one("select has_function_privilege('authenticated', 'public.set_fx_rate(numeric,text,timestamptz)', 'execute') a, has_function_privilege('anon', 'public.set_fx_rate(numeric,text,timestamptz)', 'execute') n, has_function_privilege('authenticated', 'public.propose_fx_rate(numeric,text,timestamptz,boolean,text)', 'execute') p, has_function_privilege('authenticated', 'public.decide_fx_rate_change(uuid,boolean,text,integer)', 'execute') d");
  ok('set_fx_rate is no longer executable by authenticated or anon', !g.a && !g.n, JSON.stringify(g));
  ok('propose_fx_rate and decide_fx_rate_change are executable by authenticated', g.p && g.d);
  await as(A);
  await expectError('a signed-in admin calling set_fx_rate directly is refused', 'select set_fx_rate(7.0)', [], /permission denied/);
  await sys();

  // pin 7.10 as the rate in force for predictable figures; a CNY listing at 48.00
  await c.query("update fx_rates set rate = 7.10 where id = current_fx_rate_id()");
  await c.query("select fx_recompute_usd_cache('test')");
  const p = await one("select id from products p where status = 'live' and not exists (select 1 from supplier_product_prices s where s.product_id = p.id) order by created_at limit 1");
  await c.query(`select listing_change_currency($1, 'CNY', 'replace', '[{"min_qty":1,"unit_price_cents":4800}]'::jsonb, 'test')`, [p.id]);
  const docs0 = await docsHash();

  // Path A: no reference → nothing proposed, audit says why
  await c.query("update fx_rates set source = 'manual', note = 'tmp' where false");
  const r0 = await one('select job_fx_weekly_review() j');
  ok('weekly review with no ECB reference proposes nothing and audits why', r0.j.reason === 'no_reference' && !(await waiting())
     && !!(await one("select 1 x from audit_log where action = 'fx.weekly_review_skipped' and details->>'reason' like 'No ECB reference%'")), JSON.stringify(r0.j));

  // Path A: reference 6.9876 → proposal 6.99 (precision 2), system requester, full details
  await c.query("insert into fx_rates(rate, source, note, effective_from) values (6.9876, 'reference', 'European Central Bank reference rate (test)', now() - interval '3 days')");
  const r1 = await one('select job_fx_weekly_review() j');
  let w = await waiting();
  const keys = ['current_rate', 'current_rate_effective_from', 'proposed_rate', 'reference_rate', 'reference_source', 'reference_as_of', 'variance_vs_current_pct', 'variance_vs_reference_pct', 'cny_product_count', 'cny_tier_count', 'top10_impact'];
  ok('weekly review proposes the ECB rate rounded to 2 dp (6.99), waiting, no person as requester', r1.j.proposed && w && Number(w.amount_minor) === 6990000 && w.requested_by === null && w.details.source === 'weekly', JSON.stringify({ code: w?.code, amount: w?.amount_minor }));
  ok('proposal details carry every required figure', keys.every((k) => k in w.details), JSON.stringify(Object.keys(w.details)));
  const mine = w.details.top10_impact.find((x: { cny_amount: number }) => x.cny_amount === 4800);
  ok('top-10 impact: sku, CNY amount, USD now (676) and proposed (687)', mine && mine.usd_now === 676 && mine.usd_proposed === Math.round(4800 / 6.99) && 'sku' in mine, JSON.stringify(mine));
  ok('variances: vs current −1.55 %, vs reference +0.03 %', Number(w.details.variance_vs_current_pct) === -1.55 && Number(w.details.variance_vs_reference_pct) === 0.03, `${w.details.variance_vs_current_pct} / ${w.details.variance_vs_reference_pct}`);
  const nt = await one("select role_code, title, link from staff_notifications where ref_id = $1 and kind = 'approval.waiting'", [w.id]);
  ok('admins are notified through the existing staff_notify path (role admin, rate wording, link to Admin › Currency)', nt && nt.role_code === 'admin' && /CNY per USD/.test(nt.title) && nt.link === '/admin/currency', JSON.stringify(nt));

  // refresh, never duplicate
  await c.query("insert into fx_rates(rate, source, note, effective_from) values (7.0012, 'reference', 'European Central Bank reference rate (test 2)', now() - interval '1 day')");
  const r2 = await one('select job_fx_weekly_review() j');
  const n = await one("select count(*) n from staff_approvals where kind = 'fx_rate_change' and status = 'waiting'");
  w = await waiting();
  ok('a second weekly run refreshes the waiting proposal instead of adding one', Number(n.n) === 1 && r2.j.refreshed === w.code && Number(w.amount_minor) === 7000000 && w.details.refresh_count === 1, JSON.stringify({ n: n.n, amount: w.amount_minor, rc: w.details.refresh_count }));
  ok('refresh audited and nothing applied', !!(await one("select 1 x from audit_log where action = 'fx.rate_change_refreshed' and entity_id = $1", [w.id])) && Number((await one('select rate from fx_rates where id = current_fx_rate_id()')).rate) === 7.1);
  await expectError('a refreshed request still cannot be edited outside the weekly job (append-only)', "update staff_approvals set reason = 'tampered reason' where id = $1", [w.id], /APPROVAL_DECIDED/);

  // generic approval screens cannot decide an FX row
  await as(B);
  await expectError('the generic staff_approval_decide refuses FX rows', 'select staff_approval_decide($1, true, $2)', [w.id, 'ok'], /USE_FX_DECISION|FORBIDDEN/);
  // stale view
  await expectError('deciding on figures that were refreshed since → PROPOSAL_REFRESHED', 'select decide_fx_rate_change($1, true, $2, 0)', [w.id, 'ok'], /^PROPOSAL_REFRESHED/);
  await as(nonAdmin);
  await expectError('decide as non-admin staff → rejected', 'select decide_fx_rate_change($1, true, $2)', [w.id, 'ok'], /FORBIDDEN|STEP_UP_REQUIRED/);
  await as(B, false);
  await expectError('decide as admin without fresh 2FA → STEP_UP_REQUIRED', 'select decide_fx_rate_change($1, true, $2)', [w.id, 'ok'], /STEP_UP_REQUIRED/);
  await as(A);
  await expectError('a second proposal while one waits → FX_CHANGE_PENDING', "select propose_fx_rate(6.95, 'manual test reason')", [], /^FX_CHANGE_PENDING/);
  await expectError('reject without a reason → REASON_REQUIRED', 'select decide_fx_rate_change($1, false, $2)', [w.id, ''], /REASON_REQUIRED/);
  await c.query('select decide_fx_rate_change($1, false, $2, 1)', [w.id, 'Waiting for the China team']);
  await sys();
  const rj = await one('select status, decision_note from staff_approvals where id = $1', [w.id]);
  ok('reject: status rejected with the note, rate untouched, audited', rj.status === 'rejected' && Number((await one('select rate from fx_rates where id = current_fx_rate_id()')).rate) === 7.1
     && !!(await one("select 1 x from audit_log where action = 'fx.rate_change_rejected' and entity_id = $1", [w.id])), JSON.stringify(rj));

  // Path B: manual proposal, maker-checker, approve → applied + recomputed; issued documents untouched
  await as(A);
  await expectError('manual proposal without a reason → REASON_REQUIRED', "select propose_fx_rate(6.95, '  ')", [], /^REASON_REQUIRED/);
  const pr = await one("select propose_fx_rate(6.95, 'Bank rate review 8 Dec') j");
  await sys();
  const m = await one('select * from staff_approvals where id = $1', [pr.j.id]);
  ok('manual proposal: waiting, source manual, requester recorded', m.status === 'waiting' && m.details.source === 'manual' && m.requested_by === A, m.code);
  await as(A);
  await expectError('the proposer cannot approve their own rate (self-approval off)', 'select decide_fx_rate_change($1, true, $2)', [m.id, 'mine'], /^MAKER_CANNOT_APPROVE/);
  await as(B);
  const dec = await one('select decide_fx_rate_change($1, true, $2, 0) j', [m.id, 'Agreed with finance']);
  await sys();
  const ap = await one('select status, approved_by, executed_at, executed_by from staff_approvals where id = $1', [m.id]);
  const now = await one('select rate, note from fx_rates where id = current_fx_rate_id()');
  const cache = Number((await one('select min_price_usd_cents v from products where id = $1', [p.id])).v);
  const aud = await one("select details from audit_log where action = 'fx.rate_change_approved' and entity_id = $1", [m.id]);
  ok('approve: rate in force 6.95 via set_fx_rate, approval approved + executed by the approver', ap.status === 'approved' && ap.approved_by === B && ap.executed_by === B && ap.executed_at && Number(now.rate) === 6.95 && now.note.startsWith(m.code), JSON.stringify({ ap, rate: now.rate, note: now.note }));
  ok('approve: cached USD recomputed in the same transaction (4800 fen → 691)', cache === 691, `cache ${cache}, ${JSON.stringify(dec.j.recomputed)}`);
  ok('approve audited with old/new rate, code and rows recomputed', aud && Number(aud.details.old_rate) === 7.1 && Number(aud.details.new_rate) === 6.95 && aud.details.code === m.code && Number(aud.details.products_recomputed) >= 1, JSON.stringify(aud?.details));
  const docs1 = await docsHash();
  ok('issued orders, quotes, proforma invoices, pools and service requests unchanged (pinned fx_rate_id)', docs0.h === docs1.h);

  // variance cap and override
  await as(A);
  await expectError('a change above fx.max_change_pct without override → FX_CHANGE_TOO_LARGE', "select propose_fx_rate(8.0, 'Big jump test')", [], /^FX_CHANGE_TOO_LARGE/);
  await expectError('override without its own reason → REASON_REQUIRED', "select propose_fx_rate(8.0, 'Big jump test', null, true, '')", [], /^REASON_REQUIRED/);
  const ov = await one("select propose_fx_rate(8.0, 'Big jump test', null, true, 'Devaluation announced by PBoC') j");
  ok('override with a reason is accepted and recorded in details', ov.j.details.override === true && ov.j.details.override_reason === 'Devaluation announced by PBoC');
  // self-withdraw is allowed and labelled
  await c.query('select decide_fx_rate_change($1, false, $2)', [ov.j.id, 'Withdrawn, entered too early']);
  await sys();
  ok('the proposer may withdraw (reject) their own proposal; note marked SELF-WITHDRAWN', (await one('select decision_note n from staff_approvals where id = $1', [ov.j.id])).n.startsWith('SELF-WITHDRAWN'));

  // self-approval only when fx.allow_self_approval is on, and recorded
  await c.query("update site_settings set value = 'true'::jsonb where key = 'fx.allow_self_approval'");
  await as(A);
  const s1 = await one("select propose_fx_rate(7.00, 'Single admin test') j");
  await c.query('select decide_fx_rate_change($1, true, $2)', [s1.j.id, 'only admin']);
  await sys();
  const sn = await one('select status, decision_note from staff_approvals where id = $1', [s1.j.id]);
  ok('self-approval with fx.allow_self_approval on: approved and recorded in the note', sn.status === 'approved' && sn.decision_note.startsWith('SELF-APPROVED (fx.allow_self_approval is on)'), sn.decision_note);
  await c.query("update site_settings set value = 'false'::jsonb where key = 'fx.allow_self_approval'");

  // scheduled approval: effective in the future → not applied now; picked up by the 5-minute job when due
  await as(A);
  const sc = await one("select propose_fx_rate(7.05, 'Scheduled test', now() + interval '1 hour') j");
  await as(B);
  await c.query('select decide_fx_rate_change($1, true, $2)', [sc.j.id, 'ok scheduled']);
  await sys();
  const sched = await one("select rate, effective_from > now() future from fx_rates where source = 'manual' and rate = 7.05");
  ok('an approved scheduled rate is recorded for later and does not take effect early', sched?.future === true && Number((await one('select rate from fx_rates where id = current_fx_rate_id()')).rate) !== 7.05, JSON.stringify(sched));

  // correction 2: cadence
  const cron = await one("select schedule from cron.job where jobname = 'octopus-fx-usd-cache'");
  const wk = await one("select schedule from cron.job where jobname = 'octopus-fx-weekly-review'");
  ok("scheduled-rate check runs '*/5 * * * *'; weekly review '0 2 * * 1'", cron?.schedule === '*/5 * * * *' && wk?.schedule === '0 2 * * 1', JSON.stringify({ cron, wk }));
}, 120_000);

afterAll(async () => {
  await c.query('rollback').catch(() => undefined);
  await c.end();
});

describe('FX rate approval (staging, rolled back)', () => {
  it('ran every acceptance check', () => { expect(results.length).toBeGreaterThanOrEqual(33); });
  it.each([...Array(45).keys()])('check %i', (i) => {
    const r = results[i];
    if (!r) return;
    expect.soft(r.pass, `${r.name} — ${r.detail}`).toBe(true);
  });
});
