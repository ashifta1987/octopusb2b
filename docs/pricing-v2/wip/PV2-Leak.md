# PV2-Leak — Revenue Leakage Control, Profitability & Billing Protections (Migrations 333–335)

**Worker:** PV2-Leak  
**Branch:** `feature/pricing-v2`  
**Migrations (Range 333–335):**
- `20261101000333_pv2_revenue_leakage.sql` (+ `.down.sql`) — Read-only revenue leakage scanner, findings storage, drill-down/summary/dismissal RPCs, daily `pg_cron` job `octopus-revenue-leakage-scan`.
- `20261101000334_pv2_profitability.sql` (+ `.down.sql`) — Governed `operating_expenses` table, `pricing_profitability_report`, and flag-only quote margin check (`pricing_check_quote_loss_flag`).
- `20261101000335_pv2_billing_protections.sql` (+ `.down.sql`) — Lifetime trial RFQ allowance & duplicate review, credit-XOR-fee RFQ charging & reversal, 8-pair overlap charge keys, order/payment status separation, completed+pending refund caps & bypass audit, and configurable NULL/dormant billing policy rules.

**Commercial-Value Rule:** Zero real prices, percentages, fees, allowances, limits, thresholds, or operating-expense figures appear in code, migrations, seeds, docs, or logs. All new configuration columns default `NULL` / dormant with zero seeded commercial rows.

---

## Migration 333 — Revenue Leakage Control (Read-Only)
- **Tables:**
  - `public.revenue_leakage_runs` — immutable run header (`trigger_source`, `status` = `'clean' | 'findings_found'`, `finding_count`, `counts_by_kind`, `counts_by_department`, `window_from`, `window_to`, `scoped_org_id`). Physical `DELETE` blocked by `trg_guard_revenue_leakage_runs_del`.
  - `public.revenue_leakage_findings` — immutable findings (`finding_key`, `kind`, `severity`, `department`, `org_id`, `ref_type`, `ref_id`, `evidence_refs`, `exclusions_checked`, `summary`, `occurred_at`, `status` = `'open' | 'review' | 'dismissed'`, `dismiss_reason`, `dismissed_by`, `dismissed_at`). Physical `DELETE` blocked and `UPDATE` allowed solely via `dismiss_revenue_leakage_finding()` (`trg_guard_revenue_leakage_findings`). Never stores commercial amounts in findings, logs, or notifications.
- **Staff RPCs** (require `is_staff() and not distributor_restricted()` with pricing/finance permissions; step-up 2FA not required for read/scan):
  - `run_revenue_leakage_scan(p_trigger_source, p_from, p_to, p_org_id)` — strictly read-only across ledger, order, dropship, warehouse, quote, pricing, and billing tables; implements all 11 detectors from design §8:
    1. `completed_without_billing`
    2. `chargeable_delivered_unpaid`
    3. `missing_invoice_record`
    4. `duplicate_deduction`
    5. `duplicate_refund`
    6. `incorrect_free_classification` — legacy zero-priced rows are surfaced with `status = 'review'` and are **never** auto-converted
    7. `unapproved_discount`
    8. `expired_pricing_config`
    9. `unbilled_warehouse_activity`
    10. `carrier_cost_exceeds_shipping_charge` — uses M305 cost-centre / `ds_order_costs` (`exp:shipping:carrier`) vs customer shipping revenue
    11. `negative_contribution`
  - **Exclusions checked on every scan** (recorded per finding in `exclusions_checked[]`): explicit zero FREE rules, active trials / RFQ credits, active `customer_credit_terms` + `credit_reservations`, contractual `INCLUDED` lines / `customer_contract_rates` / `orders.inspection_status = 'INCLUDED'` / `pools.qc_included`, and `FCA` / `buyer_collects`.
  - `list_revenue_leakage_runs(p_limit, p_offset)`
  - `list_revenue_leakage_findings(p_kind, p_department, p_from, p_to, p_status, p_run_id, p_limit, p_offset, p_latest_only)` — drill-down filtered by kind, department, date window, status, or run.
  - `revenue_leakage_summary(p_run_id)`
  - `dismiss_revenue_leakage_finding(p_finding_id, p_reason)` — requires reason `>= 5` chars, writes `audit_log` (`pricing.leakage_finding_dismissed`), preserves row permanently, different approver not required.
- **Schedule & Cron Route:**
  - `pg_cron` job `octopus-revenue-leakage-scan` (`30 1 * * *` daily UTC) calling `select public.run_revenue_leakage_scan('cron')`.
  - Vercel Cron route mapping `'revenue-leakage-scan': 'run_revenue_leakage_scan'` in `app/api/cron/[job]/route.ts`.

---

## Migration 334 — Profitability & Operating Expenses
- **`public.operating_expenses`:**
  - Zero seeded rows; nullable `amount_minor` (`NULL` = unknown).
  - Supports `category`, `period` (`daily` | `monthly`), `period_month`, `currency`, `effective_from`, `effective_to`, `department_scope`, `cost_centre` (`dropshipping` | `warehousing` | `shipping` | `shared`).
  - Strictly `rate_status = 'INTERNAL_COST'`, `customer_visible = false`, `published = false` (enforced by CHECK constraints and `guard_pricing_governed_version()` trigger via `pricing_governed_tables` registration).
- **`pricing_profitability_report(p_from, p_to, p_scope jsonb)`** (staff Finance/Admin only; `authenticated` & `service_role`):
  - Extends M305 (`cc_report` / `ds_order_costs`) and M312 (`division_report`) ledger/order/warehouse cost data without altering them.
  - Outputs: `daily_contribution`, `monthly_contribution`, `by_department`, `by_cost_centre`, `by_customer`, `by_product`, `by_shipping_lane` (origin/destination/service), separated `actual_variable_cost_minor` vs `estimated_variable_cost_minor`, `gross_profit_minor`, `contribution_minor`, `contribution_margin` / `contribution_margin_bp`, `fixed_opex_minor`, `break_even_sales_minor`, `remaining_break_even_minor`, `required_daily_order_volume`, `projected_month_end_operating_profit_minor`, `missing_cost_sources`, and `loss_making_quotes`.
  - **Fail-Closed Unknown-Cost Rule:** Missing variable cost components or missing fixed opex yield JSON `null` + `'unknown'` status (`cost_source_status` reports `'cost source missing'`) — never a false positive profit.
- **`pricing_check_quote_loss_flag(p_quote_type, p_quote_id)`** (+ pure `STABLE` `_pricing_eval_quote_loss_flag` helper):
  - Evaluates `quote`, `brand_quote`, and `tk_quote` against `commercial_rule_versions.sourcing_min_margin_bp` and existing `staff_approvals` records — flag + audit only (`approval_modified = false`).

---

## Migration 335 — Billing Protections (Extends M322 `billable_events`)
- **(a) Lifetime Trial RFQ Allowance & Duplicate Protection:**
  - Extends `rfq_trial_usage` (`review_status`, `registration_no_norm`, `tax_id_norm`, `company_name_norm`, `country_norm`, `duplicate_matched_org_id`, `last_service_status`, `suspended_at`) with physical delete blocked (`trg_guard_rfq_trial_usage_del`).
  - Adds `organizations.tax_id` (customer-readable via column grant), `rfq_trial_history`, and `trial_duplicate_flags`.
  - `grant_rfq_trial_allowance(p_org_id, p_allowance, p_tax_id)`: verified KYC required, stays dormant (`ALLOWANCE_UNCONFIGURED`) unless configured, granted at most once per company, survives cancellation/reactivation across `company_services` & `subscriptions` via `trg_preserve_rfq_trial_on_lifecycle`, conservatively flags matching `registration_no` (+ country if known), `tax_id`, or `normalized_name + country` for staff review (`decide_trial_duplicate_flag`) rather than silently granting twice.
  - `configure_org_service_allowance` + `_refresh_org_service_allowance`: independent reset period (`none`, `daily`, `weekly`, `monthly`, `quarterly`, `annual`, `lifetime`), `independent_of_billing_period = true` (all unseeded/off by default).
- **(b) Credit-or-Fee-Never-Both (`rfqs` + RFQ Charging/Restoration):**
  - `rfqs` columns: `trial_consumed`, `credit_consumed` (`0|1`), `charge_restored_at`, and hidden `billable_event_id` (added to `scripts/hidden-columns.mjs` `HIDDEN_COLUMNS.rfqs`).
  - CHECK constraints `rfqs_credit_xor_fee_check`, `rfqs_trial_xor_credit_fee_check`, and `rfqs_billing_mode_shape_check`.
  - `core_submit_rfq` & `create_dropship_product_request` compose on top of M332's `_pricing_calc_b_rfq_sample` engine delegation: invalid/duplicate submissions cause zero deduction; configured allowances/credits/rates consume `trial` OR `allowance` OR `credit` XOR `fee`; unconfigured orgs fall back byte-identically to legacy `current_service_price`.
  - `rfq_reverse_charge`, `cancel_rfq`, and `decline_dropship_product_request` restore the exact consumed asset (`trial` / `allowance` / `credit` / `fee` via `refund_event`) and release the `01/50` overlap key.
- **(c) Overlap Single-Charge Keys:**
  - `public.charge_event_keys` + `canonical_overlap_charge_key` + `claim_charge_event_key` + `release_charge_event_key` + `pay_event_with_overlap_key` enforcing at-most-once active claim across all 8 overlap pairs (`01/50`, `05/29`, `06/19`, `12/13/34`, `24/32/45`, `25/42`, `26/43`, `47/53`).
  - Triggers `trg_guard_wh_counts_overlap` (`05/29`) and `trg_guard_wh_material_overlap` (`12/13/34`).
- **(d) Order & Payment Status Separation:**
  - Separated columns (`billing_state`, `payment_state`, `allocation_state`, `fulfilment_gate`, `refund_state`, `settlement_state`, plus `store_orders.merchant_store_payment_status`) on `store_orders` and `orders`, unified via `order_status_breakdown` view and kept synced/guarded by `trg_guard_store_orders_payment_separation`, `trg_sync_order_billing_state`, `trg_sync_wh_allocation_state`, and `ds_order_intake_core` (a merchant storefront `'paid'` status never funds Octopus `payment_state` or unlocks `fulfilment_gate`).
- **(e) Refund Caps & Bypass Audit (`pricing_refund_cap_audit()`):**
  - Enforces completed + pending caps across `issue_payment_refund`, `decide_finance_approval`, `ds10_refund_cap` (including `'awaiting_approval'` cases) / `ds10_refund_execute`, `ds10_reweigh_dispute_decide`, `ds_order_cancel_core`, `finance_act_on_escrow_hold` / `decide_escrow_hold_approval` / `execute_escrow_action_internal`, `refund_capture`, `pool_refund_deposit`, and `transition_service_request` (routes via `refund_event` when `billable_events` row exists).
  - `pricing_refund_cap_audit()` reports all 14 refund paths:
    - Full `refund_event` + cap: `refund_event`, `refund_wallet_billable_event`, `rfq_reverse_charge`, `transition_service_request` (legacy pre-M322 rows fallback to capped direct journal).
    - Direct completed+pending cap (not via `refund_event`): `issue_payment_refund`, `ds10_refund_execute`, `ds10_reweigh_dispute_decide`, `ds_order_cancel_core`, `finance_act_on_escrow_hold`, `execute_escrow_action_internal`, `refund_capture`, `pool_refund_deposit`.
    - Remaining documented partial bypass conditions:
      - `decide_finance_approval`: `partial_bypass_when_order_id_is_null_or_unpaid_credit_note_ar` (preserving standalone org-level finance adjustments/refunds without `order_id` and AR write-off credit notes on unpaid `balance_pending` orders; capped whenever `inv.paid_cents > 0` or `order_id IS NOT NULL`).
      - `tk_void_fee_document`: `unpaid_proforma_void_only_refuses_if_paid_cents_gt_0` (voids unpaid proformas only).
- **(f) Disputed Rollover / Proration / Refund Rules:**
  - Added 9 nullable/dormant policy columns to `commercial_rule_versions` (`subscription_proration_rule`, `subscription_downgrade_rule`, `allowance_rollover_enabled`, `allowance_rollover_cap`, `pool_rollover_rule`, `rfq_fee_refund_rule`, `service_fee_refund_rule`, `subscription_refund_rule`, `disputed_rules_status`) + read helper `get_configurable_billing_policy_rules()`. All default `NULL` / `'dormant'`.

---

## Supporting Code & Verification Files
- `app/api/cron/[job]/route.ts` — `'revenue-leakage-scan': 'run_revenue_leakage_scan'`.
- `scripts/hidden-columns.mjs` — `'billable_event_id'` added to `HIDDEN_COLUMNS.rfqs`.
- `tests/unit/pv2-leak-cron.test.ts` — Vitest unit tests for `/api/cron/revenue-leakage-scan` & hidden-column entry.
- `supabase/tests/pv2-leakage.test.mjs`, `supabase/tests/pv2-profitability.test.mjs`, `supabase/tests/pv2-billing-protections.test.mjs` — DB regression suites (all transient test data inside rolled-back transactions).

---

## Incident Record & Test Transaction Discipline
- **What happened:** During WIP verification, a scratch `NODE_OPTIONS` hook injected uncommitted `330–335` SQL whenever a DB test opened `BEGIN`. Running `supabase/tests/document-numbering.test.mjs` triggered its pooled concurrency section (lines 58–68), which intentionally calls `await c.query(commit ? 'commit' : 'rollback')` for `i % 3 !== 2` (lines 64–65). That `COMMIT` persisted `330–335` DDL on staging without corresponding rows in `public._migrations` (all 9 new tables had `0` rows).
- **Remediation:** Deleted the temporary preload hook immediately; scheduled transactional reverse unwind (`335 → 334 → 333 → 332 → 331 → 330` `.down.sql` inside one `BEGIN ... COMMIT` once `pgrep -f "playwright test"` is empty) and full catalog verification against clean `329` state before handing back to PV2-Engine for ordered `330–332` `db-migrate.mjs --staging` apply.
- **Test-authoring rule:** Pricing & schema DB test files must remain strictly self-contained inside rolled-back transactions (`BEGIN ... ROLLBACK`) and NEVER execute `COMMIT`. Any test that exercises real multi-connection commit paths (such as `supabase/tests/document-numbering.test.mjs` lines 58–68) must never be wrapped with uncommitted migration preloads.

---

## Verification & Staging Apply Evidence
Logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Staging Apply Status:** Moved `20261101000333`–`335` into `supabase/migrations/` (+ `down/`) after `332` appeared in `public._migrations` and `pgrep -f "playwright test"` was empty.
  - `node scripts/check-migration-roundtrip.mjs 333 334 335` (`PV2-Leak-roundtrip.log`): PASS (`EMPTY` diff across all 3 migrations; `71101` schema items verified identical on each).
  - `node scripts/db-migrate.mjs --staging` (`PV2-Leak-migrate.log`): PASS (`333`, `334`, `335` applied cleanly in order; `MIGRATE_EXIT=0`; `pg_cron` job `octopus-revenue-leakage-scan` active at `30 1 * * *`).
- **Before (fail-before):** `PV2-Leak-before-333.log`, `PV2-Leak-before-334.log`, `PV2-Leak-before-335.log` (`PV2_NO_MIGRATION=1` failed with `EXIT=1` on missing migrations).
- **Post-Apply PV2 & Core Suites (`PV2-Leak-after-applied.log`):**
  - `supabase/tests/pv2-leakage.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-profitability.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-billing-protections.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-engine.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-wallet-gateway.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-wallet-management.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/pv2-core-governance.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/cost-centres.test.mjs`: PASS (`EXIT=0`).
  - `supabase/tests/document-numbering.test.mjs`: PASS (`EXIT=0`).
- **Post-Apply Existing Security, Dropship & Regression Suites (`PV2-Leak-existing-applied.log`):**
  - `sec0a-fin001-002-reporting.test.mjs`, `sec0a-w4-refunds-samples.test.mjs`, `sec0a-w4-escrow-protection.test.mjs`, `sec0a-w8-no-vat-free-zone.test.mjs`, `sec0a-fin004-015-paylater-poolpi.test.mjs`, `sec0a-fin010-aggregator-dropship.test.mjs`, `sec0a-fin012-checkout-overpayment.test.mjs`, `sec0a-fin017-bo001-staff-approvals.test.mjs`, `ds10-dropship.test.mjs`, `ds8-dropship.test.mjs`, `ds-open-access.test.mjs`, `staff-auth.test.mjs`, `rls.test.mjs`, `step4.test.mjs`: all PASS (`EXIT=0`).
  - `w3b-warehouse.test.mjs` / `w6-warehouse.test.mjs`: hit Postgres `out of shared memory` (`max_locks_per_transaction`) inside their pre-test `later`-migration unwind loop (`EXIT=1`, unrelated to 333–335).
  - `customer-columns.test.mjs`: `215` hidden columns refused (`rfqs.billable_event_id` matches `scripts/hidden-columns.mjs`; zero `333–335` column drift or readable internal columns); pre-existing baseline drift on 5 legacy tables + 4 legacy views/tables.
- **Pre-apply Clean-329 Restore Evidence:** `PV2-Leak-unwind-329.log` (`UNWIND_EXIT=0`), `PV2-Leak-verify-329.log`.
- **TypeScript & Vitest:** `PV2-Leak-tsc.log` (`npx tsc --noEmit -p .`, `EXIT=0`), `PV2-Leak-vitest.log` (`npx vitest run`, `144` files / `1453` tests passed, `EXIT=0`).
- **Column Read Check:** `PV2-Leak-column-reads.log` (`node scripts/check-column-reads.mjs`: `rfqs.billable_event_id` clean, zero unreviewed 333–335 reads).


