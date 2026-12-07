import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/adapters', () => ({ signPayload: () => 'sig' }));
const { notificationFor } = await import('@/lib/api/outbox-rules');
const { publicDataFor } = await import('@/lib/api/webhooks');

// Task 4 (AfterShip brief): a description or location containing a carrier name must not survive to a customer field.
const raw = { status: 'in_transit', description: 'Departed YunExpress Shenzhen hub', location: '深圳宝安', order_id: 'o1' };

describe('shipment.tracking · white-label on the way out', () => {
  it('notification / email body never includes the location', () => {
    const n = notificationFor({ event_type: 'shipment.tracking', aggregate_id: 's1', payload: { ...raw, description: 'In transit' } })!;
    expect(n.body).toBe('In transit');
    expect(JSON.stringify(n)).not.toMatch(/深圳|Shenzhen/);
  });
  it('notification falls back to a generic line when there is no description', () => {
    expect(notificationFor({ event_type: 'shipment.tracking', aggregate_id: 's1', payload: { status: 'info' } })!.body).toBe('Shipment update');
  });
  it('merchant webhook data drops the location even from older queued events', () => {
    expect(publicDataFor('shipment.tracking', raw)).toMatchObject({ location: null });
    expect(JSON.stringify(publicDataFor('shipment.tracking', raw))).not.toMatch(/深圳/);
    expect(publicDataFor('order.updated', raw)).toBe(raw);
  });
  it('dropship ocean event: container, B/L and booking numbers are dropped (they name the carrier)', () => {
    const ocean = { status: 'in_transit', description: 'In transit', location: 'Yantian', store_order_id: 'so1', container_no: 'MSCU1234567', bl_number: 'MEDU123', booking_no: 'BK1' };
    expect(publicDataFor('shipment.tracking', ocean)).toMatchObject({ location: null, container_no: null, bl_number: null, booking_no: null });
    // B2B (no store_order_id) keeps its container number
    expect(publicDataFor('shipment.tracking', { ...ocean, store_order_id: null })).toMatchObject({ container_no: 'MSCU1234567', location: null });
  });
});
