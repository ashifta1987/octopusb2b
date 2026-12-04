import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { dutiesFor, extractAttributes, mergeCandidates, needsOwnerReview, type HsCandidate } from '@/lib/hs/suggest';

const NOM: Record<string, string> = {
  '8414': 'Air or vacuum pumps … and fans',
  '841451': 'Fans; table, floor, wall, window, ceiling or roof fans, with a self-contained electric motor of an output not exceeding 125W',
  '841459': 'Fans; n.e.c. in item no. 8414.51',
  '8509': 'Electro-mechanical domestic appliances',
  '850980': 'Electro-mechanical domestic appliances; n.e.c. in heading no. 8509',
};
const nom = (c: string) => NOM[c] ?? null;

describe('candidate merging', () => {
  it('priority: Sourcing ≥ 6 digits first ("from Sourcing"), then history ("used before on n"), then the model', () => {
    const r = mergeCandidates({
      sourcing: { code: '8414.51' },
      history: [{ code: '841459', products: 3 }],
      model: [{ code: '850980', reason: 'r', confidence: 'low', question: 'q' }],
    }, nom);
    expect(r.candidates.map((c) => [c.code, c.source_label])).toEqual([
      ['841451', 'from Sourcing'], ['841459', 'used before on 3 products'], ['850980', 'AI suggestion'],
    ]);
  });
  it('a 4-digit Sourcing heading is not a candidate (not declarable)', () => {
    const r = mergeCandidates({ sourcing: { code: '8414' }, model: [{ code: '841451', reason: 'r', confidence: 'high', question: 'q' }] }, nom);
    expect(r.candidates.map((c) => c.source)).toEqual(['model']);
  });
  it('tariff text comes from the HS table, never from the model; unknown codes are dropped, not shown', () => {
    const r = mergeCandidates({ model: [{ code: '841451', reason: 'r', confidence: 'high', question: 'q' }, { code: '999999', reason: 'r', confidence: 'low', question: 'q' }] }, nom);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].subheading).toBe(NOM['841451']);
    expect(r.candidates[0].heading).toBe(NOM['8414']);
    expect(r.dropped).toEqual(['999999 is not an HS 2022 subheading']);
  });
  it('never pads: duplicates of the same 6-digit root count once, and fewer than 3 stays fewer than 3', () => {
    const r = mergeCandidates({ model: [
      { code: '841451', reason: 'a', confidence: 'high', question: 'q' },
      { code: '84145100', reason: 'b', confidence: 'medium', question: 'q' },
    ] }, nom);
    expect(r.candidates).toHaveLength(1);
    expect(r.dropped).toContain('national digits of 84145100 (only the 6-digit root 841451 is used)');
  });
  it('at most 3', () => {
    const r = mergeCandidates({ sourcing: { code: '841451' }, history: [{ code: '841459', products: 1 }],
      model: [{ code: '850980', reason: 'r', confidence: 'low', question: 'q' }, { code: '841451', reason: 'r', confidence: 'low', question: 'q' }] }, nom);
    expect(r.candidates.length).toBeLessThanOrEqual(3);
  });
});

describe('per destination', () => {
  const entries = [
    { country: 'US', hs_prefix: '8414510000', duty_bp: 470 },
    { country: 'GB', hs_prefix: '8414', duty_bp: 220 },
    { country: 'DE', hs_prefix: null, duty_bp: 400 },
  ];
  it('national extension where the duty table has one; otherwise "6-digit root only — confirm …"; never invented', () => {
    const d = dutiesFor('841451', ['US', 'GB', 'DE', 'AU'], entries);
    expect(d[0]).toMatchObject({ country: 'US', code: '8414510000', extension: true, duty_bp: 470 });
    expect(d[1]).toMatchObject({ country: 'GB', code: '841451', extension: false, duty_bp: 220, note: '6-digit root only — confirm the national subheading for GB' });
    expect(d[2]).toMatchObject({ country: 'DE', code: '841451', duty_bp: 400 });
    expect(d[3]).toMatchObject({ country: 'AU', code: '841451', duty_bp: null });
  });
});

describe('owner review flag (cheapest-code trap)', () => {
  const c = (confidence: HsCandidate['confidence'], duty: number | null) => ({ confidence, duties: [{ country: 'US', code: 'x', extension: false, duty_bp: duty, note: null }] });
  it('lower confidence AND lower duty → flag', () => expect(needsOwnerReview([c('high', 470), c('low', 0)], 1)).toBe(true));
  it('picking the top candidate → no flag', () => expect(needsOwnerReview([c('high', 470), c('low', 0)], 0)).toBe(false));
  it('lower confidence but higher duty → no flag', () => expect(needsOwnerReview([c('high', 0), c('low', 470)], 1)).toBe(false));
  it('equal confidence → no flag', () => expect(needsOwnerReview([c('medium', 470), c('medium', 0)], 1)).toBe(false));
});

describe('attributes', () => {
  it('ABS, 10 W, 4000mAh', () => {
    expect(extractAttributes('Handheld fan, ABS shell, 10W brushless motor, 4000mAh battery')).toEqual({ material: 'ABS', power: '10W', battery: '4000mAh' });
  });
});

describe('the attestation is never set by the suggestion code', () => {
  it('no suggestion path ticks hs_verified or calls verify_item_hs_code', () => {
    for (const f of ['lib/hs/suggest.ts', 'app/office/dropship/hs-suggest-actions.ts', 'app/office/dropship/hs-suggest-panel.tsx']) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/verify_item_hs_code|hs_verified\s*[:=]\s*true|setHsVerified\(true\)/);
    }
    const sql = fs.readFileSync('supabase/migrations/20261101000293_hs_suggestions.sql', 'utf8');
    const accept = sql.slice(sql.indexOf('function public.ds_hs_accept_suggestion'), sql.indexOf('function public.ds_hs_short_codes_report'));
    expect(accept).not.toMatch(/update public\.item_master|allow_hs_verify|hs_verified/);
  });
});
