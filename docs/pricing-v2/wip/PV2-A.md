# PV2-A — Wallet Gateway, Controls, Idempotency & Unset Pricing (Migration 322)

**Worker:** PV2-A  
**Branch:** `feature/pricing-v2`  
**Migration:** `20261101000322_pv2_wallet_gateway_controls.sql` (+ `down/20261101000322_pv2_wallet_gateway_controls.down.sql`)  
**Commercial-Value Rule:** Zero real prices, percentages, limits, or thresholds appear in code, migrations, tests, docs, or logs. All test assertions use ephemeral non-commercial values inside rolled-back transactions on staging.

---

## Summary of Changes

### 1. Billing Controls & Emergency Stop
- Added singleton table `public.billing_controls` (`id = 1`, `new_debits_enabled boolean not null default true`, `emergency_stop_reason text`, `paused_at`, `paused_by`, `updated_at`, `updated_by`).
  - Default `new_debits_enabled = true` preserves existing behaviour where `wallet_enabled` is on, while establishing the global emergency stop switch.
  - RLS enabled; direct reads/writes revoked from `public`, `anon`, `authenticated`; `service_role` full access; `billing_controls_staff_read` (`is_staff()`) policy.
- Added internal guards (`service_role` only per migration 278):
  - `public.billing_new_debits_enabled() returns boolean`
  - `public.assert_wallet_debit_allowed() returns void` — checks `billing_controls.new_debits_enabled` (`DEBITS_PAUSED`) then `setting_bool('wallet_enabled')` (`WALLET_DISABLED`).
- Added staff/admin RPCs:
  - `public.get_billing_controls()` (`authenticated`, `service_role`; requires `is_staff()` or `service_role`).
  - `public.admin_set_new_debits_enabled(p_enabled boolean, p_reason text default null)` (`authenticated`, `service_role`; requires `is_admin()` + `require_step_up()`, logs old and new states to `audit_log`).
- Wired `assert_wallet_debit_allowed()` / `billing_new_debits_enabled()` across ALL wallet debit / hold / capture paths:
  - `wallet_charge` (after idempotency check)
  - `place_hold` (after idempotency check; uses `wallet_available`)
  - `capture_hold` (checks `billing_new_debits_enabled()` -> `DEBITS_PAUSED` after idempotency check)
  - `create_escrow_hold_internal` (`funding_method = 'wallet'`, uses `wallet_available`)
  - `ds_order_charge_core` (`v_opt in ('wallet', 'protection')`, leaves `store_orders` unpaid without falling back to another method)
  - `create_dropship_sample_order` (after `v_existing` idempotency check, uses `wallet_available`)
  - `ds_billing_charge` (after eligibility/already-paid checks, uses `wallet_available`; `ds_billing_jobs` catches exceptions safely and does not move `grace` subscriptions to `paused` when `DEBITS_PAUSED` / `WALLET_DISABLED`)
  - `ds_order_autopay_waiting` (exits loop early on `WALLET_DISABLED` / `DEBITS_PAUSED`)
  - `subscribe_saas_plan` (`pay_now` + `wallet` branch)
  - `ds10_reweigh_decide` (`charge` branch; `absorb` remains permitted)
  - `record_ad_click` (before budget/balance check so emergency stop/disabled wallet does not pause campaigns)
  - `join_pool` (`p_pay_source = 'wallet'`)
  - `pay_service_proforma` (`p_method = 'wallet'`)
  - `record_payment` (`p_method = 'wallet'`, after `p_provider_event` idempotency check)
- Refunds, releases, and reversals (`refund_event`, `release_hold`, `refund_capture`, `issue_payment_refund`, `transition_service_request('rejected')`) and read/statement views continue working when debits are paused or `wallet_enabled = false`.

### 2. `billable_events` & `billable_event_refunds`
- Added `public.billable_events` (`id`, `event_key` UNIQUE, `org_id`, `division_id`, `currency`, `service_code`, `stream`, `kind`, `mode`, `amount_minor` nullable until priced with `CHECK >= 0`, `refunded_minor`, `pending_refund_minor`, `status` in `pending|captured|failed|released|refunded`, `journal_id`, `document_id`, `calc_id`, `ref_type`, `ref_id`, `memo`, `error_code`, `created_by`, `created_at`, `updated_at`, plus refund cap `CHECK`).
- Added `public.billable_event_refunds` (`id`, `billable_event_id`, `refund_key` UNIQUE, `org_id`, `currency`, `amount_minor > 0`, `status`, `reason`, `journal_id`, `created_by`, `created_at`, `updated_at`).
- RLS enabled on both tables; direct client privileges revoked (`public`, `anon`, `authenticated`); `service_role` only.
- Added customer-safe view `public.my_billable_events` (`with (security_barrier = true)`, `org_id in (select my_org_ids())`, no internal/margin/actor columns) and safe RPC `public.list_my_billable_events(integer, integer)` (`SECURITY DEFINER`, `authenticated`, `service_role`).

### 3. Wallet Gateway & Mandate Stub (`pay_event`, `refund_event`, `wallet_mandate_ok`)
- `public.wallet_mandate_ok(p_org uuid, p_currency text, p_service_code text, p_amount_minor bigint)` (`service_role` only): stub returning `false` until PV2-B (migration 323) replaces it with the live `wallet_mandates` check. Documented and aligned with PV2-B `323` (`wallet_mandate_for_store_ok`).
- `public.pay_event(...)` (`service_role` only):
  1. Validates key, org, currency (`USD`|`CNY`), service code, mode (`explicit`|`autopay`).
  2. Rejects `NULL` `p_amount_minor` with `RATE_UNSET` (never charges or treats NULL as zero); rejects `< 0` with `INVALID_AMOUNT`.
  3. Acquires `pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org::text, v_cur)))`.
  4. Checks existing `billable_events` row (`FOR UPDATE`): refuses cross-org `event_key` reuse or parameter mismatch (`EVENT_KEY_CONFLICT`), and returns captured/refunded replay idempotently (`replayed: true`).
  5. For `p_amount_minor > 0`: enforces `assert_wallet_debit_allowed()`, enforces `wallet_mandate_ok()` when `p_mode = 'autopay'` (`AUTOPAY_MANDATE_REQUIRED`), checks `wallet_available(p_org, v_cur) >= p_amount_minor` (`WALLET_INSUFFICIENT`, no overdraft, no fallback).
  6. Inserts `billable_events` first (`on conflict (event_key) do nothing` guards concurrent cross-org races).
  7. For explicit `p_amount_minor = 0` (FREE per Owner Decision 7 Dec 02:52): marks `status = 'captured'`, `journal_id = null` (no debit/journal), idempotent.
  8. For `p_amount_minor > 0`: posts balanced journal via `post_journal` with idempotency key `'ev:' || v_key`, sets `division_id` (or `report_line = 'advertising'` for `ads`), updates `billable_events` to `captured`, writes audit row.
- `public.refund_event(...)` (`service_role` only):
  - Links reversal to original `billable_events` row, locks wallet then event row (deadlock-free order), enforces idempotency on `refund_key`, caps refunds at `amount_minor - (completed + pending)`, posts balanced reversal journal crediting wallet (allowed even during emergency stop / `wallet_enabled = false`), updates `refunded_minor` and `status = 'refunded'` when fully refunded.

### 4. Idempotency-After-Insert & Missing Service Price (`QUOTE_REQUIRED` vs Explicit `0` `FREE`)
- Added `rfqs.idempotency_key` (hidden column in `scripts/hidden-columns.mjs`, unique partial index `(org_id, idempotency_key)`), `rfqs.pricing_status` (`PRICED` | `FREE` | `QUOTE_REQUIRED`), `rfqs.paid_via`; `service_requests.pricing_status`; `saas_subscriptions.idempotency_key` (hidden column in `scripts/hidden-columns.mjs`, unique partial index `(org_id, idempotency_key)`).
- Fixed pre-insert idempotency (with per-org-key advisory locks) in `core_submit_rfq`, `core_request_service`, `create_dropship_product_request`, and `subscribe_saas_plan` (replays create zero new RFQs, DPRs, subscriptions, invoices, or charges).
- Removed silent `coalesce(current_service_price(...), 0)` coercion in `core_submit_rfq`, `core_request_service`, and `create_dropship_product_request`:
  - `NULL` (`UNSET`): accepted without blocking the customer, `fee_minor = 0`, `pricing_status = 'QUOTE_REQUIRED'`, `paid_via = 'quote_required'`, `service_requests.status = 'requested'`, records unpriced pending `billable_events` row (`amount_minor = NULL, kind = 'quote'`), notifies `operations` staff via `staff_notify`.
  - Explicit `0` (`FREE` per Owner Decision 7 Dec 02:52): `pricing_status = 'FREE'`, `paid_via = 'free'`, `service_requests.status = 'paid'`, calls `pay_event(..., 0)` (no journal/debit).
  - Configured `> 0`: `pricing_status = 'PRICED'`, charges wallet via `pay_event` when `wallet_enabled = true` (or records pending `billable_events` with `paid_via = 'invoice'` when `wallet_enabled = false`, preserving existing Request Center / Shop behaviour).

### 5. App / Test Support Files Touched (Non-UI)
- `lib/api/problem.ts`: mapped `DEBITS_PAUSED`, `AUTOPAY_MANDATE_REQUIRED`, `EVENT_KEY_CONFLICT` (409) and `RATE_UNSET` (422).
- `scripts/hidden-columns.mjs`: added `idempotency_key` to `rfqs` and `saas_subscriptions` hidden lists.
- Existing DB wallet tests updated minimally to ensure `wallet_enabled = true` inside their rolled-back txns (`wallet-credit.test.mjs`, `sec0a-w4-wallet-sample-stock.test.mjs`, `sec0a-w4-escrow-protection.test.mjs`, `sec0a-w4-refunds-samples.test.mjs`, `payments-three-options.test.mjs`, `ds8-dropship.test.mjs`, `ds10-dropship.test.mjs`, `one-app-shared.test.mjs`, `rls.test.mjs`, `cost-centres.test.mjs`).
- New DB suite: `supabase/tests/pv2-wallet-gateway.test.mjs`.

---

## Verification Results (Staging + Local)
Evidence folder: `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`

- **Playwright Gate & Staging Apply:** Waited until `pgrep -f "playwright test"` returned empty, verified `20261101000322_pv2_wallet_gateway_controls.sql` was the sole pending migration, applied via `node scripts/db-migrate.mjs --staging` (`PV2-A-migrate.log`, exit 0).
- **Migration Round-Trip (`node scripts/check-migration-roundtrip.mjs 322`):** PASS — `up -> down schema diff is EMPTY (46138 schema items verified identical)` (`PV2-A-roundtrip.log` pre-apply, `PV2-A-roundtrip-post.log` post-apply, exit 0).
- **TypeScript (`npx tsc --noEmit -p .`):** PASS — exit 0 (`PV2-A-tsc.log`).
- **Vitest (`npx vitest run`):** PASS — 140 files / 1422 tests passed (`PV2-A-vitest.log`, exit 0).
- **New Gateway Suite (`supabase/tests/pv2-wallet-gateway.test.mjs`):**
  - Before (`SKIP_MIGRATION=1`): 61 checks failed / 9 passed as expected (`PV2-A-before.log`).
  - After (in-tx and post-apply): **70/70 checks passed** (`PV2-A-intx-pass.log`, `PV2-A-after.log`, exit 0).
- **Existing Wallet Suites (`PV2-A-wallet-suites.log`):**
  - **11/13 passed (exit 0):** `wallet-credit`, `sec0a-w4-wallet-sample-stock`, `sec0a-w4-escrow-protection`, `sec0a-w4-refunds-samples`, `sec0a-fin012-checkout-overpayment`, `sec0a-fin010-aggregator-dropship`, `ds8-dropship`, `ds10-dropship`, `one-app-shared`, `rls`, `cost-centres`.
  - `payments-three-options.test.mjs`: failed on `NO_PAYMENT_PROVIDER_ENABLED` because staging `payment_provider_settings.mock` is `enabled = false` following the Playwright run; when `mock` is enabled inside its rolled-back tx, **all 30 checks pass (exit 0)** (`PV2-A-payments-with-mock.log`).
  - `division-report.test.mjs`: 7/8 checks passed (`per division match` passed, `1147548`); failed on `total === expTotal` due to pre-existing RLS scoping on `expTotal` running as `adm` (verified identical pre-322 `1147548` vs post-322 `1147548`).
- **Extra Affected Suites (`PV2-A-extra-suites.log`):**
  - **PASS (exit 0):** `ch1-shop.test.mjs`, `step3.test.mjs`, `step4.test.mjs`, `ds12-dropship.test.mjs`, `sec0a-w1-definer-hardening.test.mjs`.
  - `request-past-dates.test.mjs`: all 16 functional assertions passed; its inline `275.down -> 275.up` snapshot diff fails because migration `322` now sits above `275`.
- **Hidden-Columns Check (`PV2-A-columns.log`):** `rfqs` (`assigned_to, idempotency_key, is_seed, trace_id`), `service_requests`, and `saas_subscriptions` (`created_by, idempotency_key`) match staging DB; pre-existing drift exists on `shipments`, `tracking_events`, `ledger_entries`, `store_orders`, `dropship_products`, plus `wallet_holds.billable_event_id` staged in `scripts/hidden-columns.mjs` for PV2-B (`323`).

## Open / Handoff Notes for PV2-B (Migration 323) & PV2-C
- PV2-B (`323`) replaces stub `public.wallet_mandate_ok(uuid, text, text, bigint)` with the real `wallet_mandates` check; `wallet_mandate_ok` currently returns `false` so `'autopay'` fails closed with `AUTOPAY_MANDATE_REQUIRED`.
- No UI was modified (per Rule 5/scope, UI updates belong to PV2-C). No commercial values were read, printed, or persisted.

