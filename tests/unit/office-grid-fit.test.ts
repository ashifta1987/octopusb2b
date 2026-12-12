import { describe, expect, it } from 'vitest';
import { fitGridColumns } from '../../packages/ui/src/grid-fit';

describe('office grid fitting', () => {
  const cols = ['refNo','age','customer','status','open'].map(id => ({ id, accessor: () => id }));
  it('preserves identity, status and action, preferring customer over age', () => {
    expect([...fitGridColumns(cols, {}, 560)]).toEqual(['age']);
  });
  it('respects resized and sorted columns', () => {
    expect([...fitGridColumns(cols, {age: 180}, 700, 'age')]).toEqual(['customer']);
    expect(fitGridColumns(cols, {age: 180}, 740).size).toBe(0);
  });
  it('keeps mandatory and custom controls even if scrolling is needed', () => {
    expect(fitGridColumns([{id:'first'}, {id:'menu'}, {id:'x', accessor: String, hideable:false}], {}, 100).size).toBe(0);
  });
});
