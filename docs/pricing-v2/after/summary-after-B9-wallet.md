# Pricing v2 After-State Audit — B9: Wallet (Cross-Cutting)

## Before → After Status Counts (Staging M337; Live at M309 Untouched)
- **Coverage (`20` rows, ID `55.0–55.19`):**
  - Before: `partial: 11`, `existing verified: 5`, `conflicting: 1`, `present but unverified: 2`, `missing: 1`
  - After: `partial: 11`, `existing verified: 6`, `conflicting: 1`, `present but unverified: 1`, `missing: 1` (`55.16` statement/holds/multi-currency UI upgraded `partial → existing verified`; `55.12` DS reweigh upgraded `present but unverified → partial` after `ds10-dropship` + `pv2-wallet-gateway` + `pv2-billing-protections` passed)
- **Wallet Readiness (`34` rows):**
  - Before: `PARTIAL: 19`, `VERIFIED IN TEST: 8`, `PRESENT UNTESTED: 6`, `MISSING: 1`
  - After: `VERIFIED IN TEST: 12`, `PARTIAL: 18`, `PRESENT UNTESTED: 3`, `MISSING: 1` (upgraded to `VERIFIED IN TEST`: `10` MMB proforma, `14` MOQ Pool protection, `55` Wallet statement & ledger view, `55` Emergency stop / Kill switch; `38` DS reweigh → `PARTIAL`)

## What Is Now Possible (Verified on Staging)
- **Unified Gateway & Kill Switch (M322):** `billing_controls` (`new_debits_enabled`), `admin_set_new_debits_enabled()` (+ step-up + audit), and `assert_wallet_debit_allowed()` enforced across all `14` wallet debit/hold/capture RPCs (`pv2-wallet-gateway.test.mjs`, `70/70`), while refunds, hold releases, mandate revocations, and statements stay operational during emergency stop.
- **Pre-Insert Idempotency, `NULL` vs `0` (`FREE`), & Credit-XOR-Fee (M322/M332/M335/M337):** `billable_events` + `rfqs.idempotency_key` + `saas_subscriptions.idempotency_key` block replay double-inserts; `NULL` routes to `QUOTE_REQUIRED` (not `0`), `0` = `FREE`, and `rfqs` enforce lifetime trial / credit XOR fee with `01/50` overlap key & exact reversal (`pv2-billing-protections`, `pv2-fix2`).
- **Wallet Management Controls (M323):** Customer opt-in `wallet_mandates` + per-tx/period limits (`wallet_mandate_ok` / `wallet_mandate_for_store_ok`), multi-currency `my_wallet_balances()` (`USD`/`CNY`, separate `wallet_holds` vs `escrow_holds`), low-balance alerts (NULL = off), `failed_charges` recovery (no blind retry), `my_wallet_statement()` + `kindOf('hold_prot:')` fix, daily `run_daily_wallet_reconciliation()` + `expire_holds()` `pg_cron` jobs, and 2-person `wallet_adjustments` (`pv2-wallet-management.test.mjs`, `65/65`).
- **Completed+Pending Refund Caps (M335):** Enforced across all `14` refund paths (`pricing_refund_cap_audit()`).
- **Wallet UI & Bug Fixes (`fec7ef9` / PV2-UI2):** Multi-currency `/account/wallet` & `/ods/account/wallet`, `/account/wallet/statement` CSV, Classic `ChooseHowToPay` `onPayNowWalletAction`, `getWalletFunds()` `available_minor` fix, collapsed retired credit facility, and Admin emergency stop/recon/recovery/adjustment panels pass `pv2-wallet-ui.test.ts` (`7/7`), `pnpm build`, Classic `pv2-wallet-ui.spec.ts` (`2 passed`, `PV2-UI2-e2e-classic.log`), and ODS `pv2-wallet-ui.spec.ts` (`2 passed`, `PV2-UI2-e2e-ods.log`).

## What Is Still Missing / Blocked / Unverified
- **Wallet Withdrawals (`55.14`):** `wallet_withdrawals` has `0` rows; no customer request RPC, no payout journal (`Dr wallet / Cr cash`), no receipt, no `app/admin/finance/actions.ts` option, and ODS `Withdraw` remains disabled.
- **Unverified Suites & Docs:** `docs/pricing-v2/wip/PV2-UI2.md` is absent; `turnkey-t3/t6/t7` & `w6-warehouse` DB suites hit pre-existing unwind OOM (`09` Turnkey & `22` 3PL proforma wallet paths + `55.15` `currency.test.mjs` remain `PRESENT UNTESTED`).
- **Uninvoiced Direct Debits (`55.5`, `55.8`, `55.10`):** `pay_event()`, `wallet_charge()`, `capture_hold()`, and `create_dropship_sample_order()` still emit `0` `documents`/`invoice_lines`; `record_payment` lacks a wallet `p_idempotency_key`.

## Top Remaining Gaps
1. **Legacy autopay callers bypass `wallet_mandate_ok()` (`55.10`, `55.11`, `55.12`, `55.19`):** `ds_order_charge_core`, `ds_billing_charge`, `record_ad_click`, and `ds10_reweigh_decide` enforce emergency stop/`wallet_enabled`, not `wallet_mandates`.
2. **Hardcoded `'USD'`, literals & retired UI (`55.1–55.4`, `55.9`):** `submit_bank_transfer`, `my_wallet_summary()`, and `ds_wallet_get()` still hardcode `'USD'`; `actions.ts:11`, `create_escrow_hold_internal`, and `decide_finance_approval` retain hardcoded literals; collapsed retired credit forms & `5` `wallet_credit_limits` rows remain on staging.
3. **Shop / DS confirmation modals & online top-up (`55.4`, `55.5`):** `create_payment_checkout` lacks `wallet_topup` validation; Shop `RfqDrawer` / `/shop/quote-list` / `/account/dropship/requests` / ODS `SampleDrawer` omit fee modals.
4. **Staging reconciliation & `wallet_holds` (`55.0`, `55.8`, `55.15`, `55.17`):** `wallet_holds` has `0` product callers (`hold_subledger_matches_table=false`); staging retains `1` negative wallet, `2` open payment recon alerts, `8` open wallet recon findings; `pool_pledges` vs `escrow:pools` recon & `apply_currency_switch` hold conversion are still missing.
