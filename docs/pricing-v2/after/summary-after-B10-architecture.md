# Pricing v2 After Audit — Architecture Inventory (B10-architecture)

## Before → After Counts (34 Coverage Rows; 1 Wallet Row)
- **Coverage (34 rows):**
  - `existing verified`: `4` → **`4`**
  - `present but unverified`: `1` → **`1`**
  - `partial`: `19` → **`21`** (`+2` upgraded from `missing`: `internal_charge_rules`, `site_settings/ignored_commercial_keys`)
  - `conflicting`: `7` → **`7`**
  - `duplicate`: `1` → **`1`**
  - `missing`: `2` → **`0`** (`-2`)
- **Wallet (`B10-architecture` cross-cutting row):** `NOT APPLICABLE` → **`NOT APPLICABLE`** (per-service wallet verification covered by `B9-wallet`).

## What Is Now Possible (Staging Migrations 322–337; Live Untouched at 309)
- **Single-source typed catalog & governance (M324, M327–329, M334, M337):** `pricing_rate_status` (10 states; explicit `0` = `FREE`, `NULL` = `UNSET -> QUOTE_REQUIRED`), `27` governed rate/rule/OpEx tables (`pricing_governed_tables`) with two-person maker-checker + M301 `owner_override`, scheduling, impact/diff/CSV export, bulk CSV/JSON draft import, rollback, and `customer-safe` `published_*` views (`INTERNAL_COST` unpublishable).
- **Authoritative Postgres Pricing Engine & Calculators A–L (M330–332, M337, UI3/UI4b):** `pricing_calculate` / `pricing_customer_quote` / `pricing_staff_quote`, zero-math `lib/pricing/engine.ts` facade, immutable `pricing_calculations` & `pricing_quote_freezes`, Calculators A–L (`pricing_calc_*`), switch-gated UI directories & `'Estimate'` embeds.
- **Navigation, RBAC, Readiness, Launch Wizard & Leakage/Profitability (M325–326, M333–335, UI1/UI4a):** `'Pricing & Calculators'` nav (`pricing_can`, Classic & ODS), `219`-row `pricing_registry` with `14` live readiness counts (`/admin/pricing/readiness`), `10` OFF-by-default department launch switches (`/admin/pricing/launch`), `11`-detector read-only leakage scanner (`/admin/pricing/leakage`), fail-closed `operating_expenses` profitability (`/admin/pricing/profitability`), and `billable_events` / lifetime trial / overlap keys / refund caps.
- **Cross-cutting wallet controls (M322–323, UI2):** `billing_controls` emergency stop, `wallet_mandates` (OFF), holds/statements/reconciliation/2-person adjustments (UI2 Classic E2E `2/2` passed; ODS stopped at `[1/2]`).

## What Is Still Missing / Blocked / Unverified
- **Zero active PV2 rates & switches OFF (by design):** All `27` `pricing_governed_tables` have `0` active rows and all `10` `pricing_department_switches` are `false` on staging; **live DB remains at migration `309`** (`rq.cjs live` verified).
- **Untouched legacy direct-write handlers & divergent calculators:** `service_prices` (`addPrice`), `ad_placements` (`savePlacement` + `ads-form.tsx`), `payment_*_settings` (`fee_bp`/`fee_fixed_cents` missing, direct update), `wh_materials`, `set_fx_rate`, `ds_partner_rule_save`, `site_settings` (`actions.ts` regex blocks dotted keys), `dropship_rates` (`final.tsx:234`), `dropship_rate_estimate()` (omits volumetric/DG/markup), `test_rate_card_quote()` (M221:1844 step), `/office/warehouse/rates` client calculator, `wh_invoice_compute()` CBM (`not_measured`), `product-form.tsx`, `tripPrice`/`tk_trip_estimate()`.
- **RBAC, nav & unwired modules:** `dropship_v2_ui` still gates `Fees and plans` & `Shipping rates` (`lib/dropship-staff.ts`, `section-nav.ts`); `saas_finance_can()` still lacks `staff_aal_ok()`; `customer_limits`/`manager_limits` ignored by `send_quote`; `internal_charge_rule_versions` unwired from `cc_report()`/GL; `late_fee_*`/`tk_interest_threshold_minor`/`ds_handling_days` dormant; `subscribe_saas_plan()` & `ds_billing_charge()` still read legacy plan tables.
- **Unverified areas:** Live DB `309` (no PV2 deployed); ODS E2E for `pv2-wallet-ui.spec.ts` (`PV2-UI2-e2e-ods.log` incomplete at `[1/2]`) and post-M337 ODS re-runs for `pv2-pricing-*`/`pv2-calculators*`; `payment_option_settings` matrix UI/non-USD bounds.

## Top Remaining Gaps
1. **Populate & launch-gate rates:** Configure governed tables via maker-checker, run Launch Wizard per department, and deploy migrations `310–337` to live (`wallet_credit_limits` M314 still unshipped on live).
2. **Retire/rewire legacy math & unguarded writes:** Replace `dropship_rate_estimate()`, `test_rate_card_quote()`, `wh_invoice_compute()` CBM `not_measured`, `/office/warehouse/rates` client calculator, `final.tsx` `dropship_rates`, `product-form.tsx`, `ads-form.tsx`, `tripPrice`, and the `8` unguarded legacy write handlers.
3. **Complete ODS & RBAC cleanup:** Finish `pv2-wallet-ui.spec.ts` ODS verification + post-337 ODS E2E pass, remove `dropship_v2_ui` gate from Warehouse/Shipping rates, add `staff_aal_ok()` to `saas_finance_can()`, and wire `internal_charge_rule_versions` / `customer_limits` / `subscribe_saas_plan()`.
