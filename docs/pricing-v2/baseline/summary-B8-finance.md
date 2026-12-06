# Baseline Audit Summary — B8-finance (Advertising, Platform & Finance)

**Branch / DB snapshot:** `feature/pricing-v2` (Phase 0A migrations `310–321` applied on staging; live DB at `309`). Read-only baseline; no commercial values recorded.

## What Exists Today
- **Advertising (52):** `ad_placements` (4 rows staging & live), `ad_campaigns`, `ad_clicks`, `record_ad_click` (service-role, checks `wallet_available` via `wallet_charge` -> `rev:ads`), and `/admin/ads` + `/ods/admin/ads` moderation work at DB/API level (`chain-13-ad-click.mjs`).
- **Platform Plan (53 -> cross-ref 47):** `saas_plans` / `saas_subscriptions` / `subscribe_saas_plan` coexist alongside duplicate `dropship_plans` / `dropship_plan_subscriptions` / `dropship_plan_charges`; `saas_billing_settings.enabled = false` on staging & live (`4` inactive test plans on staging, `0` on live).
- **Processor / Bank / FX (54):** `payment_provider_settings` (`3` rows; `mock` active on staging only, all `enabled=false` on live) computes checkout surcharge/fee estimate; `confirm_aggregator_webhook` settles & logs `payment_settlements`; `confirm_bank_transfer` captures shortfall reason (`bank_charges`, `exchange_rate`); `/admin/currency` + `fx_rates` handles `USD<->CNY` switches; `job_fx_ecb` -> `dropship_fx_rates` exists for store currencies (`0` rows staging & live).
- **Wallet (55):** Double-entry `wallet:<org>[:CUR]` accounts, USD bank transfer slip submission & two-person confirmation (`confirm_bank_transfer` / `confirm_topup`), `wallet_available` spending checks, and `314` retirement of `wallet_credit_limits` (`FIN-007`) are tested on staging (`9` wallets, `3` topups).
- **Credit Terms (56):** Two-person `customer_credit_terms` + `organizations.credit_eligible` + `credit_reservations` + `issue_pay_later_shipment_invoice` + `run_credit_and_saas_overdue_check` work for single-currency orders/dropship/SaaS (`0` rows staging & live).
- **Partner Commission (57):** `dropship_partners`, `dropship_partner_rules`, `dropship_partner_commissions`, and `ds14_partner_accrue` (`pg_cron` hourly) exist (`0` rows staging & live).
- **Approvals & Refund Caps:** `staff_approvals` (`315` DB gate), `escrow_hold_approvals`, `customer_credit_terms`, `finance_approvals`, and `314` `issue_payment_refund` / `ds10_refund_cap` `paid_cents` caps exist on staging.

## Missing Capabilities
- **Advertising:** Live advertiser creation route (`/account/ads` redirects away; no `/supplier/ads` or ODS route); `period_end` monthly invoice flow for `advertising/pay_later`; click reversal/credit-note RPC.
- **Processor / Bank / FX:** `exp:processor_fees`, `exp:bank_fees`, `exp:fx_variance`, `rev:fx`, `rev:saas`, `rev:late_fees`, `exp:partner_commission`, `ap:partners` ledger accounts & GL postings; UI fields for `fee_bp`/`fee_fixed_cents`; currency conversion spread/fee rules; `adapter.refund()`/`adapter.getPayment()` wiring (external reconciliation & original-method card refunds are DB/ledger-only).
- **Wallet:** Customer online card top-up UI; top-up/withdrawal fee config; `wallet_withdrawals` request/execution/journal flow (`decide_finance_approval` checks KYC only and debits nothing).
- **Credit Terms:** `period_end` invoicing cron for `warehouse` & `advertising` reservations; Pay-later late-fee execution & UI.
- **Partner Commission:** Ledger expense/AP journals, void/clawback on refund, partner payouts/statements.

## Top Risks, Conflicts & Code Defects
1. **Conflicting approval thresholds (`4` separate settings):** `finance_approval_limit_cents` (`0` on live!), `office.second_approver_over_cents`, `payments.approval_threshold_cents`, and `dropship.claim_second_approver_over_cents` — only `finance_approval_limit_cents` has an edit UI, and live has only `1` active staff account (`BO-003` blocks two-person approvals).
2. **Legacy refund cap bypass:** `decide_finance_approval` (`272:2652`) for `credit_note`/`refund` lacks `issue_payment_refund`'s `paid_cents` & `already_credited` cap (`314:1100`).
3. **Ignored settings:** `payments.late_fee_enabled` & `payments.late_fee_bp` (`206:347`) and `advertising/pay_later/period_end` (`206:277`) save in DB/UI but are never read by any billing or overdue job.
4. **Hardcoded numeric literals & fallbacks:** `lib/currency.ts:35` & `app/admin/currency/page.tsx:50` (`<FX_FALLBACK>`); `app/account/ads/actions.ts:42` & `components/account/ads-form.tsx:25,37-39,44,136,147`; `app/account/wallet/actions.ts:10`, `transfer-form.tsx:28` & `177:319`; `app/admin/finance/credit/credit-client.tsx:171,184` & `credit-screen.tsx:258-259`; `app/account/payment-actions.ts:276` (`/pay/mock/` redirect hardcoded in SaaS).
5. **Currency & duplicate-system conflicts:** `checkout_pay_later`, `get_customer_credit_status`, `credit/page.tsx`, and `receivables/page.tsx` sum balances across currencies without conversion; `ads_enabled` fallback conflicts (`data.ts:33` false vs `ad-slot.tsx:24` true); `job_reset_ad_budgets` un-pauses manual/admin pauses; `place_hold`/`wallet_holds` (`177:413`) is orphaned and hardcodes `'USD'`/`wallet_balance`; `saas_plans` duplicates `dropship_plans`; `fx_rates` (`USD<->CNY`) duplicates `dropship_fx_rates` (`0` rows; ECB lacks AED).
6. **UI/DB drift:** `/admin/wallet` & `/ods/admin/wallet` still render retired `wallet_credit_limits` inputs after `314`; `ds_partners_page` mutates DB via `ds14_partner_accrue` inside a read RPC.

## What the Pricing v2 Engine Needs
- Single typed rule catalog for processor fees/surcharges, FX conversion spreads, wallet top-up/withdrawal fees, ad placement minimums, late fees, and partner commission rules (eliminating `saas_plans` vs `dropship_plans` and `fx_rates` vs `dropship_fx_rates` splits).
- Unified two-person approval threshold & refund-cap service enforced in DB across all refund/credit/payout/withdrawal RPCs.
- Complete Chart of Accounts (`exp:processor_fees`, `exp:bank_fees`, `exp:fx_variance`, `rev:saas`, `rev:late_fees`, `exp:partner_commission`, `ap:partners`) plus scheduled `period_end` invoicing and real provider settlement/refund adapter calls.

## Blocked / Staging vs Live Gaps
- **Live DB is behind at migration `309`** (`wallet_enabled=false`, all `3` payment providers disabled, `finance_approval_limit_cents = <redacted>`, `credit_eligible_orgs=0`, pre-`314` `wallet_credit_limit` active, pre-`314` `issue_payment_refund` uncapped, single active staff user blocks two-person workflows).
- **Blocked external rails:** Stripe/Airwallex keys, `dropship_fx_rates` non-ECB currencies (AED), and live wallet/SaaS remain off/unverified end-to-end.
