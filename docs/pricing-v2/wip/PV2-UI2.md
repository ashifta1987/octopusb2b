# PV2-UI2 — Pricing v2 Customer & Staff/Finance Wallet UI (Classic & ODS)

**Worker:** PV2-UI2  
**Branch:** `feature/pricing-v2`  
**Scope:** UI, loaders, server actions, pure helpers, unit tests, and Playwright E2E only (**zero DDL/migrations**). Built against staging migrations `322` (`PV2-A`) and `323` (`PV2-B`), re-confirmed unchanged through migration `337`.  
**Commercial-Value Rule:** Zero commercial rates, limits, percentages, allowances, or thresholds in code, UI, docs, or logs. All unreleased services/features display `"Available at launch"` without prices, and `wallet_enabled` / `billing_controls` stay unchanged outside E2E `beforeAll`/`afterAll` snapshots.

---

## Per-Item Status Checklist (Items 1–12)

| # | Area | Requirement Summary | Status | Where / Notes |
|---|---|---|---|---|
| 1 | Customer | Available / reserved (`wallet_holds` vs `escrow_holds` separated) / total balances via `my_wallet_balances` | **DONE** | `lib/core/wallet-customer.ts`, `components/account/wallet-view.tsx`, `app/ods/account/wallet/_lib/loaders.ts`, `app/ods/account/wallet/_components/wallet-view.tsx` |
| 2 | Customer | Statement & history (date range, type, linked doc, reason, status, running balance) via `my_wallet_statement` + `my_wallet_statement_summary` + customer-safe CSV export | **DONE** | `components/account/wallet-controls-client.tsx`, `app/ods/account/wallet/_components/wallet-controls-ods.tsx`, `app/account/wallet/statement/route.ts` |
| 3 | Customer | Transaction detail view (customer-safe fields + linked `my_billable_events` summary) | **DONE** | `TransactionDetailModal` in `wallet-controls-client.tsx`, `Modal` in `OdsWalletStatementPanel` (`wallet-controls-ods.tsx`) |
| 4 | Customer | Auto-debit controls (all OFF by default, explicit opt-in via `create_mandate` + terms acceptance + `terms_version`, empty limit = no limit, expiry, immediate revoke, disclosures, `"Available at launch"` gating when wallet/service disabled, no prices) | **DONE** | `wallet-controls-client.tsx`, `wallet-controls-ods.tsx`, `app/account/wallet/actions.ts` (note: M323 `create_mandate`/`revoke_mandate` require `owner` or `admin` membership role; UI shows read-only notice for other member roles) |
| 5 | Customer | Low-balance alert threshold (optional, off by default) via `get_my_wallet_alert_settings` / `set_wallet_low_balance_threshold` | **DONE** | `wallet-controls-client.tsx`, `wallet-controls-ods.tsx`, `app/account/wallet/actions.ts` |
| 6 | Customer | Failed charges list + explicit-only `'Pay now / Top up / Pay another way'` recovery via `list_my_failed_charges`, `my_wallet_payment_options`, `retry_failed_charge(..., true)` | **DONE** | `wallet-controls-client.tsx`, `wallet-controls-ods.tsx`, `app/account/wallet/actions.ts` |
| 7 | Customer | Separate wallet/protection holds list with permitted customer release/dispute actions + wallet-disabled `"Available at launch"` keeping history/invoices/refunds accessible | **DONE** | `withdrawPledgeHoldAction` (`withdraw_pledge` for `pool_pledge`), `disputeEscrowHoldAction` (`open_escrow_dispute` for protection holds); `release_hold` is `service_role`-only in M322/323 so non-pledge service holds display completion/expiry status; wallet-disabled notice leaves statement/invoices/refunds open |
| 8 | Staff/Finance | Emergency stop panel (`get_billing_controls`, admin-only `admin_set_new_debits_enabled` + required reason + step-up 2FA) + red banner on all wallet/finance screens while debits paused (`"New debits paused — refunds and history unaffected"`) | **DONE** | `components/wallet/emergency-stop-banner.tsx`, `components/admin/wallet-pv2-client.tsx`, `app/ods/admin/wallet/_components/wallet-pv2-ods.tsx`, `app/admin/wallet/pv2-actions.ts`, wired across Classic & ODS `/admin/wallet`, `/admin/finance/*`, `/ods/office/accounts/*`, `/office/orders/[id]`, and customer wallet/ledger/invoices/orders |
| 9 | Staff/Finance | Failed-charge queue (`finance_failed_charges_queue` + Finance step-up retry) & duplicate detections (`finance_duplicate_detections` + `detect_wallet_duplicates`) | **DONE** | `components/admin/wallet-pv2-client.tsx`, `app/ods/admin/wallet/_components/wallet-pv2-ods.tsx`, `lib/core/wallet-staff.ts` |
| 10 | Staff/Finance | Daily reconciliation runs & findings viewer (`wallet_reconciliation_runs`, `wallet_reconciliation_findings`, `run_daily_wallet_reconciliation('manual')`) + finding detail modal | **DONE** | `components/admin/wallet-pv2-client.tsx`, `app/ods/admin/wallet/_components/wallet-pv2-ods.tsx`, `lib/core/wallet-staff.ts` |
| 11 | Staff/Finance | Manual adjustment request & independent approval (`request_wallet_adjustment`, `decide_wallet_adjustment`; maker != checker, step-up 2FA, before/after balances shown) | **DONE** | `components/admin/wallet-pv2-client.tsx`, `app/ods/admin/wallet/_components/wallet-pv2-ods.tsx`, `app/admin/wallet/pv2-actions.ts` |
| 12 | Baseline bugs & retirement | Fix `getWalletFunds()` credit addition; remove hardcoded `'USD'` across wallet/header/home; fix Classic `orders/[id]` missing `onPayNowWalletAction`; retire stale credit-facility forms behind `'Retired (Migration 314)'` notice | **DONE** | See before/after evidence below |

---

## Before / After Summary for Baseline Bugs & Retirement (Item 12)

1. **`getWalletFunds()` (`components/account/data.ts` + `lib/core/wallet-helpers.ts`)**
   - **Before:** Added `balance + credit` (`available = balance + credit`) even though M314 retired wallet overdraft credit.
   - **After:** Uses `mapWalletFundsResult(data)` which sets `credit = 0` and reads `available_minor` (`greatest(0, balance)` when null). Updated all callers across `app/account/orders/[id]/page.tsx`, `app/ods/account/orders/_lib/loaders.ts`, `app/(store)/**`, and `app/ods/(site)/**`.

2. **Hardcoded `'USD'` Removal**
   - **Before:** Customer wallet views (`components/account/wallet-view.tsx`, `app/ods/account/wallet/_lib/loaders.ts`, `wallet-view.tsx`), top-up transfer forms (`components/account/transfer-form.tsx`, `transfer-slip-form.tsx`), header/account home loaders (`lib/core/account.ts`, `components/shell/account-shell.tsx`, `app/account/page.tsx`, `app/ods/account/_lib/loaders.ts`, `app/ods/account/_components/home-panels.tsx`) hardcoded `'USD'` on wallet labels and amounts.
   - **After:** Resolves currencies dynamically from `my_wallet_balances()` / `current_platform_currency()`, supports multi-currency selection (`USD`, `CNY`, and per-currency statement filters), and formats header/home wallet cards with the org's resolved wallet currency.

3. **Classic `app/account/orders/[id]/page.tsx` `<ChooseHowToPay>` Wallet Action**
   - **Before:** `<ChooseHowToPay>` omitted `onPayNowWalletAction`, keeping the `'Pay now · Wallet'` button permanently disabled on Classic order pages.
   - **After:** Passes `onPayNowWalletAction={payFromWallet.bind(null, id)}` (verified enabled in Classic Playwright E2E).

4. **Retired Credit Facility UI (`app/admin/wallet/page.tsx` & `app/ods/admin/wallet/_components/wallet-screen.tsx`)**
   - **Before:** Rendered editable wallet overdraft credit limit forms alongside active wallet tools.
   - **After:** Surrounded by a `"Retired (Migration 314): Wallet overdraft credit is retired and credit limits are zero"` warning banner with legacy read/zero-clear tools tucked inside a collapsed `<details data-testid="retired-credit-facility">` element, while keeping existing ODS `WalletActions` exports intact for existing unit test contracts (`tests/unit/ods-office-accounts-b.test.ts`).

---

## Files Touched & Added

- **Core / Helpers:** `lib/core/wallet-helpers.ts`, `lib/core/wallet-customer.ts`, `lib/core/wallet-staff.ts`, `lib/core/account.ts`, `lib/format.ts`
- **Customer Components & Routes (Classic + ODS):**
  - `components/account/data.ts`, `components/account/transfer-form.tsx`, `components/account/wallet-view.tsx`, `components/account/wallet-controls-client.tsx`, `components/shell/account-shell.tsx`
  - `app/account/page.tsx`, `app/account/wallet/page.tsx`, `app/account/wallet/actions.ts`, `app/account/wallet/statement/route.ts`, `app/account/dropship/wallet/page.tsx`, `app/account/ledger/page.tsx`, `app/account/invoices/page.tsx`, `app/account/orders/[id]/page.tsx`
  - `app/(store)/pool/[code]/page.tsx`, `app/(store)/pools/start/page.tsx`, `app/(store)/request/[type]/page.tsx`
  - `app/ods/account/_lib/types.ts`, `app/ods/account/_lib/loaders.ts`, `app/ods/account/_components/home-panels.tsx`
  - `app/ods/account/wallet/page.tsx`, `app/ods/account/wallet/_lib/wallet-logic.ts`, `app/ods/account/wallet/_lib/loaders.ts`, `app/ods/account/wallet/_components/transfer-slip-form.tsx`, `app/ods/account/wallet/_components/wallet-view.tsx`, `app/ods/account/wallet/_components/wallet-controls-ods.tsx`
  - `app/ods/account/ledger/page.tsx`, `app/ods/account/invoices/page.tsx`, `app/ods/account/orders/[ref]/page.tsx`, `app/ods/account/orders/_lib/loaders.ts`
  - `app/ods/(site)/pool/[code]/page.tsx`, `app/ods/(site)/pools/start/page.tsx`, `app/ods/(site)/request/[type]/page.tsx`
- **Staff / Finance Components & Routes (Classic + ODS):**
  - `components/wallet/emergency-stop-banner.tsx`, `components/admin/wallet-pv2-client.tsx`
  - `app/admin/wallet/page.tsx`, `app/admin/wallet/pv2-actions.ts`
  - `app/admin/finance/page.tsx`, `app/admin/finance/receivables/page.tsx`, `app/admin/finance/holds/page.tsx`, `app/admin/finance/transfers/page.tsx`, `app/admin/finance/credit/page.tsx`, `app/admin/finance/saas/page.tsx`, `app/admin/finance/cost-centres/page.tsx`, `app/office/orders/[id]/page.tsx`
  - `app/ods/admin/wallet/page.tsx`, `app/ods/admin/wallet/_components/wallet-screen.tsx`, `app/ods/admin/wallet/_components/wallet-pv2-ods.tsx`
  - `app/ods/admin/finance/page.tsx`, `app/ods/admin/finance/receivables/page.tsx`, `app/ods/admin/finance/holds/page.tsx`, `app/ods/admin/finance/transfers/page.tsx`, `app/ods/admin/finance/credit/page.tsx`, `app/ods/admin/finance/saas/page.tsx`
  - `app/ods/office/accounts/credit-notes/page.tsx`, `app/ods/office/accounts/invoices/page.tsx`, `app/ods/office/accounts/ledger/page.tsx`, `app/ods/office/accounts/payments/page.tsx`, `app/ods/office/orders/[id]/page.tsx`
- **Tests:** `tests/unit/pv2-wallet-ui.test.ts`, `tests/e2e/pv2-wallet-ui.spec.ts`

---

## Verification & Evidence (All Re-Run After Final Code Edit)

Evidence directory: `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`

- **TypeScript (`npx tsc --noEmit -p .`):** **PASSED** (`exit 0`) — `PV2-UI2-tsc.log`
- **ESLint (`npx eslint` across all touched wallet UI/helper/test files):** **PASSED** (`0 errors`, `1` pre-existing unused-import warning in `components/shell/account-shell.tsx:6` for `serviceOn`) — `PV2-UI2-eslint.log`
- **Vitest (`npx vitest run`):** **PASSED** — `147` test files / `1487` tests passed (including `tests/unit/pv2-wallet-ui.test.ts` `7/7`) — `PV2-UI2-vitest.log`
- **Production Build (`pnpm build`):** **PASSED** (`exit 0`, `660/660` routes compiled cleanly) — `PV2-UI2-build.log`
- **Playwright E2E — Classic (`E2E_BASE_URL=http://localhost:3400 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-wallet-ui.spec.ts`):** **PASSED** (`2/2` tests in `1.4m`, desktop `1440` + mobile `390` + axe WCAG 2.2 A/AA) — `PV2-UI2-e2e-classic.log`
- **Playwright E2E — ODS (`E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3400 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-wallet-ui.spec.ts`):** **PASSED** (`2/2` tests in `1.5m`, desktop `1440` + mobile `390` + axe WCAG 2.2 A/AA) — `PV2-UI2-e2e-ods.log`
- **ODS Existing Wallet Fixture Regression (`tests/e2e/ods-t6.spec.ts`, `tests/e2e/ods-t9b3.spec.ts` filtered `-g "account-wallet|office-wallets|no Pay later|wallet, invoices"`):** **PASSED** (`5/5` in `19.6s`)
- **Staging Hygiene Check (post-tests):** `site_settings.wallet_enabled = true`, `billing_controls.new_debits_enabled = true`, `emergency_stop_reason = null`, `unarchived_pv2ui2 = 0` (orgs linked to append-only `staff_approvals` archived after mutable child-row cleanup).
