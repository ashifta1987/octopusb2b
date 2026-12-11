# Shopify fulfilment tracking (octopusb2b side)

Branch `feat/shopify-fulfilment-tracking` = `feat/shopify-order-intake` (358/359) + merges of `feat/shopify-tracking-claim`
(357) and `feat/shopify-tracking-wake`, plus migration 363. Nothing here is applied anywhere: 357/358/359 are on staging
only; 363 is applied by nobody yet (its DB test applies it inside a rolled-back transaction).

## Flow (existing pieces reused, nothing duplicated)

1. **Accept** — the Shopify app forwards a fulfilment request → `POST /api/internal/dropship/shopify/fulfillment-request`
   → `ds_shopify_fulfillment_request` → existing `ds_order_intake` (wallet charge, stock). `store_orders.external_order_id`
   = FulfillmentOrder GID, `store_orders.store_connection_id` = that store (set at INSERT, 359).
2. **Ship (warehouse)** — every parcel handed over: `closeDispatchAction` → `wh_dispatch_close`, `freightDispatchAction` →
   `wh_freight_dispatch`, or `releaseCollectionAction` → `wh_collection_release`; all end in `wh_order_maybe_ship`, which
   marks `wh_orders.status = 'shipped'` and mints the `/t/` token.
3. **Task** — trigger `trg_c1_wh_order_shipped` (296) → `ds_order_channel_task(so, org, 'shopify', 'send_tracking', {tracking_numbers:
   our WS- codes, tracking_token, carrier, shipped_at})`. 358 puts the task on the order's OWN `store_connection_id`; 363 makes
   it a no-op for a cancelled Shopify order.
4. **Wake** — the three actions above call `wakeShopifyTrackingAfterShipping(orders_shipped)` in `after()` → `POST
   {SHOPIFY_APP_URL}/api/internal/tracking/run` (Bearer `OCTOPUS_INTERNAL_CONNECT_SECRET`). Safety net: cron
   `/api/cron/dropship-tracking-wake`, `15 4 * * *` in `vercel.json` (change the schedule there).
5. **Claim** — `POST /api/internal/dropship/shopify/tasks/claim {shop_domain}` → `c1_shopify_task_claim` (357, extended by
   363) → `shopifyTrackingTask()` builds the payload:
   `{ task_id, lease_id, action, attempts, order: {external_order_id (FO GID), external_order_name}, location_id,
   fulfillment_service_id, fulfillment_id, lines: [{variant_gid, quantity}] | null, tracking_info: {company, number,
   numbers, url, urls}, notify_customer: false }`. `tracking_info` comes only from `shopifyTrackingInfo()` (white-label:
   company from `carrier_tracking_names` = `Other`, our WS- reference, our `/t/` link).
6. **Shopify** (the app) — `fulfillmentCreate` / `fulfillmentTrackingInfoUpdate`.
7. **Result** — `POST /api/internal/dropship/shopify/tasks/result` → `c1_shopify_task_result` (357, unchanged): ok stores the
   Fulfillment GID in `external_ref` (idempotent), failure backs off under the current lease only.

## Migration 363 (`20261101000363_shopify_fulfilment_tracking.sql`, function-only)

- `ds_order_channel_task`: 358 body + no `send_tracking` / `update_tracking` for a cancelled Shopify order.
- `c1_shopify_task_claim` (dropped and re-created; same signature, two more output columns):
  - closes waiting tracking tasks of cancelled orders of that shop as `not_needed` (`ORDER_CANCELLED`), never hands them out;
  - `lines`: the store order's items mapped back to THIS store's `dropship_variant_links.variant_gid` (no SKU); null if any
    line has no link;
  - `update_tracking` (reship, `detail.reship_store_order_id`): claimable once the reship's warehouse order shipped AND the
    original `send_tracking` is done; `detail` is resolved like the shipped trigger (reship's WS- codes, its `/t/` token)
    and `fulfillment_id` = the original task's `external_ref`. Other `update_tracking` shapes (partner-shipped, 248) stay
    unclaimed, as before.
- Down: `supabase/migrations/down/20261101000363_shopify_fulfilment_tracking.down.sql` (restores 357's claim and 358's
  `ds_order_channel_task`).
- Number: 360/361/362 are taken by other branches (`fix/pv2-mandate-order-store`, `fix/migration-renumber-351-353`).

## Tests

- Unit: `tests/unit/shopify-tracking-tasks.test.ts`, `tests/unit/dropship-tracking-wake.test.ts`.
- Staging DB (one rolled-back transaction, lock_timeout 3s, statement_timeout 60s):
  `node supabase/tests/shopify-fulfilment-tracking.test.mjs` — accept in two stores of one org → simulated shipment
  through `wh_order_maybe_ship` → task on the right store → claim (FO GID, lines, references) → result done → store 2 →
  reship update → cancellation (no tracking task; pre-existing one closed, never claimed).
- Integration (staging, rolled back): `tests/integration/shopify-tracking-tasks.test.ts`,
  `tests/integration/whitelabel-tracking-invariant.test.ts`.

## Open points

- `notify_customer` is false: there is no per-merchant "email the buyer" setting yet.
- Partner-shipped `update_tracking` tasks (248) carry the carrier's own number and are not sent to Shopify.
- A reship whose original `send_tracking` failed permanently gets no update (no fulfilment to update).
