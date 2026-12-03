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
});
