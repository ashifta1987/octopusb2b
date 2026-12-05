// Stock pools pass 2 (migration 298) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - request: only a company approved for dropshipping; lands as 'requested' with a due date;
//  - quote above the manager's limit routes to the owner (request_approval); approving it makes the quote visible to the merchant;
//  - accept → stock purchase proforma; paying it → paid, then title transfer, then the merchant stock owner row (not before);
//  - receive: a merchant notice takes only their private items; "Octopus stock" refuses a private item;
//  - counted in → published to the merchant's catalogue when the checklist passes (nothing published when it fails, merchant told);
//  - a second merchant can't see the product at all;
//  - a private-pool order has NO product charge and NO product line on its invoice (this test fails if it ever does);
//  - storage accrues only after the free period and is billed on a monthly fee invoice.
// Run: node --env-file=.env.staging supabase/tests/stock-pools-flow.test.mjs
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
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] })]); await db.query('set local role authenticated'); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await db.query('set local role service_role'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

try {
  await db.query('begin');
  for (const m of ['20261101000297_stock_pools_owner.sql', '20261101000298_stock_pools_flow.sql']) {
    if (!(await one(`select count(*)::int n from _migrations where name = $1`, [m])).n) { await db.query(fs.readFileSync(`supabase/migrations/${m}`, 'utf8')); console.log(`  (${m} applied inside this transaction)`); }
  }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pp2-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PP2 ${tag}`, `pp2-${tag}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const mkMerchant = async (tag, status = 'on') => {
    const uid = await mkUser(tag);
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – PP2 ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', $2, now()) on conflict (org_id, service) do update set status = excluded.status`, [org, status]);
    for (const c of ['AE', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
    return { uid, org };
  };
  const A = await mkMerchant('a');
  const B = await mkMerchant('b');
  const OFF = await mkMerchant('off', 'off');
  const admin = await mkUser('admin', 'admin');
  const whStaff = await mkUser('wh', 'warehouse');
  const wh = (await one(`select default_warehouse_code() c`)).c;
  await db.query(`insert into warehouse_staff(user_id, warehouse_code, role) values ($1, $2, 'supervisor')`, [whStaff, wh]);
  await db.query(`select post_journal('PP2 top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', 5000000::bigint, 'credit', 0),
                   jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', 5000000::bigint, 'org', $1)), $2, 'topup', 'organization', $1)`, [A.org, `pp2-topup-${stamp}`]);
  const src = await one(`select id from products order by created_at limit 1`);

  // ── 1. request ──
  await as(OFF.uid);
  const offReq = await tryq(`select pp_request($1, 500, true, 'AE', null) r`, [src.id]);
  await as(A.uid);
  const req = (await one(`select pp_request($1, 500, true, 'AE', 'for our UAE store') r`, [src.id])).r;
  await owner();
  const pool = await one(`select * from private_pools where id = $1`, [req.id]);
  ok(/NOT_APPROVED/.test(offReq.err ?? '') && pool.status === 'requested' && pool.due_at && pool.merchant_id === A.org,
    `request: refused for a company not approved for dropshipping; ${req.code} lands as requested with a due date`);

  // ── 2. quote → approval (owner, no manager limits) → quoted ──
  await as(admin);
  const shortAbandon = await tryq(`select pp_quote($1, 900, 500, 30, 'm3 rate per fee schedule', 'short', null) r`, [pool.id]);
  const q = (await one(`select pp_quote($1, 900, 500, 30, 'Storage per m³ per day from the fee schedule after the free period', 'Stock left unsold 90 days after the free period may be disposed of at the owner''s cost after 30 days'' notice.', null) r`, [pool.id])).r;
  await owner();
  const appr = await one(`select * from approvals where id = $1`, [q.approval.id]);
  ok(/ABANDONMENT_REQUIRED/.test(shortAbandon.err ?? '') && appr.approver === 'owner' && appr.status === 'pending' && q.status === 'requested' && Number(q.total_cents) === 450000,
    `quote ${q.total_cents} cents routes to the owner through request_approval (approver ${appr.approver}); not visible to the merchant until approved`);
  // an unapproved quote is invisible to the merchant (299): no cost on the row, the draft column is not readable
  await as(A.uid);
  const peek = await one(`select agreed_unit_cost_cents, agreed_qty from private_pools where id = $1`, [pool.id]);
  const draft = await tryq(`select pending_quote from private_pools where id = $1`, [pool.id]);
  await as(admin);
  const requote = (await one(`select pp_quote($1, 880, 500, 30, 'Storage per m³ per day from the fee schedule after the free period', 'Stock left unsold 90 days after the free period may be disposed of at the owner''s cost after 30 days'' notice.', null) r`, [pool.id])).r;
  await owner();
  const apprAmt = await one(`select amount_cents from approvals where id = $1`, [appr.id]);
  ok(peek.agreed_unit_cost_cents === null && peek.agreed_qty === null && /permission denied/.test(draft.err ?? '') && requote.approval.id === appr.id && Number(apprAmt.amount_cents) === 440000,
    'the merchant can’t read an unapproved quote; a re-quote updates the pending approval’s amount (440000)');
  await as(admin);
  await db.query(`select decide_approval($1, 'approved', 'ok')`, [appr.id]);
  await owner();
  const quoted = await one(`select status, quoted_at from private_pools where id = $1`, [pool.id]);
  const note = await one(`select count(*)::int n from notifications where org_id = $1 and title ilike '%quote is ready%'`, [A.org]);
  const agreed = await one(`select agreed_unit_cost_cents from private_pools where id = $1`, [pool.id]);
  ok(quoted.status === 'quoted' && quoted.quoted_at && Number(agreed.agreed_unit_cost_cents) === 880, `approving the approval makes the (latest) quote ready (merchant notified: ${note.n})`);

  // ── 3. accept → proforma; pay → paid → title → owner ──
  await as(A.uid);
  const acc = (await one(`select pp_accept_quote($1) r`, [pool.id])).r;
  await owner();
  const ownerBefore = await one(`select count(*)::int n from stock_owners where kind = 'merchant' and org_id = $1`, [A.org]);
  const sp0 = await one(`select paid_at, title_transferred_at from stock_purchases where id = $1`, [acc.stock_purchase_id]);
  ok(acc.invoice_id && ownerBefore.n === 0 && !sp0.paid_at && !sp0.title_transferred_at, `accept → stock purchase invoice ${acc.invoice_number}; no title and no owner row before payment`);
  await as(A.uid);
  const pay = await tryq(`select pay_service_proforma($1, 440000, 'wallet', null, $2) r`, [acc.invoice_id, `pp2-pay-${stamp}`]);
  await owner();
  const sp1 = await one(`select paid_at, title_transferred_at from stock_purchases where id = $1`, [acc.stock_purchase_id]);
  const mOwner = await one(`select id from stock_owners where kind = 'merchant' and org_id = $1`, [A.org]);
  const poolPaid = await one(`select status from private_pools where id = $1`, [pool.id]);
  ok(!pay.err && sp1.paid_at && sp1.title_transferred_at && mOwner && poolPaid.status === 'paid',
    `paid from the wallet → paid, title transferred, merchant owner created, pool paid${pay.err ? ' — ' + pay.err : ''}`);
  if (!mOwner) throw new Error('no merchant owner');

  // ── 4. private product (clone of a complete active product, visible only to A) ──
  const srcP = await one(`select p.*, v.item_id src_item from dropship_products p join dropship_variants v on v.product_id = p.id
     where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null and coalesce(cardinality(p.images), 0) > 0 order by p.model_no limit 1`);
  const pPriv = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, visible_to_org_id, images, specs,
                    weight_g, dimensions_cm, min_order_qty, product_price_cents, origin_country)
     select title || ' (private)', description, category, source_type, fulfilment_type, 'draft', $2, images, specs, weight_g, dimensions_cm, min_order_qty, product_price_cents, origin_country
       from dropship_products where id = $1 returning id`, [srcP.id, A.org])).id;
  const vPriv = await one(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning id, item_id, model_no`, [pPriv]);
  await db.query(`update item_master t set weight_g = s.weight_g, box_l_cm = s.box_l_cm, box_w_cm = s.box_w_cm, box_h_cm = s.box_h_cm, hs_code = s.hs_code,
                    origin_country = s.origin_country, has_battery = s.has_battery, has_liquid = s.has_liquid, has_magnet = s.has_magnet, has_powder = s.has_powder
                    from item_master s where s.id = $2 and t.id = $1`, [vPriv.item_id, srcP.src_item]);
  await db.query(`insert into dropship_routes (product_id, destination_country, shipping_method, incoterm, landed_price_cents, est_shipping_cents, est_duties_cents, est_days_min, est_days_max, carrier, is_active)
                  select $1, destination_country, shipping_method, incoterm, landed_price_cents, est_shipping_cents, est_duties_cents, est_days_min, est_days_max, carrier, is_active from dropship_routes where product_id = $2`, [pPriv, srcP.id]);
  await as(admin);
  await db.query(`select pp_attach_variant($1, $2)`, [pool.id, vPriv.id]);
  await owner();
  ok((await one(`select pool_kind, private_owner_id from dropship_variants where id = $1`, [vPriv.id])).private_owner_id === mOwner.id, 'staff link the private product to the pool: its variant sells only the merchant’s units');

  // ── 5. receive ──
  const pubVar = await one(`select v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id where v.pool_kind = 'public' and p.fulfilment_type = 'fast_ship' limit 1`);
  await as(whStaff);
  const asnOk = await tryq(`select wh_staff_create_owner_asn($1, $2, 'PO-PP2', current_date + 3, $3::jsonb) r`, [wh, mOwner.id, JSON.stringify([{ item_id: vPriv.item_id, qty: 100, cartons: 2 }])]);
  const asnWrong = await tryq(`select wh_staff_create_owner_asn($1, $2, 'PO-PP2', current_date + 3, $3::jsonb) r`, [wh, mOwner.id, JSON.stringify([{ item_id: pubVar.item_id, qty: 1, cartons: 1 }])]);
  const asnOcto = await tryq(`select wh_staff_create_asn($1, null, 'PO-X', current_date + 3, $2::jsonb) r`, [wh, JSON.stringify([{ item_id: vPriv.item_id, qty: 1, cartons: 1 }])]);
  const owners = (await one(`select wh_stock_notice_owners() r`)).r;
  await owner();
  const asnRow = asnOk.rows[0] ? await one(`select stock_owner_id, org_id from wh_asns where id = $1`, [asnOk.rows[0].r.id]) : null;
  ok(asnRow?.stock_owner_id === mOwner.id && asnRow.org_id === null && /LINE_OWNER_MISMATCH/.test(asnWrong.err ?? '') && /LINE_OWNER_MISMATCH/.test(asnOcto.err ?? '')
     && owners.some((o) => o.kind === 'merchant' && o.owner_id === mOwner.id),
    `receive: the Stock owner list includes the merchant; their notice takes only their items; "Octopus stock" refuses a private item${asnOk.err ? ' — ' + asnOk.err : ''}`);

  // ── 6. counted in → checklist fails → nothing published, merchant told; fixed → published ──
  // the inbound movement the count-in posts (the count screens themselves are covered by the stock-flow tests)
  await owner();
  await db.query(`select set_config('octopus.wh_internal', 'true', true)`);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 40, 'PP2 counted in', $2, null)`, [vPriv.item_id, wh]);
  const chk = (await one(`select get_dropship_publish_checklist($1) c`, [pPriv])).c;
  const st1 = await one(`select status from dropship_products where id = $1`, [pPriv]);
  const pool1 = await one(`select status, storage_free_until from private_pools where id = $1`, [pool.id]);
  const told = await all(`select title, body from notifications where org_id = $1 order by created_at desc limit 5`, [A.org]);
  if (chk.ready) {
    ok(st1.status === 'active' && pool1.status === 'stocked', 'counted in with a passing checklist → published to the merchant’s catalogue, pool stocked');
  } else {
    ok(st1.status === 'draft' && pool1.status === 'stocked' && told.some((t) => /not ready/.test(t.title)),
      `counted in with a failing checklist → NOT published; merchant told what is outstanding (${(chk.blockers ?? []).slice(0, 3).join(' · ')})`);
  }
  ok(Boolean(pool1.storage_free_until), `free storage runs to ${pool1.storage_free_until?.toISOString?.().slice(0, 10) ?? pool1.storage_free_until}`);
  // publish directly (as staff would after fixing the checklist) to continue with the order checks
  await db.query(`select set_config('octopus.publishing_dropship_product', 'true', true)`);
  await db.query(`update dropship_products set status = 'active' where id = $1`, [pPriv]);
  await db.query(`select set_config('octopus.publishing_dropship_product', '', true)`);

  // ── 7. second merchant sees nothing ──
  const visB = (await one(`select ds_product_visible(p, $2) v from dropship_products p where p.id = $1`, [pPriv, B.org])).v;
  const visA = (await one(`select ds_product_visible(p, $2) v from dropship_products p where p.id = $1`, [pPriv, A.org])).v;
  ok(visB === false && visA === true, 'another merchant: the private product is absent (not visible at all); the owner sees it');

  // ── 8. private-pool order: no product charge, no product line ──
  await service();
  await db.query(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [A.org]);
  const route = await one(`select destination_country c, shipping_method m from dropship_routes where product_id = $1 and is_active order by destination_country = 'AE' desc limit 1`, [pPriv]);
  const intake = (await one(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [A.org, JSON.stringify({
    external_order_id: `PP2-${stamp}`, external_order_name: '#PP2', buyer_name: 'Omar Saleh', buyer_phone: '+971500000000',
    address: { name: 'Omar Saleh', line1: '12 Marina Walk', city: 'Dubai', country: route?.c ?? 'AE' }, risk: 'low', shipping_method: route?.m,
    lines: [{ variant_id: vPriv.id, qty: 2, buyer_unit_price_cents: 3999 }] })])).r;
  await owner();
  const so = intake.store_order_id ? await one(`select product_cents, processing_cents, shipping_cents, total_cents from store_orders where id = $1`, [intake.store_order_id]) : null;
  ok(so && Number(so.product_cents) === 0, `private-pool order: product charge is 0 (${JSON.stringify(so ?? intake).slice(0, 160)})`);
  if (so) {
    await as(A.uid);
    const ch = await tryq(`select ds_order_charge($1::uuid[], 'wallet') r`, [[intake.store_order_id]]);
    await owner();
    const inv = await one(`select invoice_id from dropship_order_intake where store_order_id = $1`, [intake.store_order_id]);
    const lines = inv?.invoice_id ? await all(`select description, amount_cents from invoice_lines where document_id = $1`, [inv.invoice_id]) : [];
    ok(!ch.err && lines.length > 0 && !lines.some((l) => /^Products/.test(l.description)),
      `the invoice has NO product line — ${lines.map((l) => l.description.split(' ')[0]).join(' / ')}${ch.err ? ' — ' + ch.err : ''}`);
    // 305: no goods revenue and no COGS for Octopus on private stock; the warehouse services are still charged
    if (await one(`select 1 x from _migrations where name = '20261101000305_three_cost_centres.sql'`)) {
      const cc = await all(`select la.code, sum(le.credit_cents - le.debit_cents)::bigint net from ledger_entries le join ledger_accounts la on la.id = le.account_id
         join journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = $1 and la.kind in ('revenue', 'expense') group by la.code`, [intake.store_order_id]);
      const net = (c) => Number(cc.find((x) => x.code === c)?.net ?? 0);
      ok(net('rev:dropship:goods') === 0 && net('cogs:dropship:goods') === 0 && net('rev:warehouse:pickpack') + net('rev:warehouse:packaging') === Number(so.processing_cents),
        `cost centres: no goods line and no COGS; warehousing still charged ${net('rev:warehouse:pickpack') + net('rev:warehouse:packaging')} (${cc.map((x) => `${x.code} ${x.net}`).join(', ')})`);
    }
  }

  // ── 9. storage: only after the free period; monthly fee invoice ──
  // a storage rate on the active fee version (fee versions are immutable; the guard is lifted only inside this rolled-back test)
  await db.query(`alter table fee_versions disable trigger trg_guard_fee_versions`);
  await db.query(`update fee_versions set storage_per_cbm_day_cents = 150 where id = (select id from fee_versions where status = 'active' order by created_at desc limit 1)`);
  await db.query(`alter table fee_versions enable trigger trg_guard_fee_versions`);
  await db.query(`update private_pools set storage_free_until = current_date - 5 where id = $1`, [pool.id]);
  const inFree = Number((await one(`select pp_storage_accrue(current_date - 7) n`)).n);
  const after = Number((await one(`select pp_storage_accrue(current_date - 1) n`)).n);
  const acc1 = await one(`select cbm, amount_cents from pp_storage_accruals where owner_id = $1 and accrual_date = current_date - 1`, [mOwner.id]);
  const accFree = await one(`select count(*)::int n from pp_storage_accruals where owner_id = $1 and accrual_date = current_date - 7`, [mOwner.id]);
  ok(accFree.n === 0 && acc1 && Number(acc1.amount_cents) > 0, `storage: nothing during the free period (${inFree}); after it ${acc1?.cbm} m³ → ${acc1?.amount_cents} cents for the day (${after})`);
  const billed = Number((await one(`select pp_storage_bill(date_trunc('month', current_date - 1)::date) n`)).n);
  const doc = await one(`select d.doc_type, d.amount_cents, (select description from invoice_lines il where il.document_id = d.id limit 1) line
     from pp_storage_accruals a join documents d on d.id = a.billed_document_id where a.owner_id = $1 limit 1`, [mOwner.id]);
  ok(billed >= 1 && doc && /Storage of your private stock/.test(doc.line ?? ''), `monthly fee invoice issued (${doc?.doc_type}, ${doc?.amount_cents} cents: "${doc?.line}")`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nstock-pools-flow: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
