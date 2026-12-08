import { beforeEach, describe, expect, it, vi } from 'vitest';
import { currentStoreRates, parseStoreRate, rateChangePct, type StoreFxRow } from '@/lib/fx/store-rate';

/** Admin › Currency · store-currency rates (dropship_fx_rates) — parser, "in force" rule, and the server action's gates. */

describe('store-currency rate helpers', () => {
  it('parses a rate per USD to 6 decimals and refuses anything else', () => {
    expect(parseStoreRate('3.6725')).toBe(3.6725);
    expect(parseStoreRate(' 3,6725 ')).toBe(3.6725);
    expect(parseStoreRate('0.376')).toBe(0.376);
    for (const bad of ['', '0', '-3.67', '3.1234567', 'abc', '1e3', '100001']) expect(parseStoreRate(bad)).toBeNaN();
  });

  it('picks the latest effective rate per currency, ignoring future ones (same rule as ds_fx_for)', () => {
    const row = (id: string, currency: string, rate: number, eff: string, created = eff): StoreFxRow =>
      ({ id, currency, rate_per_usd: rate, source_name: 's', effective_from: eff, recorded_by: null, created_at: created });
    const now = Date.parse('2026-12-08T12:00:00Z');
    const m = currentStoreRates([
      row('a', 'AED', 3.67, '2026-12-01T00:00:00+00:00'),
      row('b', 'AED', 3.6725, '2026-12-08T10:00:00+00:00'),
      row('c', 'AED', 9, '2026-12-09T00:00:00+00:00'),
      row('d', 'SAR', 3.75, '2026-12-08T10:00:00Z', '2026-12-08T10:00:00Z'),
      row('e', 'SAR', 3.751, '2026-12-08T10:00:00Z', '2026-12-08T10:00:01Z'),
    ], now);
    expect(m.get('AED')?.id).toBe('b');
    expect(m.get('SAR')?.id).toBe('e');
    expect(m.has('KWD')).toBe(false);
    expect(rateChangePct(3.6725, 3.6725)).toBe(0);
    expect(rateChangePct(null, 1)).toBeNull();
  });
});

// ─── the server action ───
const rpc = vi.fn();
let session: { isAdmin: boolean; roles: string[] } = { isAdmin: false, roles: [] };
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/components/admin/server', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/components/admin/server');
  return { ...actual, guard: async () => ({ s: session, sb: { rpc } }) };
});

const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

describe('recordStoreFxRate', () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockResolvedValue({ data: { ok: true, id: 'x' }, error: null });
  });

  it('a Finance user records AED through ds_record_fx_rate', async () => {
    session = { isAdmin: false, roles: ['finance'] };
    const { recordStoreFxRate } = await import('@/app/admin/currency/actions');
    const r = await recordStoreFxRate(null, form({ currency: 'aed', rate: '3.6725', source: 'Central Bank of the UAE – fixed USD peg (3.6725 AED per USD)' }));
    expect(r).toEqual({ ok: true, message: 'Recorded 3.6725 AED per USD' });
    expect(rpc).toHaveBeenCalledWith('ds_record_fx_rate', { p_currency: 'AED', p_rate: 3.6725, p_source_name: 'Central Bank of the UAE – fixed USD peg (3.6725 AED per USD)' });
  });

  it('other staff are refused before the database is called', async () => {
    session = { isAdmin: false, roles: ['sales'] };
    const { recordStoreFxRate } = await import('@/app/admin/currency/actions');
    const r = await recordStoreFxRate(null, form({ currency: 'AED', rate: '3.6725', source: 'CBUAE' }));
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses USD, a bad rate and a missing source', async () => {
    session = { isAdmin: true, roles: ['admin'] };
    const { recordStoreFxRate } = await import('@/app/admin/currency/actions');
    expect((await recordStoreFxRate(null, form({ currency: 'USD', rate: '1', source: 'x y' }))).ok).toBe(false);
    expect((await recordStoreFxRate(null, form({ currency: 'AED', rate: '0', source: 'CBUAE' }))).ok).toBe(false);
    expect((await recordStoreFxRate(null, form({ currency: 'AED', rate: '3.6725', source: ' ' }))).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps the RPC refusal to plain words', async () => {
    session = { isAdmin: true, roles: ['admin'] };
    rpc.mockResolvedValue({ data: null, error: { message: 'INVALID_CURRENCY' } });
    const { recordStoreFxRate } = await import('@/app/admin/currency/actions');
    expect(await recordStoreFxRate(null, form({ currency: 'XYZ', rate: '2', source: 'Bank' }))).toEqual({ ok: false, error: 'Choose one of the supported store currencies (not USD).' });
  });
});
