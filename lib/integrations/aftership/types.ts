/**
 * AfterShip (tracking AGGREGATOR) — types. Deliberately NOT a CarrierCode and NOT a CarrierAdapter: everything in
 * lib/carriers resolves against wh_shipments (Warehouse OS). AfterShip feeds the dropship/B2B `shipments` table through
 * system_record_tracking(). API facts verified against AfterShip's documentation on 3 Dec 2026:
 *   - Tracking API version 2026-07, base https://api.aftership.com/tracking/2026-07, auth header `as-api-key`
 *   - POST /trackings with a FLAT body { tracking_number, slug? } (slug optional: AfterShip auto-detects)
 *   - GET /trackings/{id} reads one tracking; envelope { meta: { code, message }, data }
 *   - 4003 = "Tracking already exists" (a retry after a create that actually succeeded)
 *   - rate limit 5 requests/second; there is NO sandbox host
 *   - webhooks: header `aftership-hmac-sha256` = base64(HMAC-SHA256(raw body, webhook secret))
 */

/** The only statuses system_record_tracking() / the shipment_status enum understand (lowercase). */
export type TrackingStatus = 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception' | 'returned' | 'info';

/** One normalised checkpoint, ready for system_record_tracking(). */
export type AfterShipEvent = {
  providerEventId: string;
  trackingNo: string;
  status: TrackingStatus;
  description: string | null;
  location: string | null;
  occurredAt: string;
};

export type AfterShipTracking = { id: string; trackingNo: string; slug: string | null; events: AfterShipEvent[] };

export type AfterShipErrorCode = 'NOT_CONFIGURED' | 'SANDBOX' | 'RATE_LIMITED' | 'UNREACHABLE' | 'REFUSED' | 'NOT_FOUND';

/** RATE_LIMITED and UNREACHABLE are retryable on the next run; REFUSED and NOT_FOUND are logged and skipped. */
export class AfterShipError extends Error {
  constructor(public readonly code: AfterShipErrorCode, message: string, public readonly httpStatus?: number) {
    super(message);
    this.name = 'AfterShipError';
  }
  get retryable() {
    return this.code === 'RATE_LIMITED' || this.code === 'UNREACHABLE';
  }
}

/** One outbound call, for the caller's integration_logs row (no key, no body: only hashes). */
export type AfterShipCall = { endpoint: string; status: number; durationMs: number; request?: unknown; response?: unknown };
