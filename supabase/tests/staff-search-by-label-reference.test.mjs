// 282 test: STAGING, rolled back. A shipped dropship wh order is found by staff from WS-… alone (and by the AWB).
import pg from 'pg'; import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect(); const q = async (s, p) => (await db.query(s, p)).rows;
let ok = true;
try {
  await db.query('begin');
  if (!process.argv.includes('--before')) await db.query(fs.readFileSync('supabase/migrations/20261101000282_wh_orders_search_by_label_reference.sql', 'utf8'));
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method) values ($1,'woocommerce','B','{"a":1}','AE','USD','standard') returning id so`, [org]);
  for (const t of ['wh_orders','wh_parcels','wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
  await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`);
  const [{ acc }] = await q(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('SZ-01','4px','T282','sandbox') returning id acc`);
  const [{ svc }] = await q(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1,'SZ-01','T282','T282') returning id svc`, [acc]);
  const [{ wo, wcode }] = await q(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, shipped_at) values ('SZ-01','dropship',$1,'B','{"a":1}','AE','shipped', now()) returning id wo, code wcode`, [so]);
  const [{ par }] = await q(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1,'SZ-01',1) returning id par`, [wo]);
  const [{ ws }] = await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at) values ($1,$2,'SZ-01',$3,$4,'4px','T282','T282','4PX3000282001CN','x.pdf',false,'handed_over',now(),now()) returning code ws`, [wo, par, acc, svc]);
  for (const t of ['wh_orders','wh_parcels','wh_shipments']) await db.query(`alter table public.${t} enable trigger user`);
  const [{ admin }] = await q(`select user_id admin from user_roles where role_code='admin' limit 1`);
  await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: admin, role: 'authenticated', aal: 'aal2' })]);
  await db.query('set local role authenticated');
  for (const [label, term] of [['WS reference', ws], ['WS reference, lower case', ws.toLowerCase()], ['carrier number', '4PX3000282001CN']]) {
    const r = await q(`select public.wh_orders_board(null, 'open', null, $1) b`, [term]);
    const found = (r[0].b.orders ?? []).some((o) => JSON.stringify(o).includes(wcode));
    console.log(`${found ? '✔' : '✘'} staff search by ${label} (${term}) with the default "All open" filter → ${found ? 'found ' + wcode : 'not found'}`);
    ok = ok && found;
  }
  await db.query('reset role');
} catch (e) { ok = false; console.log('✘ error', e.message); }
finally { await db.query('rollback'); await db.end(); console.log(ok ? 'PASSED (rolled back)' : 'FAILED (rolled back)'); }
