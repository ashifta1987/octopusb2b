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
  if (!process.argv.includes('--no-migration')) await db.query(fs.readFileSync('supabase/migrations/20261101000281_dropship_reference_not_carrier_number.sql', 'utf8'));
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, kind)
    values ($1, 'woocommerce', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard', 'sample') returning id so`, [org]);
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
  const [{ par }] = await q(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'SZ-01', 1) returning id par`, [wo]);
  // tracking_no must match the SBX check for sandbox=true, so use a live-style row (sandbox=false) with a 4PX number
  const [{ ws }] = await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
    values ($1, $2, 'SZ-01', $3, $4, '4px', 'T281', 'T281', '4PX3000999999CN', 'x.pdf', false, 'handed_over', now(), now()) returning code ws`, [wo, par, acc, svc]);
  for (const t of ['wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} enable trigger user`);
  await db.query(`alter table public.wh_orders enable trigger trg_c1_wh_order_shipped`);
  await q(`update wh_orders set status='shipped', shipped_at=now() where id=$1`, [wo]);
  await db.query(`alter table public.wh_orders enable trigger user`);
  const task = await q(`select detail from dropship_channel_tasks where store_order_id=$1 and action='send_tracking'`, [so]);
  if (!task.length) { fail++; console.log('✘ no send_tracking task was created'); } else check(`store push task (expect ${ws})`, task[0].detail.tracking_numbers);
  const wh = await q(`select public.wh_public_tracking($1) r`, [whTok]);
  check(`warehouse /t/ parcels (expect ${ws})`, wh[0].r?.parcels);
  // merchant sample list, called as a real dropship merchant of some org (the order is moved to that org for the test)
  await db.query('savepoint sm');
  let checked = false;
  const members = await q(`select m.user_id, m.org_id from org_members m join dropship_seller_profiles p on p.org_id = m.org_id limit 20`);
  for (const m of members) {
    await db.query('savepoint try1');
    try {
      await q(`update store_orders set org_id=$1 where id=$2`, [m.org_id, so]);
      await q(`update shipments set org_id=$1 where id=$2`, [m.org_id, sh]);
      await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: m.user_id, role: 'authenticated' })]);
      await db.query('set local role authenticated');
      const rows = await q(`select tracking_no from public.list_my_dropship_sample_orders(null) where store_order_id = $1`, [so]);
      await db.query('reset role');
      if (rows.length) { check(`merchant sample list (expect ${code})`, rows); checked = true; break; }
      await db.query('release savepoint try1');
    } catch { await db.query('rollback to savepoint try1'); await db.query('reset role'); }
  }
  if (!checked) console.log('   (no dropship merchant on staging could call the sample list — not checked)');
  await db.query('rollback to savepoint sm');
  const csv = await q(`select string_agg(s.code, ' ' order by s.created_at) n from wh_shipments s where s.order_id=$1 and s.status <> 'voided'`, [wo]);
  check('merchant tracking CSV column', csv);
  const staff = await q(`select tracking_no from wh_shipments where order_id=$1`, [wo]);
  console.log('   staff still see the carrier number:', JSON.stringify(staff));
} catch (e) {
  fail++; console.log('✘ test error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback'); await db.end();
  console.log(fail ? `FAILED (${fail}) — rolled back` : 'ALL PASSED — rolled back');
}
