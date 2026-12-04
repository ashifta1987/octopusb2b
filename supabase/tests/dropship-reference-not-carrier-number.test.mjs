// Migration 281 test — STAGING, one transaction, ROLLED BACK. node --env-file=.env.staging <file> [--no-migration]
// A dropship order ships with a 4PX-style number; the buyer page, the store push task, the merchant CSV and the merchant's
// sample list must show our reference (WS-… / SHP-…), never "4PX…".
import pg from 'pg';
import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let fail = 0;
const check = (label, obj) => {
  const s = JSON.stringify(obj);
  if (s.includes('4PX')) { fail++; console.log(`✘ ${label}: carrier number visible\n   ${s.slice(0, 400)}`); }
  else console.log(`✔ ${label}: our reference only\n   ${s.slice(0, 400)}`);
};
try {
  await db.query('begin');
  // --before: undo 281 inside this transaction to prove the test catches the leak; --no-migration: test the database as it is
  if (process.argv.includes('--before')) await db.query(fs.readFileSync('supabase/migrations/down/20261101000281_dropship_reference_not_carrier_number.down.sql', 'utf8'));
  else if (!process.argv.includes('--no-migration')) await db.query(fs.readFileSync('supabase/migrations/20261101000281_dropship_reference_not_carrier_number.sql', 'utf8'));
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, kind)
    values ($1, 'woocommerce', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard', 'sample') returning id so`, [org]);
  // one sample line (the sample list joins store_order_items) — any existing catalogue variant
  const [v] = await q(`select v.id, v.product_id, im.id as item_id from dropship_variants v join item_master im on true limit 1`);
  const vcols = await q(`select column_name from information_schema.columns where table_name='dropship_variants' and column_name='item_id'`);
  const item = vcols.length ? (await q(`select item_id from dropship_variants where id=$1`, [v.id]))[0].item_id ?? v.item_id : v.item_id;
  await q(`insert into store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, fulfilment_type, qty, unit_product_cents, line_product_cents, declared_usd_cents)
    values ($1, $2, $3, $4, 'T281', 'Test sample', 'fast_ship', 1, 100, 100, 100)`, [so, v.product_id, v.id, item]);
  // legacy dropship shipment (public /t/ dropship path + sample list)
  const [{ sh, code }] = await q(`insert into shipments (org_id, carrier_code, store_order_id, tracking_no, status) values ($1, '4px', $2, '4PX3000123456CN', 'in_transit') returning id sh, code`, [org, so]);
  const dsTok = 'ef'.repeat(16);
  await q(`update shipments set tracking_token=$1 where id=$2`, [dsTok, sh]);
  const ds = await q(`select public.get_public_dropship_tracking($1) r`, [dsTok]);
  check(`dropship /t/ (expect ${code})`, { tracking_no: ds[0].r?.tracking_no });

  // warehouse order for the same store order → shipped → store push task
  for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
  await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`); // test-only, rolled back
  const [{ acc }] = await q(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('SZ-01', '4px', 'T281', 'sandbox') returning id acc`);
  const [{ svc }] = await q(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, 'SZ-01', 'T281', 'T281') returning id svc`, [acc]);
  const whTok = '12'.repeat(16);
  const [{ wo }] = await q(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, tracking_token)
    values ('SZ-01', 'dropship', $1, 'Buyer', '{"a":1}', 'AE', 'labelled', $2) returning id wo`, [so, whTok]);
  const wsCodes = [];
  for (let i = 1; i <= 3; i++) {
    const [{ par }] = await q(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'SZ-01', $2) returning id par`, [wo, i]);
    const [{ code: c }] = await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
      values ($1, $2, 'SZ-01', $3, $4, '4px', 'T281', 'T281', $5, 'x.pdf', false, 'handed_over', now(), now()) returning code`, [wo, par, acc, svc, `4PX300099999${i}CN`]);
    wsCodes.push(c);
  }
  const ws = wsCodes.join(' ');
  for (const t of ['wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} enable trigger user`);
  await db.query(`alter table public.wh_orders enable trigger trg_c1_wh_order_shipped`);
  await q(`update wh_orders set status='shipped', shipped_at=now() where id=$1`, [wo]);
  await db.query(`alter table public.wh_orders enable trigger user`);
  const task = await q(`select detail from dropship_channel_tasks where store_order_id=$1 and action='send_tracking'`, [so]);
  if (!task.length) { fail++; console.log('✘ no send_tracking task was created'); } else check(`store push task (expect ${ws})`, task[0].detail.tracking_numbers);
  const wh = await q(`select public.wh_public_tracking($1) r`, [whTok]);
  check(`warehouse /t/ parcels (expect ${ws})`, wh[0].r?.parcels);
  // ── merchant surfaces, called as a REAL dropship merchant seeded with the app's own RPC (request_dropship_access →
  //    activate_my_dropship), inside this transaction so staging is left unchanged ──
  const [m] = await q(`select m.user_id, m.org_id from org_members m
      where not exists (select 1 from user_roles r where r.user_id = m.user_id)
        and not exists (select 1 from suppliers x where x.user_id = m.user_id)
        and m.created_at = (select min(m2.created_at) from org_members m2 where m2.user_id = m.user_id)
      limit 1`);
  if (!m) { fail++; console.log('✘ no plain customer user on staging to seed as a merchant'); }
  else {
    await q(`update store_orders set org_id=$1 where id=$2`, [m.org_id, so]);
    await q(`update shipments set org_id=$1 where id=$2`, [m.org_id, sh]);
    await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: m.user_id, role: 'authenticated' })]);
    await db.query('set local role authenticated');
    const act = await q(`select public.request_dropship_access('woocommerce', 'test-store.example.com', 'Under 100', array['AE']) r`);
    console.log('   seeded merchant:', JSON.stringify(act[0].r));
    const exp = await q(`select public.c0_tracking_export(null, null) r`);
    const mine = (exp[0].r ?? []).filter((x) => x.order_number && JSON.stringify(x).includes('WS-'));
    if (!(exp[0].r ?? []).length) { fail++; console.log('✘ tracking CSV export returned no rows for the seeded merchant'); }
    check(`merchant tracking CSV via c0_tracking_export (expect ${ws})`, exp[0].r);
    if (!mine.length) { fail++; console.log('✘ the CSV did not contain our references'); }
    const smp = await q(`select tracking_no from public.list_my_dropship_sample_orders(null) where store_order_id = $1`, [so]);
    if (!smp.length) { fail++; console.log('✘ sample list returned nothing for the seeded merchant'); }
    check(`merchant sample list via list_my_dropship_sample_orders (expect ${code})`, smp);
    await db.query('reset role');
    await q(`select set_config('request.jwt.claims', '', true)`);
  }
  const staff = await q(`select tracking_no from wh_shipments where order_id=$1`, [wo]);
  console.log('   staff still see the carrier number:', JSON.stringify(staff));
} catch (e) {
  fail++; console.log('✘ test error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback'); await db.end();
  console.log(fail ? `FAILED (${fail}) — rolled back` : 'ALL PASSED — rolled back');
}
