import { afterEach, describe, expect, it } from 'vitest';
import { YunExpressAdapter, clearYunExpressTokenCache, isYunExpressSandboxBase } from '@/lib/carriers/yunexpress';
import { carrierAccountCredentials } from '@/lib/carriers/credentials';
import { getCarrierAdapter } from '@/lib/carriers';
import type { LabelRequest } from '@/lib/carriers/types';

// Task B · a carrier account pointed at the YunExpress sandbox: every call (token, create, label, cancel) goes to the sandbox
// host, and the adapter says so, so test waybills can be created and cancelled without a billable shipment.
const req: LabelRequest = {
  orderCode: 'WO-SBX', reference: '#1', parcelSeq: 1, parcelCount: 1, weightG: 500, serviceCode: 'BKPHR', serviceName: 'Standard', dangerousGoods: [],
  shipTo: { name: 'Test Receiver', line1: '1 Test St', city: 'Berlin', postcode: '10115', country: 'DE' },
  shipFrom: { name: 'Foshan', city: 'Foshan', country: 'CN' }, items: [{ sku: 'S1', name: 'Lamp', qty: 1, unitWeightG: 400 }],
  customs: { scope: 'dropship', currency: 'USD', declaredValueCents: 1000, dutyType: 'DDP',
    items: [{ sku: 'S1', descriptionEn: 'Lamp', hsCode: null, qty: 1, unitValueCents: 1000, valueCents: 1000, originCountry: 'CN', unitWeightG: 400, battery: false, liquid: false, magnet: false }] },
};

describe('YunExpress sandbox wiring', () => {
  afterEach(() => { for (const k of ['YUNEXPRESS_SBX_APP_ID', 'YUNEXPRESS_SBX_APP_SECRET', 'YUNEXPRESS_SBX_API_BASE', 'YTP_APP_ID', 'YTP_APP_SECRET']) delete process.env[k]; clearYunExpressTokenCache(); });

  it('the SBX prefix sends token, create, label and cancel to openapi-sbx only, and is flagged as a test endpoint', async () => {
    process.env.YUNEXPRESS_SBX_APP_ID = 'sbx-id';
    process.env.YUNEXPRESS_SBX_APP_SECRET = 'sbx-secret';
    process.env.YUNEXPRESS_SBX_API_BASE = 'https://openapi-sbx.yunexpress.cn';
    const hosts = new Set<string>();
    const f = (async (u: string | URL) => {
      const url = new URL(String(u));
      hosts.add(url.host);
      if (url.pathname === '/openapi/oauth2/token') return new Response(JSON.stringify({ accessToken: 't', expiresIn: 7200 }));
      if (url.pathname === '/v1/order/package/create') return new Response(JSON.stringify({ success: true, result: { waybill_number: 'YT-TEST-1' } }));
      if (url.pathname === '/v1/order/label/get') return new Response(JSON.stringify({ success: true, result: { label_string: Buffer.from('%PDF').toString('base64') } }));
      if (url.pathname === '/v1/order/cancel') return new Response(JSON.stringify({ success: true, result: null }));
      if (url.pathname === '/v1/basic-data/products/getlist') return new Response(JSON.stringify({ success: true, detail: [{ product_code: 'BKPHR', product_name: 'x' }] }));
      return new Response('?', { status: 404 });
    }) as unknown as typeof fetch;
    const a = new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YUNEXPRESS_SBX'), f);
    expect(a.testEndpoint).toBe(true);
    const label = await a.createLabel(req);
    await a.cancelLabel(label.trackingNo);
    expect((await a.validateCredentials()).message).toMatch(/TEST system: labels are free test waybills/);
    expect([...hosts]).toEqual(['openapi-sbx.yunexpress.cn']);
  });

  it('production prefix is not a test endpoint and says every label is billable', async () => {
    process.env.YTP_APP_ID = 'id';
    process.env.YTP_APP_SECRET = 's';
    const f = (async (u: string | URL) => (new URL(String(u)).pathname === '/openapi/oauth2/token'
      ? new Response(JSON.stringify({ accessToken: 't', expiresIn: 7200 }))
      : new Response(JSON.stringify({ success: true, detail: [] })))) as unknown as typeof fetch;
    const a = new YunExpressAdapter(carrierAccountCredentials('yunexpress', 'YTP'), f);
    expect(a.testEndpoint).toBe(false);
    expect((await a.validateCredentials()).message).toMatch(/LIVE YunExpress system: every label is a billable shipment/);
  });

  it('a live-mode account with the SBX prefix gets the real adapter (not the fake sandbox one)', () => {
    process.env.YUNEXPRESS_SBX_APP_ID = 'sbx-id';
    process.env.YUNEXPRESS_SBX_APP_SECRET = 'sbx-secret';
    process.env.YUNEXPRESS_SBX_API_BASE = 'https://openapi-sbx.yunexpress.cn/';
    const a = getCarrierAdapter({ carrier: 'yunexpress', mode: 'live', credentialEnv: 'YUNEXPRESS_SBX' });
    expect(a.mode).toBe('live');
    expect(a.testEndpoint).toBe(true);
  });

  it('sandbox host detection', () => {
    expect(isYunExpressSandboxBase('https://openapi-sbx.yunexpress.cn')).toBe(true);
    expect(isYunExpressSandboxBase('https://openapi.yunexpress.cn')).toBe(false);
    expect(isYunExpressSandboxBase('not a url')).toBe(false);
  });
});
