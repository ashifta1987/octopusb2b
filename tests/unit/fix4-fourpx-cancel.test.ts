import { afterEach, describe, expect, it } from 'vitest';
import { FourPxAdapter, fourPxAlreadyCancelled } from '@/lib/carriers/fourpx';
import { carrierAccountCredentials } from '@/lib/carriers/credentials';
import { CarrierError, type LabelRequest } from '@/lib/carriers/types';

// Fix 4 · a 4PX order created before a later step fails must be cancellable (tracking number carried on the error),
// and cancel must be idempotent (already cancelled = done) without swallowing real refusals.
describe('fix 4 · 4PX compensating cancel', () => {
  afterEach(() => { delete process.env.FPXF4_APP_KEY; delete process.env.FPXF4_APP_SECRET; });
  const env = () => { process.env.FPXF4_APP_KEY = 'k'; process.env.FPXF4_APP_SECRET = 's'; };
  const req: LabelRequest = {
    orderCode: 'WO-1', reference: '#1001', parcelSeq: 1, parcelCount: 1, weightG: 600, serviceCode: 'PX-STD', serviceName: 'Standard', dangerousGoods: [],
    shipTo: { name: 'Buyer', country: 'US', line1: '1 Main St', city: 'Austin' }, shipFrom: { name: 'Foshan', city: 'Foshan', country: 'CN' },
    items: [{ sku: 'S1', name: 'Lamp', qty: 1, unitWeightG: 250 }],
    customs: { scope: 'dropship', currency: 'USD', declaredValueCents: 1000, dutyType: 'DDP',
      items: [{ sku: 'S1', descriptionEn: 'Lamp', hsCode: '9405110000', qty: 1, unitValueCents: 1000, valueCents: 1000, originCountry: 'CN', unitWeightG: 250, battery: false, liquid: false, magnet: false }] },
  };
  const created = () => new Response(JSON.stringify({ result: '1', data: { '4px_tracking_no': 'px111' } }));

  it('label step refused after the order was created → error carries the tracking number', async () => {
    env();
    const f = (async (url: string | URL) => (String(url).includes('order.create') ? created() : new Response(JSON.stringify({ result: '0', msg: 'label busy' })))) as unknown as typeof fetch;
    const err = await new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), f).createLabel(req).catch((e) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err.createdTrackingNo).toBe('PX111');
    expect(err.message).toMatch(/label busy/);
  });
  it('PDF download fails after the order was created → error carries the tracking number', async () => {
    env();
    const f = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('order.create')) return created();
      if (u.includes('label.get')) return new Response(JSON.stringify({ result: '1', data: { label_url_info: { logistics_label: 'https://label.example/x.pdf' } } }));
      return new Response('nope', { status: 500 });
    }) as unknown as typeof fetch;
    const err = await new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), f).createLabel(req).catch((e) => e);
    expect(err.createdTrackingNo).toBe('PX111');
    expect(err.code).toBe('CARRIER_UNREACHABLE');
  });
  it('order.create itself refused → nothing to cancel (no tracking number on the error)', async () => {
    env();
    const f = (async () => new Response(JSON.stringify({ result: '0', msg: 'bad address' }))) as unknown as typeof fetch;
    const err = await new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), f).createLabel(req).catch((e) => e);
    expect(err.createdTrackingNo).toBeUndefined();
  });
  it('cancel is idempotent: "already cancelled" / "does not exist" resolve; "cannot be cancelled" still throws', async () => {
    env();
    const answer = (msg: string) => (async () => new Response(JSON.stringify({ result: '0', msg }))) as unknown as typeof fetch;
    await expect(new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), answer('Order has already been cancelled')).cancelLabel('PX111')).resolves.toBeUndefined();
    await expect(new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), answer('订单已取消')).cancelLabel('PX111')).resolves.toBeUndefined();
    await expect(new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), answer('order does not exist')).cancelLabel('PX111')).resolves.toBeUndefined();
    await expect(new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), answer('Order cannot be cancelled after pickup')).cancelLabel('PX111')).rejects.toThrow(/cannot be cancelled/);
    await expect(new FourPxAdapter(carrierAccountCredentials('4px', 'FPXF4'), (async () => { throw new Error('down'); }) as unknown as typeof fetch).cancelLabel('PX111')).rejects.toThrow(/did not answer/);
  });
  it('already-cancelled matcher stays narrow', () => {
    expect(fourPxAlreadyCancelled('4PX refused: order already cancelled')).toBe(true);
    expect(fourPxAlreadyCancelled('4PX refused: 订单不存在')).toBe(true);
    expect(fourPxAlreadyCancelled('4PX refused: 订单无法取消')).toBe(false);
    expect(fourPxAlreadyCancelled('4PX refused: unable to cancel, parcel in transit')).toBe(false);
    expect(fourPxAlreadyCancelled('4PX refused: invalid sign')).toBe(false);
  });
});
