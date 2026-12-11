#!/usr/bin/env node
// STAGING ONLY — fixtures and checks for the Shopify order intake end-to-end run (octopusb2b ⇄ Octopus Dropship Shopify app).
// The app side is driven by the app repo's e2e test (its real webhook + tracking code, real HTTP to a local octopusb2b
// running against staging, Shopify Admin API faked). This script owns everything database-side and prints JSON only.
//
//   node scripts/e2e/shopify-intake-staging.mjs setup              idempotent fixtures: TEST DATA merchant, 2 Shopify stores,
//                                                                  linked variant in each, staging wallet top-up, mandates
//   node scripts/e2e/shopify-intake-staging.mjs order <store_order_id>   the order as the checks need it (no buyer data)
//   node scripts/e2e/shopify-intake-staging.mjs ship <store_order_id>    queue a send_tracking store task (simulated parcel;
//                                                                  nothing is shipped) and return its id
//   node scripts/e2e/shopify-intake-staging.mjs task <task_id>     the task's status / external_ref / store
//
// Money: staging ledger only (a staging journal top-up of the TEST DATA wallet); no payment provider is called.
import pg from 'pg';
import crypto from 'node:crypto';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
const one = async (q, p) => (await db.query(q, p)).rows[0];
const ORG = 'TEST DATA · Shopify E2E merchant';
const SHOPS = ['octopus-e2e-1.myshopify.com', 'octopus-e2e-2.myshopify.com'];
const out = (x) => { process.stdout.write(JSON.stringify(x) + '\n'); };

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'setup') {
    await db.query('begin');
    await db.query(`insert into site_settings (key, value) values ('dropship_features', coalesce((select value from site_settings where key = 'dropship_features'), '{}'::jsonb) || '{"orders": true}'::jsonb)
                    on conflict (key) do update set value = excluded.value`);
    const email = 'shopify-e2e-merchant@test.local';
    let uid = (await one(`select id from auth.users where email = $1`, [email]))?.id;
    if (!uid) {
      uid = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [email])).id;
      await db.query(`insert into profiles(id, full_name, email) values ($1, 'TEST DATA · Shopify E2E', $2) on conflict (id) do nothing`, [uid, email]);
    }
    let org = (await one(`select id from organizations where name = $1`, [ORG]))?.id;
    if (!org) {
      org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [ORG])).id;
      await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, uid]);
    }
    await db.query(`insert into company_services (org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on'`, [org]);
    await db.query(`insert into dropship_markets (org_id, country, locked_by_staff) values ($1, 'AE', false) on conflict do nothing`, [org]);
    await db.query(`insert into dropship_order_settings (org_id, payment_mode, auto_pay) values ($1, 'wallet', true) on conflict (org_id) do update set payment_mode = 'wallet', auto_pay = true`, [org]);
    const bal = Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b);
    if (bal < 100000) {
      await db.query(`select post_journal('TEST DATA · Shopify E2E staging top-up', jsonb_build_array(jsonb_build_object('account', cash_account('USD'), 'debit', $2::bigint, 'credit', 0),
                       jsonb_build_object('account', wallet_account($1, 'USD'), 'debit', 0, 'credit', $2::bigint, 'org', $1)), $3, 'topup', 'organization', $1)`,
        [org, 200000 - bal, `shopify-e2e-topup-${crypto.randomUUID()}`]);
    }
    const v = await one(`select v.id, v.model_no, v.item_id, p.id product_id from dropship_variants v join dropship_products p on p.id = v.product_id
                          where p.status = 'active' and p.fulfilment_type = 'fast_ship' and p.visible_to_org_id is null order by v.model_no limit 1`);
    const defW = (await one(`select default_warehouse_code() c`)).c;
    const free = Number((await one(`select coalesce(max(on_hand_qty - reserved_qty), 0)::int m from warehouse_stock where item_id = $1 and warehouse_id = $2`, [v.item_id, defW])).m);
    if (free < 20) await db.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'TEST DATA · Shopify E2E stock', $3, null)`, [v.item_id, 20 - free, defW]);
    const stores = [];
    for (const [i, shop] of SHOPS.entries()) {
      let c = await one(`select id from store_connections where platform = 'shopify' and shop_domain = $1 and status <> 'disconnected'`, [shop]);
      if (!c) c = await one(`insert into store_connections (org_id, platform, shop_domain, shop_name, status, connected_at, octopus_location_id, fulfillment_service_id)
                              values ($1, 'shopify', $2, $3, 'active', now() - make_interval(mins => $4), $5, $6) returning id`,
        [org, shop, `TEST DATA · E2E store ${i + 1}`, i === 0 ? 60 : 5, `gid://shopify/Location/9900${i + 1}`, `gid://shopify/FulfillmentService/9900${i + 1}`]);
      const pl = (await one(`insert into dropship_product_links (org_id, store_connection_id, product_id, product_gid, status) values ($1, $2, $3, $4, 'linked')
                              on conflict (store_connection_id, product_id) do update set status = 'linked' returning id`, [org, c.id, v.product_id, `gid://shopify/Product/9900${i + 1}`])).id;
      const gid = `gid://shopify/ProductVariant/9900${i + 1}`;
      await db.query(`insert into dropship_variant_links (product_link_id, org_id, variant_id, variant_gid) values ($1, $2, $3, $4)
                      on conflict (product_link_id, variant_id) do update set variant_gid = excluded.variant_gid`, [pl, org, v.id, gid]);
      if ((await one(`select to_regclass('public.wallet_mandates') t`)).t
          && !(await one(`select 1 x from wallet_mandates where org_id = $1 and store_connection_id = $2 and status = 'active'`, [org, c.id]))) {
        await db.query(`insert into wallet_mandates (org_id, currency, service_code, store_connection_id, status, accepted_by, terms_version) values ($1, 'USD', 'dropship', $2, 'active', $3, 'e2e')`, [org, c.id, uid]);
      }
      stores.push({ shop, store_connection_id: c.id, variant_gid: gid, location_id: `gid://shopify/Location/9900${i + 1}` });
    }
    await db.query('commit');
    out({ org_id: org, variant_id: v.id, model_no: v.model_no, wallet_cents: Number((await one(`select wallet_balance($1, 'USD') b`, [org])).b), stores });
  } else if (cmd === 'order') {
    const so = await one(`select so.id, so.org_id, so.channel, so.store_connection_id, so.external_order_id, so.external_parent_order_id, so.external_order_name,
                                 so.order_number, so.product_cents, so.processing_cents, so.shipping_cents, so.subtotal_cents, so.vat_cents, so.total_cents,
                                 so.payment_state, so.merchant_status, so.staff_stage, so.cancelled_at, x.hold_code, x.last_charge_error, x.charged_cents, x.refunded_cents,
                                 c.shop_domain
                            from store_orders so left join dropship_order_intake x on x.store_order_id = so.id left join store_connections c on c.id = so.store_connection_id
                           where so.id = $1`, [arg]);
    if (!so) { out({ found: false }); } else {
      const items = (await db.query(`select variant_id, model_no, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents from store_order_items where store_order_id = $1`, [arg])).rows;
      const charge = Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [`ds-charge:${arg}`])).n);
      const refund = Number((await one(`select count(*)::int n from journals where idempotency_key = $1`, [`ds-refund:${arg}`])).n);
      const mv = await one(`select coalesce(sum(qty) filter (where kind = 'reserve'), 0)::int reserved, coalesce(sum(qty) filter (where kind = 'release'), 0)::int released
                              from warehouse_stock_movements where store_order_id = $1`, [arg]);
      const wallet = Number((await one(`select wallet_balance($1, 'USD') b`, [so.org_id])).b);
      const tasks = (await db.query(`select action, status, store_connection_id from dropship_channel_tasks where store_order_id = $1 order by created_at`, [arg])).rows;
      out({ found: true, ...so, items, charge_journals: charge, refund_journals: refund, stock: mv, wallet_cents: wallet, tasks });
    }
  } else if (cmd === 'ship') {
    const so = await one(`select id, org_id, channel from store_orders where id = $1`, [arg]);
    const ref = `WS-E2E${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    await db.query(`select ds_order_channel_task($1, $2, $3, 'send_tracking', $4::jsonb)`, [so.id, so.org_id, so.channel,
      JSON.stringify({ wh_order_code: 'E2E-SIMULATED', tracking_token: `e2e${crypto.randomBytes(6).toString('hex')}`, tracking_numbers: [ref], carrier: null, shipped_at: new Date().toISOString(), simulated: true })]);
    const t = await one(`select id, status, store_connection_id from dropship_channel_tasks where store_order_id = $1 and action = 'send_tracking'`, [so.id]);
    out({ task_id: t.id, status: t.status, store_connection_id: t.store_connection_id, reference: ref });
  } else if (cmd === 'task') {
    out(await one(`select id, status, external_ref, store_connection_id, attempts, last_error from dropship_channel_tasks where id = $1`, [arg]));
  } else {
    console.error('usage: setup | order <id> | ship <id> | task <id>');
    process.exitCode = 1;
  }
} catch (e) {
  await db.query('rollback').catch(() => {});
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
