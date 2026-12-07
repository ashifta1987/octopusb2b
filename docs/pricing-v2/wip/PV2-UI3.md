# PV2-UI3 — Pricing v2 Calculator Directory & Calculators A–F UI

**Worker:** PV2-UI3  
**Branch:** `feature/pricing-v2`  
**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, or operating-expense literals in code, UI, docs, or tests.

---

## Summary of Changes

### 1. Shared Calculator Framework (`lib/pricing/` & `components/pricing/`)
- **`lib/pricing/calculators.ts`:** Shared A–L registry (`CALCULATOR_SPECS`, `CALCULATOR_LIST`, `CUSTOMER_CALCULATOR_LIST`, `getCalculatorSpec`, `getDefaultInputs`), typed field/unit/repeater specs (`CalculatorFieldSpec`, `CalculatorRepeaterColumnSpec`, `CalculatorNextAction`), exact string-decimal major/minor converters (`parseMajorToMinor`, `formatMinorToMajorString`, `formatMoneyMinor`), and input validators. Integrates `lib/pricing/calculators-g-l.ts` (G–L).
- **`lib/pricing/leak-scan.ts`:** Customer-safe payload & HTML/RSC/download leak scanner (`scanJsonForCustomerLeaks`, `scanRenderedHtmlForCustomerLeaks`, `assertCustomerSafePayload`) detecting forbidden staff keys (`margin`, `markup`, `cost`, `internal`, `supplier`, `carrier`, `staff_only_details`, `INTERNAL_COST`, carrier names) and verifying gated launch previews render zero amounts.
- **`lib/pricing/calculator-server.ts`:** Server-only switch gate reader (`getDepartmentSwitchGates`, `isDepartmentSwitchOpen` over `pricing_department_switches`), `loadMySavedCalculations` (`my_pricing_calculations`), `loadStaffSavedCalculations` (`pricing_calculations`), and `resolveEmbedViewerContext`.
- **`lib/pricing/engine.ts`:** Updated `PricingRpcClient.rpc` return type to `PromiseLike<...>` so Supabase clients pass cleanly without wrappers.
- **`components/pricing/calculator-shell.tsx`:** Generic accessible responsive navy/white calculator shell supporting:
  - Gated launch view (`Preview / Available at launch` + `Request a quote`, zero numbers) while owning department switch is OFF
  - Explicit unit selectors and inline validation
  - 350 ms debounced server-authoritative RPC preview + explicit submit & reset
  - `aria-live="polite"` totals, line-by-line breakdown with status chips (`FREE`, `QUOTE REQUIRED`, `INCLUDED`, `PASS-THROUGH`, `DISABLED`), and responsive desktop table / mobile stacked cards
  - Visible assumptions, inclusions, and exclusions
  - Save & Reopen (`pricing_calculations` / `my_pricing_calculations`), printable quote view (`@media print` hiding app chrome and excluding staff fields for customers), sanitized JSON download, and working next-action links
- **`components/pricing/customer-calculator-panel.tsx`, `staff-calculator-panel.tsx`, `calculator-embed.tsx`, `calculator-embed-loader.tsx`, `staff-calculator-embed.tsx`:** Isolated customer vs staff wrappers and collapsible `'Estimate'` panels (customer panels contain zero admin/staff imports).

### 2. Server-Side Permissions & Actions
- **`app/account/calculators/actions.ts`:** Customer actions (`runCustomerCalculatorAction`, `listMyCalculationsAction`, `reopenCustomerCalculationAction`) enforcing session + company onboarding, refusing staff-only `K`, refusing cross-org spoofing, gating on `isDepartmentSwitchOpen()` before calling `pricing_customer_quote`, allowing read-only Explorer/free-plan simulation (`persist: false`), and asserting `assertCustomerSafePayload()` on outputs.
- **`app/admin/pricing/calculators/actions.ts`:** Staff actions (`runStaffCalculatorAction`, `listStaffCalculationsAction`, `reopenStaffCalculationAction`, `freezeStaffCalculationAction`) enforcing `requirePricingAction(...)` (`aal2` + `pricing_can`) and calling `pricing_staff_quote` + `pricing_freeze_from_calculation`.

### 3. Directories & Routes (Classic + ODS)
- **Staff Directory & Calculators:** `/admin/pricing/calculators` and `/admin/pricing/calculators/[code]` + ODS re-exports under `app/ods/admin/pricing/calculators/**`; added `'Calculators (A–L)'` to `components/pricing/pricing-nav.tsx` and `lib/pricing/metadata.ts`.
- **Customer Directory & Calculators:** `/account/calculators` and `/account/calculators/[code]` (Classic `app/account/calculators/**` + ODS `app/ods/account/calculators/**` + `ACCOUNT_ODS` entry in `lib/ods-routes.ts`), showing customer-audience calculators only (excluding `K` and redirecting `/account/calculators/K` to `/forbidden`).

### 4. Surgical `'Estimate'` Embeds (A–F, Classic + ODS)
- **A (Membership & Plan Comparison — `SAAS`):** `app/account/invoices/page.tsx`, `app/ods/account/invoices/page.tsx`, `app/account/dropship/billing/page.tsx`, `app/admin/finance/saas/page.tsx`
- **B (RFQ & Sample — `SRC`):** `app/(store)/request/[type]/page.tsx`, `app/ods/(site)/request/[type]/page.tsx`, `app/account/dropship/requests/page.tsx`, `app/office/rfqs/[id]/page.tsx`
- **C (Sourcing — `SRC`):** `app/(store)/p/[slug]/page.tsx`, `app/shop/products/[slug]/page.tsx`, `app/ods/(site)/p/[slug]/page.tsx`, `app/ods/shop/products/[slug]/page.tsx` (via `product-view.tsx` `estimatePanel` slot), `app/office/rfqs/[id]/page.tsx`
- **D (Branding — `MMB`):** `app/account/brand/page.tsx`, `app/ods/account/brand/page.tsx`, `app/(store)/request/brand/page.tsx`, `app/ods/(site)/request/brand/page.tsx`, `app/(store)/make-my-brand/page.tsx`, `app/ods/(site)/services/[name]/page.tsx`, `app/admin/brand-projects/[id]/page.tsx`
- **E (Turnkey & China Visits — `TK`):** `app/account/turnkey/[code]/page.tsx`, `app/ods/account/turnkey/[code]/page.tsx`, `app/(store)/turnkey/services/page.tsx`, `app/ods/(site)/turnkey/services/page.tsx`, `app/admin/turnkey/projects/[code]/page.tsx`
- **F (MOQ Pool — `POOL`):** `app/(store)/pool/[code]/page.tsx`, `app/ods/(site)/pool/[code]/page.tsx`, `app/ods/shop/pools/[id]/page.tsx`, `app/account/pools/page.tsx`, `app/ods/account/pools/page.tsx`, `app/admin/pools/page.tsx`

---

## Verification & Evidence
Logs saved under `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- `PV2-UI3-tsc.log` — `npx tsc --noEmit -p .` (`0` errors)
- `PV2-UI3-eslint.log` — `npx eslint` across all created & touched files (`0` errors, `0` warnings)
- `PV2-UI3-vitest.log` — `npx vitest run` (all test files passed, including `tests/unit/pv2-calculators.test.ts`, `tests/unit/pv2-pricing-admin.test.ts`, `tests/unit/pv2-engine-facade.test.ts`, `tests/unit/ods-routes.test.ts`)
- `PV2-UI3-build.log` — `pnpm build` passed cleanly
- `PV2-UI3-e2e-classic.log` — `E2E_BASE_URL=http://localhost:3500 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-calculators.spec.ts` (`3 passed`, desktop 1440px + mobile 390px + axe WCAG 2.2 A/AA)
- `PV2-UI3-e2e-ods.log` — `E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3500 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-calculators.spec.ts` (`3 passed`, desktop 1440px + mobile 390px + axe WCAG 2.2 A/AA)
- Staging hygiene verified: all 10 department switches `OFF` (`enabled = false`, `published = false`, `auto_debit_enabled = false`, `live_billing_enabled = false`), zero active non-disabled transient test rate rows, zero active E2E test orgs.
