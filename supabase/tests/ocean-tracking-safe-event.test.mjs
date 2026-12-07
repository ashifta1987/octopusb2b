// Migration 287 (ocean tracking capture + buyer-safe outbox event) — STAGING, one transaction, ROLLED BACK.
// node --env-file=.env.staging supabase/tests/ocean-tracking-safe-event.test.mjs [--before]
// --before skips applying 287, to show the leak in the function as it was applied on staging on 2 Dec.
import pg from 'pg';
import fs from 'node:fs';
const UP = 'supabase/migrations/20261101000287_ocean_tracking_capture_and_safe_event.sql';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let fail = 0;
const ok = (c, label, extra = '') => { if (!c) fail++; console.log(`${c ? '✔' : '✘'} ${label}${extra ? `\n   ${extra}` : ''}`); };
try {
  await db.query('begin');
  if (!process.argv.includes('--before')) {
    await db.query(fs.readFileSync(UP, 'utf8'));
    await db.query('savepoint twice');
    let err = null;
    try { await db.query(fs.readFileSync(UP, 'utf8')); } catch (e) { err = e.message; await db.query('rollback to savepoint twice'); }
    ok(err === null, '287 applies twice without error (idempotent on existing columns)', err ?? '');
  }
  const [{ org }] = await q(`select id org from organizations limit 1`);

  // ── dropship shipment, resolved by container number
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method) values ($1,'shopify','B','{"a":1}','AE','USD','standard') returning id so`, [org]);
  const [{ sh, code }] = await q(`insert into shipments (org_id, carrier_code, store_order_id, tracking_no, container_no, bl_number, status) values ($1,'msc',$2,'MEDU2870000001','MSCU2870001','MEDUBL287001','in_transit') returning id sh, code`, [org, so]);
  await db.query('set local role service_role');
  const rec = (await q(`select public.system_record_ocean_tracking('MSCU2870001','vizion:287:1','in_transit','Loaded on MSC GULSUN at Shenzhen Yantian','Yantian, CN', now()) r`))[0].r;
  ok(rec === true, 'ocean event recorded for a dropship shipment');
  const [ev] = await q(`select payload from outbox_events where aggregate_id=$1 and event_type='shipment.tracking' order by created_at desc limit 1`, [sh]);
  const s = JSON.stringify(ev?.payload ?? {});
  ok(ev && !/MSC|GULSUN|Shenzhen|Yantian|MEDU|MSCU/.test(s), 'outbox payload has no carrier wording, place or carrier numbers', s);
  ok(ev?.payload.location === null && ev?.payload.tracking_no === code && ev?.payload.description === 'In transit', 'payload: generic label, null location, our reference', `tracking_no=${ev?.payload.tracking_no} code=${code}`);
  const [te] = await q(`select description, location, source from tracking_events where provider_event_id='vizion:287:1'`);
  ok(te?.description === 'Loaded on MSC GULSUN at Shenzhen Yantian' && te?.location === 'Yantian, CN' && te?.source === 'ocean', 'tracking_events keeps the raw text for staff', JSON.stringify(te));
  ok((await q(`select public.system_record_ocean_tracking('MSCU2870001','vizion:287:1','in_transit','x',null, now()) r`))[0].r === false, 'replay is a no-op');

  // ── B2B shipment (order_id set): order page keeps the carrier's wording
  await db.query('reset role');
  const [order] = await q(`select id from orders where org_id is not null limit 1`);
  if (!order) ok(false, 'no B2B order on staging to test with');
  else {
    const [{ sh2 }] = await q(`insert into shipments (org_id, carrier_code, order_id, tracking_no, container_no, status) values ((select org_id from orders where id=$1),'msc',$1,'MEDU2870000002','MSCU2870002','in_transit') returning id sh2`, [order.id]);
    await db.query('set local role service_role');
    await q(`select public.system_record_ocean_tracking('MSCU2870002','vizion:287:2','in_transit','Discharged at Jebel Ali','Jebel Ali, AE', now())`);
    const [oe] = await q(`select body from order_events where order_id=$1 and kind='tracking' order by created_at desc limit 1`, [order.id]);
    ok(oe?.body === 'Discharged at Jebel Ali · Jebel Ali, AE', 'B2B order timeline still gets the carrier wording', oe?.body ?? 'none');
    const [ev2] = await q(`select payload from outbox_events where aggregate_id=$1 and event_type='shipment.tracking' order by created_at desc limit 1`, [sh2]);
    ok(ev2?.payload.container_no === 'MSCU2870002' && ev2?.payload.location === null, 'B2B payload keeps container number, no location', JSON.stringify(ev2?.payload));
  }
  await db.query('reset role');
  const acl = await q(`select has_function_privilege('authenticated','public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text)','execute') a, has_function_privilege('anon','public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text)','execute') b`);
  ok(!acl[0].a && !acl[0].b, 'function stays private (service role only)');
} catch (e) { fail++; console.log('✘ error:', e.message); }
finally { await db.query('rollback'); await db.end(); console.log(fail ? `FAILED (${fail}) — rolled back` : 'ALL PASSED — rolled back'); }
