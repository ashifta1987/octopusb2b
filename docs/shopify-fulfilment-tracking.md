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
   {SHOPIFY_APP_URL}/api/internal/tracking/run` (Bearer `OCTOPUS_INTERNAL_CONNECT_SECRET`); a successful wake is recorded
   (`c1_shopify_tracking_wake_note('event')`, 364). Recovery (364): pg_cron `octopus-shopify-tracking-recovery` every 15 min.
   Daily safety net: Vercel cron `/api/cron/dropship-tracking-wake`, `15 4 * * *` in `vercel.json`. See "Recovery" below.
5. **Claim** — `POST /api/internal/dropship/shopify/tasks/claim {shop_domain}` → `c1_shopify_task_claim` (357, extended by
   363) → `shopifyTrackingTask()` builds the payload:
   `{ task_id, lease_id, action, attempts, order: {external_order_id (FO GID), external_order_name}, location_id,
   fulfillment_service_id, fulfillment_id, lines: [{variant_gid, quantity}] | null, tracking_info: {company, number,
   numbers, url, urls}, notify_customer }` (364: the store's setting, see "Buyer notification" below). `tracking_info` comes only from `shopifyTrackingInfo()` (white-label:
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

- Partner-shipped `update_tracking` tasks (248) carry the carrier's own number and are not sent to Shopify.
- A reship whose original `send_tracking` failed permanently gets no update (no fulfilment to update).

## Migration 364 (`20261101000364_shopify_tracking_recovery_notify.sql`) — recovery wake, back-off cap, buyer notification

Number: 360–363 are taken (other branches / 363 above). Down: `supabase/migrations/down/20261101000364_shopify_tracking_recovery_notify.down.sql`.

### Recovery (every 15 minutes)

Vercel crons in this project are daily, so the frequent check runs like every other frequent job here (connector sync,
AfterShip, carrier poll): **pg_cron → SQL function → pg_net → the app's cron route**.

1. pg_cron `octopus-shopify-tracking-recovery` (`*/15 * * * *`) → `job_shopify_tracking_recovery()`.
2. The job closes exhausted tasks (below), then returns `0` (no HTTP call) unless `c1_shopify_tracking_claimable()` finds a
   claimable `send_tracking` / `update_tracking` task. That function is the claim's own predicate — the claim selects from
   it — so "claimable" cannot drift from what the claim hands out.
3. Rate limit, on the single locked row `dropship_app_wakes(kind='shopify_tracking')` (one per environment = per database):
   skip if ANY wake (event, recovery, daily cron) was recorded in the last **10 min**, or the last recovery wake was less than
   **14 min** ago (at most one recovery wake per 15-minute window; overlapping runs serialise on the row lock).
4. Otherwise `net.http_get({octopus_app_url}/api/cron/dropship-tracking-wake?source=recovery, Bearer {octopus_cron_secret})`
   and the wake is recorded. The route (`runTrackingWake`) wakes the Shopify app with its existing env.
5. The immediate event path is unchanged and records each successful wake, so the job stays quiet right after a shipment.

**Daily Vercel cron — kept** as an independent safety net: it does not depend on pg_cron / pg_net / vault (a different
failure domain — e.g. vault secrets missing makes the job return `null`), costs one request a day, and is now gated the same
way (no wake when nothing is claimable, none within 10 min of another wake). Before 364 is applied the route falls back to
the old unconditional wake, so the code can ship first.

Vault (names only; both ALREADY exist for the other pg_net jobs — nothing new): `octopus_app_url`, `octopus_cron_secret`
(= the app's `CRON_SECRET`). The Shopify app URL / secret stay in the app env (`SHOPIFY_APP_URL`,
`OCTOPUS_INTERNAL_CONNECT_SECRET`), never in vault.

### Back-off and attempt cap (claim)

- The claim honours `next_attempt_at` (357/363, re-checked on the locked row).
- Lease = retry delay for a worker that never reports: **10, 20, 40, 80, 160, 320, then 360 min** (doubles per attempt).
- A reported failure still goes through `c1_task_done`: 2, 4, 8 … min (max 6 h), `failed` after 8.
- **Max 8 attempts**: a task with 8 claims is never handed out again; once its last lease ran out without a result it is
  closed as `failed` (`MAX_ATTEMPTS`, audited `channel_task.failed`) by the claim and by the recovery job. Staff Retry as before.

### Buyer notification (`notify_customer`)

- `store_connections.notify_customer_on_fulfilment boolean NOT NULL DEFAULT false` (additive).
- Merchant: Integrations page → card "Shipping emails to your buyers" (one switch per connected Shopify store).
  `ds_store_notify_settings()` / `ds_store_notify_set(id, on)`: own organisation only (another org's store → `NOT_FOUND`),
  setup role (owner / manager; support → `ROLE_FORBIDDEN`), `stores` feature, Shopify only, audited.
- Claim: `notify_customer = column AND c1_shopify_notify_allowed()` — false when `site_settings.shopify_notify_customer` is
  `false` or `app_environment = 'staging'`.
- Claim route: additionally false unless env **`SHOPIFY_NOTIFY_CUSTOMER_ENABLED=true`** (unset = off; set it only on live).

### Tests (364)

- Unit: `tests/unit/shopify-notify-customer.test.ts`, `tests/unit/shopify-tracking-recovery.test.ts`,
  `tests/unit/store-notify-action.test.ts` (+ `dropship-tracking-wake.test.ts`).
- DB (one rolled-back transaction; applies 363 if missing and 364 inside it):
  `DB_ENV=<env> node supabase/tests/shopify-tracking-recovery.test.mjs`.
