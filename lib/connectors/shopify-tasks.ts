import { shipmentFromTask, toStoreTask } from './runtime';
import { shopifyTrackingInfo, type ShopifyTrackingInfo } from './shopify-tracking';

/**
 * What the Octopus Dropship Shopify app receives for one claimed "send tracking" task
 * (POST /api/internal/dropship/shopify/tasks/claim). The app calls Shopify `fulfillmentCreate` with exactly `tracking_info`
 * — it must not build its own — on the order's fulfillment orders assigned to our fulfillment service / location, then
 * reports the fulfilment GID to /tasks/result with the same task_id + lease_id.
 *
 * tracking_info is built ONLY by shopifyTrackingInfo(), from the same mapping the other store connectors use
 * (shipmentFromTask), so the white-label invariant (company 'Other', our WS- reference, our /t/ link) and its integration
 * test cover what the buyer sees. Explicit field list: internal ids (org, store order, connection), the carrier and the
 * warehouse order code never leave.
 */
export type ShopifyTaskRow = {
  id: string; action: 'send_tracking'; detail: Record<string, unknown> | null; attempts: number; store_order_id: string; org_id: string;
  channel: string; store_connection_id: string; external_order_id: string | null; external_order_name: string | null; order_number: string;
  lease_id: string; octopus_location_id: string | null; fulfillment_service_id: string | null;
};

export type ShopifyTrackingTask = {
  task_id: string;
  lease_id: string;
  action: 'send_tracking';
  attempts: number;
  order: { external_order_id: string | null; external_order_name: string | null };
  location_id: string | null;
  fulfillment_service_id: string | null;
  tracking_info: ShopifyTrackingInfo;
  notify_customer: boolean;
};

/** null = nothing to send yet (no tracking number and no /t/ link): the route fails the task instead of sending it. */
export function shopifyTrackingTask(row: ShopifyTaskRow, trackingCompany: string, origin: string | null): ShopifyTrackingTask | null {
  const shipment = shipmentFromTask(toStoreTask(row), trackingCompany, origin);
  if (!shipment.trackingNumbers.length && !shipment.trackingUrl) return null;
  return {
    task_id: row.id,
    lease_id: row.lease_id,
    action: 'send_tracking',
    attempts: row.attempts,
    order: { external_order_id: row.external_order_id, external_order_name: row.external_order_name },
    location_id: row.octopus_location_id,
    fulfillment_service_id: row.fulfillment_service_id,
    tracking_info: shopifyTrackingInfo(shipment),
    notify_customer: true,
  };
}
