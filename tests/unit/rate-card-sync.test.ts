import { describe, expect, it, vi } from 'vitest';
import { syncRateCards, type SyncAccount, type SyncDeps, type SyncRun } from '@/lib/logistics/rate-card-sync';
import type { QuoteOption } from '@/lib/carriers/types';

const live: SyncAccount = { id: 'acc-live', carrier: 'yunexpress', name: 'FS01', mode: 'live', credential_env: 'X' };
const sandbox: SyncAccount = { id: 'acc-sbx', carrier: 'yunexpress', name: 'Sandbox', mode: 'sandbox', credential_env: null };

type QuoteFn = (req: { country: string; weightG: number }) => Promise<QuoteOption[]>;

/** A carrier that charges `base + per × 100 g`, in the given currency. */
const linearCarrier = (base: number, per: number, currency = 'CNY', code = 'SVC1') =>
  vi.fn<QuoteFn>(async ({ weightG }): Promise<QuoteOption[]> => [{
    serviceCode: code, serviceName: `${code} service`, priceMinor: base + per * Math.ceil(weightG / 100),
    currency, source: 'live', daysMin: 3, daysMax: 8,
  }]);

function deps(over: Partial<SyncDeps> & { quote?: QuoteFn } = {}) {
  const runs: SyncRun[] = [];
  const logs: Record<string, unknown>[] = [];
  const quote = over.quote ?? linearCarrier(2000, 800);
  const d: SyncDeps = {
    accounts: over.accounts ?? (async () => [live]),
    countries: over.countries ?? (async () => ['US']),
    usdCentsPerMinorUnit: over.usdCentsPerMinorUnit ?? (async (c) => (c === 'CNY' ? 0.14 : c === 'USD' ? 1 : null)),
    log: over.log ?? (async (r) => { logs.push(r); }),
    record: over.record ?? (async (r) => { runs.push(r); return `run-${runs.length}`; }),
    adapterFor: over.adapterFor ?? ((() => ({ quote })) as unknown as SyncDeps['adapterFor']),
    now: over.now,
    budgetMs: over.budgetMs,
  };
  return { d, runs, logs, quote };
}

describe('syncRateCards', () => {
  it('fits a card per carrier service and converts the carrier currency to USD', async () => {
    const { d, runs } = deps();
    const res = await syncRateCards(d);
    expect(res.runs).toHaveLength(1);
    expect(runs[0].status).toBe('ok');
    const c = runs[0].candidates[0];
    expect(c.country).toBe('US');
    expect(c.carrier_service_code).toBe('SVC1');
    // carrier: 2000 + 800/100 g fen → ×0.14 = 280 + 112 per 100 g in USD cents
    expect(c.per_100g_cents).toBe(112);
    expect(c.base_cents).toBe(280);
    expect(c.fx).toEqual({ currency: 'CNY', usd_cents_per_minor_unit: 0.14 });
    expect(c.samples).toHaveLength(7);
    expect(c.samples[0]).toMatchObject({ weight_g: 100, currency: 'CNY' });
  });

  it('never maps a carrier service to a method: a person does that when proposing', async () => {
    const { d, runs } = deps();
    await syncRateCards(d);
    expect(runs[0].candidates[0].method).toBeNull();
  });

  it('skips sandbox accounts, so a sandbox price can never become a card', async () => {
    const { d, runs } = deps({ accounts: async () => [sandbox] });
    const res = await syncRateCards(d);
    expect(res.runs).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it('writes an integration_logs row for the run', async () => {
    const { d, logs } = deps();
    await syncRateCards(d);
    const run = logs.find((l) => l.endpoint === 'rate-card-sync');
    expect(run).toMatchObject({ integration_code: 'yunexpress', direction: 'out', status: 200 });
  });

  it('drops a service the carrier answered in two currencies rather than adding them up', async () => {
    let n = 0;
    const quote = vi.fn<QuoteFn>(async ({ weightG }): Promise<QuoteOption[]> => [{
      serviceCode: 'SVC1', serviceName: 'mixed', priceMinor: 1000 + weightG,
      currency: n++ % 2 === 0 ? 'CNY' : 'HKD', source: 'live', daysMin: 2, daysMax: 9,
    }]);
    const { d, runs } = deps({ quote });
    await syncRateCards(d);
    expect(runs[0].candidates).toHaveLength(0);
    expect(runs[0].notes.join(' ')).toMatch(/more than one currency/i);
  });

  it('leaves the service out, with a note, when there is no rate for its currency', async () => {
    const { d, runs } = deps({ usdCentsPerMinorUnit: async () => null });
    await syncRateCards(d);
    expect(runs[0].candidates).toHaveLength(0);
    expect(runs[0].notes.join(' ')).toMatch(/no exchange rate/i);
    expect(runs[0].status).toBe('partial');
  });

  it('notes a lane the carrier would not price, and carries on with the next', async () => {
    const quote = vi.fn<QuoteFn>(async ({ country, weightG }): Promise<QuoteOption[]> =>
      country === 'AU' ? [] : [{ serviceCode: 'SVC1', serviceName: 's', priceMinor: 2000 + 800 * Math.ceil(weightG / 100), currency: 'USD', source: 'live' }]);
    const { d, runs } = deps({ quote, countries: async () => ['AU', 'US'] });
    await syncRateCards(d);
    expect(runs[0].notes.join(' ')).toMatch(/AU: the carrier priced nothing/);
    expect(runs[0].candidates.map((c) => c.country)).toEqual(['US']);
  });

  it('stops at the budget and records the run as partial rather than running on', async () => {
    let t = 0;
    const { d, runs } = deps({ countries: async () => ['US', 'GB', 'DE'], budgetMs: 5_000, now: () => (t += 900) });
    await syncRateCards(d);
    expect(runs[0].status).toBe('partial');
    expect(runs[0].notes.join(' ')).toMatch(/budget ran out/i);
    expect(runs[0].countries.length).toBeLessThan(3);
  });

  it('records a failed run instead of throwing when the carrier blows up', async () => {
    const quote = vi.fn<QuoteFn>(async () => { throw new Error('boom'); });
    const { d, runs } = deps({ quote });
    await syncRateCards(d);
    expect(runs[0].candidates).toHaveLength(0);
    expect(runs[0].notes.join(' ')).toMatch(/boom/);
  });

  it('prices at most MAX_COUNTRIES lanes in one run', async () => {
    const many = ['US', 'GB', 'DE', 'FR', 'ES', 'IT', 'NL', 'BE', 'SE', 'PL', 'AE', 'SA', 'IN', 'SG'];
    const { d, runs } = deps({ countries: async () => many, budgetMs: 50_000 });
    await syncRateCards(d);
    expect(runs[0].countries).toHaveLength(12);
  });
});
