import { beforeEach, describe, expect, it, vi } from 'vitest';
import { YunExpressAdapter, clearYunExpressTokenCache, yunExpressCurrency } from '@/lib/carriers/yunexpress';
import { cacheKey, clearQuoteCache, getLogisticsQuotes, rateCardsVia, type QuoteAccount, type QuoteDeps } from '@/lib/logistics/quotes';
import type { CarrierAdapter, CarrierCallLog, QuoteOption } from '@/lib/carriers/types';

// Task A · live freight quoting. Price-trial shape as in the YunExpress API dictionary and the live answer of 4 Dec 2026.
const priceRows = [
  { product_code: 'BKPHR', product_name: '云途全球专线挂号（标快普货）', fee_name: 'E1', calculate_amount: 76.8, currency: 'RMB', interval_day: '2-10' },
  { product_code: 'BKPHR', product_name: '云途全球专线挂号（标快普货）', fee_name: 'E2', calculate_amount: 27, currency: 'RMB', interval_day: '2-10' },
  { product_code: 'THPHR', product_name: 'Economy', fee_name: 'E1', calculate_amount: 50.5, currency: 'RMB', interval_day: '7' },
];

describe('YunExpress quote()', () => {
  beforeEach(() => { process.env.YTQ_APP_ID = 'a'; process.env.YTQ_APP_SECRET = 's'; clearYunExpressTokenCache(); });

  function adapter(handler: (url: URL) => Response, logs: CarrierCallLog[] = []) {
    const f = (async (u: string | URL) => {
      const url = new URL(String(u));
      if (url.pathname === '/openapi/oauth2/token') return new Response(JSON.stringify({ accessToken: 't', expiresIn: 7200 }));
      return handler(url);
    }) as unknown as typeof fetch;
    return new YunExpressAdapter('YTQ', f, { onCall: (c) => { logs.push(c); } });
  }

  it('sends the documented query and sums fee lines per product', async () => {
    let seen: URL | null = null;
    const logs: CarrierCallLog[] = [];
    const a = adapter((url) => { seen = url; return new Response(JSON.stringify({ success: true, result: priceRows })); }, logs);
    const out = await a.quote({ country: 'de', weightG: 640, lengthCm: 40, widthCm: 30, heightCm: 20, postcode: '10115' });
    const q = seen!.searchParams;
    expect(seen!.pathname).toBe('/v1/price-trial/get');
    expect(Object.fromEntries(q)).toEqual({ country_code: 'DE', weight: '0.640', weight_unit: 'KG', package_type: 'C', postal_code: '10115', length: '40', width: '30', height: '20', size_unit: 'CM' });
    expect(out).toEqual([
      { serviceCode: 'THPHR', serviceName: 'Economy', priceMinor: 5050, currency: 'CNY', source: 'live', daysMin: 7, daysMax: 7 },
      { serviceCode: 'BKPHR', serviceName: '云途全球专线挂号（标快普货）', priceMinor: 10380, currency: 'CNY', source: 'live', daysMin: 2, daysMax: 10 },
    ]);
    // one log entry per outbound call (token + price trial), no secrets
    expect(logs.map((l) => l.endpoint)).toEqual(['POST /openapi/oauth2/token', 'GET /v1/price-trial/get']);
    expect(JSON.stringify(logs)).not.toMatch(/"s"|secret/);
  });

  it('goods type: battery → E, liquid → F, otherwise C; no box size sent when incomplete', async () => {
    const types: string[] = [];
    const a = adapter((url) => { types.push(url.searchParams.get('package_type')!); expect(url.searchParams.has('length')).toBe(false); return new Response(JSON.stringify({ success: true, result: [] })); });
    await a.quote({ country: 'US', weightG: 500, battery: true, lengthCm: 10 });
    await a.quote({ country: 'US', weightG: 500, liquid: true });
    await a.quote({ country: 'US', weightG: 500, magnet: true });
    expect(types).toEqual(['E', 'F', 'C']);
  });

  it('"no suitable price" is no option (empty), other refusals are errors', async () => {
    const none = adapter(() => new Response(JSON.stringify({ success: false, code: '02060004', msg: 'no price' }), { status: 400 }));
    await expect(none.quote({ country: 'AQ', weightG: 500 })).resolves.toEqual([]);
    const bad = adapter(() => new Response(JSON.stringify({ success: false, code: '02060000', msg: 'system' }), { status: 500 }));
    await expect(bad.quote({ country: 'US', weightG: 500 })).rejects.toThrow(/02060000/);
  });

  it('currency RMB is reported as CNY', () => {
    expect(yunExpressCurrency('RMB')).toBe('CNY');
    expect(yunExpressCurrency('usd')).toBe('USD');
  });
});

describe('getLogisticsQuotes (POST /api/logistics/quotes)', () => {
  beforeEach(() => clearQuoteCache());
  const acc = (over: Partial<QuoteAccount> = {}): QuoteAccount => ({ id: 'a1', carrier: 'yunexpress', name: 'FS-01', mode: 'live', credential_env: 'X', ...over });
  const liveOpt: QuoteOption = { serviceCode: 'BKPHR', serviceName: 'raw', priceMinor: 10380, currency: 'CNY', source: 'live', daysMin: 2, daysMax: 10 };

  function deps(over: Partial<QuoteDeps> & { quote?: CarrierAdapter['quote'] } = {}) {
    const logs: unknown[] = [];
    const rateCards = vi.fn(async () => [{ carrier_service_code: 'YT-STD', service_label: 'Standard', price_cents: 1250, days_min: 6, days_max: 12 }]);
    const d: QuoteDeps = {
      accounts: async () => [acc()],
      services: async () => [],
      rateCards,
      log: async (r) => { logs.push(r); },
      adapterFor: ((_a: unknown, o?: { onCall?: (c: CarrierCallLog) => void }) => ({
        carrier: 'yunexpress', mode: 'live',
        quote: over.quote ?? (async () => { o?.onCall?.({ endpoint: 'GET /v1/price-trial/get', status: 200, durationMs: 12 }); return [liveOpt]; }),
      })) as unknown as QuoteDeps['adapterFor'],
      ...over,
    };
    return { d, logs, rateCards };
  }

  it('live prices first, logged once per carrier call, no rate card needed', async () => {
    const { d, logs, rateCards } = deps();
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, d);
    expect(r.options).toEqual([{ ...liveOpt, carrier: 'YunExpress', accountId: 'a1' }]);
    expect(logs).toEqual([expect.objectContaining({ integration_code: 'yunexpress', direction: 'out', status: 200, endpoint: 'GET /v1/price-trial/get', duration_ms: 12 })]);
    expect(rateCards).not.toHaveBeenCalled();
  });

  it('carrier error → rate card, marked rate_card, with a note', async () => {
    const { d } = deps({ quote: async () => { throw new Error('boom'); } });
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, d);
    expect(r.options).toEqual([expect.objectContaining({ serviceCode: 'YT-STD', priceMinor: 1250, currency: 'USD', source: 'rate_card' })]);
    expect(r.notes.join(' ')).toMatch(/carrier error.*rate card used/);
  });

  it('slow carrier never blocks: times out and falls back', async () => {
    vi.useFakeTimers();
    const { d } = deps({ quote: () => new Promise(() => {}) });
    const p = getLogisticsQuotes({ country: 'DE', weightG: 640 }, d);
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    vi.useRealTimers();
    expect(r.options[0].source).toBe('rate_card');
    expect(r.notes.join(' ')).toMatch(/timed out/);
  });

  it('configured services pick and name the offered products, and respect goods limits', async () => {
    const { d } = deps({
      services: async () => [{ account_id: 'a1', code: 'BKPHR', name: 'YunExpress Standard', max_weight_g: 2000, accepts_battery: false, accepts_liquid: false, accepts_magnet: true }],
      quote: async () => [liveOpt, { ...liveOpt, serviceCode: 'OTHER' }],
    });
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, d);
    expect(r.options.map((o) => [o.serviceCode, o.serviceName])).toEqual([['BKPHR', 'YunExpress Standard']]);
    clearQuoteCache();
    const battery = await getLogisticsQuotes({ country: 'DE', weightG: 640, battery: true }, d);
    expect(battery.options.every((o) => o.source === 'rate_card')).toBe(true); // service refuses batteries → live dropped → rate card
  });

  it('sandbox accounts are never asked (no sandbox price can leak)', async () => {
    const quote = vi.fn(async () => [liveOpt]);
    const { d } = deps({ accounts: async () => [acc({ mode: 'sandbox' })], quote });
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, d);
    expect(quote).not.toHaveBeenCalled();
    expect(r.options).toEqual([]);
    expect(r.notes[0]).toMatch(/No live carrier account/);
  });

  it('caches by account + lane + 100 g band for a few minutes', async () => {
    let calls = 0;
    let t = 1_000_000;
    const { d } = deps({ quote: async () => { calls++; return [liveOpt]; }, now: () => t });
    await getLogisticsQuotes({ country: 'DE', weightG: 610 }, d);
    await getLogisticsQuotes({ country: 'de', weightG: 690 }, d); // same 100 g band
    expect(calls).toBe(1);
    t += 6 * 60_000;
    await getLogisticsQuotes({ country: 'DE', weightG: 650 }, d);
    expect(calls).toBe(2);
    expect(cacheKey('a1', { country: 'DE', weightG: 601 })).not.toBe(cacheKey('a1', { country: 'DE', weightG: 701 }));
  });
});

describe('rate-card fallback respects box size (PR 3)', () => {
  it('a light bulky parcel reaches the rate cards with its box size (priced on billable weight by the DB)', async () => {
    const rpc = vi.fn(async () => ({ data: [{ carrier_service_code: 'YT-STD', service_label: 'Standard', price_cents: 1060, days_min: 5, days_max: 9, billable_weight_g: 4800 }], error: null }));
    clearQuoteCache();
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640, lengthCm: 40, widthCm: 30, heightCm: 20 }, {
      accounts: async () => [{ id: 'a1', carrier: 'yunexpress', name: 'FS-01', mode: 'live', credential_env: 'X' }],
      services: async () => [],
      rateCards: rateCardsVia({ rpc }),
      log: async () => {},
      adapterFor: (() => ({ carrier: 'yunexpress', mode: 'live', quote: async () => { throw new Error('down'); } })) as unknown as QuoteDeps['adapterFor'],
    });
    expect(rpc).toHaveBeenCalledWith('quote_carrier_rates_boxed', {
      p_carrier_code: 'yunexpress', p_country: 'DE', p_weight_g: 640, p_parcels: 1, p_length_cm: 40, p_width_cm: 30, p_height_cm: 20,
    });
    expect(r.options).toEqual([expect.objectContaining({ source: 'rate_card', priceMinor: 1060 })]);
  });
  it('without a box size the sizes are sent as null (prices like weight only)', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    await rateCardsVia({ rpc })('yunexpress', { country: 'DE', weightG: 640 });
    expect(rpc).toHaveBeenCalledWith('quote_carrier_rates_boxed', expect.objectContaining({ p_length_cm: null, p_width_cm: null, p_height_cm: null }));
  });
});
