# PV2-Fix — Pricing v2 Stabilization Fixes, Immutable Org-Delete Audit & Follow-ups (Migration 336)

**Worker:** PV2-Fix  
**Branch:** `feature/pricing-v2`  
**Migration:** `supabase/migrations/20261101000336_pv2_fixes.sql` (+ `supabase/migrations/down/20261101000336_pv2_fixes.down.sql`) — **Applied to staging** (`public._migrations` verified)  
**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, allowances, thresholds, or operating expenses appear in code, migrations, docs, tests, or logs.

---

## 1. Summary of Fixes Implemented

### Fix 1 — `public._pricing_apply_payload(p_table text, p_id uuid, p_payload jsonb)` (`effective_timezone`)
- **Root cause (M327):** Inside the `v_key = 'effective_timezone'` validation branch (outside `EXECUTE`), the function referenced `($1 ->> 'effective_timezone')` where `$1` resolved to the PL/pgSQL first parameter `p_table text`, throwing `operator does not exist: text ->> unknown` whenever a draft create/update payload included `effective_timezone`. Additionally, passing JSON `null` for `effective_timezone` attempted `effective_timezone = null` against `NOT NULL DEFAULT 'UTC'`.
- **Fix (`336`):** Replaced `($1 ->> 'effective_timezone')` with `(p_payload ->> 'effective_timezone')` in both the `pg_timezone_names` check and the `INVALID_TIMEZONE` exception message, and ensured an explicit JSON `null` for `effective_timezone` sets `'UTC'` instead of violating `NOT NULL`. Preserved `SECURITY DEFINER`, `search_path = public`, and `service_role`-only grants (`REVOKE ALL ... FROM public, anon, authenticated; GRANT EXECUTE ... TO service_role`).
- **Regression test (`supabase/tests/pv2-fixes.test.mjs`):**
  - Before (`PV2_NO_MIGRATION=1`): `pricing_create_draft` and `pricing_update_draft` with `'Asia/Dubai'`, `'America/New_York'`, `'Mars/Olympus'`, `'Not/A_Zone'`, and explicit JSON `null` all failed (`operator does not exist: text ->> unknown` / `NOT NULL` violation).
  - After (`336` applied): valid IANA zones (`'Asia/Dubai'`, `'America/New_York'`) succeed and persist; invalid zones (`'Mars/Olympus'`, `'Not/A_Zone'`) raise `INVALID_TIMEZONE`; omitted/`NULL` and explicit JSON `null` stay `'UTC'`.

### Fix 2 — `pricing_calculations` & `revenue_leakage_findings` (`ON DELETE SET NULL` vs Immutability Guards)
- **Root cause:**
  - `pricing_calculations.org_id` (M330) is `uuid null references public.organizations(id) on delete set null`, while `trg_guard_pricing_calculations` (`guard_pricing_calculations()`) unconditionally rejected ALL `UPDATE` and `DELETE` operations (`PRICING_CALCULATION_IMMUTABLE`), blocking deletion of any organization with saved calculations (leaving `pv2calc-*` test orgs behind).
  - `revenue_leakage_findings.org_id` (M333) is `uuid null references public.organizations(id) on delete set null`, while `trg_guard_revenue_leakage_findings` (`guard_revenue_leakage_findings_immutable()`) rejected ALL `UPDATE` operations outside `dismiss_revenue_leakage_finding()` (`octopus.allow_leakage_dismiss = 'true'`) and rejected `new.org_id is distinct from old.org_id`, blocking deletion of any organization with leakage findings (`REVENUE_LEAKAGE_IMMUTABLE`).
- **Fix (`336` + `tests/e2e/helpers/customer.ts`):**
  - Updated `guard_pricing_calculations()` and `guard_revenue_leakage_findings_immutable()` to allow **only** the FK referential-action `UPDATE`: `TG_OP = 'UPDATE' AND OLD.org_id IS NOT NULL AND NEW.org_id IS NULL AND (to_jsonb(NEW) - 'org_id') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'org_id') AND NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.org_id)`.
  - Direct `UPDATE` of any column (including setting `org_id = NULL` directly while the organization still exists) and all `DELETE` statements continue to raise `PRICING_CALCULATION_IMMUTABLE` / `REVENUE_LEAKAGE_IMMUTABLE` / `REVENUE_LEAKAGE_FINDINGS_NO_DELETE`; `dismiss_revenue_leakage_finding()` still works before or after org deletion.
  - Updated `tests/e2e/helpers/customer.ts` (`purgeTestOrgs`) line 123 to skip `DELETE FROM` on `pricing_calculations` and `revenue_leakage_findings` (avoiding 6 wasted savepoint rollback passes while keeping `billable_events`, `billable_event_refunds`, `wallet_holds`, `wallet_adjustments`, and `failed_charges` handling unchanged).
- **Regression test (`supabase/tests/pv2-fixes.test.mjs`):**
  - Before (`PV2_NO_MIGRATION=1`): `DELETE FROM public.organizations` failed with `PRICING_CALCULATION_IMMUTABLE` and `REVENUE_LEAKAGE_IMMUTABLE`.
  - After (`336` applied): `DELETE FROM public.organizations` succeeds for both, preserving the calculation row (`org_id = NULL`, identical `inputs`, `lines`, `inputs_hash`, `scope_hash`, `output_hash`, plus `pricing_quote_freezes` and `pricing_quote_acceptances`) and preserving the leakage finding (`org_id = NULL`, identical `finding_key`, `summary`, dismissal works); direct `UPDATE` (before or after org delete) and `DELETE` still raise.

### Fix 3 — `tests/e2e/pv2-calculators.spec.ts` (`A–L` Built + `purgeTestOrgs`)
- Updated `tests/e2e/pv2-calculators.spec.ts`:
  - Line 510: now strictly asserts `'Built'` for all `A`–`L` rows on `/admin/pricing/calculators` (removing the old `/(?:Built|G–L pending)/` allowance).
  - `afterAll`: removed the `hasImmutableCalcs` archive workaround (`adminClient` import removed) and restored direct `purgeTestOrgs([cust.orgId], [cust.id])`, verified in both Classic and ODS runs on port `3800` (zero new `pv2calc-*` orgs left behind; saved `B` calculation rows preserved with `org_id = NULL`).

---

## 2. Audit of Pricing v2 Immutable / Guarded Tables with Organization FKs

| Table (Migration) | `organizations` FK (`ON DELETE`) | Guard Trigger | Org Delete Blocked? | Decision & Rationale |
|---|---|---|---|---|
| `pricing_calculations` (330) | `org_id` (`SET NULL`) | `trg_guard_pricing_calculations` (`BEFORE UPDATE OR DELETE`) | Was **YES** | **Fixed in 336** — row is immutable, `org_id` is nullable `SET NULL`, customer view filters `org_id IS NOT NULL`. |
| `revenue_leakage_findings` (333) | `org_id` (`SET NULL`) | `trg_guard_revenue_leakage_findings` (`BEFORE UPDATE OR DELETE`) | Was **YES** | **Fixed in 336** — finding stays undeletable; `org_id` detaches to `NULL` only on org deletion. |
| `revenue_leakage_runs` (333) | `scoped_org_id` (`SET NULL`) | `trg_guard_revenue_leakage_runs_del` (`BEFORE DELETE` only) | **No** | Left untouched (`SET NULL` does not fire `BEFORE DELETE`). |
| `pricing_quote_freezes` (324) | None | `trg_guard_pricing_quote_freezes` (`BEFORE UPDATE OR DELETE`) | **No** | Left untouched. |
| `pricing_quote_acceptances` (330) | None (`calculation_id` → `pricing_calculations` `RESTRICT`) | `trg_guard_pricing_quote_acceptances` (`BEFORE UPDATE OR DELETE`) | **No** | Left untouched (`pricing_calculations` rows are preserved, never deleted). |
| `pricing_version_events` (324) | None | `trg_guard_pricing_version_events` (`BEFORE UPDATE OR DELETE`) | **No** | Left untouched. |
| `billable_events`, `billable_event_refunds` (322) | `org_id NOT NULL` (`RESTRICT`) | None | **Yes (by purpose)** | Left untouched (financial ledger history; `purgeTestOrgs` deletes test org rows before `journals`). |
| `wallet_adjustments` (323), `wallet_holds`, `charge_event_keys` (335), `subscriptions` (329) | `org_id NOT NULL` (`RESTRICT`) | Division / lifecycle triggers only | **Yes (by purpose)** | Left untouched (financial / subscription state; `purgeTestOrgs` handles test org cleanup). |
| `wallet_duplicate_detections`, `wallet_reconciliation_findings` (323) | `org_id` (`SET NULL`) | None | **No** | Left untouched. |
| `wallet_mandates`, `failed_charges`, `wallet_alert_settings` (323), `rfq_trial_history`, `trial_duplicate_flags` (335), `rfq_credit_balances`, `rfq_credit_ledger`, `org_service_allowances` (327), `subscription_overrides` (329) | `org_id NOT NULL` (`CASCADE`) | None | **No** | Left untouched. |
| `rfq_trial_usage` (327, 335) | `duplicate_matched_org_id` (`SET NULL`); `org_id` PK (`CASCADE`) | `trg_guard_rfq_trial_usage_del` (`BEFORE DELETE` only) | `duplicate_matched_org_id`: **No**; primary `org_id`: **Yes (by purpose)** | Left untouched (`org_id` is `NOT NULL` PK; lifetime trial consumption record must never be deleted on org delete). |
| `purchasing_commission_versions` (327), `wh_service_rate_versions` (328), `wh_storage_age_tiers` (328), `customer_contract_rates` (329), `promotion_rules` (329), `charge_bound_rules` (329) | `org_id` (`CASCADE`) | `guard_pricing_governed_version()` (`BEFORE UPDATE OR DELETE`) | **Yes (if org-scoped rows exist)** | Left untouched intentionally — governed versions can never be deleted, and `org_id = NULL` means **global / all-customers** (setting `NULL` on org delete would silently turn an org-specific contract/promo/bound into a global rule). |

---

## 3. Unresolved Follow-Ups Re-Scanned from `docs/pricing-v2/wip/*.md` & Verification

1. **`lib/pricing/rate-forms.ts:1478-1479, 1909` (from `PV2-UI4a.md`):**
   - `parseRateFormPayload` and `buildEmptyCsvTemplate` still skip `effective_timezone` in draft payloads (`// _pricing_apply_payload rejects effective_timezone in draft payload`). With migration `336` applied, drafts can now safely carry `effective_timezone`.
   - **Recommendation:** Optional small UI follow-up to remove the skip if draft-level timezone overrides are wanted on `/admin/pricing/rates`, backed by `pv2-pricing-reports.test.ts` + `pv2-pricing-reports.spec.ts`.

2. **Staging E2E Residual Rate Rows Causing Cross-Suite Interactions (`PV2-UI3`, `PV2-UI4a`, `PV2-UI4b`):**
   - Observed directly during post-apply DB suite verification on staging:
     - `pv2-calculators.spec.ts` and `pv2-calculators-gl.spec.ts` supersede transient rates in `afterAll` with `status = 'active', rate_status = 'DISABLED', effective_to = null` (`11` `e2e-pv2-*` rows currently active as `DISABLED` in `service_rate_versions` for `rfq`, `qc`, `media`). Because `332` (`core_submit_rfq` / `core_request_service`) and `333` (Detector 6 `incorrect_free_classification`) check `service_rate_versions` by `service_code` without filtering out `plan_code IS NOT NULL` (when caller has no plan) or `e2e-pv2-%` fixtures:
       - `pv2-wallet-gateway.test.mjs` fails at `request_service('qc')` with `SERVICE_INACTIVE` (matching `e2e-pv2-gl-*-qc` `DISABLED` rows).
       - `pv2-leakage.test.mjs` fails Detector 6 (`incorrect_free_classification` suppressed by `e2e-pv2-calc-*` `DISABLED` `rfq` rows).
     - `pv2-pricing-reports.spec.ts` leaves `cancelled` / `draft` rows in `operating_expenses` (`5`), `service_rate_tiers` (`6`), and `pricing_batch_drafts` (`3`), causing the strict `count = 0` header checks in `pv2-schema-rates.test.mjs` (`93/94` functional checks pass) and `pv2-profitability.test.mjs` (`16/17` functional checks pass) to fail.
   - **Recommendation:** (a) Scope `332` (`core_submit_rfq` / `core_request_service`) and `333` (Detector 6) `service_rate_versions` lookups so plan-scoped rows (`plan_code IS NOT NULL`) do not match un-planned orgs/requests; and (b) expire E2E transient rate rows (`effective_to <= now()`) or clean staging E2E fixture rows prior to final sign-off.

3. **Documented Partial Refund-Cap Bypass Conditions (`PV2-Leak.md`):**
   - `pricing_refund_cap_audit()` intentionally preserves two documented partial bypasses:
     - `decide_finance_approval` (`partial_bypass_when_order_id_is_null_or_unpaid_credit_note_ar`) for standalone org adjustments without `order_id` and unpaid AR write-offs;
     - `tk_void_fee_document` (`unpaid_proforma_void_only_refuses_if_paid_cents_gt_0`) for voiding unpaid proformas only.
   - **Recommendation:** Retain unless owner chooses to disallow standalone approval refunds without an invoice/order reference.

4. **Legacy Multi-Migration Unwind Memory/Snapshot Issues & Column Drift (`PV2-A.md`–`PV2-Leak.md`):**
   - `w3b-warehouse.test.mjs`, `w5-warehouse.test.mjs`, `w6-warehouse.test.mjs`, `turnkey-t3/t6/t7.test.mjs` hit `max_locks_per_transaction` (`out of shared memory`) or `invoice_lines_service_check` inside their pre-test 90–130-migration `unwind()` loops.
   - `request-past-dates.test.mjs` (`275.down -> 275.up`) and `shop-cart.test.mjs` (`195` roundtrip) fail/skip inline snapshot checks due to >25 later migrations.
   - `division-report.test.mjs`: `total === expTotal` 7/8 pre-existing RLS scoping mismatch (`PV2-A.md`).
   - `customer-columns.test.mjs`: pre-existing hidden-column baseline drift on 5 legacy tables (`shipments`, `tracking_events`, `ledger_entries`, `store_orders`, `dropship_products`) + 4 legacy section-3 items (`private_pools`, `stock_purchases`, `wh_stock_disposals`, `invoice_lines`).
   - **Recommendation:** Pre-existing test-harness items unrelated to Pricing v2; update `lib-later-migrations.mjs` unwind strategy or skip snapshot checks above latest migrations in a dedicated maintenance task.

5. **Pre-Existing E2E Triage Items (`TRI.md`):**
   - 5 shared Class A product/test defects (`c0-connectors.spec.ts:104` DNS timeout in `lib/connectors/detect.ts`, `dropship-step2.spec.ts:244` `t1Locked`, `dropship-step3.spec.ts:426` 24-call rate limit in `sample/page.tsx:105-107`, `w2a-warehouse.spec.ts:158` classic `receive-client.tsx:70`, `w4-warehouse.spec.ts:251` masked `WS-*` tracking expectation) + `lib/auth.ts:29` swallowing `user_roles` timeout as `isStaff = false`.
   - 41 unported Classic-vs-ODS UI/route drift specs (`TRI.md §4B`, notably money flows `payments-three-options.spec.ts:206`, `proforma-pay.spec.ts:69`, `batch2-dropship-escrow.spec.ts:292`).
   - **Recommendation:** Address `lib/connectors/detect.ts`, `sample/page.tsx`, `lib/auth.ts:29`, and money-flow ODS test porting ahead of ODS launch.

---

## 4. Verification & Evidence
All logs saved under `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Before (fail-before):** `PV2-Fix-before.log` — `PV2_NO_MIGRATION=1 node supabase/tests/pv2-fixes.test.mjs` failed 7 checks (`BEFORE_EXIT=1`) reproducing all 3 bugs.
- **In-Transaction After:** `PV2-Fix-intx.log` — all 14 checks passed (`INTX_EXIT=0`).
- **Round-Trip (pre & post apply):** `PV2-Fix-roundtrip-pre.log` & `PV2-Fix-roundtrip-post.log` — `node scripts/check-migration-roundtrip.mjs 336` passed with `EMPTY` diff (`72306` schema items verified identical).
- **Staging Apply:** `PV2-Fix-migrate.log` — `node scripts/db-migrate.mjs --staging` applied `20261101000336_pv2_fixes.sql` (`ok`).
- **Post-Apply Regression (`pv2-fixes.test.mjs`):** `PV2-Fix-after-applied.log` — all 14 checks passed (`EXIT=0`).
- **TypeScript (`npx tsc --noEmit -p .`):** `PV2-Fix-tsc.log` — `0` errors (`EXIT=0`).
- **ESLint (`npx eslint tests/e2e/pv2-calculators.spec.ts tests/e2e/helpers/customer.ts`):** `PV2-Fix-eslint.log` — `0` errors, `0` warnings (`EXIT=0`).
- **Vitest (`npx vitest run`):** `PV2-Fix-vitest.log` — `147` files / `1487` tests passed (`EXIT=0`).
- **Existing PV2 DB Suites (`PV2-Fix-db-suites.log`):**
  - `pv2-core-governance.test.mjs`: **PASS**
  - `pv2-engine.test.mjs`: **PASS**
  - `pv2-wallet-management.test.mjs`: **PASS**
  - `pv2-billing-protections.test.mjs`: **PASS**
  - `pv2-schema-rates.test.mjs`: `93/94` functional checks passed; check #1 flagged leftover staging E2E rows (`service_rate_tiers=6`, `pricing_batch_drafts=3` from earlier UI4a E2E runs).
  - `pv2-profitability.test.mjs`: `16/17` functional checks passed; check #1 flagged `5` `cancelled` `operating_expenses` rows from earlier UI4a E2E runs.
  - `pv2-wallet-gateway.test.mjs`: `69/70` passed; final check hit `SERVICE_INACTIVE` due to leftover staging `e2e-pv2-gl-*-qc` `active`/`DISABLED` rows in `service_rate_versions` (see §3.2).
  - `pv2-leakage.test.mjs`: `11/14` passed; Detector 6 (`incorrect_free_classification`) suppressed by leftover staging `e2e-pv2-calc-*` `active`/`DISABLED` `rfq` rows in `service_rate_versions` (see §3.2).
- **Playwright E2E (`tests/e2e/pv2-calculators.spec.ts`, port `3800`, `--workers=1`):**
  - Classic (`PV2-Fix-e2e-classic.log`): **3 passed (1.4m)**.
  - ODS (`PV2-Fix-e2e-ods.log`): **3 passed (1.3m)**.
  - Verified post-E2E: all 10 `pricing_department_switches` remain `OFF`, zero new `pv2calc-*` orgs left behind, and saved calculation rows remain with `org_id IS NULL`.
