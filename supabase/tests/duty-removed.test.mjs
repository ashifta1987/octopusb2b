// Duty module removed (migration 308). DB checks. STAGING ONLY, one rolled-back transaction (308 is applied inside the
// transaction when staging does not have it yet). Each rule shown failing as well as passing where it can fail:
//  - the duty tables (duty_rate_versions, duty_rate_entries, customs_policy), the duty columns and every duty function are gone;
//    the destination duty rule (dropship.country_duty_rules) is gone;
//  - a quote: total = landed = product + processing + shipping; no duty field (duties_cents, duty_basis, ddp_only, duty version)
//    contributes or exists; duties_status / duties_label are labels; DDP and DAP give the same total (also for the US, which
//    is no longer forced to DDP); a route-priced product's price is landed − shipping;
//  - the publish checklist has no duty item and still requires the HS code (checked) and the country of origin;
//  - order creation + charge + invoice still work: no duty column, no duty invoice line; the 305 cost-centre split balances
//    (goods + pick-pack + packaging + shipping = order subtotal; every journal balances);
//  - the approvals queues (office_approval_queue, Dropship product approvals) have no duty items; the old RPCs are not callable.
// Run: node --env-file=.env.staging supabase/tests/duty-removed.test.mjs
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
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const rpc = async (q, p) => (await one(q, p)).r;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000308_remove_duty_module.sql';
const usd = (c) => `US$${(Number(c) / 100).toFixed(2)}`;
const DUTY_KEYS = ['duties_cents', 'duty_basis', 'duty_estimate_basis_usd_cents', 'ddp_only'];

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (308 applied inside this transaction; rolled back at the end)');
  }

  // ═════ 1. gone ═════
  const tables = await all(`select t, to_regclass('public.' || t) is not null as present from unnest(array['duty_rate_versions', 'duty_rate_entries', 'customs_policy']) t`);
  ok(tables.every((t) => !t.present), `duty tables gone: ${tables.map((t) => t.t).join(', ')}`);
  const fns = ['lookup_duty_rate', 'create_duty_rate_version', 'activate_duty_rate_version', 'submit_duty_rate_version', 'reject_duty_rate_version',
    'list_duty_rate_versions', 'upsert_duty_rate_entry', 'delete_duty_rate_entry', 'guard_duty_rate_versions', 'guard_duty_rate_entries',
    'step6b_duty_edit', 'step6b_duty_publish', 'propose_customs_policy', 'approve_customs_policy', 'reject_customs_policy', 'list_customs_policy',
    'dropship_data_completeness', 'ds16_country_rule', 'ds16_duty_mode_guard'];
  const left = (await all(`select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public' where proname = any($1)`, [fns])).map((r) => r.proname);
  ok(left.length === 0, `${fns.length} duty functions gone${left.length ? ' — still there: ' + left.join(', ') : ''}`);
  const cols = await all(`select table_name || '.' || column_name c from information_schema.columns where table_schema = 'public'
     and (table_name, column_name) in (('store_orders', 'duties_cents'), ('store_orders', 'duty_rate_version_id'), ('dropship_routes', 'est_duties_cents'),
                                       ('wh_shipment_customs', 'policy_id'), ('wh_shipment_customs', 'block_below_pct'))`);
  ok(cols.length === 0, `duty columns gone (store_orders.duties_cents / duty_rate_version_id, dropship_routes.est_duties_cents, wh_shipment_customs.policy_id / block_below_pct)${cols.length ? ' — still: ' + cols.map((c) => c.c).join(', ') : ''}`);
  const readers = (await all(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
     where pg_get_functiondef(p.oid) ~ '(duty_rate_|customs_policy|lookup_duty_rate|est_duties_cents|duties_cents|duty_rate_version_id|ds16_country_rule|country_duty_rules)'`)).map((r) => r.f);
  ok(readers.length === 0, `no remaining function reads a duty table, column or rule${readers.length ? ' — ' + readers.join(', ') : ''}`);
  ok(!(await one(`select count(*)::int n from site_settings where key = 'dropship.country_duty_rules'`)).n, 'the destination duty rule setting (dropship.country_duty_rules) is gone');
  ok((await one(`select count(*)::int n from pg_trigger where tgrelid = 'dropship_duty_modes'::regclass and tgname = 'trg_ds16_duty_mode_guard'`)).n === 0,
    'the DDP-only guard on the merchant DDP / DAP choice is gone (DDP / DAP is a label)');
  const keep = await all(`select table_name || '.' || column_name c from information_schema.columns where table_schema = 'public'
     and (table_name, column_name) in (('item_master', 'hs_code'), ('item_master', 'origin_country'), ('item_master', 'weight_g'), ('item_master', 'box_l_cm'),
                                       ('item_master', 'has_battery'), ('item_master', 'has_liquid'), ('item_master', 'has_magnet'), ('item_master', 'has_powder'),
                                       ('store_orders', 'incoterm'), ('dropship_routes', 'incoterm'), ('store_order_items', 'declared_usd_cents'),
                                       ('wh_shipment_customs', 'declared_usd_cents'), ('wh_shipment_customs', 'duty_type'))`);
  ok(keep.length === 13, `kept: HS code, origin, weight, box, restricted flags, DDP/DAP labels, declared value and the carrier declaration (${keep.length}/13)`);

  // ═════ fixtures ═════
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`dr-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `DR ${tag}`, `dr-${tag}-${stamp}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const admin = await mkUser('admin', 'admin');
  const merchant = await mkUser('m');
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – DR ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  for (const c of ['AE', 'US', 'GB']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await db.query(`select post_journal('DR top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 900000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 900000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `dr-topup-${stamp}`]);
  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id, p.title from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and v.pool_kind = 'public' order by v.model_no limit 1`);
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 30) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'DR test stock', $3, null)`, [v1.item_id, 30 - free, defW]);

  // ═════ 2. quote ═════
  const lines = JSON.stringify([{ variant_id: v1.id, qty: 2, buyer_unit_price_cents: 3999 }]);
  await service();
  const ddp = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [lines]);
  const dap = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DAP') r`, [lines]);
  await owner();
  const sum = (q) => Number(q.product_cents) + Number(q.processing_cents) + Number(q.shipping_cents);
  ok(ddp.ok === true && Number(ddp.total_cents) === sum(ddp) && Number(ddp.total_known_cents) === sum(ddp),
    `DDP quote: total = landed = goods ${usd(ddp.product_cents)} + processing ${usd(ddp.processing_cents)} + shipping ${usd(ddp.shipping_cents)} = ${usd(ddp.total_cents)}`);
  ok(DUTY_KEYS.every((k) => !(k in ddp)) && !('duty_rate_version_id' in (ddp.version_ids ?? {})),
    `no duty field in the quote (${DUTY_KEYS.join(', ')}, version_ids.duty_rate_version_id absent)`);
  ok(ddp.duties_status === 'carrier' && ddp.duties_label === 'Included in the shipping price' && dap.duties_status === 'paid_by_buyer' && dap.duties_label === 'Duties paid by buyer',
    `labels only: DDP "${ddp.duties_label}", DAP "${dap.duties_label}"`);
  ok(dap.ok === true && dap.incoterm === 'DAP' && Number(dap.total_cents) === Number(ddp.total_cents) && Number(dap.shipping_cents) === Number(ddp.shipping_cents),
    `DDP and DAP give the same total (${usd(ddp.total_cents)} = ${usd(dap.total_cents)})`);
  const usRc = await one(`select method from shipping_rate_cards where active and country = 'US' order by base_cents limit 1`);
  if (usRc) {
    await service();
    const usDap = await rpc(`select get_dropship_order_quote($1::jsonb, 'US', $2, 'DAP') r`, [lines, usRc.method]);
    const usDdp = await rpc(`select get_dropship_order_quote($1::jsonb, 'US', $2, 'DDP') r`, [lines, usRc.method]);
    await owner();
    ok(usDap.ok === usDdp.ok && (!usDap.ok || (usDap.incoterm === 'DAP' && Number(usDap.total_cents) === Number(usDdp.total_cents))),
      `US: DAP is no longer forced to DDP and costs the same (${usDap.ok ? usd(usDap.total_cents) : usDap.code})`);
  }
  // a product priced only by its route: product = landed − shipping (no duty part)
  await db.query('savepoint rt');
  await db.query(`update dropship_products set product_price_cents = null where id = $1`, [v1.product_id]);
  await db.query(`delete from dropship_price_tiers where product_id = $1`, [v1.product_id]);
  await db.query(`delete from dropship_routes where product_id = $1 and destination_country = 'AE' and shipping_method = 'standard'`, [v1.product_id]);
  await db.query(`insert into dropship_routes (product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_shipping_cents, est_days_min, est_days_max, is_active)
                  values ($1, 'AE', 'standard', 'DDP', 1855, 520, 3, 6, true)`, [v1.product_id]);
  await service();
  const rq = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [JSON.stringify([{ variant_id: v1.id, qty: 1, buyer_unit_price_cents: 3999 }])]);
  await owner();
  const adj = Number((await one(`select price_adjust_cents p from dropship_variants where id = $1`, [v1.id])).p ?? 0);
  ok(rq.ok === true && Number(rq.product_cents) === Math.max(0, 1855 - 520 + adj),
    `route-priced product: product ${usd(rq.product_cents)} = landed US$18.55 − shipping US$5.20${adj ? ` + variant ${usd(adj)}` : ''}`);
  await db.query('rollback to savepoint rt');

  // ═════ 3. publish checklist ═════
  const chk = (await one(`select get_dropship_publish_checklist($1) c`, [v1.product_id])).c;
  const keys = (chk.checks ?? []).map((c) => c.key);
  const dutyHit = JSON.stringify([chk.checks, chk.blockers, chk.warnings]).match(/.{0,60}(dut(y|ies)|customs value|import tax).{0,40}/i);
  ok(!dutyHit && keys.includes('hs_verified') && keys.includes('physical_data'),
    `the publish checklist has no duty item and still checks the HS code and origin (${keys.join(', ')})${dutyHit ? ' — found: ' + dutyHit[0] : ''}`);
  for (const [name, sql, key] of [
    ['HS code not checked', `update item_master set hs_verified = false, hs_verified_code = null where id = $1`, 'hs_verified'],
    ['no country of origin', `update item_master set origin_country = null where id = $1`, 'physical_data'],
  ]) {
    await db.query('savepoint ck');
    const e = await tryq(sql, [v1.item_id]);
    if (key === 'physical_data') await tryq(`update dropship_products set origin_country = null where id = $1`, [v1.product_id]);
    const c = (await one(`select get_dropship_publish_checklist($1) c`, [v1.product_id])).c;
    const failing = (c.checks ?? []).filter((x) => !x.ok).map((x) => x.key);
    ok(!e.err && c.ready === false && failing.includes(key), `${name}: blocked (${failing.join(', ')})${e.err ? ' — setup: ' + e.err : ''}`);
    await db.query('rollback to savepoint ck');
  }

  // ═════ 4. order → charge → invoice, cost-centre split ═════
  const intake = async (extId, lns, extra = {}) => { await service(); return rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: extId, external_order_name: '#' + extId.slice(-4), buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines: lns, ...extra })]); };
  const r1 = await intake(`DR-${stamp}-1`, [{ model_no: v1.model_no, qty: 2, buyer_unit_price_cents: 3999 }], { shipping_method: 'standard' });
  await owner();
  const so1 = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  const x1 = await one(`select hold_code from dropship_order_intake where store_order_id = $1`, [r1.store_order_id]);
  ok(so1?.fulfilment_mode === 'octopus_ships' && !('duties_cents' in so1) && Number(so1.subtotal_cents) === Number(so1.product_cents) + Number(so1.processing_cents) + Number(so1.shipping_cents)
     && x1.hold_code !== 'duty_unknown',
    `order created: subtotal ${usd(so1?.subtotal_cents)} = goods + processing + shipping, no duty column, hold ${x1.hold_code ?? 'none'}`);
  await as(merchant);
  const ch1 = await tryq(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r1.store_order_id]]);
  await owner();
  ok(!ch1.err && ch1.rows[0]?.r?.charged === 1, `charged from the wallet${ch1.err ? ' — ' + ch1.err : ''}`);
  const inv = await one(`select x.invoice_id, d.amount_cents from dropship_order_intake x join documents d on d.id = x.invoice_id where x.store_order_id = $1`, [r1.store_order_id]);
  const il = await all(`select description, cost_centre, amount_cents from invoice_lines where document_id = $1 order by created_at, id`, [inv.invoice_id]);
  const lineSum = il.reduce((s, l) => s + Number(l.amount_cents), 0);
  ok(lineSum === Number(inv.amount_cents) && Number(inv.amount_cents) === Number(so1.total_cents) && !il.some((l) => /dut(y|ies)/i.test(l.description)),
    `invoice ${usd(inv.amount_cents)} = order total = sum of ${il.length} lines (${il.map((l) => l.description.split(' ')[0]).join(' / ')}); no duty line`);
  const parts = (await one(`select cc_order_parts($1) p`, [r1.store_order_id])).p;
  ok(Number(parts.goods) + Number(parts.packaging) + Number(parts.pickpack) + Number(parts.shipping) === Number(so1.subtotal_cents) && Number(parts.shipping) === Number(so1.shipping_cents),
    `305 split balances: goods ${usd(parts.goods)} + pick-pack ${usd(parts.pickpack)} + packaging ${usd(parts.packaging)} + shipping ${usd(parts.shipping)} = subtotal ${usd(so1.subtotal_cents)}`);
  const unbalanced = await all(`select j.idempotency_key from journals j join ledger_entries le on le.journal_id = j.id
     where j.ref_type = 'store_order' and j.ref_id = $1 group by j.id, j.idempotency_key having sum(le.debit_cents) <> sum(le.credit_cents)`, [r1.store_order_id]);
  const centres = await all(`select la.code, sum(le.credit_cents - le.debit_cents)::bigint net from ledger_entries le join ledger_accounts la on la.id = le.account_id join journals j on j.id = le.journal_id
     where j.ref_type = 'store_order' and j.ref_id = $1 group by la.code`, [r1.store_order_id]);
  const net = (c) => Number(centres.find((r) => r.code === c)?.net ?? 0);
  ok(unbalanced.length === 0 && net('rev:shipping:partner') === Number(so1.shipping_cents) && net('rev:dropship:goods') === Number(so1.product_cents)
     && !centres.some((r) => /dut/i.test(r.code)),
    `every journal balances; shipping revenue ${usd(net('rev:shipping:partner'))} = the shipping line, goods ${usd(net('rev:dropship:goods'))}; no duty account`);

  // ═════ 5. approvals ═════
  await as(admin);
  const aq = await tryq(`select kind, source, decide_rpc from office_approval_queue('all', 500)`);
  ok(!aq.err && !aq.rows.some((r) => /dut(y|ies)|customs/i.test(`${r.kind} ${r.source} ${r.decide_rpc}`)), `the approvals queue has no duty item (${aq.rows.length} rows)${aq.err ? ' — ' + aq.err : ''}`);
  const dsa = await tryq(`select ds_staff_approvals_page('pending') r`);
  ok(!/duty_rate|customs_polic|block_below|duties/i.test(JSON.stringify(dsa.rows[0]?.r ?? {})), `Dropship approvals carry no duty item${dsa.err ? ' (' + dsa.err + ')' : ''}`);
  const old = await tryq(`select list_duty_rate_versions()`);
  const old2 = await tryq(`select list_customs_policy()`);
  ok(/does not exist/.test(old.err ?? '') && /does not exist/.test(old2.err ?? ''), 'the duty version and customs policy RPCs no longer exist');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nduty-removed: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
