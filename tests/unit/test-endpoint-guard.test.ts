import { afterEach, describe, expect, it, vi } from 'vitest';
import { CarrierError } from '@/lib/carriers/types';
import { getCarrierAdapter, testSystemRefused, usesTestEndpoint } from '@/lib/carriers';
import { clearQuoteCache, getLogisticsQuotes, type QuoteAccount, type QuoteDeps } from '@/lib/logistics/quotes';

// PR 1 · a test-system account must never price or label real work. Decided on the RESOLVED base URL, not the mode.
const ENV = ['YT_LIVE_APP_ID', 'YT_LIVE_APP_SECRET', 'YT_TEST_APP_ID', 'YT_TEST_APP_SECRET', 'YT_TEST_API_BASE', 'FPX_TEST_APP_KEY', 'FPX_TEST_APP_SECRET', 'FPX_TEST_API_BASE'];
function setKeys() {
  process.env.YT_LIVE_APP_ID = 'id'; process.env.YT_LIVE_APP_SECRET = 's';
  process.env.YT_TEST_APP_ID = 'sid'; process.env.YT_TEST_APP_SECRET = 'ss'; process.env.YT_TEST_API_BASE = 'https://openapi-sbx.yunexpress.cn';
  process.env.FPX_TEST_APP_KEY = 'k'; process.env.FPX_TEST_APP_SECRET = 's'; process.env.FPX_TEST_API_BASE = 'https://open-test.4px.com/router/api/service';
}
const liveAcc = { carrier: 'yunexpress' as const, mode: 'live' as const, credentialEnv: 'YT_LIVE' };
const testAcc = { carrier: 'yunexpress' as const, mode: 'live' as const, credentialEnv: 'YT_TEST' };

describe('usesTestEndpoint / refusal on the live site', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; vi.unstubAllEnvs(); });

  it('decides on the resolved base: live+production base = real, live+test base = test, sandbox mode = not a test endpoint', () => {
    setKeys();
    expect(usesTestEndpoint(liveAcc)).toBe(false);
    expect(usesTestEndpoint(testAcc)).toBe(true);
    expect(usesTestEndpoint({ carrier: '4px', mode: 'live', credentialEnv: 'FPX_TEST' })).toBe(true);
    expect(usesTestEndpoint({ carrier: 'yunexpress', mode: 'sandbox', credentialEnv: 'YT_TEST' })).toBe(false);
  });

  it('production: a test-system account gets no adapter at all (no quote, label, cancel or tracking)', () => {
    setKeys();
    vi.stubEnv('APP_ENVIRONMENT', 'production');
    expect(testSystemRefused(testAcc)).toBe(true);
    let err: unknown;
    try { getCarrierAdapter(testAcc); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CarrierError);
    expect((err as CarrierError).code).toBe('TEST_SYSTEM_ON_LIVE_SITE');
    expect((err as CarrierError).message).toMatch(/Refused on the live site.*YT_TEST.*TEST system.*live keys, or switch the account off/);
    // the real account is unaffected
    expect(getCarrierAdapter(liveAcc).carrier).toBe('yunexpress');
  });

  it('staging: the test-system account works (free test waybills) — only production refuses', () => {
    setKeys();
    vi.stubEnv('APP_ENVIRONMENT', 'staging');
    expect(testSystemRefused(testAcc)).toBe(false);
    expect(getCarrierAdapter(testAcc).testEndpoint).toBe(true);
  });

  it('sandbox mode is unchanged (fake labels on staging; not a carrier call)', () => {
    vi.stubEnv('APP_ENVIRONMENT', 'staging');
    expect(getCarrierAdapter({ carrier: 'yunexpress', mode: 'sandbox', credentialEnv: null }).mode).toBe('sandbox');
  });
});

describe('getLogisticsQuotes never returns a test price', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; vi.unstubAllEnvs(); clearQuoteCache(); });
  const acc = (id: string, env: string): QuoteAccount => ({ id, carrier: 'yunexpress', name: id, mode: 'live', credential_env: env });

  function run(accounts: QuoteAccount[]) {
    const asked: string[] = [];
    const deps: QuoteDeps = {
      accounts: async () => accounts,
      services: async () => [],
      rateCards: async () => [],
      log: async () => {},
      // the REAL decision (usesTestEndpoint) is used; only the carrier call is faked
      adapterFor: ((a: { credentialEnv: string }) => ({
        carrier: 'yunexpress', mode: 'live',
        quote: async () => { asked.push(a.credentialEnv); return [{ serviceCode: 'X', serviceName: 'x', priceMinor: a.credentialEnv === 'YT_TEST' ? 1 : 999, currency: 'CNY', source: 'live' as const }]; },
      })) as unknown as QuoteDeps['adapterFor'],
    };
    return { asked, p: getLogisticsQuotes({ country: 'DE', weightG: 640 }, deps) };
  }

  it('production: live+production base is asked; live+test base is not asked and its price never appears', async () => {
    setKeys();
    vi.stubEnv('APP_ENVIRONMENT', 'production');
    const { asked, p } = run([acc('real', 'YT_LIVE'), acc('test', 'YT_TEST')]);
    const r = await p;
    expect(asked).toEqual(['YT_LIVE']);
    expect(r.options.map((o) => o.accountId)).toEqual(['real']);
    expect(r.options.some((o) => o.priceMinor === 1)).toBe(false);
    expect(r.notes.join(' ')).toMatch(/Not priced: test use the carrier's test system/);
  });

  it('also on staging a test-system account is never priced (cheaper test prices would win a comparison)', async () => {
    setKeys();
    vi.stubEnv('APP_ENVIRONMENT', 'staging');
    const { asked, p } = run([acc('test', 'YT_TEST')]);
    const r = await p;
    expect(asked).toEqual([]);
    expect(r.options).toEqual([]);
  });
});
