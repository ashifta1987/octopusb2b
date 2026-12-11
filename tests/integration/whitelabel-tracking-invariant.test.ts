import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { shipmentFromTask, toStoreTask } from '@/lib/connectors/runtime';
import { shopifyTrackingInfo } from '@/lib/connectors/shopify-tracking';
import { shopifyTrackingTask } from '@/lib/connectors/shopify-tasks';

/**
 * WHITE-LABEL INVARIANT, asserted as ONE test because the failure mode is any single link regressing.
 * No carrier reaches a Shopify buyer only if, at the same time:
 *   1. trackingInfo.company = 'Other'  (carrier_tracking_names, fix 6: NOT NULL DEFAULT 'Other')
 *   2. trackingInfo.number  = our reference WS-… (migration 281), never the carrier's number
 *   3. trackingInfo.url     = our /t/<token> page
 * End to end on STAGING inside a rolled-back transaction: a dropship order ships with 4PX numbers → the database trigger
 * creates the store task → the company is looked up exactly like runtime-server.ts does → the same mapping the runtime
 * uses (shipmentFromTask) → the Shopify trackingInfo builder → the Shopify app's claim payload (migration 357, shopifyTrackingTask).
 * Partner-shipped orders (fix 3) must be added here once built.
 */
const KNOWN_CARRIERS = /4px|yun\s?express|yuntrack|递四方|云途|dhl|fedex|ups|usps|aramex|china post|ems/i;
const ORIGIN = 'https://www.hostoctopus.com';

describe('white-label tracking invariant (Shopify)', () => {
  it('company Other + our WS reference + our /t/ link, all at once', async () => {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await db.connect();
    // shared staging: never wait on (or hold up) other sessions for long
    await db.query(`set lock_timeout = '3s'`);
    await db.query(`set statement_timeout = '60s'`);
    const q = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await db.query(s, p)).rows as T[];
    try {
      await db.query('begin');
      // the column constraint that keeps link 1 safe for every future row
      const [col] = await q<{ is_nullable: string; column_default: string | null }>(
        `select is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='carrier_tracking_names' and column_name='company_name'`);
      expect(col).toMatchObject({ is_nullable: 'NO' });
      expect(col.column_default).toMatch(/'Other'/);

      const [{ org }] = await q<{ org: string }>(`select id org from organizations limit 1`);
      const [{ so }] = await q<{ so: string }>(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method)
        values ($1, 'shopify', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard') returning id so`, [org]);
      for (const t of ['wh_orders', 'wh_parcels', 'wh_shipments']) await db.query(`alter table public.${t} disable trigger user`);
      await db.query(`alter table public.wh_orders drop constraint if exists wh_orders_packed_proof`); // rolled back
      const [{ acc }] = await q<{ acc: string }>(`insert into wh_carrier_accounts (warehouse_code, carrier, name, mode) values ('SZ-01', '4px', 'INV', 'sandbox') returning id acc`);
      const [{ svc }] = await q<{ svc: string }>(`insert into wh_carrier_services (account_id, warehouse_code, code, name) values ($1, 'SZ-01', 'INV', 'INV') returning id svc`, [acc]);
      const token = 'ab12'.repeat(8);
      const [{ wo }] = await q<{ wo: string }>(`insert into wh_orders (warehouse_code, source, store_order_id, ship_name, ship_address, ship_country, status, tracking_token)
        values ('SZ-01', 'dropship', $1, 'Buyer', '{"a":1}', 'AE', 'labelled', $2) returning id wo`, [so, token]);
      for (let i = 1; i <= 2; i++) {
        const [{ par }] = await q<{ par: string }>(`insert into wh_parcels (order_id, warehouse_code, seq) values ($1, 'SZ-01', $2) returning id par`, [wo, i]);
        await q(`insert into wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, tracking_no, label_path, sandbox, status, confirmed_at, handed_over_at)
          values ($1, $2, 'SZ-01', $3, $4, '4px', 'INV', 'INV', $5, 'x.pdf', false, 'handed_over', now(), now())`, [wo, par, acc, svc, `4PX30001234${i}CN`]);
      }
      await db.query(`alter table public.wh_parcels enable trigger user`);
      await db.query(`alter table public.wh_shipments enable trigger user`);
      await db.query(`alter table public.wh_orders enable trigger trg_c1_wh_order_shipped`);
      await q(`update wh_orders set status='shipped', shipped_at=now() where id=$1`, [wo]);
      await db.query(`alter table public.wh_orders enable trigger user`);

      const [task] = await q<{ id: string; action: string; detail: Record<string, unknown>; attempts: number; store_order_id: string; org_id: string; channel: string }>(
        `select id, action, detail, attempts, store_order_id, org_id, channel from dropship_channel_tasks where store_order_id=$1 and action='send_tracking'`, [so]);
      expect(task, 'the shipped trigger must create a send_tracking task').toBeTruthy();
      // company lookup exactly as lib/connectors/runtime-server.ts trackingCompany()
      const carrier = String(task.detail.carrier ?? '');
      const [name] = await q<{ company_name: string | null }>(`select company_name from carrier_tracking_names where carrier=$1 and platform='shopify'`, [carrier]);
      const company = name?.company_name || 'Other';

      const shipment = shipmentFromTask(toStoreTask({ ...task, action: 'send_tracking' as const, store_connection_id: 'x', external_order_id: '1', external_order_name: '#1001', order_number: 'DSO-1' }), company, ORIGIN);
      const info = shopifyTrackingInfo(shipment);

      // ── the three links, together ──
      expect(info.company).toBe('Other');
      expect(info.numbers.length).toBe(2);
      for (const n of info.numbers) expect(n).toMatch(/^WS-\d{6,}$/);
      expect(info.url).toBe(`${ORIGIN}/t/${token}`);
      // and nothing in the whole block names a carrier
      expect(JSON.stringify(info)).not.toMatch(KNOWN_CARRIERS);

      // ── what the Shopify app actually receives (migration 357, /api/internal/dropship/shopify/tasks/claim) ──
      // the claim payload must carry exactly this trackingInfo: the app passes it to fulfillmentCreate unchanged
      const claimed = shopifyTrackingTask({ ...task, action: 'send_tracking' as const, store_connection_id: 'x', external_order_id: '1', external_order_name: '#1001',
        order_number: 'DSO-1', lease_id: '00000000-0000-0000-0000-000000000000', octopus_location_id: null, fulfillment_service_id: null }, company, ORIGIN);
      expect(claimed?.tracking_info).toEqual(info);
      expect(JSON.stringify(claimed)).not.toMatch(KNOWN_CARRIERS);
    } finally {
      await db.query('rollback');
      await db.end();
    }
  });
});
