import { describe, expect, it } from 'vitest';
import { parseRmbRestore, yuanToFen } from '@/lib/rmb-restore';

describe('RMB price restore sheet', () => {
  it('reads yuan to fen exactly, without float arithmetic', () => {
    expect(yuanToFen('48')).toBe(4800);
    expect(yuanToFen('48.5')).toBe(4850);
    expect(yuanToFen('¥1,248.07')).toBe(124807);
    expect(yuanToFen('0.29')).toBe(29);
    for (const bad of ['', '-1', '1.234', 'abc', '1e3']) expect(yuanToFen(bad)).toBeNaN();
  });

  it('groups tiers per SKU, sorted, and reports problems per row', () => {
    const r = parseRmbRestore('SKU,Min Qty,Price CNY\nxtw-0002,100,88.00\nXTW-0002,1,91.00\nCN-GD-DMN-X7,1,630\nXTW-0003,1,abc\nXTW-0003,1,90\n,1,5');
    expect(r.fileErrors).toEqual(['Row 7: no SKU.']);
    const g = Object.fromEntries(r.groups.map((x) => [x.sku, x]));
    expect(g['XTW-0002'].tiers).toEqual([{ min_qty: 1, price_fen: 9100 }, { min_qty: 100, price_fen: 8800 }]);
    expect(g['CN-GD-DMN-X7'].tiers).toEqual([{ min_qty: 1, price_fen: 63000 }]);
    expect(g['XTW-0003'].errors[0]).toMatch(/Row 5: price_cny/);
    expect(g['XTW-0003'].tiers).toEqual([{ min_qty: 1, price_fen: 9000 }]);
  });

  it('refuses a sheet without the three columns', () => {
    expect(parseRmbRestore('sku,price\nA,1').fileErrors[0]).toMatch(/sku, min_qty and price_cny/);
    expect(parseRmbRestore('').fileErrors[0]).toMatch(/empty/);
  });

  it('flags a duplicated quantity for one SKU', () => {
    const r = parseRmbRestore('sku,min_qty,price_cny\nA,1,10\nA,1,11');
    expect(r.groups[0].errors[0]).toMatch(/quantity 1 appears twice/);
  });
});
