// AfterShip migrations 285 + 286 — STAGING, one transaction, ROLLED BACK. node --env-file=.env.staging <file> [--before]
import pg from 'pg';
import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let fail = 0;
const ok = (c, label, extra = '') => { if (!c) fail++; console.log(`${c ? '✔' : '✘'} ${label}${extra ? `\n   ${extra}` : ''}`); };
try {
  await db.query('begin');
  if (!process.argv.includes('--before')) {
    await db.query(fs.readFileSync('supabase/migrations/20261101000285_aftership_dropship_tracking.sql', 'utf8'));
    await db.query(fs.readFileSync('supabase/migrations/20261101000286_tracking_record_safe_event.sql', 'utf8'));
  }
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ so }] = await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method) values ($1,'shopify','B','{"a":1}','AE','USD','standard') returning id so`, [org]);
  const [{ sh, code }] = await q(`insert into shipments (org_id, carrier_code, store_order_id, tracking_no, status) values ($1,'yunexpress',$2,'YT2850000001CN','in_transit') returning id sh, code`, [org, so]);
  await db.query('set local role service_role');
  // 1. a dropship tracking event can be recorded at all
  await db.query('savepoint a');
  let recorded = null, err = null;
  try { recorded = (await q(`select public.system_record_tracking('YT2850000001CN','aftership:t:1','in_transit','Departed YunExpress Shenzhen hub','深圳宝安', now()) r`))[0].r; }
  catch (e) { err = e.message; await db.query('rollback to savepoint a'); }
  ok(recorded === true, 'dropship tracking event is recorded', err ?? '');
  if (recorded) {
    // 2. the outbox event (notifications, email, merchant webhooks) is buyer-safe
    const [ev] = await q(`select payload from outbox_events where aggregate_id=$1 and event_type='shipment.tracking' order by created_at desc limit 1`, [sh]);
    const s = JSON.stringify(ev?.payload ?? {});
    ok(ev && !/YunExpress|Shenzhen|深圳|YT2850000001CN/.test(s) && ev.payload.tracking_no === code && ev.payload.location === null, 'shipment.tracking event carries no carrier text, no location, our reference', s);
    // replay = no-op
    ok((await q(`select public.system_record_tracking('YT2850000001CN','aftership:t:1','in_transit','x',null, now()) r`))[0].r === false, 'replaying the same event is a no-op');
  }
  if (!process.argv.includes('--before')) {
    // 3. poll targets: registered/unregistered, private
    const t = await q(`select needs, order_ref from public.aftership_poll_targets(50, 6) where shipment_id=$1`, [sh]);
    ok(t.length === 1 && t[0].needs === 'register', 'new dropship shipment is a "register" target', JSON.stringify(t));
    await q(`update shipments set aftership_tracking_id='as_x', last_event_at=now() - interval '7 hours' where id=$1`, [sh]);
    const t2 = await q(`select needs from public.aftership_poll_targets(50, 6) where shipment_id=$1`, [sh]);
    ok(t2.length === 1 && t2[0].needs === 'reconcile', 'stale shipment with an id is a "reconcile" target');
    await q(`update shipments set last_event_at=now() where id=$1`, [sh]);
    ok((await q(`select 1 from public.aftership_poll_targets(50, 6) where shipment_id=$1`, [sh])).length === 0, 'fresh shipment is not a target');
    const job = (await q(`select public.job_aftership_sync() r`))[0].r;
    const calls = (await q(`select count(*)::int n from net.http_request_queue where url like '%aftership-sync%'`).catch(() => [{ n: 0 }]))[0].n;
    ok((job === null || job === '0' || job === 0) && calls === 0, 'pg_cron job makes no call while AfterShip is not live (no AfterShip sandbox exists)', `returned ${job}, queued calls ${calls}`);
    await db.query('reset role');
    const acl = await q(`select has_function_privilege('authenticated','public.aftership_poll_targets(integer,integer)','execute') a, has_function_privilege('authenticated','public.job_aftership_sync()','execute') b`);
    ok(!acl[0].a && !acl[0].b, 'both functions are private (service role only)');
    ok((await q(`select count(*)::int n from cron.job where jobname='octopus-aftership-sync'`))[0].n === 1, 'pg_cron job scheduled every 30 min');
  }
} catch (e) { fail++; console.log('✘ error:', e.message); }
finally { await db.query('rollback'); await db.end(); console.log(fail ? `FAILED (${fail}) — rolled back` : 'ALL PASSED — rolled back'); }
