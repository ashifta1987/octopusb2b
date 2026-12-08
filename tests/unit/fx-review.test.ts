import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_REFERENCE_WARN_PCT, FX_ERROR_TEXT, FX_OUTCOME_LABEL, aprCodeFromNote, decisionNoteText, exceedsMaxChange, fmtDiffPct, fmtRate, fmtVariance,
  fxDecisionGate, fxError, fxOutcome, isScheduled, latestReference, nextScheduled, parseAllowSelfApproval, parseMaxChangePct, parseWarnPct, rateAfter,
  rateInForce, referenceCheck, referenceCheckText, setByLabel, shapeFxChange, shapePreview, type FxChangeRow, type FxRateLike,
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

describe('fx-review: rate approval (migration 351)', () => {
  const row = (over: Partial<FxChangeRow> = {}, details: Record<string, unknown> = {}): FxChangeRow => ({
    id: 'a1', code: 'APR-00224', status: 'waiting', reason: 'Monthly review', requested_by: 'u1', requested_at: '2026-12-08T10:00:00Z',
    approved_by: null, decided_at: null, decision_note: null,
    details: {
      source: 'manual', current_rate: 7.1, current_rate_id: 'r1', current_rate_effective_from: '2026-11-06T15:25:32Z', proposed_rate: 7.25,
      reference_rate: 7.2, reference_source: 'ECB', reference_as_of: '2026-12-05', variance_vs_current_pct: 2.11, variance_vs_reference_pct: 0.69,
      cny_product_count: 4, cny_tier_count: 9, top10_impact: [{ sku: 'SKU-1', cny_amount: 7100000, usd_now: 1000000, usd_proposed: 979310 }],
      effective_from: null, override: false, override_reason: null, max_change_pct: 5, refresh_count: 0, ...details,
    },
    ...over,
  });

  it('strips the CODE: prefix and keeps the DB wording; known codes without text get a fallback', () => {
    expect(fxError('FX_CHANGE_PENDING: APR-00224 is already waiting for a decision. Approve or reject it first.'))
      .toEqual({ code: 'FX_CHANGE_PENDING', text: 'APR-00224 is already waiting for a decision. Approve or reject it first.' });
    expect(fxError('REASON_REQUIRED: say why it is rejected')).toEqual({ code: 'REASON_REQUIRED', text: 'Say why it is rejected' });
    expect(fxError('FORBIDDEN')).toEqual({ code: 'FORBIDDEN', text: FX_ERROR_TEXT.FORBIDDEN });
    expect(fxError('FX_CHANGE_TOO_LARGE: 8.45 % from the rate in force (limit 5 %). Tick override').code).toBe('FX_CHANGE_TOO_LARGE');
    expect(fxError('MAKER_CANNOT_APPROVE: Another admin must approve the rate you proposed.').text).toBe('Another admin must approve the rate you proposed.');
    expect(fxError('PROPOSAL_REFRESHED: The figures for APR-1 were refreshed').code).toBe('PROPOSAL_REFRESHED');
    expect(fxError('permission denied for function x')).toEqual({ code: null, text: 'permission denied for function x' });
    expect(fxError('SOMETHING_ELSE: x').code).toBeNull();
  });

  it('approval code from the rate note', () => {
    expect(aprCodeFromNote('APR-00224 · Monthly review')).toBe('APR-00224');
    expect(aprCodeFromNote('Seed rate — review in Admin › Currency')).toBeNull();
    expect(aprCodeFromNote(null)).toBeNull();
  });

  it('settings parsing', () => {
    expect(parseAllowSelfApproval(true)).toBe(true);
    expect(parseAllowSelfApproval('true')).toBe(true);
    expect(parseAllowSelfApproval(false)).toBe(false);
    expect(parseAllowSelfApproval(null)).toBe(false);
    expect(parseMaxChangePct(7)).toBe(7);
    expect(parseMaxChangePct(null)).toBe(5);
  });

  it('shapes a staff_approvals row verbatim (minor units and rates as the DB stored them)', () => {
    const c = shapeFxChange(row());
    expect(c).toMatchObject({
      code: 'APR-00224', source: 'manual', proposedRate: '7.25', currentRate: '7.1', varianceVsCurrentPct: 2.11, varianceVsReferencePct: 0.69,
      cnyProductCount: 4, cnyTierCount: 9, maxChangePct: 5, refreshCount: 0, override: false,
      top10: [{ sku: 'SKU-1', cnyAmount: 7100000, usdNow: 1000000, usdProposed: 979310 }],
    });
    expect(shapeFxChange(row({ requested_by: null }, { source: 'weekly', refresh_count: 2 }))).toMatchObject({ source: 'weekly', refreshCount: 2 });
    expect(shapeFxChange(row({ details: null }))).toMatchObject({ proposedRate: null, top10: [], refreshCount: 0, override: false });
  });

  it('outcome from status + note prefix; note shown without the prefix; rate after only when approved', () => {
    const ap = shapeFxChange(row({ status: 'approved', decision_note: null }));
    expect(fxOutcome(ap)).toBe('approved');
    expect(rateAfter(ap)).toBe('7.25');
    const sa = shapeFxChange(row({ status: 'approved', decision_note: 'SELF-APPROVED (fx.allow_self_approval is on): no note' }));
    expect(fxOutcome(sa)).toBe('self-approved');
    expect(decisionNoteText(sa.decisionNote)).toBeNull();
    const sw = shapeFxChange(row({ status: 'rejected', decision_note: 'SELF-WITHDRAWN: typo in the rate' }));
    expect(fxOutcome(sw)).toBe('self-withdrawn');
    expect(decisionNoteText(sw.decisionNote)).toBe('typo in the rate');
    expect(rateAfter(sw)).toBeNull();
    expect(fxOutcome(shapeFxChange(row({ status: 'rejected', decision_note: 'too high' })))).toBe('rejected');
    expect(fxOutcome(shapeFxChange(row()))).toBe('waiting');
    expect(FX_OUTCOME_LABEL['self-withdrawn']).toBe('SELF-WITHDRAWN');
  });

  it('decision gate: proposer cannot approve unless self-approval is on; may always withdraw; non-admins do nothing', () => {
    const c = shapeFxChange(row());
    expect(fxDecisionGate(c, { userId: 'u2', isAdmin: true }, false)).toMatchObject({ canApprove: true, canReject: true, mine: false, blockedSelf: false, selfApproval: false });
    expect(fxDecisionGate(c, { userId: 'u1', isAdmin: true }, false)).toMatchObject({ canApprove: false, canReject: true, mine: true, blockedSelf: true });
    expect(fxDecisionGate(c, { userId: 'u1', isAdmin: true }, true)).toMatchObject({ canApprove: true, selfApproval: true, blockedSelf: false });
    expect(fxDecisionGate(c, { userId: 'u2', isAdmin: false }, true)).toMatchObject({ canApprove: false, canReject: false });
    const weekly = shapeFxChange(row({ requested_by: null }, { source: 'weekly' }));
    expect(fxDecisionGate(weekly, { userId: 'u1', isAdmin: true }, false)).toMatchObject({ canApprove: true, mine: false });
    expect(fxDecisionGate(shapeFxChange(row({ status: 'approved' })), { userId: 'u2', isAdmin: true }, false)).toMatchObject({ canApprove: false, canReject: false });
  });

  it('max-change pre-check and display helpers', () => {
    expect(exceedsMaxChange(7.5, 7.1, 5)).toBe(true); // +5.63 %
    expect(exceedsMaxChange(7.4, 7.1, 5)).toBe(false); // +4.23 %
    expect(exceedsMaxChange(6.7, 7.1, 5)).toBe(true); // −5.63 %
    expect(exceedsMaxChange('7.455', '7.1', 5)).toBe(false); // exactly 5.00 % → not more than
    expect(exceedsMaxChange(7.5, null, 5)).toBe(false); // no rate in force → nothing to compare
    expect(fmtRate('7.100000')).toBe('7.1');
    expect(fmtRate('7')).toBe('7');
    expect(fmtRate(null)).toBe('—');
    expect(fmtVariance(-1.5)).toBe('−1.50 %');
    expect(fmtVariance(null)).toBe('—');
  });
});

describe('static guards (owner spec §5, migration 351)', () => {
  const root = join(__dirname, '..', '..');
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === 'node_modules' || e.name.startsWith('.') ? [] : walk(`${dir}/${e.name}`)) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}/${e.name}`] : []);
  it('no app code calls set_fx_rate any more (clients lost EXECUTE in 351) and setFxRate is gone', () => {
    for (const f of [...walk('app'), ...walk('components'), ...walk('lib')]) {
      const src = read(f);
      expect(src, f).not.toMatch(/rpc\(\s*['"]set_fx_rate['"]/);
      expect(src, f).not.toMatch(/\bsetFxRate\b/);
    }
  });
  it('the only rate writes are propose_fx_rate and decide_fx_rate_change; the preview reads fx_rate_change_preview', () => {
    const a = read('app/admin/currency/actions.ts');
    expect(a).toContain("rpc('propose_fx_rate'");
    expect(a).toContain("rpc('decide_fx_rate_change'");
    expect(a).toContain("rpc('fx_rate_change_preview'");
    expect(a).toContain('p_seen_refresh: seenRefresh');
    expect(a).not.toMatch(/from\('(fx_rates|staff_approvals)'\)\s*\.(insert|update|upsert|delete)/);
  });
  it('both screens use the proposal form, the pending panel, the change history, and no app-side money rounding', () => {
    const classic = read('app/admin/currency/page.tsx');
    const ods = read('app/ods/admin/currency/_components/currency-screen.tsx');
    expect(classic).toMatch(/<FxProposeForm[\s\S]*<PendingChange|<PendingChange[\s\S]*<FxProposeForm/);
    expect(classic).toContain('<FxChangeHistory');
    expect(ods).toContain('<OdsFxProposeForm');
    expect(ods).toContain('<OdsPendingChange');
    expect(ods).toContain('<OdsFxChangeHistory');
    for (const f of [
      'app/admin/currency/page.tsx', 'app/admin/currency/fx-rate-form.tsx', 'app/admin/currency/fx-change-views.tsx', 'app/admin/currency/fx-review.ts',
      'app/admin/currency/use-fx-proposal.ts', 'app/ods/admin/currency/_components/currency-screen.tsx', 'app/ods/admin/currency/_components/fx-rate-form.tsx',
      'app/ods/admin/currency/_components/fx-change-panels.tsx',
    ]) {
      expect(read(f), f).not.toMatch(/Math\.round\(/);
      expect(read(f), f).not.toMatch(/1_?000_?000|1e6/); // never derive a rate from amount_minor in TS — details.proposed_rate is shown
    }
  });
});
