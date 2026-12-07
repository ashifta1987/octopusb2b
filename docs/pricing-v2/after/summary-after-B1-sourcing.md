# B1 · Sourcing & Services After-State Summary (Pricing v2)

## Before → After Counts (Branch `feature/pricing-v2`, Staging M322–M337; Live Untouched at M309)
- **Coverage (22 rows):**
  - Before: `partial=8`, `missing=8`, `present but unverified=2`, `duplicate=2`, `conflicting=1`, `quote only=1`
  - After: `partial=15`, `missing=1` (`09b`), `present but unverified=2` (`05b`, `07b`), `duplicate=2` (`05c`, `06b`), `conflicting=1` (`01f`), `quote only=1` (`04b`)
  - Shifts: 7 `missing` rows (`01b`, `01c`, `01d`, `01e`, `02`, `03b`, `08`) moved to `partial` via typed schema, admin forms, Pricing Engine calculators, and DB tests (all `0` active commercial rates by design).
- **Wallet Readiness (9 rows):**
  - Before: `PARTIAL=6`, `MISSING=2` (`02`, `08`), `NOT APPLICABLE=1` (`03`)
  - After: `PARTIAL=6`, `MISSING=2` (`02`, `08`), `NOT APPLICABLE=1` (`03`)

## What Is Now Possible (Verified on Staging)
- **Wallet Gateway & Controls (M322–323, M335, M337):** `core_submit_rfq`, `core_request_service`, `create_dropship_product_request`, `create_dropship_sample_order`, and `pay_service_proforma` enforce `assert_wallet_debit_allowed()` (global emergency stop `billing_controls` + `wallet_enabled`), DB pre-insert idempotency, `NULL -> QUOTE_REQUIRED` (no zero fallback), and explicit `0 -> FREE` via `pay_event()`/`billable_events`.
- **Typed Rate Cards & Calculators (M327, M330–332, M337, UI1/UI3/UI4a/UI4b):** `service_rate_versions`, `service_rate_tiers`, `purchasing_commission_versions/tiers`, `tk_service_versions`, `commercial_rule_versions`, and `quotes`/`orders` cost/margin/commission columns are governed, editable under `/admin/pricing/rates/SRC|TK|PLATFORM` (all `SRC`/`TK` switches OFF), and drive Calculators B, C, E, L + quote loss-flag checks.
- **Billing Protections (M335, M337):** Lifetime RFQ trial allowance (`rfq_trial_usage` + duplicate review), RFQ credit-XOR-fee (`rfq_credit_balances`), `cancel_rfq()`/`decline_dropship_product_request()` -> `rfq_reverse_charge()`, `01/50`/`05/29`/`06/19` overlap keys (`charge_event_keys`), and capped `refund_event()` / `ds10_refund_cap()` are verified in DB suites.

## Still Missing, Blocked, or Unverified
- **Missing invoice & checkout wiring:** `core_submit_rfq`, `core_request_service`, `create_dropship_product_request`, and `create_dropship_sample_order` still emit zero `proforma_invoices` / `commercial_invoice` / `invoice_lines`; wallet-off leaves pending events without online/pay-later checkout; `02` commission and `03b` margin floor are not wired into `send_quote` / `QuoteForm` / `orders` / GL.
- **Missing runtime hooks & UIs:** `cancel_rfq` has no UI and `job_expire_quotes`/`respond_dropship_request_quote('decline')` do not reverse fees; `core_submit_rfq`/`core_request_service` ignore `priority_tier`, `rfq_complexity`, `line_count`, `per_manday_minor`, `location_tier`, `certificate_scope`, and `orders.sample_credit_minor`; `08` lacks `public.services` row & `REQUEST_TYPES`; `09b` lacks nullable `tk_trips.project_id` & booking flow; `04b` remains display-only.
- **Unresolved legacy defects & ODS Wallet UI:** Hardcoded fallbacks remain in `recompute_sell_prices`, `import/review` (broken `Admin > Wallets` link), `core_submit_rfq` expiry, and `tk_trip_estimate`/`tripPrice`; classic `TkPayFeeButton` still mints `randomUUID` per render; Shop drawers/`dropship/requests` omit wallet consent; `PV2-UI2` ODS Wallet E2E did not complete (`PV2-UI2-e2e-ods.log`), and DB tests `order-inspection-payment-gates.test.mjs` / `turnkey-t5.test.mjs` were not run in PV2.

## Top Remaining Gaps
1. Wire `invoice_lines` + online/pay-later checkout across RFQs, service requests, and Dropship samples.
2. Wire `send_quote`/`QuoteForm`/`orders`/`GL` for `02` purchasing commission & `03b` margin enforcement.
3. Wire `priority_tier`, `rfq_complexity`/`line_count`, `per_manday_minor`, `sample_credit_minor`, and `cancel_rfq`/expiry reversals.
4. Add `public.services`/`REQUEST_TYPES` for `08` media, nullable `tk_trips.project_id` for `09b` standalone Visit China, and credit-pack/trial admin & customer UIs.
5. Complete `PV2-UI2` ODS Wallet E2E verification, fix classic `TkPayFeeButton` `randomUUID`, remove hardcoded `import/review`/`recompute_sell_prices`/`/request/qc` overlaps, and run `order-inspection-payment-gates.test.mjs`.
