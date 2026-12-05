import { describe, expect, it } from 'vitest';
import { canHandOver, collectionProofPath, PROOF_MAX_BYTES } from '@/lib/warehouse-collections';

const U = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('self-collect proof path (migration 296 storage policy shape)', () => {
  it('builds <WH>/<WO-code>/<uuid>.<ext> from the validated mime type', () => {
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'image/jpeg')).toBe(`FS-01/WO-000123/${U}.jpg`);
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'image/png')).toBe(`FS-01/WO-000123/${U}.png`);
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'image/webp')).toBe(`FS-01/WO-000123/${U}.webp`);
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'application/pdf')).toBe(`FS-01/WO-000123/${U}.pdf`);
  });
  it('refuses other types and malformed codes', () => {
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'image/gif')).toBeNull();
    expect(collectionProofPath('FS-01', 'WO-000123', U, 'image/svg+xml')).toBeNull();
    expect(collectionProofPath('fs-01', 'WO-000123', U, 'image/png')).toBeNull();
    expect(collectionProofPath('FS-01', 'WO-12', U, 'image/png')).toBeNull();
    expect(collectionProofPath('FS-01', 'WO-000123', '../x', 'image/png')).toBeNull();
  });
  it('allows up to 8 MB (the bucket limit)', () => {
    expect(PROOF_MAX_BYTES).toBe(8388608);
  });
});

describe('hand-over availability', () => {
  it('only ready/booked collections whose warehouse order is packed', () => {
    expect(canHandOver({ status: 'ready', wh_status: 'packed', wh_order_code: 'WO-000001' })).toBe(true);
    expect(canHandOver({ status: 'booked', wh_status: 'packed', wh_order_code: 'WO-000001' })).toBe(true);
    expect(canHandOver({ status: 'booked', wh_status: 'picked', wh_order_code: 'WO-000001' })).toBe(false);
    expect(canHandOver({ status: 'collected', wh_status: 'shipped', wh_order_code: 'WO-000001' })).toBe(false);
    expect(canHandOver({ status: 'ready', wh_status: 'packed', wh_order_code: null })).toBe(false);
  });
});
