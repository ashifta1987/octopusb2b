import { beforeEach, describe, expect, it, vi } from 'vitest';
import { YunExpressAdapter, clearYunExpressTokenCache, yunExpressCurrency } from '@/lib/carriers/yunexpress';
import { cacheKey, clearQuoteCache, fxVia, getLogisticsQuotes, type QuoteAccount, type QuoteDeps } from '@/lib/logistics/quotes';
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
    expect(r.options).toEqual([{ ...liveOpt, carrier: 'YunExpress', accountId: 'a1', comparable: null }]);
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

describe('currency: native kept, comparable added (PR 2)', () => {
  beforeEach(() => clearQuoteCache());
  const live: QuoteOption = { serviceCode: 'BKPHR', serviceName: 'Std', priceMinor: 10380, currency: 'CNY', source: 'live' };
  const base = (over: Partial<QuoteDeps> = {}): QuoteDeps => ({
    accounts: async () => [{ id: 'a1', carrier: 'yunexpress', name: 'FS-01', mode: 'live', credential_env: 'X' }],
    services: async () => [],
    rateCards: async () => [{ carrier_service_code: 'YT-STD', service_label: 'Standard', price_cents: 1250, days_min: 6, days_max: 12 }],
    log: async () => {},
    adapterFor: (() => ({ carrier: 'yunexpress', mode: 'live', quote: async () => [live] })) as unknown as QuoteDeps['adapterFor'],
    ...over,
  });

  it('CNY live price keeps its own amount and gains a USD comparable with the FX rate id', async () => {
    const fx = vi.fn(async () => ({ rate: 1 / 7.1, fxRateId: 'fx-1' }));
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, base({ reportingCurrency: async () => 'USD', fx }));
    expect(r.reportingCurrency).toBe('USD');
    expect(r.options[0]).toMatchObject({ priceMinor: 10380, currency: 'CNY', comparable: { amountMinor: 1462, currency: 'USD', fxRateId: 'fx-1' } });
    expect(fx).toHaveBeenCalledWith('CNY', 'USD');
  });

  it('no FX rate → comparable null and a note, never a guessed number', async () => {
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, base({ fx: async () => null }));
    expect(r.options[0]).toMatchObject({ priceMinor: 10380, currency: 'CNY', comparable: null });
    expect(r.notes.join(' ')).toMatch(/No exchange rate from CNY to USD/);
  });

  it('rate card already in the reporting currency → comparable equals it, no rate id', async () => {
    const r = await getLogisticsQuotes({ country: 'DE', weightG: 640 }, base({
      adapterFor: (() => ({ carrier: 'yunexpress', mode: 'live' })) as unknown as QuoteDeps['adapterFor'],
    }));
    expect(r.options[0]).toMatchObject({ source: 'rate_card', priceMinor: 1250, currency: 'USD', comparable: { amountMinor: 1250, currency: 'USD', fxRateId: null } });
  });

  it('fxVia: USD⇄CNY from the approved rate (current_fx_rate_id), other currencies from dropship_fx_rates, cross pairs refused', async () => {
    const chain = (row: unknown) => { const c: Record<string, unknown> = {}; for (const k of ['select', 'eq', 'lte', 'order', 'limit']) c[k] = () => c; c.maybeSingle = async () => ({ data: row }); return c; };
    const sb = {
      rpc: async () => ({ data: 'fx-cny', error: null }),
      from: (t: string) => chain(t === 'fx_rates' ? { id: 'fx-cny', rate: '7.1' } : t === 'dropship_fx_rates' ? { id: 'fx-eur', rate_per_usd: '0.92' } : null),
    };
    const fx = fxVia(sb);
    expect(await fx('CNY', 'USD')).toEqual({ rate: 1 / 7.1, fxRateId: 'fx-cny' });
    expect(await fx('USD', 'CNY')).toEqual({ rate: 7.1, fxRateId: 'fx-cny' });
    expect(await fx('USD', 'EUR')).toEqual({ rate: 0.92, fxRateId: 'fx-eur' });
    expect(await fx('EUR', 'CNY')).toBeNull();
    expect(await fx('USD', 'USD')).toEqual({ rate: 1, fxRateId: null });
    const none = fxVia({ rpc: async () => ({ data: null, error: null }), from: () => chain(null) });
    expect(await none('CNY', 'USD')).toBeNull();
  });
});
