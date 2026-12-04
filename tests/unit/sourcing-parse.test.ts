import { describe, expect, it } from 'vitest';
import { parseBoxCm, parseQtyPerCarton, parseWeightG, shippingBox, unreadableMessage } from '@/lib/sourcing-parse';

const ok = <T,>(p: { state: string; value?: T }) => (p.state === 'ok' ? p.value : undefined);

describe('net_weight → grams', () => {
  it('reads g / G / 克', () => {
    expect(ok(parseWeightG('285G'))).toBe(285);
    expect(ok(parseWeightG('285g'))).toBe(285);
    expect(ok(parseWeightG('176克'))).toBe(176);
    expect(ok(parseWeightG(' 92 G '))).toBe(92);
  });
  it('reads kg / KG / 千克 exactly (no float error)', () => {
    expect(ok(parseWeightG('0.285kg'))).toBe(285);
    expect(ok(parseWeightG('0.2855KG'))).toBeUndefined(); // 285.5 g: not a whole gram → unreadable, not rounded
    expect(ok(parseWeightG('1.2千克'))).toBe(1200);
  });
  it('malformed → unreadable with the raw value, never a number', () => {
    for (const raw of ['285', '285 grams', 'about 285g', '285g±5', '285mg', '0g', '-5g', '285 lb', '２８５g', '285,5g', '600kg']) {
      const p = parseWeightG(raw);
      expect(p.state, raw).toBe('unreadable');
      expect(unreadableMessage(p)).toBe(`couldn't read from Sourcing: ${raw.replace(/\s+/g, ' ').trim()}`);
    }
  });
  it('empty → empty (no message)', () => {
    expect(parseWeightG('').state).toBe('empty');
    expect(parseWeightG(null).state).toBe('empty');
    expect(unreadableMessage(parseWeightG('   '))).toBeNull();
  });
});

describe('gross_weight → grams', () => {
  it('"23.5kg" → 23500, "18.1KG" → 18100, "15.14KG" → 15140', () => {
    expect(ok(parseWeightG('23.5kg'))).toBe(23500);
    expect(ok(parseWeightG('18.1KG'))).toBe(18100);
    expect(ok(parseWeightG('15.14KG'))).toBe(15140);
  });
  it('malformed carton weight stays blank', () => {
    expect(parseWeightG('23.5').state).toBe('unreadable');
    expect(parseWeightG('23.5 kgs').state).toBe('unreadable');
    expect(parseWeightG('N.W. 20kg').state).toBe('unreadable');
  });
});

describe('product_size_mm / colour_box_mm → cm', () => {
  it('"70*80*175mm" → 7 × 8 × 17.5', () => {
    expect(ok(parseBoxCm('70*80*175mm'))).toEqual({ l: 7, w: 8, h: 17.5 });
  });
  it('x, X and × separators; MM, 毫米, cm', () => {
    expect(ok(parseBoxCm('70x80x175mm'))).toEqual({ l: 7, w: 8, h: 17.5 });
    expect(ok(parseBoxCm('70 X 80 X 175 MM'))).toEqual({ l: 7, w: 8, h: 17.5 });
    expect(ok(parseBoxCm('93*40*200毫米'))).toEqual({ l: 9.3, w: 4, h: 20 });
    expect(ok(parseBoxCm('12*8*20cm'))).toEqual({ l: 12, w: 8, h: 20 });
    expect(ok(parseBoxCm('73.5*29.5*117mm'))).toEqual({ l: 7.35, w: 2.95, h: 11.7 });
  });
  it('malformed → unreadable (real staging values included)', () => {
    for (const raw of ['85.99*40.5*48.38m', '70*80*175', '70*80mm', '70*80*175*20mm', '70*80*175 inch', '70-80-175mm', '85.99*40*48mm', '0*80*175mm']) {
      expect(parseBoxCm(raw).state, raw).toBe('unreadable');
    }
  });
});

describe('carton_size_mm → cm', () => {
  it('"565*339*380mm" → 56.5 × 33.9 × 38, "440*395*540MM", "565×339×380mm"', () => {
    expect(ok(parseBoxCm('565*339*380mm'))).toEqual({ l: 56.5, w: 33.9, h: 38 });
    expect(ok(parseBoxCm('440*395*540MM'))).toEqual({ l: 44, w: 39.5, h: 54 });
    expect(ok(parseBoxCm('565×339×380mm'))).toEqual({ l: 56.5, w: 33.9, h: 38 });
  });
  it('malformed carton size stays blank', () => {
    expect(parseBoxCm('565*339*380').state).toBe('unreadable');
    expect(parseBoxCm('56.5*33.9*38').state).toBe('unreadable');
  });
});

describe('qty_per_carton → units', () => {
  it('"75pcs/CTN" → 75, "57pcs/ctn", "63个/箱", "80 pcs per carton"', () => {
    expect(ok(parseQtyPerCarton('75pcs/CTN'))).toBe(75);
    expect(ok(parseQtyPerCarton('57pcs/ctn'))).toBe(57);
    expect(ok(parseQtyPerCarton('63个/箱'))).toBe(63);
    expect(ok(parseQtyPerCarton('80 pcs per carton'))).toBe(80);
  });
  it('malformed → unreadable', () => {
    for (const raw of ['75', '75pcs', 'CTN/75pcs', '75-80pcs/CTN', '7.5pcs/CTN', '0pcs/CTN', 'about 75pcs/CTN']) {
      expect(parseQtyPerCarton(raw).state, raw).toBe('unreadable');
    }
  });
});

describe('shipping box choice (decision A: colour box first)', () => {
  it('uses the colour box when Sourcing has one', () => {
    const b = shippingBox('68*63*175mm', '70*80*175mm');
    expect(b.source).toBe('colour_box');
    expect(ok(b.parsed)).toEqual({ l: 6.8, w: 6.3, h: 17.5 });
  });
  it('falls back to the product size ONLY when the colour box is empty', () => {
    expect(shippingBox('', '70*80*175mm').source).toBe('product_size');
    expect(ok(shippingBox(null, '70*80*175mm').parsed)).toEqual({ l: 7, w: 8, h: 17.5 });
  });
  it('an unreadable colour box does not fall back silently', () => {
    const b = shippingBox('68*63mm', '70*80*175mm');
    expect(b.source).toBe('colour_box');
    expect(b.parsed.state).toBe('unreadable');
  });
});
