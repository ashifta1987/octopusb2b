import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { tier1Field } from '@/lib/dropship-autofill';
import { parseWeightG } from '@/lib/sourcing-parse';

describe('Tier 1 field decision', () => {
  it('readable Sourcing value is used', () => {
    expect(tier1Field(parseWeightG('285G'), null)).toEqual({ value: 285, state: 'sourcing', raw: '285G', message: null });
  });
  it('malformed net_weight with nothing held → blank + visible message, never a number', () => {
    const f = tier1Field(parseWeightG('about 285g'), null);
    expect(f.value).toBeNull();
    expect(f.state).toBe('none');
    expect(f.message).toBe("couldn't read from Sourcing: about 285g");
  });
  it('malformed net_weight while item_master holds 285 → kept and flagged (never blanked silently)', () => {
    const f = tier1Field(parseWeightG('285 grams'), 285);
    expect(f).toMatchObject({ value: 285, state: 'kept' });
    expect(f.message).toMatch(/couldn't read from Sourcing: 285 grams — kept the current value/);
  });
  it('empty Sourcing value with nothing held → blank, no message', () => {
    expect(tier1Field(parseWeightG(''), null)).toEqual({ value: null, state: 'none', raw: null, message: null });
  });
});

describe('behaviour wiring', () => {
  const form = fs.readFileSync('app/office/dropship/product-form.tsx', 'utf8');
  const actions = fs.readFileSync('app/office/dropship/actions.ts', 'utf8');
  it('Tier 2 is copied only in the link handler — the on-load effect applies Tier 1 only', () => {
    const effect = form.slice(form.indexOf('useEffect(() => {'), form.indexOf('const linkSourcingItem'));
    expect(effect).toMatch(/applyTier1\(r\.data\)/);
    expect(effect).not.toMatch(/setTitle|setDescription|addSourcingImage/);
  });
  it('Tier 3 is never set by auto-fill: no code path ticks the HS check, sets a price, or publishes', () => {
    const autofill = form.slice(form.indexOf('// ── Sourcing link auto-fill ──'), form.indexOf('const spById = useMemo('));
    expect(autofill).not.toMatch(/setHsVerified\(true\)/);
    expect(autofill).not.toMatch(/setProductPriceCentsStr|setStatus|submitWithStatus/);
    expect(autofill).not.toMatch(/setMoq/);  // the factory MOQ is never copied into the merchant minimum
  });
  it('edited Tier 2 fields are only replaced after the staff user ticks them', () => {
    expect(form).toMatch(/if \(!p\.replace\) continue;/);
  });
  it('the save path takes physical facts from the link on the server', () => {
    expect(actions).toMatch(/const linkT1 = linkForGuard \? \(await loadSourcingAutofill\(linkForGuard/);
    expect(actions).toMatch(/p_weight_g: physWeight/);
  });
});
