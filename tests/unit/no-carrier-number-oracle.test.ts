import { describe, expect, it, vi } from 'vitest';

// No confirmation oracle (owner, 1 Dec 2026): typing a carrier number must not confirm the carrier for a dropship shipment.
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc: async () => ({ data: [], error: null }) }) }));
const { getShipmentFacts } = await import('@/lib/assistant/facts');

const shipmentClient = (row: Record<string, unknown>) => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order']) c[m] = () => c;
    c.limit = async () => ({ data: rows, error: null });
    c.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    c.then = (res: (v: unknown) => unknown) => res({ data: rows, error: null });
    return c;
  };
  return { from: (t: string) => chain(t === 'shipments' ? [row] : []) } as unknown as import('@supabase/supabase-js').SupabaseClient;
};
const base = { id: 's1', code: 'SHP-77', service_code: 'air', tracking_no: '4PX3000999999CN', status: 'in_transit', eta: null, last_event_at: null, created_at: '2026-12-01T00:00:00Z' };

describe('assistant shipment lookup · no carrier-number oracle', () => {
  it('a dropship shipment is NOT found by its carrier number', async () => {
    const f = await getShipmentFacts(shipmentClient({ ...base, order_id: null, store_order_id: 'so1' }), '4PX3000999999CN');
    // same answer as an unknown number (the text only echoes what was typed); nothing about the shipment comes back
    expect(f.title).toBe('Shipment not found');
    expect(f.data).toBeNull();
    expect(JSON.stringify(f)).not.toMatch(/SHP-77|in_transit/);
  });
  it('a dropship shipment IS found by our SHP- code, and shows our reference', async () => {
    const f = await getShipmentFacts(shipmentClient({ ...base, order_id: null, store_order_id: 'so1' }), 'SHP-77');
    expect(f.title).toBe('Shipment SHP-77');
    expect(JSON.stringify(f)).not.toMatch(/4PX/);
  });
  it('a B2B freight shipment is still found by its AWB (documented exception)', async () => {
    const f = await getShipmentFacts(shipmentClient({ ...base, order_id: 'o1', store_order_id: null }), '4PX3000999999CN');
    expect(f.title).toBe('Shipment 4PX3000999999CN');
  });
});
