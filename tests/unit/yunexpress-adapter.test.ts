import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { YunExpressAdapter, clearYunExpressTokenCache, yunExpressSign, yunExpressStatus } from '@/lib/carriers/yunexpress';
import { carrierAccountCredentials } from '@/lib/carriers/credentials';
import { CarrierError, type LabelRequest } from '@/lib/carriers/types';

// YunExpress OPEN API adapter (Warehouse OS labels). Request shapes follow open.yunexpress.cn as read on 4 Dec 2026.
type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };

function fake(routes: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const c: Call = { url: String(url), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: (init?.body as string) ?? null };
    calls.push(c);
    if (c.url.endsWith('/openapi/oauth2/token')) return new Response(JSON.stringify({ accessToken: 'tok-1', expiresIn: 7200 }));
    return routes(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const ok = (result: unknown) => new Response(JSON.stringify({ success: true, t: '1', result }));
const refused = (code: string, msg: string, status = 400) => new Response(JSON.stringify({ success: false, code, msg }), { status });

const req: LabelRequest = {
  orderCode: 'WO-7', reference: '#1007', parcelSeq: 1, parcelCount: 1, weightG: 640, serviceCode: 'BKPHR', serviceName: 'Standard', dangerousGoods: [],
  shipTo: { name: 'Erika Muster', phone: '+49 30 1234', line1: 'Hauptstr. 5', city: 'Berlin', postcode: '10115', country: 'de' },
  shipFrom: { name: 'Foshan', city: 'Foshan', country: 'CN' },
  items: [{ sku: 'S1', name: 'Lamp', qty: 2, unitWeightG: 300 }],
  customs: { scope: 'dropship', currency: 'USD', declaredValueCents: 2400, dutyType: 'DDP',
    items: [{ sku: 'S1', descriptionEn: 'Desk lamp – LED', hsCode: '9405110000', qty: 2, unitValueCents: 1200, valueCents: 2400, originCountry: 'CN', unitWeightG: 300, battery: false, liquid: false, magnet: false }] },
};

describe('YunExpress OPEN API adapter', () => {
  beforeEach(() => { process.env.YTT_APP_ID = 'app-1'; process.env.YTT_APP_SECRET = 'secret-1'; clearYunExpressTokenCache(); });
  afterEach(() => { delete process.env.YTT_APP_ID; delete process.env.YTT_APP_SECRET; delete process.env.YTT_API_BASE; });

  it('signs exactly as the docs describe: base64 HMAC-SHA256 of body/date/method/uri', () => {
    const expected = crypto.createHmac('sha256', 's').update('body={"a":1}&date=1651049235123&method=POST&uri=/api/test').digest('base64');
    expect(yunExpressSign({ method: 'post', uri: '/api/test', date: '1651049235123', body: '{"a":1}', appSecret: 's' })).toBe(expected);
    const noBody = crypto.createHmac('sha256', 's').update('date=1&method=GET&uri=/v1/x').digest('base64');
    expect(yunExpressSign({ method: 'GET', uri: '/v1/x', date: '1', body: null, appSecret: 's' })).toBe(noBody);
  });

  it('refuses without the server settings (never invents a label)', () => {
    delete process.env.YTT_APP_ID;
    expect(() => new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'))).toThrow(/YTT_APP_ID \/ _APP_SECRET are missing/);
  });

  it('createLabel: token once, signed create with the right body, then the PDF', async () => {
    const pdf = new Uint8Array([37, 80, 68, 70]);
    const { f, calls } = fake((c) => {
      if (c.url.includes('/v1/order/package/create')) return ok({ waybill_number: 'YT2512345678000001', tracking_number: '' });
      if (c.url.includes('/v1/order/label/get')) return ok({ url: 'https://oss.example/label.pdf', label_type: 'PDF' });
      if (c.url === 'https://oss.example/label.pdf') return new Response(pdf);
      return new Response('?', { status: 404 });
    });
    const res = await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).createLabel(req);
    expect(res.trackingNo).toBe('YT2512345678000001');
    expect(Array.from(res.pdf)).toEqual(Array.from(pdf));

    const create = calls.find((c) => c.url.endsWith('/v1/order/package/create'))!;
    expect(create.url.startsWith('https://openapi.yunexpress.cn')).toBe(true);
    expect(create.headers.token).toBe('tok-1');
    expect(create.headers['accept-language']).toBe('en-US');
    expect(create.headers.sign).toBe(yunExpressSign({ method: 'POST', uri: '/v1/order/package/create', date: create.headers.date, body: create.body, appSecret: 'secret-1' }));
    const b = JSON.parse(create.body!);
    expect(b).toMatchObject({ product_code: 'BKPHR', customer_order_number: 'WO-7-P1', weight_unit: 'KG', label_type: 'PDF', packages: [{ weight: 0.64 }] });
    expect(b.receiver).toMatchObject({ first_name: 'Erika Muster', country_code: 'DE', city: 'Berlin', postal_code: '10115', address_lines: ['Hauptstr. 5'] });
    expect(b.declaration_info[0]).toMatchObject({ sku_code: 'S1', name_en: 'Desk lamp - LED', quantity: 2, unit_price: 12, unit_weight: 0.3, currency: 'USD', hs_code: '9405110000' });
    // the label GET is signed on the path only (query string not part of uri)
    const label = calls.find((c) => c.url.includes('/v1/order/label/get'))!;
    expect(label.url).toContain('order_number=YT2512345678000001');
    expect(label.headers.sign).toBe(yunExpressSign({ method: 'GET', uri: '/v1/order/label/get', date: label.headers.date, body: null, appSecret: 'secret-1' }));
    expect(calls.filter((c) => c.url.endsWith('/oauth2/token'))).toHaveLength(1);
  });

  it('label step fails after the waybill exists → error carries the waybill so it can be cancelled', async () => {
    const { f } = fake((c) => (c.url.includes('/package/create') ? ok({ waybill_number: 'YT1' }) : refused('02039239', 'PLS print exception')));
    const err = await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).createLabel(req).catch((e) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err.createdTrackingNo).toBe('YT1');
    expect(err.message).toMatch(/02039239/);
  });

  it('a retried create (duplicate order number) recovers the existing waybill instead of failing', async () => {
    const { f, calls } = fake((c) => {
      if (c.url.includes('/package/create')) return refused('02039066', 'Duplicate order number WO-7-P1');
      if (c.url.includes('/v1/order/info/get')) return ok({ waybill_number: 'YT9', tracking_number: '' });
      if (c.url.includes('/label/get')) return ok({ label_string: Buffer.from('%PDF').toString('base64') });
      return new Response('?', { status: 404 });
    });
    const res = await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).createLabel(req);
    expect(res.trackingNo).toBe('YT9');
    expect(calls.find((c) => c.url.includes('/info/get'))!.url).toContain('order_number=WO-7-P1');
  });

  it('refuses before calling YunExpress when weight, address or declared value is missing', async () => {
    const { f, calls } = fake(() => ok({}));
    const a = new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f);
    await expect(a.createLabel({ ...req, weightG: null })).rejects.toThrow(/Weigh the parcel/);
    await expect(a.createLabel({ ...req, shipTo: { ...req.shipTo, postcode: null } })).rejects.toThrow(/postcode/);
    await expect(a.createLabel({ ...req, customs: { ...req.customs!, scope: 'client_order', items: [{ ...req.customs!.items[0], unitValueCents: null, valueCents: null }] } })).rejects.toThrow(/declared value/);
    expect(calls).toHaveLength(0);
  });

  it('cancel: done when YunExpress no longer has the waybill; other refusals are passed on', async () => {
    const gone = fake(() => refused('02039006', 'Order does not exist, YT1'));
    await expect(new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), gone.f).cancelLabel('YT1')).resolves.toBeUndefined();
    expect(JSON.parse(gone.calls.find((c) => c.url.endsWith('/v1/order/cancel'))!.body!)).toEqual({ waybill_number: 'YT1' });
    const scanned = fake(() => refused('02039147', 'Cannot intercept or cancel'));
    await expect(new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), scanned.f).cancelLabel('YT1')).rejects.toThrow(/02039147/);
  });

  it('fetchTracking maps node codes and keeps the raw text for staff', async () => {
    const { f } = fake(() => ok([{ order_number: 'YT1', package_status: 'T', track_Info: { waybill_number: 'YT1', track_events: [
      { process_utc_time: '2026-12-01T02:00:00Z', process_content: 'Shipment information received', track_node_code: 'ORDER_CREATION' },
      { process_utc_time: '2026-12-02T08:00:00Z', process_content: 'Departed from facility', process_location: 'Shenzhen', track_node_code: 'IN_TRANSIT' },
      { process_utc_time: '2026-12-05T10:00:00Z', process_content: 'Delivered', process_city: 'Berlin', process_country: 'DE', track_node_code: 'DELIVERED' },
    ] } }]));
    const ev = await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).fetchTracking('YT1');
    expect(ev.map((e) => e.status)).toEqual(['info', 'in_transit', 'delivered']);
    expect(ev[1]).toMatchObject({ providerEventId: 'YT1:IN_TRANSIT:2026-12-02T08:00:00Z', description: 'Departed from facility', location: 'Shenzhen' });
    expect(ev[2].location).toBe('Berlin, DE');
  });

  it('status mapping covers returns, exceptions and out-for-delivery', () => {
    expect(yunExpressStatus('DELIVERY_ATTEMPT')).toBe('out_for_delivery');
    expect(yunExpressStatus('RETURNED_TO_SENDER')).toBe('returned');
    expect(yunExpressStatus('PACKAGE_LOST')).toBe('exception');
    expect(yunExpressStatus('CUSTOMS_HOLD')).toBe('exception');
    expect(yunExpressStatus('MAIN_LINE_DEPART')).toBe('in_transit');
    expect(yunExpressStatus(null, 'D')).toBe('delivered');
    expect(yunExpressStatus('', '')).toBe('info');
  });

  it('validateCredentials: wrong key is reported in words, never the key', async () => {
    const f = (async () => new Response(JSON.stringify({ message: '应用id或应用秘钥错误', code: '0200412101' }), { status: 412 })) as unknown as typeof fetch;
    const r = await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).validateCredentials();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/AppID or API key is wrong/);
    expect(r.message).not.toContain('secret-1');
  });

  it('API base can point at the sandbox host', async () => {
    process.env.YTT_API_BASE = 'https://openapi-sbx.yunexpress.cn/';
    const { f, calls } = fake(() => ok([{ product_code: 'BKPHR', product_name: 'Standard' }]));
    expect((await new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTT'), f).validateCredentials()).ok).toBe(true);
    expect(calls.every((c) => c.url.startsWith('https://openapi-sbx.yunexpress.cn/'))).toBe(true);
  });

  it('refuses the label when the parcel declares restricted goods, before any create call', async () => {
    const { f, calls } = fake(() => ok({ waybill_number: 'YT-SHOULD-NOT-HAPPEN' }));
    const a = new YunExpressAdapter('YTT', f);

    const viaPlan = await a.createLabel({ ...req, dangerousGoods: ['battery'] }).catch((e) => e);
    expect(viaPlan).toBeInstanceOf(CarrierError);
    expect(viaPlan.code).toBe('CARRIER_REFUSED');
    expect(viaPlan.message).toMatch(/battery/);

    const viaItem = await a.createLabel({ ...req, customs: { ...req.customs!, items: [{ ...req.customs!.items[0], magnet: true }] } }).catch((e) => e);
    expect(viaItem).toBeInstanceOf(CarrierError);
    expect(viaItem.code).toBe('CARRIER_REFUSED');
    expect(viaItem.message).toMatch(/magnet/);

    expect(calls.filter((c) => c.url.includes('/v1/order/package/create'))).toHaveLength(0);
  });

  it('an ordinary parcel still goes out as ordinary goods', async () => {
    const { f, calls } = fake((c) => {
      if (c.url.includes('/v1/order/package/create')) return ok({ waybill_number: 'YT2' });
      if (c.url.includes('/v1/order/label/get')) return ok({ label_string: Buffer.from('%PDF').toString('base64') });
      return new Response('?', { status: 404 });
    });
    await new YunExpressAdapter('YTT', f).createLabel(req);
    const create = calls.find((c) => c.url.endsWith('/v1/order/package/create'))!;
    expect(JSON.parse(create.body!).sensitive_type).toBe('W');
  });
});
