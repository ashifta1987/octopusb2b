// Three cost centres — Dropshipping, Warehousing, Shipping (migration 305). DB checks. STAGING ONLY, one rolled-back
// transaction. Each rule shown failing as well as passing where it can fail:
//  - duty: a DDP quote adds no separately computed duty — exactly one shipping charge, total = goods + processing + shipping;
//    the publish checklist shows no duty item; the stored order and its invoice have no duty;
//  - public-pool order (wallet): goods revenue AND goods COGS posted, pick-pack / packaging to Warehousing, shipping revenue
//    AND carrier cost to Shipping; margin computable; the lump rev:dropship nets to zero for the order;
//  - payment protection: revenue (and its costs) are split when the money is released, not before;
//  - cancellation before packing reverses the split and the costs exactly;
//  - self-ship order: no shipping line, no shipping revenue or cost, no duty;
//  - every revenue / cost entry carries its centre; invoice lines carry their centre and service;
//  - totals reconcile: order total = sum of invoice lines = ledger; every journal balances;
//  - reporting returns revenue, cost and margin for each of the three centres;
//  - no buy rate is ever exposed to a merchant: not in the quote, not in ds_order_costs, not in their ledger rows, not via cc_report.
// (The private-pool case — no goods line, no COGS, warehouse still charged — is in stock-pools-flow.test.mjs §8.)
// Run: node --env-file=.env.staging supabase/tests/cost-centres.test.mjs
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
const MIG = '20261101000305_three_cost_centres.sql';
const usd = (c) => `US$${(Number(c) / 100).toFixed(2)}`;

// net (credit − debit) per account code over every journal about this order (charge, release, split, reversal)
async function orderNet(so) {
  const rows = await all(`select la.code, la.kind, le.cost_centre, sum(le.credit_cents - le.debit_cents)::bigint net
      from ledger_entries le join ledger_accounts la on la.id = le.account_id join journals j on j.id = le.journal_id
     where (j.ref_type = 'store_order' and j.ref_id = $1)
        or (j.ref_type = 'wallet_hold' and j.ref_id in (select id from escrow_holds where store_order_id = $1 or (target_type = 'dropship_order' and target_id = $1)))
     group by la.code, la.kind, le.cost_centre`, [so]);
  const net = (c) => Number(rows.find((r) => r.code === c)?.net ?? 0);
  return { rows, net };
}

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (305 applied inside this transaction; rolled back at the end)');
  }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`,
      [`cc-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `CC ${tag}`, `cc-${tag}-${stamp}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const admin = await mkUser('admin', 'admin');
  const merchant = await mkUser('m');
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – CC ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);
  await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = now()`, [org]);
  for (const c of ['AE', 'US', 'GB']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [org]);
  await db.query(`insert into site_settings(key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true) on conflict (key) do update set value = 'true'::jsonb`);
  await db.query(`select post_journal('CC top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 900000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 900000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [org, `cc-topup-${stamp}`]);

  const v1 = await one(`select v.id, v.model_no, v.item_id, p.id product_id, p.title from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and v.pool_kind = 'public' order by v.model_no limit 1`);
  const defW = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5) where id = $1`, [v1.item_id]);
  const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v1.item_id, defW])).m);
  if (free < 30) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'CC test stock', $3, null)`, [v1.item_id, 30 - free, defW]);

  // ═════ 1. duty ═════
  const lines = JSON.stringify([{ variant_id: v1.id, qty: 2, buyer_unit_price_cents: 3999 }]);
  await service();
  const q = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [lines]);
  await owner();
  // 308: no duty table and no duty field on the quote at all (duty is in the shipping partner's price)
  ok(q.ok === true && q.incoterm === 'DDP' && !('duties_cents' in q) && q.duties_status === 'carrier'
     && Number(q.total_cents) === Number(q.product_cents) + Number(q.processing_cents) + Number(q.shipping_cents),
    `DDP quote: no separately computed duty — total ${usd(q.total_cents)} = goods ${usd(q.product_cents)} + processing ${usd(q.processing_cents)} + shipping ${usd(q.shipping_cents)} (one shipping charge); "${q.duties_label}"`);
  const rc = await one(`select * from shipping_rate_cards where id = $1`, [q.version_ids.shipping_rate_card_id]);
  const markup = Number((await one(`select ds16_shipping_markup_pct() m`)).m);
  const cardCost = Number(rc.base_cents) + Math.floor(Number(q.billed_weight_g) / rc.step_g) * Number(rc.per_100g_cents);
  const cardCostFuel = cardCost + Math.round(cardCost * Number(rc.fuel_surcharge_bp ?? 0) / 10000);
  ok(Number(q.shipping_cents) === Math.round(cardCostFuel * (100 + markup) / 100) && Number(q.shipping_cost_cents) === cardCostFuel,
    `the shipping charge is the rate card (${usd(cardCostFuel)}) + ${markup}% — nothing else added`);
  const prod = await one(`select p.id from dropship_products p where exists (select 1 from dropship_routes r where r.product_id = p.id and r.is_active and r.incoterm = 'DDP') order by p.model_no limit 1`);
  if (prod) {
    const chk = (await one(`select get_dropship_publish_checklist($1) c`, [prod.id])).c;
    ok(!JSON.stringify([chk.blockers, chk.warnings, chk.checks]).match(/dut(y|ies)/i), 'the publish checklist shows no duty item');
  }

  // ═════ 2. Octopus stock cost recorded (public pool) ═════
  await as(merchant);
  const mStock = await tryq(`select ds_record_stock_purchase($1, 10, 500, 'x') r`, [v1.item_id]);
  ok(/FORBIDDEN/.test(mStock.err ?? ''), 'a merchant cannot record Octopus stock purchases');
  await as(admin);
  const sp1 = await rpc(`select ds_record_stock_purchase($1, 100, 410, 'CC test buy 1') r`, [v1.item_id]);
  const sp2 = await rpc(`select ds_record_stock_purchase($1, 100, 450, 'CC test buy 2') r`, [v1.item_id]);
  await owner();
  const avg = await one(`select avg_unit_cost_cents, qty_basis from ds_stock_cost where item_id = $1`, [v1.item_id]);
  ok(sp1.ok && sp2.ok && Number(sp2.total_cents) === 45000, `stock purchases recorded (Dr stock at cost / Cr bank); moving average ${Number(avg.avg_unit_cost_cents).toFixed(2)}¢ over ${avg.qty_basis} units`);
  const unitCost = Number(avg.avg_unit_cost_cents);

  // ═════ 3. public-pool order, partner shipping, paid from the wallet ═════
  const intake = async (extId, lns, extra = {}) => { await service(); return rpc(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [org, JSON.stringify({
    external_order_id: extId, external_order_name: '#' + extId.slice(-4), buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines: lns, ...extra })]); };
  const r1 = await intake(`CC-${stamp}-1`, [{ model_no: v1.model_no, qty: 2, buyer_unit_price_cents: 3999 }], { shipping_method: 'standard' });
  await owner();
  const so1 = await one(`select * from store_orders where id = $1`, [r1.store_order_id]);
  ok(so1.fulfilment_mode === 'octopus_ships' && !('duties_cents' in so1), `the order stores no duty (shipping ${usd(so1.shipping_cents)}; no duty column since 308)`);
  await as(merchant);
  const ch1 = await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r1.store_order_id]]);
  await owner();
  const fv = await one(`select packaging_cents from fee_versions where id = $1`, [so1.fee_version_id]);
  const packaging = Math.min(Number(so1.processing_cents), Number(fv.packaging_cents));
  const n1 = await orderNet(r1.store_order_id);
  const cost1 = await one(`select * from ds_order_costs where store_order_id = $1`, [r1.store_order_id]);
  ok(ch1.charged === 1 && n1.net('rev:dropship') === 0, `paid; the lump rev:dropship nets to 0 for this order (moved to the centres)`);
  ok(n1.net('rev:dropship:goods') === Number(so1.product_cents) && n1.net('cogs:dropship:goods') === -Math.round(unitCost * 2)
     && cost1.goods_cost_basis === 'stock_purchases',
    `Dropshipping: goods revenue ${usd(n1.net('rev:dropship:goods'))}, COGS ${usd(-n1.net('cogs:dropship:goods'))} (2 × average cost) → margin ${usd(n1.net('rev:dropship:goods') + n1.net('cogs:dropship:goods'))}`);
  ok(n1.net('rev:warehouse:pickpack') === Number(so1.processing_cents) - packaging && n1.net('rev:warehouse:packaging') === packaging,
    `Warehousing: pick and pack ${usd(n1.net('rev:warehouse:pickpack'))} + packaging ${usd(n1.net('rev:warehouse:packaging'))} = processing ${usd(so1.processing_cents)}`);
  ok(n1.net('rev:shipping:partner') === Number(so1.shipping_cents) && n1.net('exp:shipping:carrier') === -Number(cost1.shipping_cost_cents) && Number(cost1.shipping_cost_cents) > 0
     && n1.net('ap:shipping:carriers') === Number(cost1.shipping_cost_cents),
    `Shipping: revenue ${usd(so1.shipping_cents)}, carrier cost ${usd(cost1.shipping_cost_cents)} (owed to the carrier) → margin ${usd(Number(so1.shipping_cents) - Number(cost1.shipping_cost_cents))}`);
  ok(!n1.rows.some((r) => /dut/i.test(r.code)), 'no duty account anywhere');
  const untagged = n1.rows.filter((r) => ['revenue', 'expense'].includes(r.kind) && r.net !== '0' && !r.cost_centre && r.code !== 'rev:dropship');
  ok(untagged.length === 0, `every revenue / cost entry carries its centre${untagged.length ? ' — untagged: ' + untagged.map((r) => r.code).join(', ') : ''}`);
  const unbalanced = await all(`select j.idempotency_key, sum(le.debit_cents) d, sum(le.credit_cents) c from journals j join ledger_entries le on le.journal_id = j.id
     where j.ref_type = 'store_order' and j.ref_id = $1 group by j.id, j.idempotency_key having sum(le.debit_cents) <> sum(le.credit_cents)`, [r1.store_order_id]);
  ok(unbalanced.length === 0, 'every journal for the order balances (debits = credits)');

  // invoice: lines carry centre + service; order total = sum of lines = ledger
  const inv = await one(`select x.invoice_id, d.amount_cents, d.subtotal_cents, d.vat_cents from dropship_order_intake x join documents d on d.id = x.invoice_id where x.store_order_id = $1`, [r1.store_order_id]);
  const il = await all(`select description, service, cost_centre, amount_cents from invoice_lines where document_id = $1 order by created_at, id`, [inv.invoice_id]);
  const lineSum = il.reduce((s, l) => s + Number(l.amount_cents), 0);
  const byCc = (c) => il.filter((l) => l.cost_centre === c).reduce((s, l) => s + Number(l.amount_cents), 0);
  ok(lineSum === Number(inv.amount_cents) && Number(inv.amount_cents) === Number(so1.total_cents) && !il.some((l) => /^Duties/.test(l.description)),
    `order total ${usd(so1.total_cents)} = invoice ${usd(inv.amount_cents)} = sum of ${il.length} lines; no duty line`);
  ok(byCc('dropshipping') === n1.net('rev:dropship:goods') && byCc('warehousing') === Number(so1.processing_cents) && byCc('shipping') === Number(so1.shipping_cents)
     && il.find((l) => /^Shipping/.test(l.description))?.service === 'shipping' && il.find((l) => /^Processing/.test(l.description))?.service === 'warehouse',
    `invoice lines by centre match the ledger: ${il.map((l) => `${l.description.split(' ')[0]} → ${l.cost_centre ?? 'none'}/${l.service}`).join(', ')}`);

  // ═════ 4. cancellation before packing reverses it exactly ═════
  const r2 = await intake(`CC-${stamp}-2`, [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 3999 }], { shipping_method: 'standard' });
  await as(merchant);
  await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r2.store_order_id]]);
  await owner();
  const before = await orderNet(r2.store_order_id);
  await as(merchant);
  const canc = await tryq(`select ds_order_cancel($1, 'test') r`, [r2.store_order_id]);
  await owner();
  const after = await orderNet(r2.store_order_id);
  const centreCodes = ['rev:dropship:goods', 'cogs:dropship:goods', 'rev:warehouse:pickpack', 'rev:warehouse:packaging', 'rev:shipping:partner', 'exp:shipping:carrier'];
  ok(before.net('rev:dropship:goods') > 0 && !canc.err && centreCodes.every((c) => after.net(c) === 0),
    `cancelled before packing: every centre account (revenue and cost) is back to 0${canc.err ? ' — ' + canc.err : ''}`);

  // ═════ 5. payment protection: split on release, not before ═════
  const r3 = await intake(`CC-${stamp}-3`, [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 3999 }], { shipping_method: 'standard' });
  await as(merchant);
  await rpc(`select ds_order_charge($1::uuid[], 'protection') r`, [[r3.store_order_id]]);
  await owner();
  const held = await orderNet(r3.store_order_id);
  const hold = await one(`select id, amount_cents from escrow_holds where store_order_id = $1 or (target_type = 'dropship_order' and target_id = $1) order by created_at desc limit 1`, [r3.store_order_id]);
  ok(hold && held.net('rev:dropship:goods') === 0, 'protection: nothing is recognised while the money is held');
  const rel = await tryq(`select execute_escrow_action_internal($1, 'release', $2, 'cc test', $3, null) r`, [hold.id, hold.amount_cents, admin]);
  const released = await orderNet(r3.store_order_id);
  const so3 = await one(`select * from store_orders where id = $1`, [r3.store_order_id]);
  ok(!rel.err && released.net('rev:dropship:goods') === Number(so3.product_cents) && released.net('rev:shipping:partner') === Number(so3.shipping_cents)
     && released.net('cogs:dropship:goods') < 0 && released.net('exp:shipping:carrier') < 0,
    `released: goods ${usd(released.net('rev:dropship:goods'))} with COGS, shipping ${usd(released.net('rev:shipping:partner'))} with carrier cost${rel.err ? ' — ' + rel.err : ''}`);

  // ═════ 6. self ship: no shipping line, no shipping revenue or cost, no duty ═════
  const r4 = await intake(`CC-${stamp}-4`, [{ model_no: v1.model_no, qty: 1, buyer_unit_price_cents: 3999 }], { shipping_method: 'self_ship' });
  await as(merchant);
  await rpc(`select ds_order_charge($1::uuid[], 'wallet') r`, [[r4.store_order_id]]);
  await owner();
  const n4 = await orderNet(r4.store_order_id);
  const inv4 = await one(`select invoice_id from dropship_order_intake where store_order_id = $1`, [r4.store_order_id]);
  const il4 = await all(`select description, cost_centre from invoice_lines where document_id = $1`, [inv4.invoice_id]);
  ok(n4.net('rev:shipping:partner') === 0 && n4.net('exp:shipping:carrier') === 0 && !il4.some((l) => /^(Shipping|Duties)/.test(l.description)) && n4.net('rev:dropship:goods') > 0,
    `self ship: no shipping or duty line, no shipping revenue or carrier cost (lines: ${il4.map((l) => l.description.split(' ')[0]).join(' / ')})`);

  // ═════ 7. reporting ═════
  await as(admin);
  const rep = await rpc(`select cc_report(current_date, current_date) r`);
  const c = (k) => rep.centres.find((x) => x.centre === k);
  ok(['dropshipping', 'warehousing', 'shipping'].every((k) => c(k) && 'revenue_cents' in c(k) && 'cost_cents' in c(k) && 'margin_cents' in c(k))
     && Number(c('dropshipping').cost_cents) > 0 && Number(c('shipping').cost_cents) > 0 && Number(c('warehousing').revenue_cents) > 0,
    `report: ${rep.centres.map((x) => `${x.centre} revenue ${usd(x.revenue_cents)} · cost ${usd(x.cost_cents)} · margin ${usd(x.margin_cents)}`).join(' | ')}`);

  // ═════ 8. no buy rate exposed to a merchant ═════
  await as(merchant);
  const mq = await rpc(`select get_dropship_order_quote($1::jsonb, 'AE', 'standard', 'DDP') r`, [lines]);
  const mCosts = await tryq(`select * from ds_order_costs`);
  const mStockCost = await tryq(`select * from ds_stock_cost`);
  const mLedger = await tryq(`select la.code from ledger_entries le join ledger_accounts la on la.id = le.account_id`);
  const mRep = await tryq(`select cc_report() r`);
  const mCol = await tryq(`select shipping_cost_cents from ds_order_costs limit 1`);
  ok(!('shipping_cost_cents' in mq) && !('shipping_markup_pct' in mq) && (mCosts.err || mCosts.rows.length === 0) && (mStockCost.err || mStockCost.rows.length === 0)
     && (mLedger.err || !mLedger.rows.some((r) => /^(cogs|exp|ap|inv):/.test(r.code))) && /FORBIDDEN/.test(mRep.err ?? '') && (mCol.err || mCol.rows.length === 0),
    'a merchant sees no carrier cost, markup, stock cost or COGS — quote, cost tables, their ledger rows and the report all withhold it');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\ncost-centres: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
