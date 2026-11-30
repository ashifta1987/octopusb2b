import { describe, expect, it } from 'vitest';
import { formatRfqTargetPrice, RFQ_TARGET_PRICE_HINT } from '@/app/ods/account/requests/_lib/request-logic';

describe('BUG-1 · RFQ indicative target unit price formatting', () => {
  it('exposes the exact indicative price disclaimer', () => {
    expect(RFQ_TARGET_PRICE_HINT).toBe("Indicative only — the supplier's quote sets the final price.");
  });

  it('formats minor unit target price cleanly and falls back to "Not set" when missing', () => {
    expect(formatRfqTargetPrice(250, 'USD')).toBe('US$ 2.50');
    expect(formatRfqTargetPrice(1425, 'AED')).toBe('AED 14.25');
    expect(formatRfqTargetPrice(0, 'USD')).toBe('US$ 0.00');
    expect(formatRfqTargetPrice(null, 'USD')).toBe('Not set');
    expect(formatRfqTargetPrice(undefined, 'USD')).toBe('Not set');
  });
});
