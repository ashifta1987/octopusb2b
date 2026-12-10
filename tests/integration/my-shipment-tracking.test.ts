import pg from 'pg';
import { describe, expect, it } from 'vitest';

/**
 * my_shipment_tracking (migration 355) · customer-portal tracking reader. STAGING only, inside a rolled-back transaction.
 *   - a member of the shipment's org gets exactly tracking_events_public(): buyer-safe labels, no location, no carrier text
 *   - a signed-in member of another org, and an id that does not exist, both get SHIPMENT_NOT_FOUND (no probing)
 *   - signed out → NOT_AUTHENTICATED; anon has no execute grant; the inner function stays closed to `authenticated`
 */
const CARRIERS = /4px|yun\s?express|yuntrack|递四方|云途|shenzhen|rotterdam/i;

describe('my_shipment_tracking (customer portal)', () => {
  it('own shipment only, buyer-safe output, closed to anon', async () => {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await db.connect();
    const one = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await db.query(s, p)).rows[0] as T;
    const as = async (role: 'authenticated' | 'anon', sub: string | null, sql: string, p?: unknown[]) => {
      await db.query('savepoint t');
      try {
        await db.query(`set local role ${role}`);
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [sub ? JSON.stringify({ sub, role }) : '']);
        return { ok: true as const, v: (await db.query(sql, p)).rows[0]?.v };
      } catch (e) {
        return { ok: false as const, code: (e as { code?: string }).code, message: (e as Error).message };
      } finally {
        await db.query('rollback to savepoint t');
      }
    };
    try {
      await db.query('begin');
      const { org, other } = await one<{ org: string; other: string }>(
        `select a.org_id org, b.org_id other from org_members a join org_members b on b.org_id <> a.org_id
          where not exists (select 1 from org_members x where x.user_id = b.user_id and x.org_id = a.org_id) limit 1`);
      const { member } = await one<{ member: string }>('select user_id member from org_members where org_id = $1 limit 1', [org]);
      const { stranger } = await one<{ stranger: string }>('select user_id stranger from org_members where org_id = $1 and user_id not in (select user_id from org_members where org_id = $2) limit 1', [other, org]);
      const { so } = await one<{ so: string }>(`insert into store_orders (org_id, channel, buyer_name, shipping_address, destination_country, buyer_currency, shipping_method)
        values ($1, 'shopify', 'Buyer', '{"a":1}', 'AE', 'USD', 'standard') returning id so`, [org]);
      const { ship } = await one<{ ship: string }>(
        `insert into shipments (code, org_id, store_order_id, carrier_code, service_code, tracking_no, status, division_id, is_seed)
         values ('SHP-INT-' || floor(random()*1e6), $1, $2, 'yunexpress', 'THZXR', 'YT' || floor(random()*1e10), 'in_transit', division_id_of('DS'), true) returning id ship`, [org, so]);
      await db.query(`insert into tracking_events (shipment_id, org_id, status, description, location, occurred_at) values
        ($1, $2, 'in_transit', '到达深圳转运中心 YunExpress hub', 'Shenzhen YunExpress', now() - interval '1 day'),
        ($1, $2, 'delivered', 'Delivered by 4PX courier', 'Rotterdam', now())`, [ship, org]);
      const { reference } = await one<{ reference: unknown }>('select public.tracking_events_public($1) reference', [ship]);

      const mine = await as('authenticated', member, 'select public.my_shipment_tracking($1) v', [ship]);
      expect(mine.ok).toBe(true);
      expect(mine.ok && mine.v).toEqual(reference);
      const events = (mine.ok ? mine.v : []) as { status: string; description: string; location: unknown }[];
      expect(events.map((e) => e.status)).toEqual(['delivered', 'in_transit']); // newest first
      expect(events.every((e) => e.location === null)).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(CARRIERS);

      expect(await as('authenticated', stranger, 'select public.my_shipment_tracking($1) v', [ship])).toMatchObject({ ok: false, message: 'SHIPMENT_NOT_FOUND' });
      expect(await as('authenticated', member, 'select public.my_shipment_tracking(gen_random_uuid()) v')).toMatchObject({ ok: false, message: 'SHIPMENT_NOT_FOUND' });
      expect(await as('authenticated', null, 'select public.my_shipment_tracking($1) v', [ship])).toMatchObject({ ok: false, message: 'NOT_AUTHENTICATED' });
      expect(await as('anon', null, 'select public.my_shipment_tracking($1) v', [ship])).toMatchObject({ ok: false, code: '42501' });
      expect(await as('authenticated', member, 'select public.tracking_events_public($1) v', [ship])).toMatchObject({ ok: false, code: '42501' });
    } finally {
      await db.query('rollback');
      await db.end();
    }
  });
});
