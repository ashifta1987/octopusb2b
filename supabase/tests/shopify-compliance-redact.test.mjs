// Shopify compliance redact (migration 365) — DB checks. STAGING / production-shaped test DB only, one rolled-back
// transaction; every fixture is created inside it. Acting as the service role through JWT claims (what PostgREST does).
//  1. customers/redact matches Shopify's numeric order ids against the Order GID (external_parent_order_id), only in the
//     shop's own store; another store's order with the same id and unlisted orders stay untouched.
//  2. The stored compliance payload keeps identifiers only (no buyer email / phone). Replay → already.
//  3. shop/redact erases every order of that store even though the company has another Shopify store; credentials dropped;
//     legacy orders without a store go to staff (needs_staff) and are not touched.
//  4. Single-store company: legacy numeric external_order_id still matched.
//  5. Down restores 284's function; up re-applies cleanly.
// Run: DB_ENV=<env file> node supabase/tests/shopify-compliance-redact.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
await db.query(`set lock_timeout = '3s'`);
await db.query(`set statement_timeout = '60s'`);
let failed = 0, passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'service_role' })]); await db.query('set local role service_role'); };
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000365_shopify_compliance_redact_match.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace('.sql', '.down.sql')}`, 'utf8');
const record = async (topic, shop, ev, payload) => { await service(); const r = await one(`select public.s5_compliance_record($1, $2, $3, $4::jsonb) r`, [topic, shop, ev, JSON.stringify(payload)]); await owner(); return r.r; };

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  if (!applied) await db.query(UP);
  ok(true, `365 ${applied ? 'already applied' : 'applied inside the transaction'}`);

  const mkOrg = async (tag) => (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`TEST – S365 ${tag} ${stamp}`])).id;
  const mkConn = async (org, shop) => (await one(`insert into store_connections (org_id, platform, shop_domain, status, connected_at) values ($1, 'shopify', $2, 'active', now()) returning id`, [org, shop])).id;
  const mkOrder = async (org, conn, fo, parent, tag) => (await one(
    `insert into store_orders (org_id, channel, store_connection_id, external_order_id, external_parent_order_id, buyer_name, buyer_phone, shipping_address, destination_country, buyer_currency, shipping_method)
     values ($1, 'shopify', $2, $3, $4, $5, '+971500000000', '{"line1":"12 Marina Walk","city":"Dubai"}'::jsonb, 'AE', 'USD', 'standard') returning id`,
    [org, conn, fo, parent, `Buyer ${tag}`])).id;
  const state = async (id) => one(`select buyer_name, buyer_phone, shipping_address from store_orders where id = $1`, [id]);
  const redacted = (s) => s.buyer_name === '[redacted]' && s.buyer_phone === null && JSON.stringify(s.shipping_address) === '{}';

  const shopA = `s365a-${stamp}.myshopify.com`.toLowerCase(), shopB = `s365b-${stamp}.myshopify.com`.toLowerCase();
  const org = await mkOrg('two-stores');
  const cA = await mkConn(org, shopA), cB = await mkConn(org, shopB);
  const oA1 = await mkOrder(org, cA, `gid://shopify/FulfillmentOrder/9${stamp.slice(0, 6)}1`, 'gid://shopify/Order/111', 'A1');
  const oA2 = await mkOrder(org, cA, `gid://shopify/FulfillmentOrder/9${stamp.slice(0, 6)}2`, 'gid://shopify/Order/222', 'A2');
  const oB1 = await mkOrder(org, cB, `gid://shopify/FulfillmentOrder/9${stamp.slice(0, 6)}3`, 'gid://shopify/Order/111', 'B1');
  const oL = await mkOrder(org, null, '333', null, 'legacy');

  // 1 + 2
  const ev1 = `s365-ev1-${stamp}`;
  const r1 = await record('customers/redact', shopA, ev1, { shop_id: 1, shop_domain: shopA, customer: { id: 77, email: 'buyer@example.com', phone: '+15550001111' }, orders_to_redact: [111, 333] });
  ok(r1.recorded === true && r1.orders_affected === 1, `customers/redact: Order GID matched in the shop's own store (orders_affected=${r1.orders_affected})`);
  ok(redacted(await state(oA1)), 'store A order 111 redacted');
  ok(!redacted(await state(oB1)), 'store B order with the same Shopify id untouched');
  ok(!redacted(await state(oA2)), 'unlisted order untouched');
  ok(!redacted(await state(oL)), 'legacy order without a store untouched while the company has another store');
  const p1 = (await one(`select payload from dropship_compliance_requests where event_id = $1`, [ev1])).payload;
  ok(!JSON.stringify(p1).match(/buyer@example|1555000|email|phone/) && p1.customer?.id === 77 && p1.orders_to_redact?.length === 2, `stored payload is identifiers only: ${JSON.stringify(p1)}`);
  const r1b = await record('customers/redact', shopA, ev1, { orders_to_redact: [222] });
  ok(r1b.already === true && !redacted(await state(oA2)), 'replay of the same event → already, nothing else erased');

  // 3
  const r3 = await record('shop/redact', shopA, `s365-ev3-${stamp}`, { shop_id: 1, shop_domain: shopA });
  ok(redacted(await state(oA2)), 'shop/redact erased the rest of store A');
  ok(!redacted(await state(oB1)), 'shop/redact left store B alone');
  ok(!redacted(await state(oL)) && r3.needs_staff === true, `legacy order without a store left for staff (needs_staff=${r3.needs_staff})`);

  // 4
  const org2 = await mkOrg('one-store');
  const shopC = `s365c-${stamp}.myshopify.com`.toLowerCase();
  await mkConn(org2, shopC);
  const oL2 = await mkOrder(org2, null, '444', null, 'legacy2');
  const r4 = await record('customers/redact', shopC, `s365-ev4-${stamp}`, { customer: { id: 5 }, orders_to_redact: [444] });
  ok(r4.orders_affected === 1 && redacted(await state(oL2)), 'single-store company: legacy plain id still matched');

  // 5
  await db.query(DOWN);
  const d = (await one(`select pg_get_functiondef('public.s5_compliance_record(text,text,text,jsonb)'::regprocedure) d`)).d;
  ok(!d.includes('external_parent_order_id') && d.includes('external_order_id = any (v_order_ids)'), 'down restores 284 function');
  await db.query(UP);
  ok((await one(`select pg_get_functiondef('public.s5_compliance_record(text,text,text,jsonb)'::regprocedure) d`)).d.includes('external_parent_order_id'), 'up re-applies');
  const g = await one(`select has_function_privilege('anon', 'public.s5_compliance_record(text,text,text,jsonb)', 'execute') a, has_function_privilege('authenticated', 'public.s5_compliance_record(text,text,text,jsonb)', 'execute') u`);
  ok(!g.a && !g.u, 'still service role only');
} catch (e) {
  ok(false, `unexpected: ${e.message}`);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
