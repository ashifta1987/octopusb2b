# PV2-Fix2 — Lookup Scope & Window Fixes, E2E Spec Retirement Cleanup, and One-Time Staging Fixture Closure

**Worker:** PV2-Fix2  
**Branch:** `feature/pricing-v2` (not committed by worker)  
**Target Migration:** `supabase/migrations/20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql` + `supabase/migrations/down/20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql` (applied on staging)  
**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, allowances, thresholds, or operating-expense figures anywhere in migrations, docs, tests, or E2E fixtures.

---

## 1. Root Cause Analysis

Leftover transient rows with `scope_key LIKE 'e2e-pv2-%'` on staging (`42` active open-ended rows across `7` governed tables plus `3` open `pricing_batch_drafts`, created because E2E `afterAll` hooks superseded transient rows with `status = 'active', rate_status = 'DISABLED', effective_to = NULL` — some plan-scoped — rather than retiring/end-dating them) exposed several lookup-semantics bugs in migrations `330–335`:

1. **Missing scope predicates in typed rate lookups (`330–335`):**
   - `core_submit_rfq` (`335`), `core_request_service` (`332`), and `create_dropship_product_request` (`335`) checked `exists (select 1 from public.service_rate_versions s ...)` on `service_code` + `currency` alone without resolving the organization's active `subscriptions.plan_code` or filtering on `plan_code`, `country`, `warehouse_code`, `division_code`, or sub-tiers (`rfq_tier`, `location_tier`, `certificate_scope`, `media_scope`). Consequently, a plan-scoped `DISABLED` or active `service_rate_versions` row polluted unscoped orgs and triggered `SERVICE_INACTIVE`.
   - `run_revenue_leakage_scan` (`333`) Detectors `6a`, `6b`, and `7d` queried `service_rate_versions` using raw `status = 'active'` and `effective_from`/`effective_to` without `_pricing_is_row_effective` (`approved_by IS NOT NULL`), `currency` (`6a`/`6b`), `plan_code`, `country`, `warehouse_code`, `division_code`, or sub-tiers — causing a scoped or plan-bound row to suppress `incorrect_free_classification` findings globally.
   - Additional scope/window/status gaps found and fixed in live `330–335` functions:
     - `_pricing_evaluate_charge_event`: resolves active org plan via `_pricing_org_active_plan(org_id)` when omitted; filters `service_rate_versions` sub-tiers and `subscription_plan_versions.country`.
     - Calculators A–J: `_pricing_calc_a_membership` (`billing_interval`, `currency`, `country` in `v_has_typed` and loop), `_pricing_calc_b_rfq_sample` (`_pricing_org_active_plan`, `warehouse_code`, `division_code`, sub-tiers, plus contract + scope parity in the `'sample'` branch), `_pricing_calc_c_sourcing` (`division_code`), `_pricing_calc_d_branding` (`division_code` + explicit `DISABLED` branch on `brand_method_rates`), `_pricing_calc_e_turnkey` (`country` & `division_code` on `tk_service_versions`, `country` on `tk_person_day_rates`), `_pricing_calc_f_moq_pool` (`category_id` filter + `DISABLED` fail-closed), `_pricing_calc_g_dropship` (`_pricing_org_active_plan`, `warehouse_code`, `freight_mode`, `country`, `currency` in typed `dropship_fee_versions` / `shipping_rate_versions` fallback gate + `DISABLED` handling), `_pricing_calc_h_warehouse` (scoped `wh_storage_age_tiers` / `wh_storage_class_surcharges` legacy checks, `wh_service_rate_versions` `DISABLED`/`UNSET`/`QUOTE_REQUIRED` statuses, `wh_material_rate_versions.warehouse_code`), `_pricing_calc_i_shipping` (`carrier_code` on `shipping_remote_postcodes` / `shipping_peak_surcharges`, `freight_mode` on `insurance_rate_versions`), `_pricing_calc_j_ads_finance` (`country` & `DISABLED` on `ad_placement_versions`, `payment_method`/`country` + status guard on `processor_cost_versions`, `partner_id` filter + status guard on `partner_rule_versions`).
     - `_pricing_calc_k_profitability` (`334`): fixed `department_report` query against `operating_expenses` (`amount_minor`, active + approved + effective window) instead of non-existent `fixed_monthly_minor`.
     - Legacy wiring (`332` / `335`): `get_dropship_order_quote` (`_pricing_org_active_plan`, `plan_code`, `warehouse_code`, `freight_mode`, `dropship_fee_versions.rate_status` `DISABLED`/`UNSET`/`QUOTE_REQUIRED`), `wh_invoice_compute` (`warehouse_code`, `plan_code`, `org_id`, `currency`, active window across `wh_service_rate_versions`, `wh_storage_age_tiers`, `wh_storage_class_surcharges`, and `charge_bound_rules`), `quote_carrier_rates` (`warehouse_code IS NULL` + status guard), `dropship_rate_estimate` (`currency`, `freight_mode`, `warehouse_code`, `plan_code` + `DISABLED` fail-closed), `create_payment_checkout` (`charge_bound_rules` scoped on `plan_code`/`country`/`division_code`/`warehouse_code` + status guard; `processor_cost_versions.country` + status guard).
     - Leakage & billing helpers (`333`–`335`): `_leakage_has_contract_inclusion` & `_leakage_has_contract_or_promo_discount` (use `_pricing_is_row_effective` + `plan_code` match), `_pricing_eval_quote_loss_flag` (applies `_pricing_is_row_effective` + currency preference so expired/unapproved rules are ignored), `grant_rfq_trial_allowance` & `decide_trial_duplicate_flag` (use `_pricing_is_row_effective` + org plan/country/warehouse/division scoping and ignore `DISABLED` rows), `get_configurable_billing_policy_rules` (`_pricing_is_row_effective` + `'default'` scope priority).
2. **Governance gap blocking clean retirement of active test rows:**
   - `effective_to` was added in migration `327` after `guard_pricing_governed_version()` (`324`), so updating `effective_to` when transitioning `active -> superseded` was rejected by `PRICING_VERSION_IMMUTABLE`.
   - Furthermore, leaving a row `status = 'active'` with an expired `effective_to <= now()` triggers Leakage Detector `8a` (`expired_pricing_config`) and increments `pricing_readiness_counts.active_versions`.
   - Migration `337` updates `guard_pricing_governed_version()` to permit closing `effective_to` **strictly** during `active -> superseded` while keeping all rate/value columns immutable, adds `pricing_retire_version(p_table, p_id, p_reason)` (`pricing_can('approve')` + `require_step_up()`), and adds `'cancelled'` status + `pricing_cancel_batch_draft(p_batch_id, p_reason)` for `pricing_batch_drafts`.

---

## 2. Changes Implemented

### Migration `337` (`up` & `down`)
- [20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/supabase/migrations/20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql) and [20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/supabase/migrations/down/20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql):
  - Added internal `service_role`-only helper `_pricing_org_active_plan(p_org_id uuid)`.
  - Extended `pricing_batch_drafts_status_check` to allow `'cancelled'`; added `pricing_retire_version` and `pricing_cancel_batch_draft` (staff `approve` + `require_step_up()` + full event & audit logging).
  - Added `service_role`-only one-time admin cleanup function `pricing_close_test_fixture_rows()` strictly restricted to `scope_key LIKE 'e2e-pv2-%'` (transitioning `active` -> `superseded` with `published = false`, `effective_to <= now()`, cancelling pending `'draft'/'submitted'/'approved'/'scheduled'` versions, marking matching `pricing_batch_drafts` `'cancelled'`, writing `pricing_version_events` + `audit_log` `pricing.test_fixtures_closed`, and deleting **zero** rows).
  - Updated `guard_pricing_governed_version()` + all `27` listed calculation, legacy-wiring, leakage, profitability, and trial lookup functions from their live pre-`337` staging definitions with exact Migration-278 ACLs (`_pricing_*` / `guard_*` `service_role` only; RPCs matching exact prior grants).
  - Preserved all existing RLS policies untouched (Rule 5).

### E2E Spec `afterAll` Cleanup Updates
- [pv2-calculators.spec.ts](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/tests/e2e/pv2-calculators.spec.ts): replaced `DISABLED` v2 superseding with `pricing_publish_version(..., false)` + `pricing_retire_version(...)` plus a defensive scope sweep cancelling pending rows and retiring any remaining active rows in scope.
- [pv2-calculators-gl.spec.ts](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/tests/e2e/pv2-calculators-gl.spec.ts): replaced `DISABLED` v2 superseding with `pricing_publish_version(..., false)` + `pricing_retire_version(...)` and a defensive scope sweep across all `6` transient governed tables used by the spec.
- [pv2-pricing-reports.spec.ts](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/tests/e2e/pv2-pricing-reports.spec.ts): wrapped `afterAll` cleanup in `begin ... commit`, added retirement of active `operating_expenses` / `service_rate_versions` rows in scope, and cancelled E2E `pricing_batch_drafts` via `pricing_cancel_batch_draft(...)`.
- [pv2-pricing-admin.spec.ts](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/tests/e2e/pv2-pricing-admin.spec.ts): wrapped `afterAll` cleanup in `begin ... commit`, matched `${e2eScope}%` across pending and active `commercial_rule_versions` rows, retiring any active row and cancelling any pending row.

### Regression & DB Tests
- [pv2-fix2.test.mjs](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/supabase/tests/pv2-fix2.test.mjs): rolled-back DB regression suite covering plan-scoped isolation vs matching (`core_request_service`, `core_submit_rfq`, `create_payment_checkout`, Detector `6`), expired (`effective_to <= now()`) & future (`effective_from > now()`) row exclusion, `pricing_close_test_fixture_rows()` ACL (`service_role` only) and `e2e-pv2-%` scope restriction (leaving non-E2E rows/batches untouched), and `pricing_retire_version()`.
- [pv2-schema-rates.test.mjs](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/supabase/tests/pv2-schema-rates.test.mjs) and [pv2-profitability.test.mjs](file:///Users/ashifabdulkhadar/Desktop/octopusb2bapp/supabase/tests/pv2-profitability.test.mjs): tightened check #1 emptiness predicates to exclude **only** closed/cancelled immutable `e2e-pv2-%` history while failing on **any** active `e2e-pv2-%` row, non-cancelled E2E batch draft, or non-E2E row.

---

## 3. One-Time Staging Cleanup Counts (Before vs After Migration 337)

Executed automatically once inside migration `337` via `select public.pricing_close_test_fixture_rows();` and audited in `audit_log` (`action = 'pricing.test_fixtures_closed'`, `entity_id = 'e2e-pv2-%'`):

- **Non-`e2e-pv2-%` rows across all 27 governed tables:** `0` before → `0` after (untouched).
- **Pre-337 active open-ended `e2e-pv2-%` rows closed (`42` total across `7` tables, history preserved as `status = 'superseded'`, `published = false`, `effective_to <= now()`):**
  - `ad_placement_versions`: `4` active (`9` total history) → `0` active
  - `dropship_fee_versions`: `4` active (`8` total history) → `0` active
  - `processor_cost_versions`: `4` active (`8` total history) → `0` active
  - `purchasing_commission_versions`: `5` active (`10` total history) → `0` active
  - `service_rate_versions`: `13` active (`35` total history) → `0` active
  - `shipping_rate_versions`: `8` active (`16` total history) → `0` active
  - `wh_service_rate_versions`: `4` active (`8` total history) → `0` active
- **Cancelled open `pricing_batch_drafts`:** `3` (`'draft'` → `'cancelled'`).
- **Pre-closed historical tables untouched (`0` active before & after):** `commercial_rule_versions` (`16`), `operating_expenses` (`5`), `service_rate_tiers` (`6` linked to `cancelled` rows).
- **Post-337 & Post-E2E Staging Hygiene Verified:** `0` active, `0` active open-ended, `0` pending (`draft`/`submitted`/`approved`/`scheduled`), and `0` published `e2e-pv2-%` rows across all `27` `pricing_governed_tables`; all `10` `pricing_department_switches` OFF; `0` non-cancelled `pricing_batch_drafts` (`4` `'cancelled'` total after the 4 E2E runs).

---

## 4. Verification & Evidence

All evidence logs are stored in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:

- **Before-state (`PV2_NO_MIGRATION=1 node supabase/tests/pv2-fix2.test.mjs`):** `PV2-Fix2-before.log` — `6` checks failed, proving scoped pollution, leakage suppression, expired rule leakage, and missing cleanup/retire RPCs.
- **In-transaction after:** `PV2-Fix2-intx.log` — `8/8` checks passed (`EXIT=0`).
- **Migration Round-Trip (`node scripts/check-migration-roundtrip.mjs 337`):** `PV2-Fix2-roundtrip-pre.log` & `PV2-Fix2-roundtrip-post.log` — `EMPTY` diff across `72306` schema items.
- **Staging Apply (`node scripts/db-migrate.mjs --staging`):** `PV2-Fix2-migrate.log` — `20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql … ok`.
- **Applied Regression (`node supabase/tests/pv2-fix2.test.mjs`):** `PV2-Fix2-after-applied.log` — `8/8` checks passed.
- **Differential Parity (unwound pre-330 vs applied 337):** `PV2-Fix2-differential.log` — `BYTE_IDENTICAL`.
- **Column Read Check (`node scripts/check-column-reads.mjs`):** `PV2-Fix2-column-reads.log` — zero new issues from `337` (same `5` pre-existing legacy table baseline drifts).
- **All 10 PV2 DB Suites Re-run Post-Apply & Post-E2E (`PV2-Fix2-db-suites.log`):**
  - `pv2-fix2`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-wallet-gateway`: **PASS** (`SUITE_EXIT=0`, `70/70` incl. final `SERVICE_INACTIVE` check fixed)
  - `pv2-leakage`: **PASS** (`SUITE_EXIT=0`, Detector 6 un-suppressed)
  - `pv2-engine`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-billing-protections`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-schema-rates`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-profitability`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-core-governance`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-fixes`: **PASS** (`SUITE_EXIT=0`)
  - `pv2-wallet-management`: **PASS** (`SUITE_EXIT=0`)
- **Playwright E2E Browser Specs (Classic only, port `3900`, `--workers=1`, sequential with zero other Playwright running + post-run `rq.cjs` checks showing `0` leftover governed rows, `open_switches=0`, `open_batches=0`):**
  - `tests/e2e/pv2-calculators.spec.ts` (`PV2-Fix2-e2e-calculators.log`): **3 passed (1.4m)**
  - `tests/e2e/pv2-calculators-gl.spec.ts` (`PV2-Fix2-e2e-calculators-gl.log`): **3 passed (1.9m)** *(Note: two earlier runs hit transient `/forbidden` on Test 2 `/office/dropship/[id]` before passing cleanly on Test 2 isolated and full 3-test runs, consistent with the pre-existing `lib/auth.ts` transient query swallowing documented in `PV2-Fix.md §3.5`)*
  - `tests/e2e/pv2-pricing-reports.spec.ts` (`PV2-Fix2-e2e-pricing-reports.log`): **4 passed (1.9m)**
  - `tests/e2e/pv2-pricing-admin.spec.ts` (`PV2-Fix2-e2e-pricing-admin.log`): **4 passed (2.0m)**
- **Static Checks & Unit Tests (post-final edit):**
  - `npx tsc --noEmit -p .` (`PV2-Fix2-tsc.log`): `0` errors (`EXIT=0`)
  - `npx eslint` on all touched `.spec.ts` + `pv2-fix2.test.mjs` (`PV2-Fix2-eslint.log`): `0` errors, `0` warnings (`EXIT=0`)
  - `npx vitest run` (`PV2-Fix2-vitest.log`): `147` files / `1487` tests passed (`EXIT=0`)
