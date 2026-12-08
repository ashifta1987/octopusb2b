import { describe, expect, it } from 'vitest';
import { modeSentence, parseRmbRestore, yuanToFen } from '@/lib/rmb-restore';

describe('RMB restore sheet: what it holds is declared by its header', () => {
  it('reads yuan to fen exactly, without float arithmetic', () => {
    expect(yuanToFen('48')).toBe(4800);
    expect(yuanToFen('48.5')).toBe(4850);
    expect(yuanToFen('¥1,248.07')).toBe(124807);
    for (const bad of ['', '-1', '1.234', 'abc', '1e3']) expect(yuanToFen(bad)).toBeNaN();
  });

  it('price_cny → LISTING PRICE mode, grouped and sorted tiers', () => {
    const r = parseRmbRestore('SKU,Min Qty,Price CNY\nxtw-0002,100,88.00\nXTW-0002,1,91.00\nCN-GD-DMN-X7,1,630');
    expect(r.mode).toBe('price');
    expect(r.fileErrors).toEqual([]);
    expect(r.groups.find((g) => g.sku === 'XTW-0002')!.tiers).toEqual([{ min_qty: 1, price_fen: 9100 }, { min_qty: 100, price_fen: 8800 }]);
    expect(modeSentence('price', 2)).toBe('2 SKUs: restoring LISTING PRICE in CNY (min price and price tiers, stored exactly as quoted).');
  });

  it('cost_cny → FACTORY COST mode, worded so nobody mistakes it for price', () => {
    const r = parseRmbRestore('sku,min_qty,cost_cny\nA,1,10.50');
    expect(r.mode).toBe('cost');
    expect(r.groups[0].tiers).toEqual([{ min_qty: 1, price_fen: 1050 }]);
    expect(modeSentence('cost', 12)).toBe("12 SKUs: writing FACTORY COST, sell price derived at each product's markup_pct. Listing prices are not written from this file.");
  });

  it('both price_cny and cost_cny → refused before preview', () => {
    const r = parseRmbRestore('sku,min_qty,price_cny,cost_cny\nA,1,10,8');
    expect(r.mode).toBeNull();
    expect(r.groups).toEqual([]);
    expect(r.fileErrors[0]).toMatch(/both price_cny and cost_cny/);
  });

  it('neither column → refused before preview (no guessing from aliases such as rmb or price)', () => {
    for (const head of ['sku,min_qty,price', 'sku,min_qty,rmb', 'sku,min_qty,cny', 'sku,min_qty,unit_price']) {
      const r = parseRmbRestore(`${head}\nA,1,10`);
      expect(r.mode).toBeNull();
      expect(r.fileErrors[0]).toMatch(/neither price_cny nor cost_cny/);
    }
  });

  it('row problems are reported per SKU', () => {
    const r = parseRmbRestore('sku,min_qty,price_cny\nA,1,abc\nA,1,10\nA,1,11\n,1,5');
    expect(r.fileErrors).toEqual(['Row 5: no SKU.']);
    expect(r.groups[0].errors.join(' ')).toMatch(/Row 2: price_cny must be/);
    expect(r.groups[0].errors.join(' ')).toMatch(/quantity 1 appears twice/);
  });

  it('the commit path can only write prices from a price_cny sheet (static check)', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('app/admin/import/rmb-restore/actions.ts', 'utf8');
    const commit = src.slice(src.indexOf('export async function commitRmbRestore'));
    expect(commit.indexOf("if (r.mode !== 'price')")).toBeGreaterThan(-1);
    expect(commit.indexOf("if (r.mode !== 'price')")).toBeLessThan(commit.indexOf("rpc('listing_change_currency'"));
    expect(src).not.toMatch(/from\('(product_costs|price_tiers|products)'\)\s*\.(insert|update|upsert)/);
    expect("sb.from('products').update({})").toMatch(/from\('(product_costs|price_tiers|products)'\)\s*\.(insert|update|upsert)/); // the pattern itself bites
  });
});
