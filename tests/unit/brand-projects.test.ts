import { describe, expect, it } from 'vitest';
import {
  BRAND_ARTWORK_ROUTE,
  BRAND_ARTWORK_ROUTE_OPTIONS,
  BRAND_SURFACES,
  brandMoves,
  brandStatusError,
  brandDestination,
  localTodayIso,
  validateBrandFields,
} from '@/lib/brand-projects';

/** Bug 2 (8 Nov 2026): which status controls Admin offers (the database enforces the same rules). */
describe('brandMoves', () => {
  it('open project: every other step, plus Close (needs a reason)', () => {
    const m = brandMoves({ status: 'submitted', closed_from: null, paid: false }, false);
    expect(m.map((x) => x.to)).toEqual(['proof', 'sample', 'quoted', 'production', 'stocked', 'closed']);
    expect(m.find((x) => x.to === 'closed')).toMatchObject({ needsReason: true, disabled: undefined });
  });
  it('paid project: Close is admin only', () => {
    expect(brandMoves({ status: 'quoted', closed_from: null, paid: true }, false).find((x) => x.to === 'closed')?.disabled).toMatch(/only an admin/);
    expect(brandMoves({ status: 'quoted', closed_from: null, paid: true }, true).find((x) => x.to === 'closed')?.disabled).toBeUndefined();
  });
  it('closed project: only an admin can reopen, and only to the step it was closed from', () => {
    expect(brandMoves({ status: 'closed', closed_from: 'sample', paid: false }, false)).toEqual([]);
    expect(brandMoves({ status: 'closed', closed_from: 'sample', paid: false }, true)).toEqual([{ to: 'sample', label: 'Reopen → Sample', needsReason: false, reopen: true }]);
  });
  it('database rule codes become plain messages', () => {
    expect(brandStatusError('REASON_REQUIRED: give an internal reason for closing')).toBe('Give an internal reason for closing.');
    expect(brandStatusError('ADMIN_ONLY_PAID: payment received on this project — only an admin can close it')).toMatch(/^Payment received/);
  });
  it('stock destination', () => {
    expect(brandDestination({ stock_destination: 'bulk', bulk_country: 'AU' })).toBe('Bulk to Australia');
    expect(brandDestination({ stock_destination: 'warehouse', bulk_country: null })).toBe('Octopus warehouse');
  });
});

describe('validateBrandFields (BUG-3 form validation)', () => {
  it('requires brandName (non-empty, <= 120 chars) and a valid artworkRoute', () => {
    expect(validateBrandFields({ brandName: '   ', artworkRoute: '' }, '2026-11-30')).toEqual({
      brandName: 'Enter your brand or label name.',
      artworkRoute: 'Choose how you want to send artwork.',
    });
    expect(validateBrandFields({ brandName: 'x'.repeat(121), artworkRoute: 'unknown' }, '2026-11-30')).toEqual({
      brandName: 'Keep the brand name to 120 characters or fewer.',
      artworkRoute: 'Choose how you want to send artwork.',
    });
  });

  it('rejects past or invalid neededBy dates and accepts omitted, today, or future dates', () => {
    expect(validateBrandFields({ brandName: 'Nordik Home', artworkRoute: 'send_ready', neededBy: '2026-11-29' }, '2026-11-30')).toEqual({
      neededBy: 'You cannot submit a request for a date in the past.',
    });
    expect(validateBrandFields({ brandName: 'Nordik Home', artworkRoute: 'design_for_me', neededBy: '2026-02-30' }, '2026-11-30')).toEqual({
      neededBy: 'Enter a valid needed-by date.',
    });
    expect(validateBrandFields({ brandName: 'Nordik Home', artworkRoute: 'logo_only', neededBy: '' }, '2026-11-30')).toEqual({});
    expect(validateBrandFields({ brandName: 'Nordik Home', artworkRoute: 'logo_only', neededBy: '2026-11-30' }, '2026-11-30')).toEqual({});
    expect(validateBrandFields({ brandName: 'Nordik Home', artworkRoute: 'send_ready', neededBy: '2026-12-15' }, '2026-11-30')).toEqual({});
  });

  it('exposes exact option labels, carriers list, and local YYYY-MM-DD today helper', () => {
    expect(BRAND_ARTWORK_ROUTE_OPTIONS.map((o) => o.label)).toEqual(['Send print-ready artwork', 'Design it for me', 'Logo only']);
    expect(BRAND_ARTWORK_ROUTE.send_ready).toBe('Send print-ready artwork');
    expect(BRAND_SURFACES.map((s) => s.id)).toEqual(['Product print', 'Retail box', 'Manual', 'Master carton marks', 'Barcode / EAN']);
    expect(localTodayIso(new Date(2026, 10, 30))).toBe('2026-11-30');
  });
});

