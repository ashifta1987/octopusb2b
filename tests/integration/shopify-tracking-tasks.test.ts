import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { shopifyTrackingTask, type ShopifyTaskRow } from '@/lib/connectors/shopify-tasks';

/**
 * Shopify tracking claim / result (migration 357, Task 1). STAGING only, inside a rolled-back transaction.
 * The app claims for its own shop only, under a lease; tracking_info is built by shopifyTrackingInfo() (white-label); a result
 * is idempotent; a failure counts only from the current lease; a success is kept even from an expired one; the generic
 * connector runner never takes Shopify tasks; nothing is executable by anon / authenticated.
 */
const CARRIERS = /4px|yun\s?express|yuntrack|递四方|云途/i;
const ORIGIN = 'https://www.hostoctopus.com';

describe('Shopify tracking tasks (app claim / result)', () => {
  it('claims per shop under a lease, white-label payload, idempotent result', async () => {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await db.connect();
    // shared staging: never wait on (or hold up) other sessions for long
    await db.query(`set lock_timeout = '3s'`);
    await db.query(`set statement_timeout = '60s'`);
    const rows = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await db.query(s, p)).rows as T[];
    const rpcErr = async (s: string, p?: unknown[]) => {
      await db.query('savepoint e');
      try { await db.query(s, p); return null; } catch (e) { return (e as Error).message; } finally { await db.query('rollback to savepoint e'); }
    };
    try {
      await db.query('begin');
      const [{ org }] = await rows<{ org: string }>('select id org from organizations limit 1');
      const shopA = `int-a-${Date.now()}.myshopify.com`;
      const shopB = `int-b-${Date.now()}.myshopify.com`;
      const [{ conn }] = await rows<{ conn: string }>(`insert into store_connections (org_id, platform, shop_domain, status, octopus_location_id, fulfillment_service_id)
        values ($1, 'shopify', $2, 'active', 'gid://shopify/Location/111', 'gid://shopify/FulfillmentService/222') returning id conn`, [org, shopA]);
      await db.query(`insert into store_connections (org_id, platform, shop_domain, status) values ($1, 'shopify', $2, 'active')`, [org, shopB]);
      const [{ so }] = await rows<{ so: string }>(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method, external_order_id, external_order_name)
        values ($1, 'shopify', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard', 'gid://shopify/Order/999', '#1001') returning id so`, [org]);
      const token = 'cd34'.repeat(8);
      const [{ task }] = await rows<{ task: string }>(`insert into dropship_channel_tasks (store_order_id, org_id, channel, action, status, store_connection_id, detail)
        values ($1, $2, 'shopify', 'send_tracking', 'waiting_store', $3,
                jsonb_build_object('tracking_numbers', jsonb_build_array('WS-000777'), 'tracking_token', $4::text, 'carrier', 'yunexpress', 'shipped_at', now()))
        returning id task`, [so, org, conn, token]);
      const claim = (shop: string) => rows<ShopifyTaskRow>(`select * from public.c1_shopify_task_claim('int', $1, 10)`, [shop]);

      // another shop sees nothing; the generic runner never takes Shopify tasks
      expect((await claim(shopB)).length).toBe(0);
      expect((await rows<{ id: string }>('select id from public.c1_task_claim(200)')).some((r) => r.id === task)).toBe(false);

      // claim under a lease; a second claim while leased gets nothing
      const [c1] = await claim(shopA);
      expect(c1).toMatchObject({ id: task, attempts: 1, external_order_id: 'gid://shopify/Order/999', octopus_location_id: 'gid://shopify/Location/111' });
      expect(c1.lease_id).toMatch(/^[0-9a-f-]{36}$/);
      expect((await claim(shopA)).length).toBe(0);

      // the payload: tracking_info from shopifyTrackingInfo — company Other, our WS- reference, our /t/ link; no internal ids
      const payload = shopifyTrackingTask(c1, 'Other', ORIGIN)!;
      expect(payload.tracking_info).toEqual({ company: 'Other', number: 'WS-000777', numbers: ['WS-000777'], url: `${ORIGIN}/t/${token}`, urls: [`${ORIGIN}/t/${token}`] });
      expect(JSON.stringify(payload)).not.toMatch(CARRIERS);
      expect(Object.keys(payload).sort()).toEqual(['action', 'attempts', 'fulfillment_id', 'fulfillment_service_id', 'lease_id', 'lines', 'location_id', 'notify_customer', 'order', 'task_id', 'tracking_info']);

      // failure: wrong shop → NOT_FOUND; stale/foreign lease → LEASE_EXPIRED; current lease → back-off
      expect(await rpcErr(`select public.c1_shopify_task_result($1, $2, $3, false, null, 'x')`, [task, shopB, c1.lease_id])).toMatch(/^NOT_FOUND/);
      expect(await rpcErr(`select public.c1_shopify_task_result($1, $2, gen_random_uuid(), false, null, 'x')`, [task, shopA])).toMatch(/^LEASE_EXPIRED/);
      const [{ r: failed }] = await rows<{ r: { status: string } }>(`select public.c1_shopify_task_result($1, $2, $3, false, null, 'THROTTLED: try later') r`, [task, shopA, c1.lease_id]);
      expect(failed.status).toBe('waiting_store');
      const [after] = await rows<{ lease_id: string | null; next_attempt_at: string; last_error: string }>('select lease_id, next_attempt_at, last_error from dropship_channel_tasks where id = $1', [task]);
      expect(after.lease_id).toBeNull();
      expect(new Date(after.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
      expect(after.last_error).toMatch(/THROTTLED/);

      // lease runs out → claimable again with a new lease; the old lease can no longer report a failure
      await db.query(`update dropship_channel_tasks set next_attempt_at = now() - interval '1 minute' where id = $1`, [task]);
      const [c2] = await claim(shopA);
      expect(c2.attempts).toBe(2);
      expect(c2.lease_id).not.toBe(c1.lease_id);
      expect(await rpcErr(`select public.c1_shopify_task_result($1, $2, $3, false, null, 'late')`, [task, shopA, c1.lease_id])).toMatch(/^LEASE_EXPIRED/);

      // success: must be a Fulfillment GID; accepted even from the old lease (it exists in Shopify); repeat is a no-op
      expect(await rpcErr(`select public.c1_shopify_task_result($1, $2, $3, true, 'not-a-gid', null)`, [task, shopA, c2.lease_id])).toMatch(/^INVALID_INPUT/);
      const [{ r: ok }] = await rows<{ r: { status: string; duplicate: boolean } }>(`select public.c1_shopify_task_result($1, $2, $3, true, 'gid://shopify/Fulfillment/555', null) r`, [task, shopA, c1.lease_id]);
      expect(ok).toMatchObject({ status: 'done', duplicate: false });
      const [{ r: again }] = await rows<{ r: { duplicate: boolean; external_ref: string } }>(`select public.c1_shopify_task_result($1, $2, $3, true, 'gid://shopify/Fulfillment/556', null) r`, [task, shopA, c2.lease_id]);
      expect(again).toMatchObject({ duplicate: true, external_ref: 'gid://shopify/Fulfillment/555' });
      const [{ r: lateFail }] = await rows<{ r: { status: string } }>(`select public.c1_shopify_task_result($1, $2, $3, false, null, 'x') r`, [task, shopA, c2.lease_id]);
      expect(lateFail.status).toBe('done');
      const [done] = await rows<{ status: string; external_ref: string; lease_id: string | null }>('select status, external_ref, lease_id from dropship_channel_tasks where id = $1', [task]);
      expect(done).toEqual({ status: 'done', external_ref: 'gid://shopify/Fulfillment/555', lease_id: null });
      expect((await claim(shopA)).length).toBe(0);

      // service role only
      const [g] = await rows<Record<string, boolean>>(`select
        has_function_privilege('anon', 'public.c1_shopify_task_claim(text,text,integer)', 'execute') a1,
        has_function_privilege('authenticated', 'public.c1_shopify_task_claim(text,text,integer)', 'execute') a2,
        has_function_privilege('anon', 'public.c1_shopify_task_result(uuid,text,uuid,boolean,text,text)', 'execute') a3,
        has_function_privilege('authenticated', 'public.c1_shopify_task_result(uuid,text,uuid,boolean,text,text)', 'execute') a4`);
      expect(g).toEqual({ a1: false, a2: false, a3: false, a4: false });
    } finally {
      await db.query('rollback');
      await db.end();
    }
  });
});
