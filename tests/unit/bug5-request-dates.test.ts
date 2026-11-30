import { describe, expect, it } from 'vitest';
import { formatDate } from '@octopus/ui/format';
import { isValidIsoDate, requestSchema } from '@/components/store/request-schema';

describe('BUG-5 · requestSchema date validation (sourcing, qc, factory-audit)', () => {
  const TODAY = '2026-11-30';
  const YESTERDAY = '2026-11-29';
  const FUTURE = '2026-12-15';

  it('validates real calendar ISO dates', () => {
    expect(isValidIsoDate('2026-11-30')).toBe(true);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('not-a-date')).toBe(false);
  });

  it('sourcing: rejects past needed_by, accepts today, future, and empty', () => {
    const schema = requestSchema('sourcing', TODAY);
    const base = {
      title: 'Steel bolts',
      details: 'M10 304 stainless steel bolts, packed in cartons of 500.',
      quantity: '1000',
      target_price: '0.25',
      destination_country: 'AE',
      destination_city: 'Dubai',
      incoterm: 'FOB',
    };
    const past = schema.safeParse({ ...base, needed_by: YESTERDAY });
    expect(past.success).toBe(false);
    if (!past.success) {
      expect(past.error.issues[0]?.message).toBe('You cannot submit a request for a date in the past.');
    }
    expect(schema.safeParse({ ...base, needed_by: TODAY }).success).toBe(true);
    expect(schema.safeParse({ ...base, needed_by: FUTURE }).success).toBe(true);
    expect(schema.safeParse({ ...base, needed_by: '' }).success).toBe(true);
  });

  it('qc: rejects past inspection_date, accepts today, future, and empty', () => {
    const schema = requestSchema('qc', TODAY);
    const base = {
      product: 'Stainless bottle',
      inspection_type: 'Pre-shipment inspection',
      order_reference: '',
      quantity: '500',
      factory_location: 'Ningbo, China',
      notes: '',
    };
    const past = schema.safeParse({ ...base, inspection_date: YESTERDAY });
    expect(past.success).toBe(false);
    if (!past.success) {
      expect(past.error.issues[0]?.message).toBe('You cannot submit a request for a date in the past.');
    }
    expect(schema.safeParse({ ...base, inspection_date: TODAY }).success).toBe(true);
    expect(schema.safeParse({ ...base, inspection_date: FUTURE }).success).toBe(true);
    expect(schema.safeParse({ ...base, inspection_date: '' }).success).toBe(true);
  });

  it('factory-audit: rejects past audit_date, accepts today, future, and empty', () => {
    const schema = requestSchema('factory-audit', TODAY);
    const base = {
      product: 'Silicone cookware',
      audit_type: 'Quality system audit',
      factory_location: 'Dongguan, China',
      notes: '',
    };
    const past = schema.safeParse({ ...base, audit_date: YESTERDAY });
    expect(past.success).toBe(false);
    if (!past.success) {
      expect(past.error.issues[0]?.message).toBe('You cannot submit a request for a date in the past.');
    }
    expect(schema.safeParse({ ...base, audit_date: TODAY }).success).toBe(true);
    expect(schema.safeParse({ ...base, audit_date: FUTURE }).success).toBe(true);
    expect(schema.safeParse({ ...base, audit_date: '' }).success).toBe(true);
  });

  it('formats YYYY-MM-DD needed_by dates deterministically in UTC without timezone shift', () => {
    expect(formatDate('2026-12-15')).toBe('15 Dec 2026');
    expect(formatDate('2026-01-01')).toBe('1 Jan 2026');
  });
});
