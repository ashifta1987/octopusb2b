// Stock pools pass 1 (migration 297) — DB checks. STAGING ONLY, one rolled-back transaction. Every constraint shown failing:
//  - a merchant becomes a stock owner only after a stock purchase transferred title; title only after payment;
//  - pool_kind='private' needs an owner AND the product visible only to that merchant (also when visibility changes later);
//  - receiving a merchant's stock records movements with their owner; Octopus's own on-hand is unchanged;
//  - a movement as another owner is refused (a public order can't allocate a merchant's units, a private one can't take Octopus's);
//  - a movement's owner must be its lot's owner; a lot's owner is the item's owner;
//  - a private variant whose owner is out of stock is short / sells 0 even while Octopus holds the public twin;
//  - the pool can't change while units are on hand; per-owner balances always add up to the warehouse total.
// Run: node --env-file=.env.staging supabase/tests/stock-pools.test.mjs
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
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const MIG = '20261101000297_stock_pools_owner.sql';
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) {
    await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8'));
    console.log('  (297 applied inside this transaction; rolled back at the end)');
  }
  const wh = (await one(`select default_warehouse_code() c`)).c;
  const octo = (await one(`select stock_owner_octopus() id`)).id;
  const drift = async () => Number((await one(`select count(*)::int n from warehouse_stock s
     where s.on_hand_qty <> coalesce((select sum(b.on_hand_qty) from warehouse_stock_owners b where b.warehouse_id = s.warehouse_id and b.item_id = s.item_id), 0)
        or s.reserved_qty <> coalesce((select sum(b.reserved_qty) from warehouse_stock_owners b where b.warehouse_id = s.warehouse_id and b.item_id = s.item_id), 0)`)).n);
  ok(Boolean(octo) && (await drift()) === 0, 'backfill: one Octopus owner; per-owner balances add up to every warehouse total');
  ok(Number((await one(`select count(*)::int n from warehouse_stock_movements where owner_id is null`)).n) === 0
     && Number((await one(`select count(*)::int n from wh_lots where owner_id is null`)).n) === 0, 'backfill: every movement and every lot has an owner');

  // merchant + private pool
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – pools ${stamp}`])).id;
  const org2 = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – pools other ${stamp}`])).id;
  const noTitle = await tryq(`insert into stock_owners (kind, org_id, display_name) values ('merchant', $1, 'M')`, [org]);
  ok(/NO_TITLE/.test(noTitle.err ?? ''), 'a merchant owner row is refused before any stock purchase has transferred title');
  const octoOrg = await tryq(`insert into stock_owners (kind, org_id, display_name) values ('octopus', $1, 'x')`, [org]);
  ok(/stock_owners_org_shape|octopus_uidx|OWNER_ORG_REQUIRED/.test(octoOrg.err ?? ''), 'an Octopus owner can’t carry an organisation (and there is only one)');
  const pool = (await one(`insert into private_pools (merchant_id, status, requested_qty) values ($1, 'requested', 500) returning id, code`, [org])).id;
  const wrongMerchant = await tryq(`insert into stock_purchases (private_pool_id, merchant_id, qty, unit_cost_cents, total_cents) values ($1, $2, 10, 100, 1000)`, [pool, org2]);
  ok(/POOL_MERCHANT_MISMATCH/.test(wrongMerchant.err ?? ''), 'a stock purchase belongs to its pool’s merchant');
  const sp = (await one(`insert into stock_purchases (private_pool_id, merchant_id, qty, unit_cost_cents, total_cents) values ($1, $2, 10, 100, 1000) returning id`, [pool, org])).id;
  const early = await tryq(`update stock_purchases set title_transferred_at = now() where id = $1`, [sp]);
  ok(/title_after_payment/.test(early.err ?? ''), 'title can’t transfer before payment');
  await db.query(`update stock_purchases set paid_at = now(), title_transferred_at = now() where id = $1`, [sp]);
  const mOwner = (await one(`insert into stock_owners (kind, org_id, display_name) values ('merchant', $1, 'Pools Merchant') returning id`, [org])).id;
  ok(Boolean(mOwner), 'paid + title transferred → the merchant becomes a stock owner');

  // private product + variant
  const pPriv = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, visible_to_org_id) values ('Pool private', 'd', 'Electronics', 'own_warehouse', 'fast_ship', 'draft', null) returning id`)).id;
  const noOwner = await tryq(`insert into dropship_variants (product_id, options, pool_kind) values ($1, '{}'::jsonb, 'private')`, [pPriv]);
  ok(/dropship_variants_pool_shape|POOL_OWNER_NOT_MERCHANT/.test(noOwner.err ?? ''), 'pool_kind=private without an owner is refused');
  const notVisible = await tryq(`insert into dropship_variants (product_id, options, pool_kind, private_owner_id) values ($1, '{}'::jsonb, 'private', $2)`, [pPriv, mOwner]);
  ok(/POOL_VISIBILITY_MISMATCH/.test(notVisible.err ?? ''), 'pool_kind=private on a product visible to everyone is refused by the database');
  await db.query(`update dropship_products set visible_to_org_id = $2 where id = $1`, [pPriv, org2]);
  const otherVisible = await tryq(`insert into dropship_variants (product_id, options, pool_kind, private_owner_id) values ($1, '{}'::jsonb, 'private', $2)`, [pPriv, mOwner]);
  ok(/POOL_VISIBILITY_MISMATCH/.test(otherVisible.err ?? ''), '… and on a product visible only to a different merchant');
  await db.query(`update dropship_products set visible_to_org_id = $2 where id = $1`, [pPriv, org]);
  const vPriv = await one(`insert into dropship_variants (product_id, options, pool_kind, private_owner_id) values ($1, '{}'::jsonb, 'private', $2) returning id, item_id`, [pPriv, mOwner]);
  ok(Boolean(vPriv), 'private variant on a product visible only to its owner: accepted');
  const visChange = await tryq(`update dropship_products set visible_to_org_id = null where id = $1`, [pPriv]);
  ok(/POOL_VISIBILITY_MISMATCH/.test(visChange.err ?? ''), 'making the private product visible to everyone is refused');

  // public twin with Octopus stock
  const vPub = await one(`select v.id, v.item_id from dropship_variants v join dropship_products p on p.id = v.product_id where p.fulfilment_type = 'fast_ship' and v.pool_kind = 'public' and p.status = 'active' order by v.model_no limit 1`);
  await db.query(`select set_config('octopus.wh_internal', 'true', true)`);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 20, 'pools test: Octopus stock', $2, null)`, [vPub.item_id, wh]);
  const octoBefore = await one(`select on_hand_qty, reserved_qty from warehouse_stock_owners where warehouse_id = $1 and item_id = $2 and owner_id = $3`, [wh, vPub.item_id, octo]);

  // receive the merchant's stock (lot + inbound, as count-in does)
  const lot = await one(`insert into wh_lots (warehouse_code, item_id, qty, status) values ($1, $2, 30, 'released') returning id, owner_id`, [wh, vPriv.item_id]);
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 30, 'pools test: merchant stock counted in', $2, null)`, [vPriv.item_id, wh]);
  const mov = await one(`select owner_id, lot_id from warehouse_stock_movements where item_id = $1 order by created_at desc, id desc limit 1`, [vPriv.item_id]);
  const octoAfter = await one(`select on_hand_qty, reserved_qty from warehouse_stock_owners where warehouse_id = $1 and item_id = $2 and owner_id = $3`, [wh, vPub.item_id, octo]);
  const octoOnPriv = await one(`select coalesce(sum(on_hand_qty), 0)::int n from warehouse_stock_owners where item_id = $1 and owner_id = $2`, [vPriv.item_id, octo]);
  ok(lot.owner_id === mOwner && mov.owner_id === mOwner && mov.lot_id === lot.id, 'receiving the merchant’s stock: the lot and the movement carry the merchant as owner (movement linked to its lot)');
  ok(octoAfter.on_hand_qty === octoBefore.on_hand_qty && octoOnPriv.n === 0, `Octopus's own on-hand is unchanged (${octoBefore.on_hand_qty} → ${octoAfter.on_hand_qty}); no Octopus units on the private item`);

  const lotWrong = await tryq(`insert into wh_lots (warehouse_code, item_id, qty, status, owner_id) values ($1, $2, 5, 'released', $3)`, [wh, vPriv.item_id, octo]);
  ok(/LOT_OWNER_MISMATCH/.test(lotWrong.err ?? ''), 'a lot of the merchant’s item can’t be booked as Octopus stock');

  // movement as another owner
  await db.query(`select set_config('octopus.stock_owner_id', $1, true)`, [mOwner]);
  const pubAsMerchant = await tryq(`select record_warehouse_stock_movement($1, 'adjust_out', 1, 'pools test', $2, null)`, [vPub.item_id, wh]);
  await db.query(`select set_config('octopus.stock_owner_id', $1, true)`, [octo]);
  const privAsOcto = await tryq(`select record_warehouse_stock_movement($1, 'adjust_out', 1, 'pools test', $2, null)`, [vPriv.item_id, wh]);
  await db.query(`select set_config('octopus.stock_owner_id', '', true)`);
  ok(/OWNER_MISMATCH/.test(pubAsMerchant.err ?? '') && /OWNER_MISMATCH/.test(privAsOcto.err ?? ''),
    'a movement as another owner is refused both ways (public item as the merchant; private item as Octopus)');

  const otherLot = await one(`select id from wh_lots where owner_id = $1 and item_id <> $2 limit 1`, [octo, vPriv.item_id]);
  if (otherLot) {
    const movLot = await tryq(`insert into warehouse_stock_movements (warehouse_id, item_id, kind, qty, on_hand_delta, reserved_delta, reason, lot_id) values ($1, $2, 'adjust_in', 1, 1, 0, 'x', $3)`, [wh, vPriv.item_id, otherLot.id]);
    ok(/LOT_OWNER_MISMATCH/.test(movLot.err ?? ''), 'a movement whose lot belongs to another owner is refused');
  } else ok(true, 'a movement whose lot belongs to another owner is refused (no Octopus lot on staging to try — covered by the lot rule)');

  // out of stock on the private side never falls through to Octopus
  await db.query(`update dropship_products set status = 'active' where id = $1`, [pPriv]);
  await db.query(`select record_warehouse_stock_movement($1, 'adjust_out', 30, 'pools test: merchant sold out', $2, null)`, [vPriv.item_id, wh]);
  const sellPriv = Number((await one(`select ds_variant_sellable_qty($1, $2) n`, [vPriv.id, wh])).n);
  const sellPub = Number((await one(`select ds_variant_sellable_qty($1, $2) n`, [vPub.id, wh])).n);
  await db.query(`select set_config('octopus.wh_order_id', gen_random_uuid()::text, true)`);
  const reserve = await tryq(`select record_warehouse_stock_movement($1, 'reserve', 1, 'pools test', $2, null)`, [vPriv.item_id, wh]);
  await db.query(`select set_config('octopus.wh_order_id', '', true)`);
  ok(sellPriv === 0 && sellPub > 0 && /SHORT|INSUFFICIENT|not enough|available/i.test(reserve.err ?? ''), `private variant with its owner out of stock sells 0 (public twin sells ${sellPub}); a reserve fails ("${(reserve.err ?? '').slice(0, 70)}")`);
  const octoEnd = await one(`select on_hand_qty, reserved_qty from warehouse_stock_owners where warehouse_id = $1 and item_id = $2 and owner_id = $3`, [wh, vPub.item_id, octo]);
  ok(octoEnd.on_hand_qty === octoAfter.on_hand_qty && octoEnd.reserved_qty === octoAfter.reserved_qty, 'Octopus units untouched by anything on the private side');

  // pool change with stock on hand
  await db.query(`select record_warehouse_stock_movement($1, 'inbound', 5, 'pools test', $2, null)`, [vPriv.item_id, wh]);
  const change = await tryq(`update dropship_variants set pool_kind = 'public', private_owner_id = null where id = $1`, [vPriv.id]);
  ok(/POOL_HAS_STOCK/.test(change.err ?? ''), 'pool_kind can’t change while any owner has units on hand');

  // view
  const view = await one(`select owner_id, owner_kind, pool, on_hand from variant_stock where variant_id = $1 and warehouse_code = $2`, [vPriv.id, wh]);
  ok(view && view.owner_id === mOwner && view.pool === 'private' && view.on_hand === 5, 'variant_stock is per (variant, location, owner) with the pool derived from the owner');
  ok((await drift()) === 0, 'after every movement, per-owner balances still add up to the warehouse totals');
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nstock-pools: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
