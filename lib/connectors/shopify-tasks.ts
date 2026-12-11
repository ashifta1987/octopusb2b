import { shipmentFromTask, toStoreTask } from './runtime';
import { shopifyTrackingInfo, type ShopifyTrackingInfo } from './shopify-tracking';

/**
 * What the Octopus Dropship Shopify app receives for one claimed tracking task
 * (POST /api/internal/dropship/shopify/tasks/claim, c1_shopify_task_claim — migrations 357 + 363).
 *
 *  · send_tracking   → the app calls Shopify `fulfillmentCreate` on order.external_order_id (the FulfillmentOrder GID for
 *                      orders that came in through a fulfilment request), with `lines` when given (matched to the
 *                      fulfilment order's line items by variant GID — never by SKU; null = the whole fulfilment order) and
 *                      exactly `tracking_info`. It reports the Fulfillment GID to /tasks/result with the same task_id + lease_id.
 *  · update_tracking → a reship shipped: the app calls `fulfillmentTrackingInfoUpdate` on `fulfillment_id` with `tracking_info`.
 *
 * tracking_info is built ONLY by shopifyTrackingInfo(), from the same mapping the other store connectors use
 * (shipmentFromTask), so the white-label invariant (company from carrier_tracking_names — 'Other' —, our WS- reference, our
 * /t/ link) and its integration test cover what the buyer sees. Explicit field list: internal ids (org, store order,
 * connection), the carrier and the warehouse order code never leave.
 *
 * notify_customer (364): the merchant's own choice per store (store_connections.notify_customer_on_fulfilment, default off),
 * already forced to false by the claim when site_settings says so or the database is staging — and forced to false here too
 * unless this deployment sets SHOPIFY_NOTIFY_CUSTOMER_ENABLED=true (env kill switch; unset = off, so staging stays off).
 */
export type ShopifyLine = { variant_gid: string; quantity: number };

export type ShopifyTaskRow = {
  id: string; action: 'send_tracking' | 'update_tracking'; detail: Record<string, unknown> | null; attempts: number; store_order_id: string; org_id: string;
  channel: string; store_connection_id: string; external_order_id: string | null; external_order_name: string | null; order_number: string;
  lease_id: string; octopus_location_id: string | null; fulfillment_service_id: string | null;
  /** 363: update_tracking only — the Fulfillment GID of the done send_tracking task */
  fulfillment_id?: string | null;
  /** 363: send_tracking only — the order's lines mapped back to this store's variant GIDs; null when any line has no link */
  lines?: ShopifyLine[] | null;
  /** 364: the store's notify_customer_on_fulfilment, already ANDed with site_settings / staging in the database */
  notify_customer?: boolean | null;
};

export type ShopifyTrackingTask = {
  task_id: string;
  lease_id: string;
  action: 'send_tracking' | 'update_tracking';
  attempts: number;
  order: { external_order_id: string | null; external_order_name: string | null };
  location_id: string | null;
  fulfillment_service_id: string | null;
  fulfillment_id: string | null;
  lines: ShopifyLine[] | null;
  tracking_info: ShopifyTrackingInfo;
  notify_customer: boolean;
};

const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/;
const FULFILLMENT_GID = /^gid:\/\/shopify\/Fulfillment\/\d{1,20}$/;

/** Only well-formed lines; anything else makes the whole list null (the app fulfils the whole fulfilment order). */
export function shopifyLines(raw: unknown): ShopifyLine[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: ShopifyLine[] = [];
  for (const l of raw) {
    const gid = (l as { variant_gid?: unknown })?.variant_gid;
    const qty = (l as { quantity?: unknown })?.quantity;
    if (typeof gid !== 'string' || !VARIANT_GID.test(gid) || !Number.isInteger(qty) || (qty as number) < 1) return null;
    out.push({ variant_gid: gid, quantity: qty as number });
  }
  return out;
}

/** Env kill switch: buyer emails only when this deployment explicitly sets SHOPIFY_NOTIFY_CUSTOMER_ENABLED=true. */
export function shopifyNotifyEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.SHOPIFY_NOTIFY_CUSTOMER_ENABLED === 'true';
}

/** null = nothing to send (no tracking number and no /t/ link, or an update without its fulfilment): the route fails the task. */
export function shopifyTrackingTask(row: ShopifyTaskRow, trackingCompany: string, origin: string | null, notifyAllowed = false): ShopifyTrackingTask | null {
  const shipment = shipmentFromTask(toStoreTask(row), trackingCompany, origin);
  if (!shipment.trackingNumbers.length && !shipment.trackingUrl) return null;
  const update = row.action === 'update_tracking';
  const fulfillmentId = typeof row.fulfillment_id === 'string' && FULFILLMENT_GID.test(row.fulfillment_id) ? row.fulfillment_id : null;
  if (update && !fulfillmentId) return null;
  return {
    task_id: row.id,
    lease_id: row.lease_id,
    action: update ? 'update_tracking' : 'send_tracking',
    attempts: row.attempts,
    order: { external_order_id: row.external_order_id, external_order_name: row.external_order_name },
    location_id: row.octopus_location_id,
    fulfillment_service_id: row.fulfillment_service_id,
    fulfillment_id: update ? fulfillmentId : null,
    lines: update ? null : shopifyLines(row.lines),
    tracking_info: shopifyTrackingInfo(shipment),
    notify_customer: notifyAllowed && row.notify_customer === true,
  };
}
