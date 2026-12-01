// Fix 1 test (migration 279) — STAGING, everything inside one transaction that is ROLLED BACK.
// Run from repo root: node --env-file=.env.staging <this file> [--no-migration]
import pg from 'pg';
import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
const LEAKS = ['4PX', '4px', '递四方', '深圳', '宝安', '转运', 'Shenzhen', 'Guangzhou', 'hub', 'HUB', 'SZX', 'YunExpress', '云途', 'sorting centre', 'Departed', 'ARRIVED'];
let fail = 0;
const check = (label, obj) => {
  const s = JSON.stringify(obj);
  const found = LEAKS.filter((w) => s.includes(w));
  if (found.length) { fail++; console.log(`✘ ${label}: LEAK ${found.join(', ')}\n   ${s}`); } else console.log(`✔ ${label}: no raw carrier text\n   ${s}`);
};
const asRole = async (role, claims, fn) => {
  await q(`select set_config('request.jwt.claims', $1, true)`, [claims ? JSON.stringify(claims) : '']);
  await db.query(`set local role ${role}`);
  try { return await fn(); } finally { await db.query('reset role'); await q(`select set_config('request.jwt.claims', '', true)`); }
};
try {
  await db.query('begin');
  if (!process.argv.includes('--no-migration')) {
    await db.query(fs.readFileSync('supabase/migrations/20261101000279_public_tracking_fail_closed.sql', 'utf8'));
    console.log('migration 279 applied inside the test transaction');
  }
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ admin }] = await q(`select user_id admin from user_roles where role_code='admin' limit 1`);
  const [{ cust }] = await q(`select m.user_id cust from org_members m where not exists (select 1 from user_roles r where r.user_id=m.user_id and r.role_code in ('admin','staff','ops','finance')) limit 1`);

  // ── A. dropship path: shipments + tracking_events (free-text status → the unmapped case) ──
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method)
    values ($1, 'shopify', 'Test Buyer', '{"line1":"x"}', 'AE', 'USD', 'standard') returning id so`, [org]);
  const [{ sh, tok }] = await q(`insert into shipments (org_id, carrier_code, store_order_id, tracking_no, status)
    values ($1, '4px', $2, 'TST279000001', 'in_transit') returning id sh, tracking_token tok`, [org, so]);
  let token = tok;
  if (!token) { token = 'ab'.repeat(16); await q(`update shipments set tracking_token=$1 where id=$2`, [token, sh]); }
  await q(`insert into tracking_events (shipment_id, org_id, status, description, location, occurred_at) values
    ($1, $2, 'ARRIVED_SZX_HUB', '已到达深圳转运中心 4PX 递四方', '深圳宝安', now() - interval '2 hours'),
    ($1, $2, 'in_transit', 'Departed Guangzhou hub (4PX)', 'Guangzhou, CN', now() - interval '1 hour'),
    ($1, $2, 'delivered', 'Delivered — signed 4PX courier', 'Shenzhen', now())`, [sh, org]);
  const anonDs = await asRole('anon', { role: 'anon' }, () => q(`select public.get_public_dropship_tracking($1) r`, [token]));
  check('A1 dropship /t/ as anon (Chinese hub + unmapped status)', anonDs[0].r?.events);
  if (cust) {
    const custDs = await asRole('authenticated', { sub: cust, role: 'authenticated' }, () => q(`select public.get_public_dropship_tracking($1) r`, [token]));
    check('A2 dropship /t/ as a signed-in customer', custDs[0].r?.events);
  }
  if (!process.argv.includes('--no-migration')) {
  const apiEv = await asRole('service_role', { role: 'service_role' }, () => q(`select public.tracking_events_public($1) r`, [sh]));
  check('A3 merchant API events (service role)', apiEv[0].r);
  }

  // ── B. a staff-edited mapping label that names the carrier must fall back to generic wording ──
  await db.query('savepoint b');
  await q(`update status_mappings set merchant_label='Handed to 4PX' where source_domain='3pl_shipment' and source_status='in_transit'`);
  const lbl = await asRole('anon', { role: 'anon' }, () => q(`select public.get_public_dropship_tracking($1) r`, [token]));
  check('B1 mapping label containing "4PX"', lbl[0].r?.events);
  await db.query('rollback to savepoint b'); // restore the real label for part C

  // ── C. warehouse path: wh order + sandbox label, events via wh_tracking_sandbox_next and a raw info event ──
  for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
  const [{ acc }] = await q(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('SZ-01', '4px', 'T279', 'sandbox') returning id acc`);
  const [{ svc }] = await q(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, 'SZ-01', 'T279', 'T279') returning id svc`, [acc]);
  const whTok = 'cd'.repeat(16);
  const [{ wo }] = await q(`insert into wh_orders (warehouse_code, source, org_id, ship_name, ship_address, ship_country, status, tracking_token, shipped_at)
    values ('SZ-01', 'client_portal', $1, 'Test Buyer', '{"line1":"x"}', 'AE', 'new', $2, now()) returning id wo`, [org, whTok]);
  await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`); // test-only, rolled back
  await q(`update wh_orders set status='shipped' where id=$1`, [wo]);
  const [{ par }] = await q(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'SZ-01', 1) returning id par`, [wo]);
  const [{ ws }] = await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
    values ($1, $2, 'SZ-01', $3, $4, '4px', 'T279', 'T279', 'SBX279000001', 'x.pdf', true, 'handed_over', now(), now()) returning id ws`, [wo, par, acc, svc]);
  for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} enable trigger user`);
  // a raw carrier event with a Chinese hub name and a status with no buyer label ('info')
  await q(`select public.wh_tracking_apply($1, null, 'info', '快件已到达【深圳转运中心】4PX', '深圳宝安', now() - interval '3 hours', 'carrier', null)`, [ws]);
  // sandbox simulator steps (writes 'Departed the sorting centre (sandbox)' at 'Guangzhou, CN')
  const step = await asRole('authenticated', { sub: admin, role: 'authenticated', aal: 'aal2' }, () => q(`select public.wh_tracking_sandbox_next($1) r`, [ws]));
  console.log('   sandbox step:', JSON.stringify(step[0].r));
  const whPub = await asRole('anon', { role: 'anon' }, () => q(`select public.wh_public_tracking($1) r`, [whTok]));
  check('C1 warehouse /t/ as anon (info event + sandbox events)', whPub[0].r?.events);
  console.log('   overall status label:', whPub[0].r?.status_label);
  const raw = await q(`select status, description, location from wh_tracking_events where shipment_id=$1 order by occurred_at`, [ws]);
  console.log('   staff still see raw events:', JSON.stringify(raw));
} catch (e) {
  fail++;
  console.log('✘ test error:', e.message, e.where ?? '');
} finally {
  await db.query('rollback');
  console.log('rolled back');
  await db.end();
  console.log(fail ? `FAILED (${fail})` : 'ALL PASSED');
}
