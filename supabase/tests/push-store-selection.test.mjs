// Publish to a chosen store (migration 367) — DB checks. STAGING / production-shaped test DB only, one rolled-back
// transaction; every fixture is created inside it. Acting as a signed-in merchant through JWT claims (what PostgREST does).
//  0. Grants: ds_push_enqueue / ds_push_page(uuid[]) / ds_pushed_list keep theirs; the new ds_push_page(uuid[], uuid)
//     has exactly ds_push_page(uuid[])'s.
//  1. Org with 2 active Shopify stores: ds_push_page lists both (newest first = default); 1-arg = overload with null.
//  2. Enqueue without a store → the newest store (unchanged). With the older store's id → batch + job on that store
//     (its location), id kept in the batch options. Open-job duplicate check is per store.
//  3. Refused (nothing written): another org's store, a disconnected store, a malformed id, a store in another currency.
//  4. Replay by request key; retry re-targets the chosen store; ds_push_page(…, store) shows only that store's batches.
//  5. Down restores 342 / 262 bodies (byte-identical) and grants, drops the overload; up again = identical.
// Run: DB_ENV=<env file> node supabase/tests/push-store-selection.test.mjs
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
await db.query(`set statement_timeout = '120s'`);
let failed = 0, passed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (c) passed++; else failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const all = async (q, p) => (await db.query(q, p)).rows;
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal1' })]);
  await db.query('set local role authenticated');
};
const err = async (q, p) => {
  await db.query('savepoint pss');
  try { await db.query(q, p); await db.query('release savepoint pss'); return ''; }
  catch (e) { await db.query('rollback to savepoint pss'); return e.message; }
};
const rpc = async (q, p) => (await one(q, p)).r;
const uuid = async () => (await one(`select gen_random_uuid() u`)).u;
const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000367_push_store_selection.sql';
const UP = fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8');
const DOWN = fs.readFileSync(`supabase/migrations/down/${MIG.replace('.sql', '.down.sql')}`, 'utf8');
const SIGS = ['public.ds_push_enqueue(uuid[],jsonb,uuid[],uuid)', 'public.ds_push_page(uuid[])', 'public.ds_pushed_list()'];
const OVERLOAD = 'public.ds_push_page(uuid[],uuid)';
const fnState = async (sig) => one(`select md5(pg_get_functiondef(p.oid)) d, coalesce(p.proacl::text, '') a from pg_proc p where p.oid = to_regprocedure($1)`, [sig]);
const states = async () => { const o = {}; for (const s of [...SIGS, OVERLOAD]) o[s] = (await fnState(s)) ?? null; return JSON.stringify(o); };

try {
  await db.query('begin');
  const applied = (await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n > 0;
  if (applied) await db.query(DOWN);
  const before = {};
  for (const s of SIGS) before[s] = await fnState(s);
  ok(SIGS.every((s) => before[s]) && !(await fnState(OVERLOAD)), 'before 367: the three functions exist, no overload');
  await db.query(UP);
  ok(true, `367 applied inside the transaction${applied ? ' (was applied: down first)' : ''}`);

  // ── 0. grants ──
  const after = {};
  for (const s of SIGS) after[s] = await fnState(s);
  ok(SIGS.every((s) => after[s].a === before[s].a), `grants unchanged on the 3 replaced functions (${after[SIGS[0]].a})`);
  const ov = await fnState(OVERLOAD);
  ok(ov && ov.a === after['public.ds_push_page(uuid[])'].a, `new overload has ds_push_page(uuid[])'s grants exactly (${ov?.a})`);
  const anon = await one(`select has_function_privilege('anon', to_regprocedure($1), 'execute') a`, [OVERLOAD]);
  ok(anon.a === false, 'anon cannot execute the overload');

  // ── fixtures (ds6 pattern) ──
  const mkUser = async (tag) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`pss-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `PSS ${tag}`, `pss-${tag}-${stamp}@test.local`]);
    return id;
  };
  const mkMerchant = async (tag) => {
    const uid = await mkUser(tag);
    const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'AE', 'verified', true) returning id`, [`TEST – PSS ${tag} ${stamp}`])).id;
    await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now())
                    on conflict (org_id, service) do update set status = excluded.status, started_at = excluded.started_at`, [org]);
    for (const c of ['AE', 'US']) await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, $2, false) on conflict do nothing`, [org, c]);
    return { uid, org };
  };
  const mkConn = async (org, tag, { status = 'active', currency = 'USD', age = '0 seconds', loc = null } = {}) => (await one(
    `insert into store_connections (org_id, platform, shop_domain, shop_name, status, shop_currency, octopus_location_id, connected_at, disconnected_at)
     values ($1, 'shopify', $2, $3, $4, $5, $6, now() - $7::interval, case when $4 = 'disconnected' then now() end) returning id`,
    [org, `pss-${tag}-${stamp}.myshopify.com`, `PSS ${tag}`, status, currency, loc, age])).id;
  const A = await mkMerchant('a');
  const B = await mkMerchant('b');
  await db.query(`insert into dropship_seller_profiles (org_id, brand_name, return_name, return_line1, return_city, return_country) values ($1, 'Anna Home', 'Anna', '1 Road', 'Dubai', 'AE')`, [A.org]);
  const prod = await one(`select id from dropship_products where model_no = 'DS-000001'`);
  ok(Boolean(prod), 'fixture: DS-000001 exists');
  const vars = await all(`select id, item_id from dropship_variants where product_id = $1`, [prod.id]);
  await db.query(`update item_master set weight_g = coalesce(weight_g, 300), box_l_cm = coalesce(box_l_cm, 20), box_w_cm = coalesce(box_w_cm, 15), box_h_cm = coalesce(box_h_cm, 5)
                   where id = any($1::uuid[])`, [vars.map((v) => v.item_id)]);
  const cOld = await mkConn(A.org, 'old', { age: '2 days', loc: 'gid://shopify/Location/111' });
  const cNew = await mkConn(A.org, 'new', { loc: 'gid://shopify/Location/222' });
  const cDis = await mkConn(A.org, 'gone', { status: 'disconnected', age: '3 days' });
  const cB = await mkConn(B.org, 'b');
  await as(A.uid);
  await db.query(`select ds_import_add($1::uuid[])`, [[prod.id]]);
  const st0 = await rpc(`select ds_listing_get($1) r`, [prod.id]);
  let imgs = (st0.octopus_images ?? []).slice(0, 1);
  if (!imgs.length) { await owner(); await db.query(`update dropship_products set images = array['https://example.com/pss-a.jpg'] where id = $1`, [prod.id]); imgs = ['https://example.com/pss-a.jpg']; await as(A.uid); }
  await db.query(`select ds_listing_save($1, $2::jsonb)`, [prod.id, JSON.stringify({ title: 'Quiet desk lamp', description: 'Bright and quiet.', image_urls: imgs, vendor: 'Anna Home',
    product_type: 'Lighting', collection: 'Home', tags: ['lamp'], handle: 'quiet-desk-lamp', seo_title: 'Quiet desk lamp', seo_description: 'A quiet lamp.',
    publish_as: 'draft', sync_stock: true, sync_price: true, price_mode: 'rule', variants: st0.variants.map((v) => ({ variant_id: v.variant_id, include: true, store_sku: v.store_sku })) })]);
  await db.query(`select ds_pricing_save($1::jsonb)`, [JSON.stringify({ bands: [{ from_cents: 0, to_cents: null, multiplier_milli: 3000 }], rounding: 'end_99', compare_at_bp: 2500, min_profit_bp: 5000,
    store_currency: 'USD', fx_threshold_bp: null, main_market: 'AE', when_landed_up: 'ask', when_landed_down: 'keep', when_out_of_stock: 'draft', check_every_hours: 3, alert_low_stock: true, email_alerts: true })]);
  await db.query(`select ds_packing_save($1::jsonb)`, [JSON.stringify({ default_packaging: 'standard', default_method: 'standard', duty_modes: { AE: 'DAP' } })]);
  const st1 = await rpc(`select ds_listing_get($1) r`, [prod.id]);
  ok(st1.ready === true, `fixture: the product is ready to push${st1.ready ? '' : ' — ' + JSON.stringify(st1.problems)}`);
  const C = [prod.id]; // confirm below-min (unchanged rule) so the margin never blocks this test

  // ── 1. ds_push_page ──
  const p1 = await rpc(`select ds_push_page($1::uuid[]) r`, [[prod.id]]);
  const p1n = await rpc(`select ds_push_page($1::uuid[], null::uuid) r`, [[prod.id]]);
  ok(p1.stores?.length === 2 && p1.stores[0].id === cNew && p1.stores[0].is_default === true && p1.stores[1].id === cOld && p1.stores[1].is_default === false
     && p1.stores.every((s) => s.platform === 'shopify' && s.currency === 'USD' && s.push_currency === 'USD' && s.shop_name && s.shop_domain),
    'ds_push_page lists both active stores (newest = default first; disconnected and other org excluded) with id/domain/name/currency/platform');
  ok(p1.store?.id === cNew && JSON.stringify(p1) === JSON.stringify(p1n), "ds_push_page(uuid[]) keeps 'store' = default and equals the overload with null");
  ok((await rpc(`select ds_push_page($1::uuid[], $2::uuid) r`, [[prod.id], cOld])).store?.id === cOld, 'ds_push_page(…, older store) → store = the older store');
  ok((await rpc(`select ds_push_page($1::uuid[], $2::uuid) r`, [[prod.id], cB])).store?.id === cNew
     && (await rpc(`select ds_push_page($1::uuid[], $2::uuid) r`, [[prod.id], cDis])).store?.id === cNew, "ds_push_page(…, another org's / disconnected store) → falls back to the default");

  // ── 2. enqueue ──
  const enqDef = await rpc(`select ds_push_enqueue($1::uuid[], '{"publish_as":"draft"}'::jsonb, $2::uuid[], $3) r`, [[prod.id], C, await uuid()]);
  await owner();
  const bDef = await one(`select store_connection_id s, options o from dropship_push_batches where id = $1`, [enqDef.batch_id]);
  const jDef = await one(`select store_connection_id s, payload ->> 'location_gid' loc from dropship_push_jobs where batch_id = $1 and status = 'queued'`, [enqDef.batch_id]);
  ok(enqDef.queued === 1 && bDef.s === cNew && jDef?.s === cNew && jDef.loc === 'gid://shopify/Location/222' && !('store_connection_id' in bDef.o),
    'enqueue without a store → batch + job on the newest store, its location; options unchanged (no store id)');
  await as(A.uid);
  const rkOld = await uuid();
  const enqOld = await rpc(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4) r`, [[prod.id], JSON.stringify({ publish_as: 'draft', store_connection_id: cOld }), C, rkOld]);
  await owner();
  const bOld = await one(`select store_connection_id s, options o from dropship_push_batches where id = $1`, [enqOld.batch_id]);
  const jOld = await one(`select id, store_connection_id s, payload ->> 'location_gid' loc from dropship_push_jobs where batch_id = $1 and status = 'queued'`, [enqOld.batch_id]);
  ok(enqOld.queued === 1 && enqOld.already_queued === 0 && bOld.s === cOld && jOld?.s === cOld && jOld.loc === 'gid://shopify/Location/111' && bOld.o.store_connection_id === cOld,
    'enqueue with the older store → batch + job on that store (its location), the same product queued on both stores; store id kept in options');
  await as(A.uid);
  const againOld = await rpc(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4) r`, [[prod.id], JSON.stringify({ store_connection_id: cOld }), C, await uuid()]);
  const againDef = await rpc(`select ds_push_enqueue($1::uuid[], '{}'::jsonb, $2::uuid[], $3) r`, [[prod.id], C, await uuid()]);
  ok(againOld.queued === 0 && againOld.already_queued === 1 && againDef.queued === 0 && againDef.already_queued === 1, 'duplicate open-job check per store: a second push to either store queues nothing');
  const replay = await rpc(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4) r`, [[prod.id], JSON.stringify({ store_connection_id: cOld }), C, rkOld]);
  ok(replay.replayed === true && replay.batch_id === enqOld.batch_id, 'same request key → replay of the same batch');

  // ── 3. refusals ──
  await owner();
  const nBatches = async () => Number((await one(`select count(*) n from dropship_push_batches where org_id = $1`, [A.org])).n);
  const n0 = await nBatches();
  await as(A.uid);
  const eB = await err(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4)`, [[prod.id], JSON.stringify({ store_connection_id: cB }), C, await uuid()]);
  const eDis = await err(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4)`, [[prod.id], JSON.stringify({ store_connection_id: cDis }), C, await uuid()]);
  const eBad = await err(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4)`, [[prod.id], JSON.stringify({ store_connection_id: 'not-a-uuid' }), C, await uuid()]);
  ok(/NOT_FOUND: Store not found/.test(eB), `another org's store refused (${eB})`);
  ok(/NOT_FOUND: Store not found/.test(eDis), `a disconnected store refused (${eDis})`);
  ok(/NOT_FOUND: Store not found/.test(eBad), `a malformed store id refused (${eBad})`);
  await owner();
  const cAed = await mkConn(A.org, 'aed', { currency: 'AED', age: '5 days' });
  await as(A.uid);
  const eCur = await err(`select ds_push_enqueue($1::uuid[], $2::jsonb, $3::uuid[], $4)`, [[prod.id], JSON.stringify({ store_connection_id: cAed }), C, await uuid()]);
  const pAed = await rpc(`select ds_push_page($1::uuid[]) r`, [[prod.id]]);
  ok(/CURRENCY_MISMATCH/.test(eCur) && pAed.stores.find((s) => s.id === cAed)?.push_currency === 'AED' && pAed.stores[0].id === cNew,
    `a store in another currency than the default is refused (${eCur.slice(0, 60)}); the page tells its push currency`);
  await owner();
  ok((await nBatches()) === n0, 'refused pushes wrote no batch');
  await db.query(`update store_connections set status = 'disconnected', disconnected_at = now() where id = $1`, [cAed]);

  // ── 4. retry re-targets the chosen store; page batches per store ──
  await db.query(`update dropship_push_jobs set status = 'failed', finished_at = now(), error_code = 'X', error_message = 'x' where id = $1`, [jOld.id]);
  await as(A.uid);
  const retry = await rpc(`select ds_push_retry($1::uuid[], $2, $3::uuid[]) r`, [[jOld.id], await uuid(), C]);
  await owner();
  const bRetry = await one(`select store_connection_id s from dropship_push_batches where id = $1`, [retry.batch_id]);
  ok(retry.queued === 1 && bRetry.s === cOld, 'retry of a job pushed to the older store queues it on the older store again');
  await as(A.uid);
  const pOld = await rpc(`select ds_push_page($1::uuid[], $2::uuid) r`, [[prod.id], cOld]);
  await owner();
  const oldIds = (await all(`select id from dropship_push_batches where org_id = $1 and store_connection_id = $2`, [A.org, cOld])).map((r) => r.id);
  ok(pOld.batches.length > 0 && pOld.batches.every((b) => oldIds.includes(b.id)) && !pOld.batches.some((b) => b.id === enqDef.batch_id), "ds_push_page(…, store) shows only that store's batches");

  // ── 5. down → up ──
  const withIt = await states();
  await db.query(DOWN);
  const down = {};
  for (const s of SIGS) down[s] = await fnState(s);
  ok(SIGS.every((s) => down[s].d === before[s].d && down[s].a === before[s].a) && !(await fnState(OVERLOAD)),
    'down: ds_push_enqueue / ds_push_page / ds_pushed_list byte-identical to before (bodies + grants), overload dropped');
  await db.query(UP);
  ok((await states()) === withIt, 'up again: identical functions and grants');
  await db.query(UP);
  ok((await states()) === withIt, 'up is re-runnable');
} catch (e) {
  ok(false, `unexpected error: ${e.message}`);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\npush-store-selection: ${failed} failed, ${passed} passed` : `\npush-store-selection: all ${passed} passed`);
process.exitCode = failed ? 1 : 0;
