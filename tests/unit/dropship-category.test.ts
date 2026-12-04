import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { NEW_PRODUCT_CATEGORY, categoryNameById } from '@/lib/dropship-category';

const CATS = [
  { id: 'c-adh', name: 'Adhesives & sealants' },
  { id: 'c-elec', name: 'Electronics' },
  { id: 'c-home', name: 'Home & Garden' },
];

describe('dropship category from the Sourcing link', () => {
  it('resolves by category_id only', () => {
    expect(categoryNameById('c-elec', CATS)).toBe('Electronics');
  });
  it('never matches by name', () => {
    expect(categoryNameById('Electronics', CATS)).toBeNull();
  });
  it('blank (null) when the Sourcing item has no category or an unknown id — never the first category', () => {
    expect(categoryNameById(null, CATS)).toBeNull();
    expect(categoryNameById(undefined, CATS)).toBeNull();
    expect(categoryNameById('c-missing', CATS)).toBeNull();
    expect(categoryNameById('', CATS)).toBeNull();
  });
  it('a new product starts with a blank category and no Sourcing link (the "Adhesives & sealants" bug)', () => {
    expect(NEW_PRODUCT_CATEGORY).toBe('');
    for (const f of ['app/ods/office/dropship/new/page.tsx', 'app/office/dropship/new/page.tsx']) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/categories\[0\]/);
      expect(src, f).not.toMatch(/'Lighting'/);
      expect(src, f).toMatch(/category: NEW_PRODUCT_CATEGORY/);
      expect(src, f).toMatch(/default_supplier_product_id: ''/);
    }
  });
  it('the save path resolves the category from the link on the server', () => {
    const src = fs.readFileSync('app/office/dropship/actions.ts', 'utf8');
    expect(src).toMatch(/linkedSourcingCategory\(linkSpId\)/);
    expect(src).toMatch(/select\('category_id'\)/);
  });
});
