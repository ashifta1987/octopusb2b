import { describe, expect, it, vi } from 'vitest';

// Owner decision (1 Dec 2026): customer surfaces default to buyer-safe tracking; B2B freight carrier detail is an explicit,
// source-keyed exception; the assistant never reads raw carrier text.
const rpc = vi.fn(async (_fn: string, args: { p_shipment: string }) => ({
  data: [{ status: 'info', description: 'Shipment update', location: null, occurred_at: `2026-12-01T10:00:00+00:00`, shipment: args.p_shipment }],
  error: null,
}));
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc }) }));

const { carrierDetailAllowed, customerTrackingEvents, safeTrackingEvents } = await import('@/lib/tracking/customer-events');

const RAW = { id: 'e1', shipment_id: 'b2b', status: 'in_transit', description: 'Departed 4PX Shenzhen hub', location: '深圳', occurred_at: '2026-12-01T11:00:00+00:00' };
const userClient = () => {
  const q = { select: () => q, in: () => q, order: () => q, limit: async () => ({ data: [RAW], error: null }) };
  return { from: vi.fn(() => q) } as unknown as import('@supabase/supabase-js').SupabaseClient;
};

describe('customer tracking events · audience split', () => {
  it('exception only for an explicit B2B freight row; anything unclear is safe', () => {
    expect(carrierDetailAllowed({ id: 'a', order_id: 'o1', store_order_id: null })).toBe(true);
    expect(carrierDetailAllowed({ id: 'a', order_id: 'o1', store_order_id: 's1' })).toBe(false); // dropship
    expect(carrierDetailAllowed({ id: 'a', order_id: null, store_order_id: 's1' })).toBe(false);
    expect(carrierDetailAllowed({ id: 'a', order_id: 'o1' })).toBe(false); // store_order_id not selected → safe by accident
    expect(carrierDetailAllowed({ id: 'a' })).toBe(false);
  });
  it('without the exception flag every shipment gets safe wording, even B2B', async () => {
    const sb = userClient();
    const { events } = await customerTrackingEvents(sb, [{ id: 'b2b', order_id: 'o1', store_order_id: null }]);
    expect(JSON.stringify(events)).not.toMatch(/4PX|Shenzhen|深圳/);
    expect(sb.from).not.toHaveBeenCalled();
  });
  it('with the flag: B2B freight raw, dropship safe — in the same list', async () => {
    const sb = userClient();
    const { events } = await customerTrackingEvents(sb, [
      { id: 'b2b', order_id: 'o1', store_order_id: null },
      { id: 'ds', order_id: null, store_order_id: 's1' },
    ], { allowB2bCarrierDetail: true });
    expect(events.find((e) => e.shipment_id === 'b2b')?.description).toMatch(/4PX/);
    const ds = events.filter((e) => e.shipment_id === 'ds');
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ description: 'Shipment update', location: null });
  });
  it('assistant path (safeTrackingEvents) never carries a location or raw text', async () => {
    const ev = await safeTrackingEvents(['x', 'y', 'x']);
    expect(ev).toHaveLength(2); // de-duplicated ids
    expect(ev.every((e) => e.location === null && e.description === 'Shipment update')).toBe(true);
  });
});
