# After-State Audit Summary — B8-finance (Advertising, Platform & Finance)

**Snapshot:** Branch `feature/pricing-v2` (migrations `322–337` applied on staging; live DB untouched at `309`; all `10` department switches OFF; all new rate tables empty / `NULL` / unpublished by design).

## Before → After Status Counts
- **Coverage (`25` rows):**
  - Before: `existing verified: 2`, `partial: 10`, `conflicting: 6`, `missing: 6`, `duplicate: 1`
  - After: `existing verified: 2`, `partial: 15`, `conflicting: 4`, `missing: 3`, `duplicate: 1`
  - Transitions: `54.6` (FX spread), `55.3` (wallet fee config), `56.4` (late-fee config) moved `missing → partial`; `55.4` (wallet spend/holds/mandates) and `CTRL-REFUND-CAP.1` moved `conflicting → partial`.
- **Wallet Readiness (`6` rows):**
  - Before: `PARTIAL: 4`, `DISABLED: 1`, `NOT APPLICABLE: 1`
  - After: `PARTIAL: 4` (`52`, `54`, `55`, `56`), `DISABLED: 1` (`53`), `NOT APPLICABLE: 1` (`57`)

## What Is Now Possible (Staging Verified, Zero Rates Configured)
- **Wallet Gateway & Controls (`322`, `323`, PV2-UI2):** Global `billing_controls` emergency stop (`DEBITS_PAUSED`) + `wallet_enabled` (`WALLET_DISABLED`) block all debit/hold paths (`pv2-wallet-gateway.test.mjs`, `70/70`) while refunds, top-ups, and statement history stay operational. Multi-currency `my_wallet_balances()`, `my_wallet_statement()` + CSV export, opt-in `wallet_mandates` (`OFF` by default), `wallet_alert_settings`, `failed_charges` recovery, `wallet_duplicate_detections`, scheduled `expire_holds()` & daily `run_daily_wallet_reconciliation()`, and 2-person `wallet_adjustments` (`pv2-wallet-management.test.mjs`, `65/65`; `pv2-wallet-ui.test.ts`, `7/7`; `pv2-wallet-ui.spec.ts` ODS `2/2` pass, Classic `2/2` pass pre-edit / post-edit re-run active). `getWalletFunds()` & `ChooseHowToPay` no longer add retired overdraft credit.
- **Typed Schema, Engine & Admin UI (`324–337`, UI1/UI3/UI4a/UI4b):** Governed tables (`subscription_plan_versions`, `ad_placement_versions`, `fx_rate_entries`, `processor_cost_versions` `INTERNAL_COST`, `partner_rule_versions`, `charge_bound_rules`, `commercial_rule_versions`) + `ADS`/`SAAS`/`WALLET` launch switches (`OFF`) + Calculators A & J & K + `/admin/pricing/rates` + `/admin/pricing/leakage` + `/admin/pricing/profitability` (`pv2-schema-rates.test.mjs`, `pv2-engine.test.mjs`, `pv2-calculators*.spec.ts`, `pv2-pricing-reports.spec.ts` pass).
- **Refund Caps & Billing Protections (`333–335`):** `decide_finance_approval` now enforces order/invoice `paid_cents` & pending caps alongside `issue_payment_refund`, `ds10`, escrow, `pool_refund_deposit`, and `refund_event`, audited by `pricing_refund_cap_audit()` (`pv2-billing-protections.test.mjs` pass) and leakage Detector 5 (`pv2-leakage.test.mjs` pass).

## What Is Still Missing, Unverified, or Blocked
- **Unverified at Audit:** Post-ODS-fix re-run of `tests/e2e/pv2-wallet-ui.spec.ts` Classic (`PV2-UI2-e2e-classic.log` active at `[2/2]` — `3` uncommitted PV2-UI2 files in working tree); `54.2` surcharge webhook path (providers all `absorb`); Calc J runtime branches for active `fx_rate_entries` spread & `partner_rule_versions` staff payout; `commercial_rule_versions` wallet/late-fee fields in runtime billing.
- **Missing GL Accounts & Postings (`CTRL-LEDGER.1`):** `ledger_accounts` (`31` system accounts staging) still lacks `exp:processor_fees`, `exp:bank_fees`, `exp:fx_variance`, `rev:fx`, `rev:saas`, `rev:late_fees`, `exp:partner_commission`, `ap:partners`.
- **Missing Operational Flows:** Wallet `request_withdrawal`/disbursement (`55.5`); online card top-up UI & webhook `RCT-W-` receipt (`55.2`); `advertising/pay_later/period_end` & `warehouse/period_end` cron (`52.3`, `56.2`); live advertiser route `/account/ads` (`52.1`); late-fee calculation/invoicing (`56.4`); partner payouts (`57.2`); `adapter.refund()`/`getPayment()` (`54.1–54.2`, `CTRL-REFUND-CAP.1`).

## Top Remaining Gaps
1. **Withdrawals & Card Top-Up UI:** Build `request_withdrawal` + `decide_finance_approval` debit/disbursement journal (`55.5`) and online card wallet top-up UI + `RCT-W-` webhook receipt (`55.2`); clean residual synthetic E2E rows from staging.
2. **Chart of Accounts & GL wiring:** Seed missing `rev:*`/`exp:*`/`ap:partners` accounts and post actual processor/bank/FX/late-fee/partner journals.
3. **Legacy duplicate/conflicting cleanup:** Retire `saas_plans`/`dropship_plans`, `fx_rates`/`dropship_fx_rates`, `wallet_holds`/`place_hold`, 4 conflicting `site_settings` approval thresholds, and hardcoded FX/ads/transfer/SaaS literals.
4. **Unwired controls & triggers:** Wire `ad_campaigns.pause_reason` in `job_reset_ad_budgets()`, `wallet_mandate_ok` across legacy autopay callers, and multi-currency `checkout_pay_later` / `receivables` buckets.
5. **Live DB parity:** Live remains at migration `309` (lacking `310–337`, Phase 0A refund caps & overdraft retirement; `2` admin users in `user_roles`).
