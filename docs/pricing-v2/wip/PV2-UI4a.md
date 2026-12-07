# PV2-UI4a — Revenue Leakage, Profitability & OpEx, and Department Typed Rate Forms

**Worker:** PV2-UI4a  
**Branch:** `feature/pricing-v2`  
**Commercial-Value Rule:** Zero commercial values, percentages, thresholds, or operating-expense figures anywhere in code, docs, tests, or logs. All rate and OpEx inputs start empty (`UNSET / NULL`) and every table remains empty at rest.

---

## Summary of Changes

### 1. Guards & Pure Helpers (`lib/pricing/`)
- `lib/pricing/guard.ts`: Added `requireLeakageStaff`, `requireLeakageAction`, `requireProfitabilityStaff`, and `requireProfitabilityAction` reusing `requirePricingStaff` / `requirePricingAction` and enforcing DB RPC authorization (`pricing:view` / `finance:view` / `is_admin` for leakage; Finance/Admin only for profitability & `operating_expenses`).
- `lib/pricing/leakage.ts`: Pure types, all 11 leakage detector descriptors (`LEAKAGE_DETECTOR_KINDS` / `LEAKAGE_DETECTOR_META`), distinct 3-group exclusion classification (`groupCheckedExclusions` separating `Legitimately FREE`, `Approved credit`, and `Contractual inclusion`), evidence link mapping, and refund cap bypass labels (`refundBypassLabel`). Zero commercial amounts.
- `lib/pricing/profitability.ts`: Fail-closed display helpers (`formatProfitMetric`, `formatContributionMargin`, `formatBreakEvenSales`, `formatRequiredDailyOrders`) returning `'Unknown — cost not entered'` whenever the RPC returns `null`, `'unknown'`, or `'cost source missing'` (never `0` or an inferred profit); currency exponent support; and `parseOpexDraftEntries` enforcing `INTERNAL_COST`, `customer_visible = false`, non-negative integer minor units, and blank = unknown (`null`).
- `lib/pricing/rate-forms.ts`: Schema-driven typed descriptors across all **26 governed rate tables** (excluding `operating_expenses`), derived from `pricing_governed_tables`, `information_schema.columns`, `pg_constraint`, `pricing_valid_unit` (41 unit codes), `pricing_valid_rounding` (5 rounding codes), and `pricing_storage_unit_label` (`per_pallet_month`, `per_cbm_month`, `per_cbm_day`, `per_bin_day`). Includes `deriveRateStatusChips`, `analyzeRateVersionMissingRates`, `parseRateFormPayload`, `validateServiceRateTiers`, `validatePurchasingCommissionTiers`, and value-free `buildEmptyCsvTemplate`.

### 2. Server Actions
- `app/admin/pricing/report-actions.ts`: `runRevenueLeakageScanAction`, `dismissRevenueLeakageFindingAction`, `checkQuoteLossFlagAction`, and governed `operating_expenses` lifecycle actions (`createOpexDraftAction`, `updateOpexDraftAction`, `copyOpexVersionAction`, `submitOpexVersionAction`, `approveOpexVersionAction`, `rejectOpexVersionAction`, `withdrawOpexVersionAction`, `activateOpexVersionAction`, `cancelOpexVersionAction`).
- `app/admin/pricing/rate-actions.ts`: `createTypedRateDraftAction`, `updateTypedRateDraftAction`, `copyTypedRateVersionAction`, `submitTypedRateVersionAction`, `bulkCreateRateDraftsAction` (`pricing_bulk_create_drafts`), and `saveRateTiersAction` (`pricing_set_rate_tiers`).

### 3. Screens (Both Classic & ODS Trees, Enterprise Navy/White, Responsive 1440px & 390px, Accessible)
- **Revenue Leakage Control (`/admin/pricing/leakage` + `/ods/admin/pricing/leakage`):**
  - `components/pricing/leakage-client.tsx`, `app/admin/pricing/leakage/page.tsx`, `app/ods/admin/pricing/leakage/page.tsx`
  - 11 clickable detector summary tiles (`revenue_leakage_summary`), manual scan trigger (`run_revenue_leakage_scan`), run history (`list_revenue_leakage_runs`), multi-filter findings table (`list_revenue_leakage_findings` by kind/department/date/status/run), finding detail with evidence references and distinctly grouped exclusions (`Legitimately FREE` / `Approved credit` / `Contractual inclusion`), audited dismissal with reason >= 5 chars (`dismiss_revenue_leakage_finding`), `'Existing zero rows reported as review — never auto-converted'` notice, zero amounts, and live 14-path `pricing_refund_cap_audit()` table.
- **Profitability & Operating Expenses (`/admin/pricing/profitability` + `/ods/admin/pricing/profitability`):**
  - `components/pricing/profitability-client.tsx`, `app/admin/pricing/profitability/page.tsx`, `app/ods/admin/pricing/profitability/page.tsx`
  - Finance/Admin only.
  - Report view from `pricing_profitability_report` with date range + department/cost-centre/currency scope selector; separated actual vs estimated variable costs; fail-closed `'Unknown — cost not entered'` rendering; daily/monthly contribution, department/cost-centre/customer/product/shipping-lane breakdowns; missing cost sources; loss-making quote flags + on-demand `pricing_check_quote_loss_flag` evaluator.
  - Operating expenses governance workbench for `operating_expenses`: list, create draft (empty amount = unknown), edit, submit, 2-person approve/schedule/activate/reject/withdraw/cancel, and deep link to `/admin/pricing/versions?table=operating_expenses`.
- **Department Typed Rate Forms (`/admin/pricing/rates` + `/admin/pricing/rates/[department]` + `/ods/...`):**
  - `components/pricing/department-rates-client.tsx`, `app/admin/pricing/rates/page.tsx`, `app/admin/pricing/rates/[department]/page.tsx`, ODS re-exports
  - Department tabs (`SRC`, `MMB`, `POOL`, `TK`, `3PL`, `SHIP`, `DS`, `ADS`, `SAAS`, `WALLET`, `PLATFORM`) covering all 26 governed rate tables; prominent unit callouts (3PL monthly pallet/CBM vs daily bin, carton vs pallet receiving, Dropship daily `per_cbm_day`) and status chips (`UNSET`, `FREE (0)`, `FIXED`, `USAGE`, `PERCENTAGE`, `TIERED`, `QUOTE_REQUIRED`, `DISABLED`, `INCLUDED`, `PASS_THROUGH`, `INTERNAL_COST`); missing-rate warnings; empty-by-default draft creation, typed edit, bulk draft import (`pricing_bulk_create_drafts` with row-numbered validation errors; drafts only), tiers editor (`pricing_set_rate_tiers` for `service_rate_tiers` & `purchasing_commission_tiers`), copy, submit, and links to UI1 version governance (`/admin/pricing/versions`) for approve/schedule/publish/rollback.
  - `INTERNAL_COST` fields remain strictly staff-only (`published = false`, `customer_visible = false`) and isolated from customer routes/bundles.

### 4. Pricing Hub, Nav & Existing Screen Deep Links (Surgical)
- `components/pricing/pricing-nav.tsx`, `lib/pricing/metadata.ts`, `app/ods/office/_lib/nav.ts`: Added Leakage, Profitability & OpEx, and Department Rate Forms into Pricing sub-nav, Pricing hub links, and ODS search keywords while preserving UI1 + Calculators links.
- Added `'Typed rate versions'` link on all 8 existing screens (both Classic and ODS):
  - Services & charges (`app/admin/services/page.tsx`) → `/admin/pricing/rates/SRC`
  - Fees and plans (`app/office/warehouse/fees/page.tsx`, `app/ods/office/dropship/_components/fees-screen.tsx`) → `/admin/pricing/rates/DS`
  - Client rates (3PL) (`app/office/warehouse/rates/page.tsx`, `app/ods/office/warehouse/rates/page.tsx`) → `/admin/pricing/rates/3PL`
  - Shipping rates (`app/office/shipping/rates/page.tsx`, `app/ods/office/dropship/_components/rates-screen.tsx`) → `/admin/pricing/rates/SHIP`
  - Payment settings (`app/admin/settings/payment/page.tsx`, `app/ods/admin/settings/payment/page.tsx`) → `/admin/pricing/rates/WALLET?table=processor_cost_versions`
  - Wallets (`app/admin/wallet/page.tsx`, `app/ods/admin/wallet/_components/wallet-screen.tsx`) → `/admin/pricing/rates/WALLET`
  - Turnkey fees (`app/admin/turnkey/page.tsx`, `app/admin/turnkey/settings/page.tsx`, `app/ods/admin/turnkey/_components/overview-view.tsx`, `app/ods/admin/turnkey/_components/settings-view.tsx`) → `/admin/pricing/rates/TK`
  - Advertising (`app/admin/ads/page.tsx`, `app/ods/admin/ads/_components/ads-screen.tsx`) → `/admin/pricing/rates/ADS`

---

## Database Finding Observed (No DDL Applied)
- In `public._pricing_apply_payload(p_table text, p_id uuid, p_payload jsonb)` (M327), the `effective_timezone` validation query references `($1 ->> 'effective_timezone')` outside `EXECUTE`, where `$1` resolves to `p_table text` instead of `p_payload jsonb`, raising `operator does not exist: text ->> unknown` whenever `effective_timezone` is included in a draft payload.
- UI mitigation without DDL: draft payloads omit `effective_timezone` (letting the column default to `'UTC'`, while local timestamps still convert accurately via `zonedDateTimeToUtcIso`) and pass `p_effective_timezone` directly to `pricing_approve_version` / `pricing_schedule_version`. Recommend fixing `_pricing_apply_payload` in a future schema patch (`p_payload ->> 'effective_timezone'`) if draft-level timezone overrides are needed.

---

## Verification & Evidence
Logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- `npx tsc --noEmit -p .`: PASS (`0` errors) — `PV2-UI4a-tsc.log`
- `npx eslint` on all touched UI4a TS/TSX files: PASS (`0` errors, `0` warnings) — `PV2-UI4a-eslint.log`
- `npx vitest run`: `147` test files passed, `1487` tests passed (including `tests/unit/pv2-pricing-reports.test.ts`: `16/16`) — `PV2-UI4a-vitest.log`
- `pnpm build`: PASS (`660/660` static/PPR routes) — `PV2-UI4a-build.log`
- `E2E_BASE_URL=http://localhost:3600 npx playwright test tests/e2e/pv2-pricing-reports.spec.ts --workers=1 --reporter=line`: `4 passed (2.3m)` (Classic shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA) — `PV2-UI4a-e2e-classic.log`
- `E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3600 npx playwright test tests/e2e/pv2-pricing-reports.spec.ts --workers=1 --reporter=line`: `4 passed (2.2m)` (ODS shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA) — `PV2-UI4a-e2e-ods.log`
- Staging hygiene verified: `0` pending/active `operating_expenses` rows, `0` remaining `e2e-pv2-<stamp>` / `e2e-pv2-bulk-<stamp>` rows in `service_rate_versions` (`all cancelled` in `afterAll`).
