# B1 · Sourcing & Services Baseline Summary (Pricing v2)

## What Exists Today
- **Flat Request Catalogue (`services` + `service_prices`):** `Admin > Services & charges` (`app/admin/services/page.tsx`) edits active flags, units, and effective-dated USD/CNY prices for `rfq`, `sample`, `qc`, `factory_audit`, `certification`, and `dropship_request`. Staging has positive rows on those 5 Sourcing codes (`wallet_enabled=true`, `1` seed `rfq_fees` journal, `0` non-seed service charges); **live currently has zero-valued rows on all 8 codes and `wallet_enabled=false`**.
- **RFQ & Service Request Flows:** `core_submit_rfq` and `core_request_service` (`20261101000275`) charge `wallet_charge` (`rfq_fees` / `service_fees`) when `wallet_enabled=true` and `fee>0`. Rejecting a wallet-paid `service_request` auto-refunds via `transition_service_request` (`service_fees -> wallet:<org>`).
- **Catalog Resale Markup:** Bulk import (`recompute_sell_prices` in `20261101000152`, `set_product_pricing`) computes `price_tiers` from `product_costs` using `products.markup_pct` or `pricing.default_markup_pct` (`346` staging products in `markup` mode, `53` `product_costs` rows).
- **Visit China (Turnkey):** `tk_services` (`visit_china`, `visa_letter`, `car_driver`, `airport_pickup`, `hotel_help`) feeds `tk_trip_estimate` and `lib/turnkey/format.ts:tripPrice`, freezing estimates on `tk_trips` (`0` staging rows). Staff set exact fees via `tk_propose_trip_fee` -> `tk_issue_project_proforma` (UAE VAT + AR journal) -> `pay_service_proforma` (wallet/bank transfer).
- **Sourcing Order Built-in QC:** `save_order_qc_report` / `issue_order_qc_report` gate balance/shipment free of charge.

## What Is Missing
- **01 RFQ options:** No RFQ credit balance/deduction (`01b`), no free trial allowance (`01c`), no priority tier (`01d`), and no standard vs special/multi-line fee rule (`01e`). No RFQ fee reversal exists on expiry/rejection.
- **02 Purchasing commission:** Completely absent across `quotes`, `orders`, `service_prices`, `invoice_lines`, and ledger streams.
- **03 Sourcing quote resale margin:** `quotes` and `orders` store only buyer `unit_price_cents` with no `supplier_cost_cents`, markup, or margin floor enforcement; `customer_limits.min_margin_pct` and `manager_limits.min_margin_pct` (`0` staging rows) are ignored by `send_quote`.
- **04 Sample checkout & credit:** `quotes.sample_price_cents` (`0` staging rows) is display-only with no order/pay button; flat `service_prices` `sample` ignores qty/freight and never credits bulk orders; Dropship sample (`create_dropship_sample_order`) issues no `OCT-` invoice.
- **08 Media & 09 Standalone Visit China:** No billable `media` service or photography/video flow exists (`product_media` is asset storage only); Visit China requires an open `tk_client_projects` row and is unavailable to Sourcing buyers.

## Top Risks & Gaps
- **Hardcoded numbers:**
  - `20261101000275:55` (RFQ expiry `<DAYS>`); `20261101000060:386` (quote validity `<DAYS>` fallback); `20261101000272:759` (deposit `<PCT>` fallback).
  - `20261101000152:181-182`, `app/admin/import/review/page.tsx:40`, `app/ods/admin/import/review/page.tsx:42,47` (default markup `<PCT>` fallback); `app/admin/import/actions.ts:134` (markup max `<PCT>`).
  - `20261101000237:560-575,1407,1413` & `lib/turnkey/format.ts:357,366-370` (Visit China max `<DAYS>`, `<QTY_CAP>` travellers/pickups, `<AMOUNT>` fee cap, `<MULTIPLIER>x` admin gate).
  - `components/store/request-schema.ts:50`, `app/shop/actions.ts:145`, `20261101000314:1210` (sample max `<QTY_CAP>`); `20261101000314:974` (refund approval `<THRESHOLD>`).
- **Zero fallbacks (NULL treated as 0):** `core_submit_rfq` (`20261101000275:39`), `core_request_service` (`20261101000275:133`), `create_dropship_product_request` (`20261101000214:963`), and `tk_trip_estimate` (`20261101000237:581,602-604`) use `coalesce(..., 0)`, silently treating UNSET prices as free.
- **Broken/ignored settings & UX gaps:** `app/admin/import/review/page.tsx:75` sends admins to `Admin > Wallets & payments` for `pricing.default_markup_pct`, which omits it (`app/admin/wallet/page.tsx:18-24`). Adding a new service via `createService` is ignored by Request Center (`REQUEST_TYPES` hardcoded in `request-schema.ts:6`). When `wallet_enabled=false`, `core_submit_rfq` skips charging silently and `core_request_service` leaves uninvoiced `'requested'` rows. `core_submit_rfq` lacks DB idempotency on `rfqs` for `/request/sourcing` & `/api/v1/rfqs`. Classic `TkPayFeeButton` (`app/account/turnkey/[code]/page.tsx:407`) mints a new `crypto.randomUUID()` per render. Paid `tk_trips` block cancellation (`FEE_PAID_LOCKED`).
- **Overlaps & duplicates:** `01/50` (`create_dropship_product_request` writes `rfqs` under `SRC` while billing `dropship_request` in USD); `05/06/18/19/29` (`/request/qc` includes `'Factory audit'`, Turnkey duplicates `factory_audit` & `pre_shipment_inspection` in `tk_services`, order QC is separate, 3PL counting uses `wh_counts`); `04` has three disconnected sample flows.

## What a Pricing Engine Would Need
- Single typed rate card & status enum (`UNSET` fails closed, never zero) supporting flat, tiered, percentage, per-unit/day/traveller, allowance/credit balances, and priority surcharges.
- Mandatory proforma + tax invoice (`invoice_lines`) + unified checkout (wallet, hold, card, pay-later) across RFQs, service requests, sample orders, and Visit China (decoupled from Turnkey projects), plus atomic idempotent request creation and symmetrical refund/credit-note reversals.

## Verification & Blocked Checks
- **Verified in session:** Staging & live read-only schema/count queries via `rq.cjs`; Vitest pure unit suites passed (`77` tests across `8` files: `sourcing`, `ods-office-rfqs`, `turnkey-t6`, `turnkey-t7`, `src002-sourcing-protection`, `bug1-rfq-target-price`, `bug5-request-dates`, `ods-shop-services`).
- **Unverified / blocked by read-only baseline:** DB integration suites (`supabase/tests/turnkey-t6.test.mjs`, `sec0a-w4-refunds-samples.test.mjs`, `order-inspection-payment-gates.test.mjs`, `ds-open-access.test.mjs`) and E2E traces were NOT executed to preserve zero DB/file writes; `service_requests` (`qc`, `sample`, `factory_audit`, `certification`) and `tk_trips` have `0` staging rows, and live DB has `wallet_enabled=false` and zero active `service_prices`.
