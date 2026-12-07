# B3-pools After-State Audit Summary (Rate-Free)

**Scope:** 14 MOQ pool participation (`14a–14g`), 15 pooled goods margin (`15a–15b`), 14 private stock pools (`14-PP1–14-PP5`).
**Environment:** Branch `feature/pricing-v2` HEAD (migrations `322–337` applied on staging; live DB untouched at `309`). All `10` `pricing_department_switches` (incl. `POOL`, `DS`, `SRC`, `WALLET`) are `OFF` (`enabled=false, published=false, auto_debit_enabled=false, live_billing_enabled=false`); `pool_rate_versions` and `commercial_rule_versions` have `0` active rows (`UNSET` by design).

## Before -> After Status Counts
- **Coverage (`14` rows):**
  - Before: `present but unverified: 5`, `partial: 8`, `missing: 1`
  - After: `present but unverified: 1` (`14-PP3`), `partial: 12` (`14a–14g`, `15a`, `14-PP1`, `14-PP2`, `14-PP4`, `14-PP5`), `missing: 1` (`15b`)
- **Wallet Readiness (`5` rows):**
  - Before: `PARTIAL: 4` (`14a`, `14b`, `14-PP`, `14-PP-storage`), `NOT APPLICABLE: 1` (`15`)
  - After: `PARTIAL: 4`, `NOT APPLICABLE: 1` (unchanged)

## What Is Now Possible
- **Governed pool & margin schemas (`324`, `327–329`):** Typed nullable `pool_rate_versions`, `commercial_rule_versions` (`pool_*`, `default_catalog_markup_bp`, `pp_abandonment_days`, dormant `pool_rollover_rule`), `dropship_fee_versions.storage_per_cbm_day_minor`, `pools.rate_version_id` / hidden `pool_markup_bp`, `pool_pledges` guard flags, `published_pool_rates`, and `/admin/pricing/rates/POOL|PLATFORM|DS` + `/admin/pricing/versions` + `/admin/pricing/launch`.
- **Authoritative Calculators (`331`, `337`, `PV2-UI3/UI4b`):** `pricing_calc_moq_pool` (`Calc F` with gated `'Preview / Available at launch'` embeds on pool pages and staff embed on `/admin/pools`), `Calc C` (resale markup), and `Calc G` (`private_stock` daily CBM storage rejecting missing box dims).
- **Wallet & billing safeguards (`322–323`, `335`, `PV2-UI2`):** `join_pool`, `record_payment`, `checkout_pay_later`, `create_escrow_hold_internal`, and `pay_service_proforma` enforce `assert_wallet_debit_allowed()` (emergency stop & `wallet_enabled`); `my_wallet_balances()` separates `escrow_holds_minor`; `pool_refund_deposit` enforces cross-key `REFUND_EXCEEDS_CAP`; `execute_escrow_action_internal` caps pending approvals; `orders` adds separated `billing_state`/`payment_state`/`fulfilment_gate`; `getWalletFunds` forces `credit=0` & pages pass `available` + `CustomerEmergencyStopBanner` + Classic `ChooseHowToPay` wallet pay (`PV2-UI2` ODS wallet E2E incomplete).

## What Is Still Missing, Blocked, or Unverified
- **Live blocked:** Live remains at M`309` (`wallet_enabled=false`, all `3` payment providers disabled, `0` active `fee_versions`, `47/271` live products with `product_costs`).
- **Unverified post-322:** `pools.test.mjs`, `pool-variant-address.test.mjs`, `sec0a-plb-pools-payments.test.mjs`, `stock-pools.test.mjs`, `stock-pools-flow.test.mjs`, `stock-pools-brand-moq.test.mjs` were not re-run in `pricing-v2/evidence/` (`sec0a-fin004-015-paylater-poolpi.test.mjs`, `sec0a-w4-escrow-protection.test.mjs`, `pv2-*` DB suites, Vitest, and `TRI` E2E specs passed); `PV2-UI2` ODS E2E log truncated at `1/2`.

## Top Remaining Gaps
1. **Runtime RPCs unwired (`14a–14f`, `15a`, `14-PP1/4`):** `join_pool`, `open_pool`, `settle_pool`, `pp_quote`, `pp_storage_accrue`, and `recompute_sell_prices` still read legacy `site_settings`/hardcoded literals instead of `pool_rate_versions`/`commercial_rule_versions`/`dropship_fee_versions`, and do not route via `pay_event`/`billable_events`.
2. **Card deposit & checkout dead ends (`14b`, `14g`, `14-PP2`):** `joinPool`/`MyPledgeCard` still do not launch `create_payment_checkout('pool_pledge')` (PLB-003); `pay/mock/[id]` lacks `pool_pledge` returnUrl; `/shop/checkout` stays `CheckoutPlaceholder`; `/account/invoices` lacks online card checkout for `stock_purchase`.
3. **Settlement, freight & PO costing (`14c`, `15b`):** `settle_pool` omits `address_id` and freight (PLB-009), ignores `max_unit_price_minor`/`rollover_next` (PLB-007), allows `authenticated` execute, uses single-row `product_costs` (`48/239` staging products) & hardcoded `'USD'` on `PO-POOL-*`, and posts no `ap:suppliers`/COGS (`FIN-009`).
4. **Refund & default gaps (`14a`, `14d`, `14e`):** `pool_refund_deposit` still skips `paid_at IS NULL` (PLB-015; staging `open_pools=1`, `drift_cnt=1`, `paid_null_at_cnt=1`); `default_pledge`/`force_settle_pool` lack PO shortfall hold (PLB-010) & customer notifications (PLB-011).
5. **Private stock guards & UI (`14-PP1/3/4/5`):** `pp_storage_accrue` still coerces missing box dims to `0`; `ds_self_ship_quote` omits `pool_kind='private'`; `pp_allocate_moq`/`pp_record_title`/`pp_on_brand_production` lack status/deposit/doc guards & UI.
6. **Legacy UI & column cleanup (`14a`, `14c`, `15a`, `14-PP1/2`):** Stale `walletCredit` checks remain in `JoinPoolForm`/`OdsJoinPoolForm`/`OrderPaymentCard`; `import/review` copy still points to `/admin/wallet`; `products.pool_minimum_pledge` lacks UI; `private_pools`/`stock_purchases` retain pre-existing `customer-columns` flags.
