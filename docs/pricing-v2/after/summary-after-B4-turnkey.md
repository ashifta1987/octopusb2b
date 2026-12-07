# B4-turnkey — Pricing v2 After-State Audit Summary

**Scope:** Turnkey & Manufacturing (IDs `16–21`, Visit China `09`, Audit overlap `06`) on `feature/pricing-v2`. Staging at migration `337`; live untouched at `309`; all `TK`/`SRC` switches OFF and governed rate tables empty (`0` rows, `NULL`/`UNSET`) by design.

## Before → After Counts
- **Coverage (27 rows):**
  - Before: `partial` 18, `present but unverified` 3, `missing` 3, `conflicting` 1, `duplicate` 1, `quote only` 1
  - After: `existing verified` 3, `partial` 21, `conflicting` 1, `duplicate` 1, `quote only` 1, `missing` 0, `present but unverified` 0
- **Wallet Readiness (11 rows):**
  - Before: `PARTIAL` 7, `MISSING` 2, `NOT APPLICABLE` 2
  - After: `PARTIAL` 7, `MISSING` 2, `NOT APPLICABLE` 2

## What Is Now Possible (Verified on Staging)
- **Governed Turnkey & Rule Tables (`324`, `327`, `329`, `337`):** `tk_service_versions`, `tk_person_day_rates`, `tk_quote_milestones`, `tk_project_expenses` (`cost_minor` hidden), `tk_inspections` widened for `process_qc`, `commercial_rule_versions` (`tk_*` caps/deposit/waiver/retention), and `published_tk_service_rates` exist with 2-person approval/publish/rollback (`pv2-schema-rates.test.mjs`, `pv2-core-governance.test.mjs`, `pv2-fix2.test.mjs` PASS).
- **Calculator E & Admin UI (`331`, `337`, `PV2-UI1/UI3/UI4a`):** `pricing_calc_turnkey` simulates project fees, free drawing allowance, AM waiver, non-duplicate coordination, Visit China fallback, person-days, and expenses (`pv2-engine.test.mjs` PASS); `/admin/pricing/rates/TK` & `PLATFORM`, `/admin/pricing/readiness`, `/admin/pricing/launch`, and gated Calculator E embeds pass Classic/ODS E2E (`pv2-calculators`, `pv2-pricing-reports`, `pv2-pricing-admin`).
- **Gateway & Billing Protections (`322`, `332`, `333–335`, `337`):** `pay_service_proforma` enforces `billing_controls` emergency stop (`DEBITS_PAUSED`) and `wallet_enabled`; `core_request_service` (`06` overlap) removes `coalesce(...,0)` zero fallback, fixes idempotency, records `billable_events`, and routes rejections via capped `refund_event`; `charge_event_keys('06/19')` & `pricing_check_quote_loss_flag('tk_quote')` exist (`pv2-wallet-gateway`, `pv2-billing-protections`, `pv2-leakage` PASS).
- **Newly Verified Baseline Items:** `16.3-reports`, `20.3-am-assignment-cover`, and `09.5-visit-china-hotel-help` (`is_zero=true` FREE) verified passing in Classic E2E (`turnkey-t3`, `turnkey-t5`, `turnkey-t6`, `turnkey-t7`).

## What Is Still Missing / Blocked / Unfinished
- **Operational `tk_*` RPCs Unwired to PV2:** `tk_propose_fee`, `tk_decide_drawing`, `tk_propose_inspection_fee`, `tk_send_client_quote`, `tk_request_trip`/`tk_trip_estimate` still read legacy read-only `tk_services` / `site_settings` with hardcoded `<FREE_ALLOWANCE>`, `<PCT>%`, `<MULTIPLIER>`, caps, USD-only lock, and client `tripPrice()`; AM waiver threshold (`20.2`) and `charge_event_keys('06/19')` are not wired into operational RPCs.
- **Missing Operational Workflows (`18.1`, `21.5`, `21.6`):** `tk_create_inspection` still rejects `process_qc`; zero operational RPCs/UI exist to invoice `tk_quote_milestones` or approve/rebill `tk_project_expenses`.
- **Wallet UI & Lifecycle Gaps (`PV2-UI2` incomplete):** `PV2-UI2-e2e-ods.log` unfinished; `CustomerEmergencyStopBanner` is on `/account/invoices` only (missing on `/account/turnkey/[code]`); `DEBITS_PAUSED` unmapped in `payTurnkeyFeeAction` & `payProformaFromWallet`; `TkPayFeeButton` (classic) uses per-render `randomUUID()`; project cancel does not void unpaid proformas; no paid refund UI; `06/19` active price conflict & un-invoiced `paid_via='invoice'` remain; passport purge cron not scheduled.

## Top Remaining Gaps
1. Wire `tk_*` fee, drawing, quote, inspection, and Visit China RPCs to `tk_service_versions` / `commercial_rule_versions` and retire hardcoded literals, client `tripPrice()`, and `06/19` price duplication.
2. Build operational RPCs/UI for `18.1` Process QC (`tk_create_inspection`), `21.5` multi-milestone invoicing, and `21.6` expense approval/rebilling.
3. Auto-void unpaid Turnkey proformas on `tk_set_project_status('cancelled')`, wire paid refund UI (`issue_payment_refund`), and fix `payment_option_settings` / `pay_service_proforma` -> `billable_events`.
4. Finish `PV2-UI2` ODS verification, add `CustomerEmergencyStopBanner` + `DEBITS_PAUSED` mapping on `/account/turnkey/[code]`, fix classic `TkPayFeeButton` `randomUUID()`, and include trip dues in ODS `TurnkeyDetailView`.
5. Schedule `tk_purge_trip_passports_by_setting()` with storage file deletion and fix `turnkey-t3`/`t6`/`t7` DB test unwinds + ODS Turnkey E2E porting.
