import type { InternalShipment } from './types';

/**
 * The tracking block a Shopify fulfilment sends: GraphQL `fulfillmentCreate(fulfillment: { trackingInfo })`.
 * Shopify fulfilment is not built yet; when it is, it MUST build trackingInfo here, so that the white-label invariant
 * test (tests/integration/whitelabel-tracking-invariant.test.ts) covers it.
 *
 * White-label invariant: no carrier reaches a Shopify buyer, and that holds only when ALL THREE of these are true:
 *   1. company = carrier_tracking_names.company_name = 'Other' (fix 6: the column is NOT NULL DEFAULT 'Other').
 *      With a real carrier name, Shopify links the number to that carrier's own site.
 *   2. number  = OUR reference (WS-…), never the carrier's number (migration 281). The number itself names the carrier.
 *   3. url     = OUR /t/<token> page. With 'Other' plus an explicit URL, our link is the one Shopify shows.
 */
export type ShopifyTrackingInfo = { company: string; number: string | null; numbers: string[]; url: string | null; urls: string[] };

export function shopifyTrackingInfo(s: InternalShipment): ShopifyTrackingInfo {
  const numbers = s.trackingNumbers.slice(0, 20);
  return {
    company: s.trackingCompany || 'Other',
    number: numbers[0] ?? null,
    numbers,
    url: s.trackingUrl,
    urls: s.trackingUrl ? numbers.map(() => s.trackingUrl as string) : [],
  };
}
