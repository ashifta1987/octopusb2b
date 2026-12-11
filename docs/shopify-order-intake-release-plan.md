# Shopify order intake — production release plan (DRAFT, not executed)

Status 11 Dec 2026: everything below is verified on **staging only**. No production migration has been applied. Production needs the owner's approval, and the owner runs `--live`.

## Branches / PRs (merge order)
| # | Repo | Branch | Base | Contents |
|---|---|---|---|---|
| 1 | octopusb2b | `fix/migration-renumber-351-353` | main | renumber main's 351→361, 352→356, 353→362 (applied nowhere; 351–353 are the 9 Nov live migrations) |
| 2 | octopusb2b | `feat/shopify-tracking-claim` (357) + `feat/shopify-tracking-wake` | main | tracking task claim/result for the Shopify app + wake job |
| 3 | octopusb2b | `feat/shopify-order-intake` (358, 359) | main | order intake RPCs/routes, store at insert, staging E2E script, this plan |
| 4 | octopusb2b | `fix/pv2-mandate-order-store` (360) | feature/pricing-v2 | pricing-v2 mandate per order store — ships WITH pricing-v2, after 358 |
| 5 | octopusb2b-shopify | `feat/order-intake-tracking` | feat/order-intake (or main) | adapter intake aligned + tracking runner + e2e test |

## Migration dependencies
- 357 and 358 have no schema dependency on each other; either order applies. Together:
  - 358 replaces `ds_order_channel_task` so store tasks carry the order's own store.
  - 357's claim uses `coalesce(t.store_connection_id, c1_active_connection(...))`, so with 358 a multi-store org's tracking goes to the right shop.
  - 358's cancellation RPC closes accept/reject_cancellation tasks; 357 claims only send_tracking.
  - Recommended order: 357 → 358 → 359. Staging has them in that order.
- 359 requires 358 (it replaces 358's RPC and adds a trigger).
- 360 requires 358 (guarded: it raises if `store_orders.store_connection_id` is missing) and pricing-v2's 338.
- 361 → 362 (362 needs 361's types). 356 is independent.
- None of 355–362 depends on 347–354 (fx/rate-approval) or on 355 (my-shipment-tracking).

## Pre-flight on live (owner, read-only)
1. `select name from _migrations where name >= '20261101000340' order by 1;` must show the nov9 351–353 (and 347–350). It must not show any `*_supplier_payables`, `*_rate_card_sync_runs` or `*_purchase_creates_lot` under any number, nor 356–362.
2. If pricing-v2 (310–339) is NOT on live, leave 360 out (it lives only on the pricing-v2 branch).
3. Backup: `node scripts/db-backup.mjs` (live procedure).

## Apply (owner, after approval)
From main after PRs 1–3 are merged: `node scripts/db-migrate.mjs --live --one-transaction`.

Pending will be 356, 357, 358, 359, 361, 362, plus any other main files live has not applied yet; check the list first. If 361/362 (supplier payables, purchase lots) are not meant for this release, release them separately.

Then:
- Deploy octopusb2b.
- Set `OCTOPUS_INTERNAL_CONNECT_SECRET` (≥32 random characters) and `SHOPIFY_APP_URL` in both Vercel projects. Use the same secret value, and never commit it.
- Deploy the adapter.
- Owner approves `shopify app deploy`, which registers the `fulfillment_orders/*` webhooks.

## Rollback
1. Kill switch, no deploy: turn `orders` off in `site_settings.dropship_features`. Intake then answers FEATURE_OFF, and the app rejects new fulfilment requests in Shopify with an explicit reason. Nothing is silently lost; existing orders continue.
2. App: redeploy the previous adapter build. The webhook subscriptions stay until the previous `shopify.app.toml` is deployed again.
3. Database, in reverse order, each with its down script:
   - 360 (if applied — it must go before 358),
   - 359,
   - 358 (drops `store_orders.store_connection_id` / `external_parent_order_id`; orders stay, the store link is lost),
   - 357,
   - and if needed 362 → 361 → 356.

   Every down script was verified on staging: `check-migration-roundtrip.mjs` gave an empty diff for 356, 358, 359, 360 and 361; for 361+362 together the schema fingerprint was identical.

## Staging evidence (11 Dec 2026)
See the PR descriptions and `docs/shopify-order-intake-report.md`. Summary:
- Mother DB tests: intake 42/42, pv2 mandate 8/8, pv2 suites 29/65/70, ds8 (pv2 version) 80/80, conn-s1 56/56, conn-s2b 24/24, self-ship 34/34.
- E2E with the adapter's real code and real HTTP against a local mother on the staging database: 8/8.
- The main-branch ds8 test shows 14 failures on staging. Cause: that version of the test lacks pricing-v2's mandate set-up. The pricing-v2 version passes 80/80.
