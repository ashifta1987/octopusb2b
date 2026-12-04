// Fix 2 test (migration 280) — STAGING, one transaction, ROLLED BACK.
// node --env-file=.env.staging <file> [--no-migration]
import pg from 'pg';
import fs from 'node:fs';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let ok = false;
try {
  await db.query('begin');
  if (!process.argv.includes('--no-migration')) await db.query(fs.readFileSync('supabase/migrations/20261101000280_c1_task_claim_active_only.sql', 'utf8'));
  const [{ org }] = await q(`select id org from organizations limit 1`);
  const [{ dead }] = await q(`insert into store_connections (org_id, shop_domain, platform, status) values ($1, 'dead-store.example.com', 'woocommerce', 'disconnected') returning id dead`, [org]);
  const [{ live }] = await q(`insert into store_connections (org_id, shop_domain, platform, status) values ($1, 'live-store.example.com', 'woocommerce', 'active') returning id live`, [org]);
  const mkOrder = async () => (await q(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method)
      values ($1, 'woocommerce', 'B', '{"a":1}', 'AE', 'USD', 'standard') returning id`, [org]))[0].id;
  // 3 OLDER tasks for the disconnected store, 1 newer task for the healthy store
  for (let i = 0; i < 3; i++) await q(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, created_at) values ($1, $2, 'woocommerce', 'send_tracking', 'waiting_store', $3, now() - interval '1 day')`, [await mkOrder(), org, dead]);
  await q(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, created_at) values ($1, $2, 'woocommerce', 'send_tracking', 'waiting_store', $3, now())`, [await mkOrder(), org, live]);
  await db.query('set local role service_role');
  const claimed = await q(`select store_connection_id from public.c1_task_claim(2)`);
  await db.query('reset role');
  const deadAttempts = await q(`select sum(attempts)::int n from dropship_channel_tasks where store_connection_id=$1`, [dead]);
  const gotLive = claimed.some((r) => r.store_connection_id === live);
  console.log(`batch of 2 → claimed ${claimed.length}; healthy store's task claimed: ${gotLive}; attempts spent on disconnected store's tasks: ${deadAttempts[0].n}`);
  ok = gotLive && claimed.every((r) => r.store_connection_id === live) && deadAttempts[0].n === 0;
} catch (e) {
  console.log('✘ test error:', e.message);
} finally {
  await db.query('rollback');
  await db.end();
  console.log(ok ? 'PASSED (rolled back)' : 'FAILED (rolled back)');
}
