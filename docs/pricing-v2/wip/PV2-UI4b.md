# PV2-UI4b — Pricing v2 Calculators G–L UI, Embeds & Tests

**Worker:** PV2-UI4b  
**Branch:** `feature/pricing-v2`  
**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, or operating-expense literals in code, UI, docs, or tests. All G–L calculations execute server-side in PostgreSQL (`pricing_customer_quote`, `pricing_staff_quote`, `pricing_freeze_from_calculation`, `pricing_reaccept_quote_freeze`, `pricing_check_quote_loss_flag`).

---

## Summary of Changes

### 1. Calculators G–L Registry, Schemas, Validators & Server Enrichment
- **`lib/pricing/calculators-g-l.ts`:** Full G–L input field specs, explicit unit selectors (`WEIGHT_UNITS`: `g`/`kg`/`lb`/`oz`; `LENGTH_UNITS`: `cm`/`mm`/`m`/`in`/`ft`; `STORAGE_UNIT_OPTIONS`: `per_pallet_month`/`per_cbm_month`/`per_cbm_day`/`per_bin_day`), strict boundary/route/unit validators, RPC payload builders, `formatRouteRejectionMessage()`, and `UNKNOWN_COST_LABEL` (`'Unknown — cost not entered'`).
  - **G — Dropshipping (`pricing_calc_dropship`, dept `DS`):** Order/catalogue/retail/private-stock modes, product + variant, origin/destination ISO-2, plan, packed weight & dimensions with explicit units, quantity, parcels, packaging (`standard`/`protective`/`branded`), add-ons, and merchant retail profit view after optional merchant-entered expenses (`merchant_ad_spend_minor`, `merchant_platform_fee_minor`, `merchant_returns_allowance_minor`, `merchant_other_expense_minor`). Staff-only `unit_cost_minor` and `octopus_margin_*` stay strictly isolated from customers.
  - **H — Warehouse / 3PL (`pricing_calc_warehouse`, dept `3PL`):** Prospect pre-application `estimate` mode (`Estimated monthly cost`) and `invoice_preview` mode; inbound cartons/pallets, daily storage occupancy by lot with original lot age, age bands, free days, special storage class (`general`/`climate`/`dg`/`high_value`), owner reference, returns, materials, kitting, `days_in_month` factor, and monthly minimum top-up.
  - **I — Shipping & Freight (`pricing_calc_shipping`, dept `SHIP`):** Multi-parcel actual weight and dimensions with explicit units, carrier volumetric divisor & per-service step rounding, route validation rejecting invalid routes (`NO_VALID_ROUTE`, `INVALID_COUNTRY`, `RATE_DISABLED`, `MAX_WEIGHT_EXCEEDED`, `RESTRICTED_ITEM`), surcharges, cargo insurance, shipping documents (`ops_included` and `doc_*` evaluated server-side via Postgres), `self_ship` (`FCA` = Free), and **`INFORMATIONAL`** duty responsibility label (`Octopus never charges duty`). Staff-only `carrier_code`, `carrier_cost_minor`, `markup_bp` stripped from customers.
  - **J — Advertising & Shared Finance (`pricing_calc_ads_finance`, dept `ADS`):** Customer modes restricted to ad budget/valid clicks/remaining funds, FX conversion preview, and checkout/refundable balance (`provider_cost` & `partner_payout` modes and internal fields refused/stripped for customers; staff sees processor cost, FX spread, partner payout).
  - **K — Internal Profitability (`pricing_calc_profitability`, dept `WALLET`, `audience: 'staff'`):** Finance/Admin-only; `estimated` vs `actual` vs `department_report`; unknown or missing costs fail closed to `'Unknown — cost not entered'` (never zero/profit); flags loss-making calculations and links to `/admin/pricing/profitability`.
  - **L — Consolidated Quote Builder (`pricing_calc_consolidated_quote`, dept `SRC`):** Combines compatible product/service/expense/credit items under one `quote_ref`, displays §8 `overlap_flags`, single `assigned_division_code`, reconciled `deposits_paid_minor` / `excess_deposit_refund_minor`, split fulfilment indicator, `0` calculator usage fee, and freeze/accept controls wired to `pricing_freeze_from_calculation` and `pricing_reaccept_quote_freeze`.
- **`lib/pricing/calculators.ts`:** Targeted G–L integration marking `G–L` `buildStatus: 'built'` (marking G–L Built in both staff and customer directories) and adding `defaultUnit`, repeater `step`, and `staffOnly` select option support without modifying A–F.
- **`lib/pricing/calculator-gl-server.ts`:** Server-only enrichment for G merchant-entered expenses, I billable shipping docs (`pricingCustomerQuote` / `pricingStaffQuote` `event`), J remaining daily ad budget, L line categories & split fulfilment metadata, and reopened saved calculations.

### 2. Shell, Actions & Gating Updates
- **`components/pricing/calculator-shell.tsx` & `components/pricing/calculator-gl-results.tsx`:** Added non-money unit selectors, repeater booleans, decimal `step="any"`, `staffOnly` select option filtering, `effectiveRequiresQuote` (ensuring `UNSET` lines never display `'Free'`), specialized G–L result panels, and quote freeze/re-accept controls (`target_type` constrained to `pricing_quote_freezes_target_type_check` values).
- **`app/account/calculators/actions.ts`, `app/admin/pricing/calculators/actions.ts`, `app/admin/pricing/calculators/[code]/page.tsx`, `components/pricing/customer-calculator-panel.tsx`, `components/pricing/staff-calculator-panel.tsx`:** Added customer refusal for `J` internal modes, Finance/Admin enforcement on `K` (`requireProfitabilityStaff` + server action guard), `enrichCalculatorResultServerSide` / `enrichSavedCalculationSummary`, `freezeCustomerCalculationAction`, `reacceptCustomerCalculationAction`, and `reacceptStaffCalculationAction`.

### 3. Embedded Views (Classic + ODS, G–L Locations Only)
- **G Dropship & I Shipping:** `app/account/dropship/landed-cost/page.tsx` (also serves `/ods/account/dropship/landed-cost`), `app/account/dropship/catalogue/[id]/page.tsx` (also serves `/ods/account/dropship/catalogue/[id]`), `app/office/dropship/[id]/page.tsx`, `app/ods/office/dropship/[id]/page.tsx`.
- **H Warehouse (3PL):** `app/(store)/3pl/page.tsx`, `app/(store)/3pl/apply/page.tsx`, `app/ods/(site)/3pl/apply/page.tsx`, `app/ods/shop/warehouse/page.tsx`, `app/ods/(site)/services/[name]/page.tsx` (`name === 'warehouse'`), `app/office/warehouse/invoices/page.tsx`, `app/ods/office/warehouse/invoices/page.tsx`.
- **I Shipping:** `app/office/shipping/b2b-shipments/page.tsx`, `app/ods/office/shipping/b2b-shipments/page.tsx`, `app/office/shipping/rates/page.tsx`, `app/ods/office/shipping/rates/page.tsx`.
- **J Ads & Shared Finance:** `app/admin/ads/page.tsx`, `app/ods/admin/ads/page.tsx`, `app/admin/currency/page.tsx`, `app/ods/admin/currency/page.tsx`.
- **K Internal Profitability (Finance/Admin only + loss flag + `/admin/pricing/profitability` link):** `components/pricing/staff-order-profitability-embed.tsx`, embedded on `app/office/orders/[id]/page.tsx`, `app/ods/office/orders/[id]/page.tsx`, `app/ods/office/rfqs/[id]/page.tsx`, `app/office/dropship/[id]/page.tsx`, `app/ods/office/dropship/[id]/page.tsx`.

---

## Verification & Evidence
Logs under `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- `PV2-UI4b-tsc.log` — `npx tsc --noEmit -p .` (`0` errors)
- `PV2-UI4b-eslint.log` — `npx eslint` on all 35 created/touched files (`0` errors, `0` warnings)
- `PV2-UI4b-vitest.log` — `npx vitest run` (`147` files / `1487` tests passed, including `tests/unit/pv2-calculators-gl.test.ts` `10/10` and `tests/unit/pv2-calculators.test.ts` `8/8`)
- `PV2-UI4b-build.log` — `pnpm build` passed cleanly (`660/660` static/PPR routes)
- `PV2-UI4b-e2e-classic.log` — `E2E_BASE_URL=http://localhost:3700 npx playwright test tests/e2e/pv2-calculators-gl.spec.ts --workers=1 --reporter=line` (`3 passed`, Classic shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA)
- `PV2-UI4b-e2e-ods.log` — `E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3700 npx playwright test tests/e2e/pv2-calculators-gl.spec.ts --workers=1 --reporter=line` (`3 passed`, ODS shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA)
- Staging hygiene verified after all runs: `10/10` department switches `OFF`, `0` leftover `E2E Buyer gl%` orgs, `0` active/published `e2e-pv2-gl-%` transient rate rows.

## Notes / Follow-ups Observed
- **Pre-existing M330 trigger vs `purgeTestOrgs`:** `pricing_calculations.org_id` uses `ON DELETE SET NULL` while `trg_guard_pricing_calculations` (`BEFORE UPDATE OR DELETE`) rejects all `UPDATE`s with `PRICING_CALCULATION_IMMUTABLE`, so `purgeTestOrgs` cannot delete any `organizations` row that has persisted `pricing_calculations` rows. Left untouched (NO DDL); `pv2-calculators-gl.spec.ts` exercises customer persist + freeze/re-accept inside a rolled-back DB transaction and runs browser save/reopen/freeze/accept via staff without an `org_id` so synthetic orgs purge cleanly.
- **UI3 E2E spec assertion:** `tests/e2e/pv2-calculators.spec.ts` line 443 (`toContainText('G–L pending')`) was left untouched (owned by UI3) and should be updated to `'Built'` now that G–L are built.
