# PV2-B — Wallet Management (Migration 323)

**Worker:** PV2-B  
**Branch:** `feature/pricing-v2`  
**Migration:** `supabase/migrations/20261101000323_pv2_wallet_management.sql` (+ `supabase/migrations/down/20261101000323_pv2_wallet_management.down.sql`) — **Applied to staging** (`public._migrations` verified)  
**Dependencies:** Builds on PV2-A migration `322` (`billing_controls`, `billable_events`, `pay_event`/`refund_event`, `wallet_enabled` enforcement, stub `wallet_mandate_ok`). Only `wallet_mandate_ok(uuid, text, text, bigint)` from `322` is replaced; no other PV2-A function is modified.  
**Commercial-Value Rule:** Zero real prices, percentages, limits, allowances, thresholds, or operating expenses appear in code, migrations, tests, docs, or logs. All new fields default NULL / OFF and nothing is seeded.

---

## Summary of Changes

### 1. Consent / Mandates (`wallet_mandates`, `wallet_mandate_terms`)
- **`public.wallet_mandates`**: customer-authorised auto-debit mandates keyed by `(org_id, currency, service_code, store_connection_id NULLABLE)`.
  - `per_transaction_limit_minor`, `period_limit_minor`, `period` (`daily` | `weekly` | `monthly`), and `expires_at` are all **nullable** (`NULL` = no limit / no expiry configured; zero rows seeded).
  - Tracks `status` (`active` | `revoked` | `expired`), `accepted_by`, `accepted_at`, `terms_version`, `terms_version_id`, `approved_price_version`, `mandate_version`, `revoked_by`, `revoked_at`, `revoke_reason`.
  - Unique partial index enforces at most one `active` mandate per `(org_id, currency, service_code, store_connection_id)`.
- **`public.wallet_mandate_terms`**: optional per-service (`or '*'`) required `terms_version` and `price_version` reference table (0 rows seeded; NULL = unset). Updated via staff/admin RPC `set_wallet_mandate_terms_requirement(...)` with step-up 2FA (triggers zero debits).
- **Authenticated RPCs** (enforcing `org_members` membership; `create_mandate` & `revoke_mandate` require `owner` or `admin` membership role — never accepts a client-supplied org without membership):
  - `create_mandate(...)` — requires explicit `p_accepted_terms = true`, validates published `terms_versions` & configured policy versions, supersedes prior active mandate and increments `mandate_version`.
  - `revoke_mandate(p_mandate_id, p_reason)` — revokes immediately and continues working even while `billing_controls` emergency stop or `wallet_enabled = false` is active.
  - `list_my_mandates(p_service_code, p_status, p_org_id)` — returns org-scoped mandates with computed `effective_status` and `needs_reconsent` flag.
- **Replaced `wallet_mandate_ok(p_org, p_currency, p_service_code, p_amount_minor)`** (preserving `service_role`-only ACL) + added `wallet_mandate_for_store_ok(...)`:
  - Checks active status, not expired, currency & service match, `terms_versions` still published, `terms_version` & `approved_price_version` match configured requirements (price/terms change outside approved terms forces renewed consent), per-transaction limit, and UTC period spend limit counting captured/refunded `billable_events` in the current period.

### 2. Available vs Reserved Balances & Hold Lifecycle + Scheduled Expiry
- **`public.my_wallet_balances()`** (`authenticated`, `service_role`; zero parameters — uses `my_org_id()` + membership check, never client-supplied org):
  - Returns per currency (`USD`, `CNY`): `available_minor`, `wallet_holds_minor` (from `wallet_holds`), `escrow_holds_minor` (from `escrow_holds`, shown separately), `reserved_minor`, `total_minor` (`available + reserved`), and `pending_transfers_minor`.
- **Extended `wallet_holds`** (`billable_event_id` hidden from `authenticated`, `release_reason`, `updated_at`) + new service-role lifecycle RPCs preserving PV2-A's `place_hold`/`capture_hold`:
  - `reserve_wallet_hold(...)`: multi-currency (`USD`|`CNY`), honours `assert_wallet_debit_allowed()`, enforces `wallet_available()`, prevents cross-org `(service, ref_type, ref_id)` reuse.
  - `capture_wallet_hold(...)`: enforces `billing_new_debits_enabled()`, rejects expired holds (`HOLD_EXPIRED`), captures **exactly once** (rejects differing-amount replay with `HOLD_ALREADY_CAPTURED`), releases partial-capture remainder back to wallet, updates linked `billable_events`.
  - `cancel_wallet_holds(...)` & updated `release_hold(...)`: release unused holds back to wallet (continues working during emergency stop).
  - Updated `expire_holds()` (`expires_at <= now()`, `FOR UPDATE SKIP LOCKED`, **only expires holds**) + scheduled `pg_cron` job `'octopus-expire-holds'` (`*/5 * * * *`) + `/api/cron/expire-holds`.

### 3. Insufficient Balance Handling
- **`wallet_payment_recovery_options(...)`** & **`my_wallet_payment_options(...)`**:
  - Leaves order/service awaiting payment (`status = 'awaiting_payment'`), enforces zero overdraft and zero automatic fallback (`fallback_attempted = false`), and returns `wallet_topup`, `bank_transfer`, and enabled online checkout options.

### 4. Low-Balance Alerts
- **`public.wallet_alert_settings`** (`low_balance_threshold_minor NULLABLE = off`; 0 rows seeded).
- **`set_wallet_low_balance_threshold(...)`** & **`get_my_wallet_alert_settings(...)`**.
- **Trigger `trg_wallet_low_balance_alert`** on `ledger_entries`:
  - Fires a simulated in-app `notifications` row **once per crossing** when `wallet_available` drops below threshold (`dedupe_key` per crossing epoch), suppresses repeat debits below threshold, and resets when balance recovers `>= threshold`.

### 5. Failed Payment Recovery & Duplicate Detection
- **`public.failed_charges`** + **`public.failed_charge_queue`** view (RLS: own org or `is_staff() and can('finance', 'view')`).
- **`public.wallet_duplicate_detections`** (RLS: `is_staff() and can('finance', 'view')`).
- **`wallet_charge_billable_event(...)`** & **`refund_wallet_billable_event(...)`** (wrapping 322's `pay_event` / `refund_event` without altering them):
  - Blocks duplicate business events (`org_id, service_code, ref_type, ref_id` already captured under another `event_key`) and surfaces duplicate attempts & over-refunds into `wallet_duplicate_detections`.
  - Records failed debits in `failed_charges` with `reason_code`; **never blindly retries** after top-ups or revoked mandates.
- **`retry_failed_charge(p_failed_charge_id, p_as_explicit)`**: explicit customer or Finance-approver (`require_step_up()`) retry only; re-validates `billing_controls`, `wallet_enabled`, `wallet_available()`, and `wallet_mandate_ok()` (when autopay).
- **`detect_wallet_duplicates()`**, **`list_my_failed_charges()`**, **`finance_failed_charges_queue()`**, **`finance_duplicate_detections()`**.

### 6. Transaction Statements
- **`my_wallet_statement(...)`** & **`my_wallet_statement_summary(...)`** (`authenticated`, `service_role`; strictly org-scoped via `my_org_id()`, never accepts client-supplied org):
  - Date range, entry type (`topup`, `charge`, `hold`, `release`, `refund`, `adjustment`, `withdrawal`, `fx`), linked invoice/receipt/credit-note number & type, business reference, status, customer-safe reason, and chronological `running_balance_minor`, with `opening - debits + credits = closing`.
  - Zero internal margin, cost, staff note, or cross-tenant data leaked.
- **TypeScript fixes & helpers**:
  - `lib/core/wallet-helpers.ts`: pure helpers including `kindOf` fix classifying both `hold:` and `hold_prot:` under `'hold'` (previously `hold_prot:` mapped to `'other'`), `computeWalletBalanceBreakdown`, `verifyStatementIntegrity`, `sanitizeCsvCell`, `isMandateExpired`, `isWithinMandateLimits`.
  - `components/account/ledger-data.ts`: imports `kindOf` from `lib/core/wallet-helpers.ts`.
  - `lib/core/wallet.ts`, `lib/format.ts`, `app/api/cron/[job]/route.ts`, `scripts/hidden-columns.mjs`.

### 7. Daily Reconciliation
- **`public.wallet_reconciliation_runs`** & **`public.wallet_reconciliation_findings`** (staff `finance:view` only).
- **`run_daily_wallet_reconciliation(p_trigger_source)`** (strictly **read-only** on financial tables; never auto-corrects):
  - Checks: (a) ledger vs accounting (`ledger_unbalanced`, `negative_wallet`), (b) holds subledgers (`hold:` vs `wallet_holds`, `hold_prot:` vs `escrow_holds` — fixing baseline gaps), (c) `billable_events` & refunds vs `journals`, (d) `payment_settlements` vs `payment_checkouts` & journals, (e) duplicate business events & over-refunds.
  - Raises `staff_notify` alert to Finance when `discrepancy_count > 0`.
- Integrated into `run_payment_reconciliation()` and scheduled daily via `pg_cron` (`'octopus-wallet-reconciliation'`, `'0 1 * * *'`) + `/api/cron/wallet-reconciliation`.

### 8. Independent Manual Adjustment Approval
- **`public.wallet_adjustments`** + `seq_wallet_adjustment` linked to `staff_approvals` (`kind = 'wallet_adjustment'`).
- **`request_wallet_adjustment(...)`** & **`decide_wallet_adjustment(...)`**:
  - Maker = Finance (`finance:create|edit|approve` or `admin`) + step-up 2FA + reason (`>= 5` chars).
  - Checker = **different** Finance/Admin (`MAKER_CANNOT_APPROVE` enforced in RPC + DB constraint) + step-up 2FA.
  - Debit adjustments honour `billing_controls` emergency stop & `wallet_available()` (no overdraft); credit adjustments continue working during emergency stop.
  - Posts linked balanced journal (`stream = 'adjustment'`, `ref_type = 'adjustment'`) and writes old/new balance `audit_log` rows on both request and decision.

---

## Verification & Staging Apply Evidence
Logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Staging Apply Status:** Moved from `docs/pricing-v2/wip/` to `supabase/migrations/` (+ `down/`) once `322` was applied and `pgrep -f "playwright test"` was empty.
  - `node scripts/check-migration-roundtrip.mjs 323`: PASS (`0` schema diffs across `46654` schema items, `EXIT=0`) — `PV2-B-roundtrip.log`.
  - `node scripts/db-migrate.mjs --staging`: PASS (`20261101000323_pv2_wallet_management.sql … ok`, only `323` pending, `EXIT=0`) — `PV2-B-migrate.log`.
  - Notified PV2-Core (`e6f3df68-031c-4c8d-80ec-48eac2425bb6`) immediately after apply; `324–326` subsequently applied cleanly.
- **TypeScript:** `PV2-B-tsc.log` (`npx tsc --noEmit -p .`, `EXIT=0`).
- **Vitest:** `PV2-B-vitest.log` (`npx vitest run` — `140` files / `1422` tests passed, including `tests/unit/pv2-wallet-management.test.ts` with `7` tests, `EXIT=0`).
- **Before (fail-before):** `PV2-B-before.log` (`SKIP_323=1 node supabase/tests/pv2-wallet-management.test.mjs` — `19` checks failed / crashed on missing `wallet_mandates`, `EXIT=1`).
- **After (against applied staging DB):** `PV2-B-after-applied.log` (`node supabase/tests/pv2-wallet-management.test.mjs` — all `65` checks passed, `EXIT=0`).
- **Existing Wallet & Security DB Suites (post-apply against staging):** `PV2-B-existing-suites-applied.log` (+ earlier in-tx `PV2-B-existing-suites.log` / `PV2-B-existing-suites-extra.log`):
  - `pv2-wallet-gateway.test.mjs`: PASS (`EXIT=0`)
  - `wallet-credit.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-w4-wallet-sample-stock.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-w4-escrow-protection.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-w4-refunds-samples.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-fin012-checkout-overpayment.test.mjs`: PASS (`EXIT=0`)
  - `one-app-shared.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-fin017-bo001-staff-approvals.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-w11-default-expression-helpers.test.mjs`: PASS (`EXIT=0`)
  - `payments-three-options.test.mjs`: `NO_PAYMENT_PROVIDER_ENABLED` post-apply because staging `payment_provider_settings.mock.enabled` is now `false` after Playwright cleanup (previously passed all checks in `PV2-B-existing-suites.log` while `'mock'` was enabled).
  - `customer-columns.test.mjs` & `scripts/hidden-columns.mjs`: `wallet_holds` (`['billable_event_id', 'created_by']`) matches cleanly; zero `322`/`323` columns flagged; only pre-existing staging baseline drift on 5 legacy tables (`shipments`, `tracking_events`, `ledger_entries`, `store_orders`, `dropship_products`) + legacy `private_pools` / `stock_purchases` / `wh_stock_disposals` / `invoice_lines`.
