# PV2-Core — Pricing v2 Status, Governance, Readiness Registry & Department Switches (Migrations 324–326)

**Worker:** PV2-Core  
**Branch:** `feature/pricing-v2`  
**Migrations (Range 324–326):**
- `20261101000324_pv2_status_governance.sql` (+ `.down.sql`)
- `20261101000325_pv2_readiness_registry.sql` (+ `.down.sql`)
- `20261101000326_pv2_department_switches.sql` (+ `.down.sql`)

**Commercial-Value Rule:** Zero commercial values or operating-expense literals appear in code, migrations, seeds, docs, tests, or logs. All new rule fields default `NULL` / `disabled` / `published = false`; all department switches, auto-debit, and live billing flags default `OFF`.

---

## Summary of Changes

### 324 — Status & Governance Foundation
- **Enum `public.pricing_rate_status`:** 10 stored states (`UNSET`, `DISABLED`, `INCLUDED`, `QUOTE_REQUIRED`, `FIXED`, `USAGE`, `PERCENTAGE`, `TIERED`, `PASS_THROUGH`, `INTERNAL_COST`). Per owner decision, `FREE` is NOT stored as an enum member — `FREE` is explicit stored `0` on `FIXED` / `USAGE`.
- **Immutable Money Precision & Classification Helpers (Migration-321 safe, executable by `authenticated` + `service_role`, `anon` revoked):**
  - `pricing_currency_exponent(text)`
  - `pricing_round_half_up(numeric)` and `pricing_round_half_up(numeric, text)`
  - `pricing_calc_intermediate(numeric)`, `pricing_major_to_minor(numeric, text)`, `pricing_minor_to_major(bigint, text)`, `pricing_apply_bp(bigint, integer, text)`, `pricing_convert_minor_intermediate(numeric, text, text, numeric)`
  - `pricing_classify(bigint, pricing_rate_status)` (`NULL` → `UNSET`, `0` → `FREE`, `> 0` → `CHARGEABLE`, `< 0` rejected; honours `DISABLED`, `INCLUDED`, `QUOTE_REQUIRED`, `INTERNAL_COST`)
  - `pricing_rate_shape_valid(...)` (design §2.1 CHECK helper)
  - `pricing_sanitise_csv_cell(text)`
- **RBAC:** Added `pricing` area to `permission_areas`, added `propose` and `publish` to `role_permissions_action_check`, seeded `finance` permissions (`view`, `propose`, `approve`, `publish`), added `pricing_can(text)` and `pricing_other_approvers()`.
- **Typed Rules & Generic Version-Governance Layer:**
  - `commercial_rule_versions`: typed nullable columns (zero prefilled values, `CHECK >= 0`, `INTERNAL_COST` unpublishable constraint, M301 two-person + `owner_override` / `rollback_restore` CHECK constraints, unique active version per `scope_key`, `published boolean default false`).
  - `pricing_governed_tables`: registry for generic governance across `commercial_rule_versions` and future W2 typed version tables (enforced inside hardcoded whitelist `_pricing_governed_whitelist` / `_pricing_inspect_whitelist`).
  - `pricing_version_events`: append-only immutable history table (`BEFORE UPDATE OR DELETE` trigger `guard_pricing_version_events`).
  - `guard_pricing_governed_version()` trigger on `commercial_rule_versions` blocking direct table mutations/deletions and locking commercial fields after submission.
  - Governance RPCs: `pricing_create_draft`, `pricing_update_draft`, `pricing_copy_version`, `pricing_submit_version`, `pricing_approve_version`, `pricing_reject_version`, `pricing_withdraw_version`, `pricing_schedule_version`, `pricing_cancel_version`, `pricing_activate_version`, `pricing_activate_scheduled_versions` (`service_role` scheduled job), `pricing_publish_version`, `pricing_rollback_to_version` (creates a new superseding version restoring historical approved values without mutating history), `pricing_diff_versions`, `pricing_version_impact` (counts + affected IDs only), `pricing_list_versions`, `pricing_export_versions`.
- **Frozen Accepted-Quote Guarantee Hook:**
  - `pricing_quote_freezes` (immutable `BEFORE UPDATE OR DELETE` trigger) + `pricing_freeze_calculation(...)` + `pricing_get_quote_freeze(...)`.

### 325 — Readiness Registry (Metadata Only)
- **Tables:**
  - `pricing_registry` (219 rows seeded from `docs/pricing-v2/coverage-before.csv` columns `ID`, `Sub-ID`, `Department`, `CurrentStatus`, `RequiredFix`, `TestID` via `scripts/generate-pricing-registry-seed.mjs`; redaction-verified for zero commercial tokens).
  - `pricing_registry_gaps` (boolean flags: `missing_db_field`, `missing_calculator`, `missing_billing_integration`, `missing_wallet_integration`, `hardcoded_pricing`, `ignored_setting`, `launch_blocker`).
  - `pricing_registry_sources` (per-source mapping: `registry_id` → `source_table`, `value_column`, `status_column`, `enabled_column`, `version_column`, `scope_filter_col`, `scope_filter_val`).
- **Live Computed RPCs (never store counts; never return rate values):**
  - `_pricing_eval_source_row(...)` (`service_role` only): safe dynamic SQL over a fixed table whitelist + `information_schema.columns` verification, computing only counts/booleans.
  - `pricing_readiness_counts(p_department default null)`: staff-only (`pricing_can('view')`) returning all 14 live counts (`configured`, `unconfigured`, `explicitly_free`, `quote_required`, `disabled`, `pending_approval`, `active_versions`, `missing_db_fields`, `missing_calculators`, `missing_billing_integrations`, `missing_wallet_integrations`, `hardcoded_pricing`, `ignored_settings`, `commercial_launch_blockers`).
  - `pricing_readiness_list(p_filter, p_department, p_limit, p_offset)`: filtered metadata drill-down matching every clickable count.
  - `pricing_readiness_summary()`: overall + per-department live summary.

### 326 — Department Switches & Launch Checks
- **Tables:**
  - `pricing_department_switches`: 10 canonical departments (`SRC`, `MMB`, `POOL`, `TK`, `3PL`, `SHIP`, `DS`, `ADS`, `SAAS`, `WALLET`), all seeded `enabled = false`, `published = false`, `auto_debit_enabled = false`, `live_billing_enabled = false`. Trigger physically forbids department switch transitions from modifying `auto_debit_enabled` or `live_billing_enabled`.
  - `pricing_department_switch_requests`: maker-checker request history with two-person + `owner_override` + `blocking_override` shape constraints.
- **RPCs:**
  - `pricing_launch_checks(p_department)`: returns `{ department, can_enable, blocking_count, warning_count, findings: [{ code, severity, blocking, count }] }` (counts + codes only; probes registry gaps, unconfigured non-quote rates, M322/M323 wallet gateway & mandates, active `fee_versions`/`wh_rate_versions`/`shipping_rate_cards`, active `legal_entities`, and second approver availability).
  - `pricing_propose_department_switch`, `pricing_approve_department_switch` (enforces maker≠checker, `require_step_up()`, blocking checks unless explicit admin `blocking_override` + reason >= 10 chars + audit, and never touches `wallet_enabled` / `auto_debit_enabled` / `live_billing_enabled`), `pricing_reject_department_switch`, `pricing_withdraw_department_switch`, `pricing_rollback_department_switch`, `pricing_list_department_switches`.

### TypeScript Types
- Added `lib/pricing/types.ts` (metadata & interface types only).

---

## Verification & Evidence
Logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Before (fail-before):** `PV2-Core-before.log` (`PV2_NO_MIGRATION=1` fails as expected before 324–326)
- **After (pass in-txn):** `PV2-Core-after.log` (`node supabase/tests/pv2-core-governance.test.mjs` — all checks passed)
- **Draft schema round-trip (wip):** `PV2-Core-roundtrip-wip.log` (324, 325, 326 each have empty up → down schema diff)
- **TypeScript:** `PV2-Core-tsc.log` (`npx tsc --noEmit -p .` — exit 0)
- **Vitest:** `PV2-Core-vitest.log` (`npx vitest run` — 140 files, 1422 tests passed)
- **Existing DB suites (324–326 loaded in-txn):** `PV2-Core-existing-suites.log`, `PV2-Core-existing-suites-extra.log`:
  - `fee-owner-override.test.mjs`: PASS
  - `step6b.test.mjs`: PASS
  - `w1-warehouse.test.mjs`: PASS
  - `ds16-owner-decisions.test.mjs`: PASS
  - `sec0a-w4-refunds-samples.test.mjs`: PASS
  - `sec0a-w11-default-expression-helpers.test.mjs`: PASS (zero default/CHECK/index expressions closed to `authenticated`)
  - `shop-cart.test.mjs`: 66/66 functional checks passed; skips 195 roundtrip check (`SKIP_ROUNDTRIP` due to >25 later migrations on staging)
  - `w6-warehouse.test.mjs`: pre-existing staging failure (`LINE_OWNER_MISMATCH` / concurrent `journals_number_key` also reproduces without 324–326)
  - `customer-columns.test.mjs`: 0 new tables flagged in section 3; pre-existing/PV2-A working-tree `hidden-columns.mjs` mismatches + concurrent Playwright deadlock
- **Blocked / Pending for Final Staging Apply:**
  - Cannot move `324–326` to `supabase/migrations/` or run `check-migration-roundtrip.mjs` / `db-migrate.mjs --staging` until (a) `322` (`PV2-A`) and `323` (`PV2-B`) are applied to staging `_migrations` (currently at `321`, both `322` and `323` are still in `docs/pricing-v2/wip/`), and (b) `pgrep -f "playwright test"` is empty (currently `86821`/`86885` `batch2-dropship-escrow.spec.ts` is running). Ready to resume immediately for staging apply + native verification.
