import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { SUPPLIER_SKU_PATTERN, scrubText, sourcingIdentifiers, whiteLabelViolations } from '@/lib/dropship-whitelabel';

const F8 = sourcingIdentifiers({ sku: 'CN-GD-BWJ-F8', factoryModel: 'F8制冷手持风扇' });
const P07 = sourcingIdentifiers({ sku: 'CN-GD-BWJ-P07', factoryModel: 'P07 Humidifier' });

describe('white-label scrub of Sourcing copy', () => {
  it('F8: removes the factory model in any script and the model code, and reports each removal', () => {
    const r = scrubText('Handheld Fan F8 (F8制冷手持风扇), 4000mAh, 5 Speeds — ref CN-GD-BWJ-F8', F8);
    expect(r.text).toBe('Handheld Fan, 4000mAh, 5 Speeds — ref');
    expect(r.removed.map((x) => x.term)).toEqual(expect.arrayContaining(['CN-GD-BWJ-F8', 'F8制冷手持风扇', 'F8']));
    expect(r.removed.every((x) => x.reason.length > 0)).toBe(true);
  });
  it('removes the CJK part of a factory model even when it appears alone', () => {
    expect(scrubText('冷 制冷手持风扇 fan', F8).text).toBe('冷 fan');
  });
  it('P07: removes the code, keeps the plain word "Humidifier"', () => {
    const r = scrubText('Mini Humidifier P07, 500ml Tank, Type-C, OEM', P07);
    expect(r.text).toBe('Mini Humidifier, 500ml Tank, Type-C, OEM');
    expect(r.removed).toEqual([{ term: 'P07', reason: expect.stringMatching(/^factory model code/) }]);
  });
  it('does not touch codes inside other words (F80, PF8, USB-C)', () => {
    const r = scrubText('F80 PF8 USB-C', F8);
    expect(r.removed).toEqual([]);
    expect(r.text).toBe('F80 PF8 USB-C');
  });
  it('catches any supplier SKU by pattern, even of another item', () => {
    expect(scrubText('Compare CN-GD-BWJ-AROMA-001 and cn-gd-bwj-s7', []).removed.map((x) => x.term))
      .toEqual(['CN-GD-BWJ-AROMA-001', 'cn-gd-bwj-s7']);
    expect('CN-GD-BWJ-F8'.match(SUPPLIER_SKU_PATTERN)).toHaveLength(1);
  });
  it('leaves clean copy exactly as it was (no silent edits)', () => {
    const t = 'Handheld Fan with Animated Face Display, 4000mAh, 5 Speeds, Folding Head, White or Black, OEM';
    expect(scrubText(t, F8)).toEqual({ text: t, removed: [] });
  });
});

describe('guard: no supplier name, supplier SKU or factory_model can reach a saved title or description', () => {
  const dirty = ['Fan CN-GD-BWJ-F8', 'Fan F8制冷手持风扇', 'Fan 制冷手持风扇', 'Fan model F8'];
  it.each(dirty)('flags %s', (t) => {
    expect(whiteLabelViolations(t, F8).length).toBeGreaterThan(0);
  });
  it('the save path runs both guards (identifiers of the linked item + supplier names from the suppliers table)', () => {
    const src = fs.readFileSync('app/office/dropship/actions.ts', 'utf8');
    expect(src).toMatch(/whiteLabelViolations\(/);
    expect(src).toMatch(/dropship_whitelabel_hits/);
    // the guard runs before anything is written
    expect(src.indexOf('whiteLabelViolations(')).toBeLessThan(src.indexOf(".from('dropship_products')\n      .insert(payload)"));
  });
});
