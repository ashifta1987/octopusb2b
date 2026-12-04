import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 4PX adapter, verified 4 Dec 2026 against 4PX's API dictionary (open.4px.com) and 4PX's official Java SDK (SignUtil).
const logs: Record<string, unknown>[] = [];
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async (l: Record<string, unknown>) => { logs.push(l); }) }));

const { FourPxAdapter, FOURPX_METHOD_VERSION, fourPxDocumentedCodes, fourPxDutyType, fourPxSign, fourPxStatus, fourPxTime } = await import('@/lib/carriers/fourpx');
import type { LabelRequest } from '@/lib/carriers/types';

type Call = { url: URL; body: string };
function fake(route: (c: Call) => Response) {
  const calls: Call[] = [];
  const f = (async (u: string | URL, init?: RequestInit) => {
    const c = { url: new URL(String(u)), body: String(init?.body ?? '') };
    calls.push(c);
    return route(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const env = (data: unknown, result = '1', errors: unknown = null) => new Response(JSON.stringify({ result, msg: result === '1' ? 'System processing succeeded' : 'System processing failed', errors, data }));
const gateway500 = () => new Response(JSON.stringify({ timestamp: '2026-12-04 21:20:19', status: 500, error: 'Internal Server Error', message: 'com.fpx.openapi.oauth2.exception.ApiException: APP不存在', path: '/router/api/service' }), { status: 500 });

describe('4PX signature (official SDK formula)', () => {
  it('lowercase hex MD5 of app_key{k}format{f}method{m}timestamp{t}v{v}{body}{secret}', () => {
    // fixed vector, computed independently (Python hashlib) from the SDK's String.format("app_key%sformat%smethod%stimestamp%sv%s%s%s", …)
    expect(fourPxSign({
      appKey: 'AK123', format: 'json', method: 'tr.order.tracking.get', timestamp: '1532592413187', v: '1.0.0',
      body: '{"deliveryOrderNo":"1Z8E26Y00366094077"}', appSecret: 'SECRET456',
    })).toBe('c18ced61513584ed724580fa62e8e922');
  });
});

describe('4PX tracking codes', () => {
  it('maps every documented code (429) to one of our statuses', () => {
    const codes = fourPxDocumentedCodes();
    expect(codes.length).toBe(429);
    const allowed = new Set(['in_transit', 'out_for_delivery', 'delivered', 'exception', 'returned', 'info']);
    for (const c of codes) expect(allowed.has(fourPxStatus(c)), c).toBe(true);
  });
  it('documented key codes', () => {
    expect(fourPxStatus('FPX_S_OK')).toBe('delivered'); // 【关键轨迹】签收
    expect(fourPxStatus('FPX_S_OKCC')).toBe('delivered');
    expect(fourPxStatus('FPX_D_SD')).toBe('out_for_delivery'); // 末端开始派送
    expect(fourPxStatus('FPX_D_OFD')).toBe('out_for_delivery');
    expect(fourPxStatus('FPX_D_RR')).toBe('exception'); // recipient refused
    expect(fourPxStatus('FPX_D_FDPL')).toBe('exception'); // lost
    expect(fourPxStatus('FPX_D_DD')).toBe('in_transit'); // a delay is not an exception
    expect(fourPxStatus('FPX_C_SPLS')).toBe('in_transit'); // 入库签收
    expect(fourPxStatus('FPX_C_XS')).toBe('exception'); // warehouse hold: perfume
    expect(fourPxStatus('FPX_M_DFOA')).toBe('in_transit'); // flight departed
    expect(fourPxStatus('FPX_I_RCUK')).toBe('in_transit'); // customs cleared
    expect(fourPxStatus('FPX_D_SR')).toBe('returned');
    expect(fourPxStatus('FPX_R_RDOW')).toBe('returned');
    expect(fourPxStatus('FPX_L_RPIF')).toBe('info'); // order created
    expect(fourPxStatus('fpx_s_ok')).toBe('delivered');
  });
  it('unknown codes become info — never a raw code, never a throw', () => {
    expect(fourPxStatus('FPX_Z_NEWCODE')).toBe('info');
    expect(fourPxStatus('')).toBe('info');
  });
});

describe('4PX field values', () => {
  it('duty type: DDP → P (sender pays), DAP → U (receiver pays)', () => {
    expect(fourPxDutyType('DDP')).toBe('P');
    expect(fourPxDutyType('DAP')).toBe('U');
    expect(fourPxDutyType(null)).toBe('U');
  });
  it('tracking time uses the separate timeZone field, not the server clock', () => {
    expect(fourPxTime('2015-06-30 11:25:52', 'UTC-05:00')).toBe('2015-06-30T16:25:52.000Z');
    expect(fourPxTime('2015-06-30 11:25:52', 'UTC+8')).toBe('2015-06-30T03:25:52.000Z');
    expect(fourPxTime('2015-06-30 11:25:52', null)).toBe('2015-06-30T11:25:52.000Z');
  });
});

describe('FourPxAdapter calls', () => {
  beforeEach(() => { logs.length = 0; vi.stubEnv('FPXV_APP_KEY', 'key-123'); vi.stubEnv('FPXV_APP_SECRET', 'secret-456'); });
  afterEach(() => vi.unstubAllEnvs());

  const req: LabelRequest = {
    orderCode: 'WO-9', reference: '#9', parcelSeq: 1, parcelCount: 1, weightG: 640, serviceCode: 'A2', serviceName: 'Express', dangerousGoods: ['battery'],
    shipTo: { name: 'Erika Muster', phone: '+49 30 1', line1: 'Hauptstr. 5', city: 'Berlin', postcode: '10115', country: 'DE' },
    shipFrom: { name: 'Foshan', city: 'Foshan', country: 'CN' }, items: [{ sku: 'S1', name: 'Lamp', qty: 2, unitWeightG: 300 }],
    customs: { scope: 'dropship', currency: 'USD', declaredValueCents: 2400, dutyType: 'DDP',
      items: [{ sku: 'S1', descriptionEn: 'Desk lamp', hsCode: '9405.11-00', qty: 2, unitValueCents: 1200, valueCents: 2400, originCountry: 'CN', unitWeightG: 300, battery: true, liquid: false, magnet: false }] },
  };

  it('create + label: documented versions per method, required fields present, no invented fields, one log row per call', async () => {
    const { f, calls } = fake((c) => {
      const m = c.url.searchParams.get('method');
      if (m === 'ds.xms.order.create') return env({ ds_consignment_no: 'DS800900010807', '4px_tracking_no': '800900010807', logistics_channel_no: '' });
      if (m === 'ds.xms.label.get') return env({ label_url_info: { logistics_label: 'http://fpx-xms-oss.oss-cn-shenzhen.aliyuncs.com/x.pdf' } });
      return new Response(new Uint8Array([37, 80, 68, 70]));
    });
    const res = await new FourPxAdapter('FPXV', f).createLabel(req);
    expect(res).toMatchObject({ trackingNo: '800900010807', carrierRef: 'DS800900010807' });

    const create = calls.find((c) => c.url.searchParams.get('method') === 'ds.xms.order.create')!;
    expect(create.url.searchParams.get('v')).toBe(FOURPX_METHOD_VERSION['ds.xms.order.create']);
    const q = create.url.searchParams;
    expect(q.get('sign')).toBe(fourPxSign({ appKey: 'key-123', format: 'json', method: 'ds.xms.order.create', timestamp: q.get('timestamp')!, v: q.get('v')!, body: create.body, appSecret: 'secret-456' }));
    const b = JSON.parse(create.body);
    expect(b).toMatchObject({
      business_type: 'BDS', duty_type: 'P', is_insure: 'N',
      return_info: { is_return_on_domestic: 'U', is_return_on_oversea: 'U' },
      deliver_type_info: { deliver_type: '1' }, deliver_to_recipient_info: { deliver_type: 'HOME_DELIVERY' },
    });
    expect(b.parcel_list[0]).toMatchObject({ weight: 640, include_battery: 'Y', currency: 'USD', parcel_value: '24.00' });
    expect(b.parcel_list[0].declare_product_info[0]).toEqual({
      declare_product_name_en: 'Desk lamp', declare_product_code_qty: 2,
      declare_unit_price_export: '12.00', currency_export: 'USD', declare_unit_price_import: '12.00', currency_import: 'USD',
      brand_export: 'none', brand_import: 'none', hscode_export: '94051100', origin_country: 'CN', unit_net_weight: 300,
    });
    const label = calls.find((c) => c.url.searchParams.get('method') === 'ds.xms.label.get')!;
    expect(label.url.searchParams.get('v')).toBe('1.1.0');
    expect(JSON.parse(label.body)).toEqual({ request_no: '800900010807', response_label_format: 'PDF' }); // no label_size

    expect(logs.map((l) => [l.code, l.direction, l.endpoint, l.status])).toEqual([
      ['4px', 'out', 'ds.xms.order.create', 200], ['4px', 'out', 'ds.xms.label.get', 200],
    ]);
    for (const l of logs) {
      expect(typeof l.durationMs).toBe('number');
      expect(JSON.stringify(l)).not.toMatch(/key-123|secret-456|sign=/);
    }
  });

  it('errors carry 4PX error codes; gateway refusals (HTTP 500, no envelope) are named as such', async () => {
    const refused = fake(() => env(null, '0', [{ error_code: 'DS000014', error_msg: '此单号不允许取消' }]));
    await expect(new FourPxAdapter('FPXV', refused.f).cancelLabel('800900010807')).rejects.toThrow(/\(DS000014\)/);
    const gw = fake(() => gateway500());
    await expect(new FourPxAdapter('FPXV', gw.f).fetchTracking('X')).rejects.toThrow(/gateway \(HTTP 500\): APP不存在/);
    expect(logs.at(-1)).toMatchObject({ endpoint: 'tr.order.tracking.get', status: 500, summary: expect.stringMatching(/gateway refused/) });
  });

  it('tracking: documented camelCase fields, zone-aware time, mapped status', async () => {
    const { f } = fake(() => env({ deliveryOrderNo: 'X', trackingList: [
      { businessLinkCode: 'FPX_C_SPLS', occurDatetime: '2026-12-01 10:00:00', timeZone: 'UTC+08:00', trackingContent: 'Shipment picked up.', occurLocation: 'Shenzhen,China' },
      { businessLinkCode: 'FPX_S_OK', occurDatetime: '2026-12-06 09:00:00', timeZone: 'UTC+01:00', trackingContent: 'Shipment delivered.' },
    ] }));
    const ev = await new FourPxAdapter('FPXV', f).fetchTracking('X');
    expect(ev).toEqual([
      { providerEventId: 'X:FPX_C_SPLS:2026-12-01 10:00:00', status: 'in_transit', description: 'Shipment picked up.', location: 'Shenzhen,China', occurredAt: '2026-12-01T02:00:00.000Z' },
      { providerEventId: 'X:FPX_S_OK:2026-12-06 09:00:00', status: 'delivered', description: 'Shipment delivered.', location: null, occurredAt: '2026-12-06T08:00:00.000Z' },
    ]);
  });

  describe('validateCredentials fails closed', () => {
    it('product list answered → ok', async () => {
      const { f, calls } = fake(() => env([{ logistics_product_code: 'A2' }, { logistics_product_code: 'A6' }]));
      expect(await new FourPxAdapter('FPXV', f).validateCredentials()).toEqual({ ok: true, message: '4PX accepted the credentials (2 logistics products on the account).' });
      expect(JSON.parse(calls[0].body)).toEqual({ transport_mode: '1' });
    });
    it('gateway refusal (unknown key / bad signature: HTTP 500, no envelope) → not ok, no key in the message', async () => {
      const r = await new FourPxAdapter('FPXV', fake(() => gateway500()).f).validateCredentials();
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/gateway \(HTTP 500: APP不存在\)/);
      expect(r.message).not.toMatch(/key-123|secret-456/);
    });
    it('product list not permitted, tracking says "not found" with the documented code 0 → ok', async () => {
      const { f } = fake((c) => (c.url.searchParams.get('method') === 'ds.xms.logistics_product.getlist'
        ? env(null, '0', [{ error_code: 'DS000000', error_msg: 'no permission' }])
        : env(null, '0', [{ error_code: '0', error_msg: '失败，单号为空或者不存在' }])));
      expect((await new FourPxAdapter('FPXV', f).validateCredentials()).ok).toBe(true);
    });
    it('any other refusal — whatever its wording — is NOT ok', async () => {
      const { f } = fake(() => env(null, '0', [{ error_code: 'DS000003', error_msg: 'order not found' }]));
      expect(await new FourPxAdapter('FPXV', f).validateCredentials()).toMatchObject({ ok: false, message: expect.stringMatching(/code DS000003/) });
      const noCode = fake(() => env(null, '0', null));
      expect((await new FourPxAdapter('FPXV', noCode.f).validateCredentials()).ok).toBe(false);
    });
    it('no answer → not ok', async () => {
      const f = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
      expect((await new FourPxAdapter('FPXV', f).validateCredentials()).ok).toBe(false);
    });
    it('a server that is down (nginx 503 HTML, seen on the test router) is "not answering", never "bad credentials"', async () => {
      const html = () => new Response('<html><head><title>503 Service Temporarily Unavailable</title></head></html>', { status: 503 });
      const r = await new FourPxAdapter('FPXV', fake(() => html()).f).validateCredentials();
      expect(r).toEqual({ ok: false, message: "4PX's server is not answering properly (HTTP 503) — this says nothing about the credentials. Try again later." });
      await expect(new FourPxAdapter('FPXV', fake(() => html()).f).fetchTracking('X')).rejects.toMatchObject({ code: 'CARRIER_UNREACHABLE' });
    });
    it('on the TEST router the tracking fallback is never used (tracking is production-only there)', async () => {
      vi.stubEnv('FPXV_API_BASE', 'https://open-test.4px.com/router/api/service');
      const { f, calls } = fake(() => env(null, '0', [{ error_code: 'DS000000', error_msg: 'x' }]));
      const r = await new FourPxAdapter('FPXV', f).validateCredentials();
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/test router answered but refused the product list \(code DS000000\)/);
      expect(calls.map((c) => c.url.searchParams.get('method'))).toEqual(['ds.xms.logistics_product.getlist']);
      // and a product list answer on the test router passes
      const ok = fake(() => env([{ logistics_product_code: 'A2' }]));
      expect((await new FourPxAdapter('FPXV', ok.f).validateCredentials()).ok).toBe(true);
    });
  });
});
