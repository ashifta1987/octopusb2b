import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_REFERENCE_WARN_PCT, fmtDiffPct, isScheduled, latestReference, nextScheduled, parseWarnPct, rateInForce, referenceCheck,
  referenceCheckText, setByLabel, shapePreview, type FxRateLike,
} from '@/app/admin/currency/fx-review';

const R = (id: string, source: string, effective_from: string, rate = 7.1, created_at = effective_from): FxRateLike => ({ id, rate, source, effective_from, created_at });
const NOW = '2026-12-08T12:00:00.000Z';

describe('fx-review: which rate is in force (same rule as current_fx_rate_id)', () => {
  const rates = [
    R('future', 'manual', '2026-12-20T00:00:00.000Z', 7.3),
    R('ref2', 'reference', '2026-12-08T10:00:00.000Z', 7.05),
    R('cur', 'manual', '2026-12-01T00:00:00.000Z', 7.2),
    R('ref1', 'reference', '2026-12-01T00:00:00.000Z', 7.0),
    R('old', 'manual', '2026-11-01T00:00:00.000Z', 7.1),
    R('later', 'manual', '2026-12-25T00:00:00.000Z', 7.4),
  ];
  it('latest manual row with effective_from <= now, whatever the input order', () => {
    expect(rateInForce(rates, NOW)?.id).toBe('cur');
    expect(rateInForce([...rates].reverse(), NOW)?.id).toBe('cur');
  });
  it('ties on effective_from → newest created_at', () => {
    const t = [R('a', 'manual', '2026-12-01T00:00:00.000Z', 7, '2026-12-01T00:00:01.000Z'), R('b', 'manual', '2026-12-01T00:00:00.000Z', 7, '2026-12-01T00:00:02.000Z')];
    expect(rateInForce(t, NOW)?.id).toBe('b');
  });
  it('reference rows never count as in force; none → null', () => {
    expect(rateInForce([R('r', 'reference', '2026-01-01T00:00:00.000Z')], NOW)).toBeNull();
    expect(rateInForce([], NOW)).toBeNull();
  });
  it('next scheduled = earliest future manual rate; latest reference', () => {
    expect(nextScheduled(rates, NOW)?.id).toBe('future');
    expect(nextScheduled([R('old', 'manual', '2026-11-01T00:00:00.000Z')], NOW)).toBeNull();
    expect(latestReference(rates)?.id).toBe('ref2');
    expect(latestReference([R('m', 'manual', NOW)])).toBeNull();
  });
});

describe('fx-review: reference warning (site_settings fx.reference_warn_pct)', () => {
  it('parses the threshold; bad / missing values fall back to 2', () => {
    expect(parseWarnPct(3.5)).toBe(3.5);
    expect(parseWarnPct('1.5')).toBe(1.5);
    for (const v of [null, undefined, '', 'abc', 0, -1, Number.NaN, {}, []]) expect(parseWarnPct(v)).toBe(DEFAULT_REFERENCE_WARN_PCT);
  });
  it('no reference → "no reference rate yet"', () => {
    const c = referenceCheck(7.2, null, 2);
    expect(c).toEqual({ state: 'no-reference' });
    expect(referenceCheckText(c)).toMatch(/No reference rate yet/);
  });
  it('reference but no manual rate', () => {
    expect(referenceCheck(null, 7.1, 2)).toEqual({ state: 'no-manual', referenceRate: 7.1 });
  });
  it('warns only when |manual − reference| / reference exceeds the threshold', () => {
    expect(referenceCheck(7.2, 7.0, 2)).toMatchObject({ state: 'warn' }); // +2.857 %
    expect(referenceCheck(7.1, 7.0, 2)).toMatchObject({ state: 'ok' }); // +1.43 %
    expect(referenceCheck(6.8, 7.0, 2)).toMatchObject({ state: 'warn' }); // −2.857 %
    expect(referenceCheck(7.14, 7.0, 2)).toMatchObject({ state: 'ok' }); // exactly 2 % (not more than) → ok
    expect(referenceCheck(7.2, 7.0, 5)).toMatchObject({ state: 'ok' }); // threshold from settings
    expect(referenceCheck('7.2', '7.0', 2)).toMatchObject({ state: 'warn' }); // numeric strings from the DB
  });
  it('diff is relative to the reference and signed', () => {
    const c = referenceCheck(7.2, 7.0, 2);
    if (c.state !== 'warn') throw new Error('expected warn');
    expect(c.diffPct).toBeCloseTo(2.857, 3);
    expect(referenceCheckText(c)).toBe('Approved rate is +2.86 % vs reference 7 — more than the 2 % warning threshold.');
    expect(referenceCheckText(referenceCheck(7.1, 7.0, 2), 'This rate')).toBe('This rate is +1.43 % vs reference 7 (within 2 %).');
  });
  it('formats percentages with a real minus and no sign for zero', () => {
    expect(fmtDiffPct(-0.4)).toBe('−0.40 %');
    expect(fmtDiffPct(0)).toBe('0.00 %');
    expect(fmtDiffPct(-0.001)).toBe('0.00 %');
    expect(fmtDiffPct(1.234)).toBe('+1.23 %');
  });
});

describe('fx-review: impact preview shaping (fx_rate_change_preview jsonb)', () => {
  it('passes the DB figures through unchanged (no arithmetic in app code)', () => {
    const p = shapePreview({
      rate: 7.25, products: 3, price_tiers: '7',
      top: [
        { id: 'p1', title: 'Big press', min_price_cents: 7100000, old_usd_cents: 1000000, new_usd_cents: 979310 },
        { id: 'p2', title: '  ', min_price_cents: '71000', old_usd_cents: null, new_usd_cents: 9793 },
        { title: 'no id' },
        null,
      ],
    });
    expect(p).toEqual({
      rate: 7.25, products: 3, priceTiers: 7,
      top: [
        { id: 'p1', title: 'Big press', cnyCents: 7100000, oldUsdCents: 1000000, newUsdCents: 979310 },
        { id: 'p2', title: 'Untitled product', cnyCents: 71000, oldUsdCents: null, newUsdCents: 9793 },
      ],
    });
  });
  it('empty top list is fine; malformed payloads → null (dialog says "unavailable")', () => {
    expect(shapePreview({ rate: 7, products: 0, price_tiers: 0, top: null })).toEqual({ rate: 7, products: 0, priceTiers: 0, top: [] });
    for (const v of [null, undefined, 'x', [], {}, { products: 1 }, { rate: 7, products: 'n', price_tiers: 0 }]) expect(shapePreview(v)).toBeNull();
  });
});

describe('fx-review: misc', () => {
  it('who set a rate', () => {
    const name = (id: string) => (id === 'u1' ? 'Ada' : 'Staff member');
    expect(setByLabel({ source: 'manual', set_by: 'u1' }, name)).toBe('Ada');
    expect(setByLabel({ source: 'manual', set_by: null }, name)).toBe('Seed');
    expect(setByLabel({ source: 'reference', set_by: null }, name)).toBe('ECB reference feed');
  });
  it('scheduled = more than a minute in the future', () => {
    const now = Date.parse(NOW);
    expect(isScheduled('', now)).toBe(false);
    expect(isScheduled(null, now)).toBe(false);
    expect(isScheduled('nonsense', now)).toBe(false);
    expect(isScheduled('2026-12-08T12:00:30.000Z', now)).toBe(false);
    expect(isScheduled('2026-12-08T13:00:00.000Z', now)).toBe(true);
  });
});

describe('static guards (owner spec §5)', () => {
  const root = join(__dirname, '..', '..');
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  it('a new rate is only set through set_fx_rate; the preview reads fx_rate_change_preview', () => {
    const a = read('app/admin/currency/actions.ts');
    expect(a).toContain("rpc('set_fx_rate'");
    expect(a).toContain("rpc('fx_rate_change_preview'");
    expect(a).not.toMatch(/from\('fx_rates'\)\s*\.(insert|update|upsert)/);
  });
  it('both screens use the confirm flow, the shared helpers and no app-side money rounding', () => {
    const classic = read('app/admin/currency/page.tsx');
    const ods = read('app/ods/admin/currency/_components/currency-screen.tsx');
    expect(classic).toContain('<FxRateForm');
    expect(ods).toContain('<OdsFxRateForm');
    for (const src of [classic, ods, read('app/admin/currency/fx-rate-form.tsx'), read('app/ods/admin/currency/_components/fx-rate-form.tsx'), read('app/admin/currency/fx-review.ts')]) {
      expect(src).not.toMatch(/Math\.round\(/);
      expect(src).not.toMatch(/> 2 \?/); // the old hard-coded 2 % warning
    }
  });
});
