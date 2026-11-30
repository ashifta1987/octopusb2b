import { describe, expect, it } from 'vitest';
import { joinSchema, startSchema } from '@/components/store/pools/schema';
import { poolError } from '@/components/store/pools/shared';
import { hasEnabledCardProvider } from '@/lib/pool-card';
import {
  filterPledges,
  formatFullAddress,
  formatRolloverDisplay,
  formatShortAddress,
  formatTargetPriceDisplay,
  formatVariantDisplay,
  pledgeSteps,
  toPledgeVM,
  type RawPledgeRow,
} from '@/app/ods/account/pools/_lib/pool-logic';

const UUID = '00000000-0000-0000-0000-000000000001';

describe('BUG-2 pool schema & error messages', () => {
  it('joinSchema requires variant while leaving delivery address optional (UUID, new, or empty)', () => {
    const schema = joinSchema(10);
    const missing = schema.safeParse({
      poolId: UUID,
      qty: 20,
      addressId: '',
      paySource: 'wallet',
      terms: true,
      variant: '   ',
    });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      const paths = missing.error.issues.map((i) => i.path[0]);
      expect(paths).toContain('variant');
      expect(paths).not.toContain('addressId');
    }

    const okNoAddr = schema.safeParse({
      poolId: UUID,
      qty: 20,
      addressId: '',
      paySource: 'wallet',
      terms: true,
      variant: 'Black / EU plug',
    });
    expect(okNoAddr.success).toBe(true);

    const ok = schema.safeParse({
      poolId: UUID,
      qty: 20,
      addressId: UUID,
      paySource: 'wallet',
      terms: true,
      variant: 'Black / EU plug',
      maxUnitPrice: '3.15',
      rolloverNext: true,
    });
    expect(ok.success).toBe(true);
  });

  it('startSchema requires variant while leaving delivery address optional', () => {
    const schema = startSchema({ moq: 100, minDays: 3, maxDays: 30 });
    const bad = schema.safeParse({
      productId: UUID,
      targetQty: 200,
      days: 7,
      minPledge: 10,
      qty: 20,
      addressId: undefined,
      paySource: 'wallet',
      terms: true,
      variant: '',
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const paths = bad.error.issues.map((i) => i.path[0]);
      expect(paths).toContain('variant');
      expect(paths).not.toContain('addressId');
    }

    const okNoAddr = schema.safeParse({
      productId: UUID,
      targetQty: 200,
      days: 7,
      minPledge: 10,
      qty: 20,
      addressId: '',
      paySource: 'wallet',
      terms: true,
      variant: 'Silver 100ml',
    });
    expect(okNoAddr.success).toBe(true);

    const ok = schema.safeParse({
      productId: UUID,
      targetQty: 200,
      days: 7,
      minPledge: 10,
      qty: 20,
      addressId: 'new',
      newAddress: { line1: 'Plot 5', city: 'Dubai', country: 'AE' },
      paySource: 'wallet',
      terms: true,
      variant: 'Silver 100ml',
    });
    expect(ok.success).toBe(true);
  });

  it('maps VARIANT_REQUIRED, INVALID_ADDRESS, and CARD_PAYMENTS_UNAVAILABLE cleanly without ADDRESS_REQUIRED', () => {
    expect(poolError('VARIANT_REQUIRED')).toMatch(/variant/i);
    expect(poolError('INVALID_ADDRESS')).toMatch(/address/i);
    expect(poolError('CARD_PAYMENTS_UNAVAILABLE')).toBe("Card payment isn't available yet. Pay the deposit from your wallet.");
    expect(poolError('ADDRESS_REQUIRED')).toBe('ADDRESS_REQUIRED');
  });

  it('hasEnabledCardProvider detects enabled card providers accurately', () => {
    expect(hasEnabledCardProvider([])).toBe(false);
    expect(hasEnabledCardProvider(null)).toBe(false);
    expect(hasEnabledCardProvider([{ enabled: false, methods: ['card'] }])).toBe(false);
    expect(hasEnabledCardProvider([{ enabled: true, methods: ['local_transfer'] }])).toBe(false);
    expect(hasEnabledCardProvider([{ enabled: true, methods: ['local_transfer'] }, { enabled: true, methods: ['card'] }])).toBe(true);
  });
});

describe('BUG-4 account pools pure logic', () => {
  const sampleRaw = (over: Partial<RawPledgeRow> = {}): RawPledgeRow => ({
    id: UUID,
    pool_id: UUID,
    org_id: UUID,
    qty: 250,
    status: 'paid',
    deposit_minor: 25000,
    balance_minor: null,
    currency: 'USD',
    pay_source: 'wallet',
    joined_at: '2026-11-29T10:00:00Z',
    paid_at: '2026-11-29T10:00:00Z',
    confirmed_at: null,
    withdrawn_at: null,
    defaulted_at: null,
    variant: 'Matte Black / EU plug',
    max_unit_price_minor: 315,
    rollover_next: true,
    address_id: UUID,
    order_id: null,
    pools: {
      code: 'POOL-0099',
      status: 'open',
      deadline_at: '2026-12-10T10:00:00Z',
      target_qty: 1000,
      filled_qty: 500,
      pool_price_minor: 300,
      final_price_minor: null,
      balance_due_at: null,
      product_id: UUID,
      products: { title: 'Stainless Bottle', slug: 'stainless-bottle', unit: 'pcs' },
    },
    addresses: { label: 'Dubai WH', line1: 'Plot 5', city: 'Dubai', postal_code: '00000', country: 'AE' },
    orders: null,
    ...over,
  });

  it('formats missing variant as "Not provided" without inventing one', () => {
    expect(formatVariantDisplay(null)).toBe('Not provided');
    expect(formatVariantDisplay('   ')).toBe('Not provided');
    expect(formatVariantDisplay('Red 500ml')).toBe('Red 500ml');
    expect(toPledgeVM(sampleRaw({ variant: null })).variantText).toBe('Not provided');
  });

  it('formats short and full delivery addresses, target unit price, and rollover choice', () => {
    expect(formatShortAddress({ label: 'HQ', line1: 'Plot 5', city: 'Dubai', postal_code: null, country: 'AE' })).toBe('HQ · Dubai · AE');
    expect(formatFullAddress({ label: 'HQ', line1: 'Plot 5', city: 'Dubai', postal_code: '123', country: 'AE' })).toBe('HQ, Plot 5, Dubai, 123, United Arab Emirates');
    expect(formatShortAddress(null)).toBe('Not provided yet');
    expect(formatFullAddress(null)).toBe('Not provided yet');
    expect(formatTargetPriceDisplay(315, 'USD')).toBe('US$ 3.15');
    expect(formatTargetPriceDisplay(null, 'USD')).toBe('Any pooled factory tier');
    expect(formatRolloverDisplay(true)).toMatch(/Roll into the next pool/i);
    expect(formatRolloverDisplay(false)).toMatch(/Refund deposit/i);
  });

  it('filters active vs closed pledges and builds detail stepper', () => {
    const active = toPledgeVM(sampleRaw());
    const withdrawn = toPledgeVM(sampleRaw({ id: '00000000-0000-0000-0000-000000000002', status: 'withdrawn' }));
    expect(filterPledges([active, withdrawn], 'active').map((x) => x.id)).toEqual([active.id]);
    expect(filterPledges([active, withdrawn], 'closed').map((x) => x.id)).toEqual([withdrawn.id]);
    expect(pledgeSteps(active).map((s) => s.status)).toEqual(['done', 'done', 'current', 'upcoming']);
    expect(pledgeSteps(withdrawn).some((s) => s.status === 'error')).toBe(true);
  });
});
