# PV2-Autopay — Automated Debit Consent (`wallet_mandates`), Dropship Autopay Defaults & Direct-Debit Receipts (Migration 338)

**Worker:** PV2-Autopay  
**Branch:** `feature/pricing-v2`  
**Migration:** `20261101000338_pv2_autopay_mandates_and_receipts.sql` (+ `down/20261101000338_pv2_autopay_mandates_and_receipts.down.sql`)  
**Commercial-Value Rule:** Zero commercial values (rates, percentages, limits, allowances, thresholds, operating expenses) appear anywhere in code, migrations, docs, UI, or logs. All test quantities/amounts are ephemeral non-commercial numbers inside rolled-back synthetic transactions. `wallet_enabled` is never permanently changed; live DB is never touched.

---

## 1. Exhaustive Classification of Wallet Debit, Hold, Capture & Subscription Callers

Every database function referencing `wallet_account`, `wallet_charge`, `pay_event`, `place_hold`, `reserve_wallet_hold`, `create_escrow_hold_internal`, `capture_hold`, or `capture_wallet_hold` was audited against staging (`pg_proc` at M337 + `cron.job` + `app/`).

| Caller Function | Source File / Migration | Trigger Classification | `service_code` | Mandate Check (`338`) | Business Event Idempotency Key | Direct Document / Receipt |
|---|---|---|---|---|---|---|
| `ds_order_charge_core(p_so, p_option, 'auto')` via `ds_order_try_auto` & `ds_order_autopay_waiting` | M245 / M322 / M338; crons `octopus-dropship-order-jobs` (`ds_order_jobs`), store webhook `ds_order_intake_core` | **Automated** (cron or webhook intake; wallet & protection paths only; `pay_later` uses AR/credit terms) | `dropship` | `wallet_mandate_for_store_ok(org, 'USD', 'dropship', amt, store_conn_id)` under wallet advisory lock; `dropship_order_settings.auto_pay` also defaults `false` and `auto_pay=false` is respected | `ds-order:<store_order_id>` (`ref_type='store_order'`) | Wallet: `OCT-DS` `commercial_invoice` + `invoice_lines`; Protection: `escrow_holds`, `OCT-DS` issued at release (`ds_escrow_release_revenue` links `billable_events.document_id`) |
| `ds_order_charge_core(p_so, p_option, 'merchant')` via `ds_order_charge` | M245 / M322 / M338; UI `/account/dropship/orders` (`chargeOrdersAction`) | **Explicit customer click** | `dropship` (no mandate required) | Not required (`p_mode = 'merchant'`); still enforces `assert_wallet_debit_allowed()` & `wallet_available()` | `ds-order:<store_order_id>` | Same as above; resolves prior open `failed_charges` |
| `ds_billing_charge(p_org)` / `ds_billing_jobs()` via `_pv2_ds_billing_charge_core(p_org, 'autopay')` | M247 / M322 / M338; cron `octopus-dropship-billing` | **Automated** (hourly billing job at trial end / period renewal / grace retry) | `saas` | `wallet_mandate_ok(org, 'USD', 'saas', total)` under wallet advisory lock | `ds-plan:<org_id>:<period_start_YYYYMMDDHH24MISS>` (`ref_type='dropship_plan_charge'`) | `OCT-DS` `commercial_invoice` + `invoice_lines` |
| `ds_billing_choose_plan(p_code)` -> `_pv2_ds_billing_charge_core(v_org, 'explicit')` | M247 / M338; UI `/account/dropship/billing` (`choosePlanAction`) | **Explicit customer click** (merchant approves/recovers plan from grace/paused) | `saas` (no mandate required) | Not required (`p_mode = 'explicit'`); still enforces `assert_wallet_debit_allowed()` & `wallet_available()` | `ds-plan:<org_id>:<period_start_YYYYMMDDHH24MISS>` | `OCT-DS` `commercial_invoice` + `invoice_lines` |
| `record_ad_click(p_campaign, p_fingerprint)` | M146 / M322 / M338; `/api/ads/click` | **Automated** (visitor click redirect, not merchant-clicked) | `ads` | Routed through `wallet_charge_billable_event(..., 'autopay')` -> `pay_event(..., 'autopay')` -> `wallet_mandate_ok(..., 'ads', cpc)` after 24h dedupe & daily budget check | `adclick:<campaign_id>:<fingerprint>:<UTC_YYYYMMDD>` (`ref_type='ad_click'`, deterministic `ref_id=md5(key)::uuid`) | `RCT-EV-<id>` (`doc_type='receipt'`, `division_id=NULL`, `invoice_lines.service='advertising'`) via `pay_event` |
| `ds10_reweigh_decide(p_so, 'charge')` via `_pv2_ds10_reweigh_charge_core` | M248 / M322 / M338; UI `/office/dropship/problems` (`reweighDecideAction`) | **Automated / Unclicked post-fulfilment merchant debit** (staff weight-overrun recovery) | `dropship` | `wallet_mandate_for_store_ok(org, 'USD', 'dropship', amt, store_conn_id)` under wallet advisory lock | `ds10-reweigh:<store_order_id>` (`ref_type='dropship_reweigh'`, `ref_id=so.id` so Detector 4a `store_order` check does not false-positive) | `OCT-DS` `commercial_invoice` (`kind='reweigh'`) + `invoice_lines` |
| `subscribe_saas_plan` (`pay_now`, `wallet`) | M229 / M322 / M335; UI `/account/services` (`subscribeSaasPlanAction`) | **Explicit customer checkout** (initial activation). *Note: no automated renewal cron exists yet for `saas_subscriptions` or M329 `subscriptions`; `run_credit_and_saas_overdue_check` only sends overdue notices / suspends unpaid pay-later invoices.* | `saas` (explicit initial; future renewal cron MUST use `'autopay'`) | Not required on explicit checkout | `saas:<org_id>:<idempotency_key>` | `OCT-SRC` `commercial_invoice` + `invoice_lines` |
| `create_dropship_sample_order` | M250 / M314 / M322 / M338; UI `/account/dropship/sample` | **Explicit customer order** | `sample` | Not required (explicit checkout) | `dropship_sample:<store_order_id>` / `ds-sample:<store_order_id>` | **Added in 338:** `RCT-SMP-<id>` (`doc_type='receipt'`, `invoice_lines`, UAE VAT breakdown) |
| `core_submit_rfq` / `submit_rfq` | M322 / M332 / M335 / M337 | **Explicit customer submission** | `rfq` | Not required (`pay_event(..., 'explicit')`) | `rfq:<org_id>:<idempotency_key>` | **Added in 338 via `pay_event`:** `RCT-EV-<id>` (`receipt` + `invoice_lines`) |
| `core_request_service` / `request_service` | M322 / M332 / M335 / M337 | **Explicit customer submission** | `qc`, `sample`, `factory_audit`, `certification`, `3pl`, etc. | Not required (`pay_event(..., 'explicit')`) | `svc:<org_id>:<idempotency_key>` | **Added in 338 via `pay_event`:** `RCT-EV-<id>` (`receipt` + `invoice_lines`) |
| `create_dropship_product_request` | M291 / M322 / M332 / M335 / M337 | **Explicit customer submission** | `dropship_request` | Not required (`pay_event(..., 'explicit')`) | `ds_req:<org_id>:<idempotency_key>` | **Added in 338 via `pay_event`:** `RCT-EV-<id>` (`receipt` + `invoice_lines`) |
| `retry_failed_charge(p_id, p_as_explicit)` | M323 / M338; UI `/account/wallet` & `/ods/account/wallet` | **Explicit customer recovery** (`p_as_explicit=true`) or **explicit retry keeping `'autopay'`** (`p_as_explicit=false`) | Inherited (`fc.service_code`) | Required when `p_as_explicit=false` on `'autopay'` row; NOT required when customer sets `p_as_explicit=true` (delegates `'store_order'` -> `ds_order_charge_core`, `'dropship_plan_charge'` -> `_pv2_ds_billing_charge_core`, `'dropship_reweigh'` -> `_pv2_ds10_reweigh_charge_core`, others -> `pay_event`) | Original `fc.event_key` | Uses target path invoice (`OCT-DS`) or `pay_event` receipt (`RCT-EV`) |
| `pay_event` / `wallet_charge_billable_event` | M322 / M323 / M338 (`service_role` gateway) | **Gateway (`explicit` or `autopay`)** | Caller `p_service_code` | Enforces `wallet_mandate_ok` iff `p_mode='autopay'`; `wallet_charge_billable_event` records `failed_charges` | Caller `p_event_key` | **Added in 338:** `RCT-EV-<id>` (`receipt` + `invoice_lines`) when `p_amount_minor > 0` & no linked doc exists |
| `create_escrow_hold_internal` / `pay_with_protection_wallet` | M239 / M322 | **Explicit customer checkout** (or called via `ds_order_charge_core('protection')` — see row 1) | `sourcing`, `dropship`, `warehouse`, `pools` | Enforced in `ds_order_charge_core` when `p_mode='auto'`; not required when explicit | `escrow-hold:<hold_id>` | `OCT-*` `commercial_invoice` on release (`ds_escrow_release_revenue` / `execute_escrow_action_internal`) |
| `join_pool(p_pay_source='wallet')` | M050 / M322 / M331 | **Explicit buyer pledge** | `pools` | Not required | `pooldep:<pledge_id>` | Settled into `PI-*` proforma on `settle_pool` |
| `pay_service_proforma` (`p_method='wallet'`) | M205 / M322 | **Explicit customer or approved staff payment** | `brand`, `warehouse`, `turnkey`, `shipping` | Not required | Caller `p_idempotency_key` | `issue_proforma_tax_invoice` (`OCT-*` `commercial_invoice`) |
| `record_payment` (`p_method='wallet'`) | M052 / M322 | **Explicit customer or approved staff order payment** | `orders` / `sourcing` | Not required | `pay:<payment_id>` (+ optional `p_provider_event`) | `RCT-*` `receipt` document (existing) |
| `decide_wallet_adjustment` (`direction='debit'`) | M323 (`service_role` / 2-person Finance/Admin) | **Explicit 2-person staff adjustment** | `wallet` | Not required | `wal-adj:<id>` | Ledger journal (`adjustment`), no customer invoice |
| `wallet_charge` / `place_hold` / `reserve_wallet_hold` / `capture_hold` / `capture_wallet_hold` | M060 / M322 / M323 (`service_role` internals) | **Low-level internals** (only `record_ad_click` called `wallet_charge`, migrated in 338 to `wallet_charge_billable_event`; `wallet_holds` has zero product callers) | Generic | Callers use `pay_event` / `wallet_charge_billable_event` for autopay | Caller key | See §4 Owner Decisions |

*(No other cron job debits customer wallets: `job_pp_storage` / `pp_storage_bill` only issues an unpaid `proforma_invoice`; `job_pools` settles/expires/defaults pools on AR/escrow; `run_credit_and_saas_overdue_check` only sends reminders and pauses overdue statuses.)*

---

## 2. Service Vocabulary Mapping (M327–M329 & `AUTO_DEBIT_SERVICES`)

- `ds_order_charge_core(..., 'auto')` & `ds10_reweigh_decide(..., 'charge')` -> `service_code = 'dropship'` (`services.code = 'dropship'`, validated with `wallet_mandate_for_store_ok`, resolving `p_store_connection_id` from active `store_connections` where `(org_id, platform = store_orders.channel, status = 'active')`).
- `ds_billing_charge` / `ds_billing_jobs` -> `service_code = 'saas'` (matches `AUTO_DEBIT_SERVICES` & M323 mandate UI).
- `record_ad_click` -> `service_code = 'ads'` (matches `AUTO_DEBIT_SERVICES` & M323 mandate UI; `journals.report_line = 'advertising'`, `division_id = NULL`).

---

## 3. Relationship Between `dropship_order_settings.auto_pay` & `wallet_mandates`

Read-only inspection of `dropship_order_settings`, `dropship_settings`, and `store_connections` confirmed:
- `dropship_order_settings (org_id PK, payment_mode text, auto_pay boolean)` is the **only** existing per-org autopay preference in the schema (`store_connections` and `dropship_settings` contain no autopay flags).
- **Pre-338 bug:** `dropship_order_settings.auto_pay` defaulted to `true` (column DDL, `ds_wallet_get()`, `ds_orders_page()`, `ds_order_settings_save()`), causing auto-debit to be ON by default for every merchant without explicit consent.
- **338 rule & precedence:**
  1. `dropship_order_settings.auto_pay` now **defaults to `false`** everywhere (table DDL default `false`, `coalesce(st.auto_pay, false)` in `ds_wallet_get`, `ds_orders_page`, `ds_order_settings_save`).
  2. `dropship_order_settings.auto_pay = false` (explicit opt-out on `/account/dropship/wallet`) is **always respected**: `ds_order_try_auto` and `ds_order_autopay_waiting` return `AUTO_PAY_OFF` and leave orders awaiting manual `"Charge and ship"` with zero `failed_charges`.
  3. `dropship_order_settings.auto_pay = true` **never bypasses `wallet_mandates`** (`create_mandate` still requires explicit `p_accepted_terms = true`). If `auto_pay = true` (or `ds_order_charge_core(..., 'auto')` is called directly) without a valid active `'dropship'` mandate, the charge is blocked with `AUTOPAY_MANDATE_REQUIRED`, keeps the order awaiting payment, records 1 idempotent `failed_charges` row, and sends 1 simulated in-app notification linking to `/account/wallet#auto-debit`.
  4. When no `dropship_order_settings` row exists at all, `ds_order_try_auto` / `ds_order_autopay_waiting` only attempt autopay if an active `'dropship'` mandate exists; otherwise order autopay stays OFF (`AUTO_PAY_OFF`).
  5. **One-click explicit conversion UI:** `lib/core/wallet-customer.ts`, `components/account/wallet-controls-client.tsx`, and `app/ods/account/wallet/_components/wallet-controls-ods.tsx` detect `dropship_order_settings.auto_pay = true` without a valid active `'dropship'` mandate (`legacyDropshipAutoPay`) and display a **one-click explicit consent banner** (`createMandateAction({ serviceCode: 'dropship', ... , acceptedTerms: true })` on button click — zero automatic mandate creation).

---

## 4. Direct-Debit Documentation Gap & Owner Decisions

| Path | Current Gap | Action in 338 |
|---|---|---|
| `pay_event` (`p_amount_minor > 0`) | Issued zero documents/lines, leaving `billable_events.document_id = NULL` and triggering M333 `run_revenue_leakage_scan` Detector 3b (`missing_invoice_record:billable_event`) | **Implemented safely:** `_pv2_issue_direct_debit_receipt` reuses any existing linked document or inserts 1 idempotent `doc_type = 'receipt'` (`RCT-EV-*`) + 1 `invoice_lines` row (`service` mapped to `invoice_lines_service_check`) and links `billable_events.document_id`. Preserves `document_counters` and `division_report` ex-VAT totals. |
| `create_dropship_sample_order` (`v_total_cents > 0`) | Calculated UAE VAT + posted journal without any per-order document row (`generate_dropship_weekly_statement` pulls `kind = 'sample'` rows directly) | **Implemented safely:** inserts 1 `doc_type = 'receipt'` (`RCT-SMP-*`) + itemised `invoice_lines` (carrying `subtotal_cents`, `vat_*`, `amount_cents`, `paid_cents`) + captured `billable_events` link. Avoids `commercial_invoice` to prevent double-counting in `generate_dropship_weekly_statement` and `division_report`. |
| `ds_order_charge_core('protection')` | `escrow_holds` intentionally defers `OCT-DS` invoice until release, so a `billable_events(kind='hold')` row would lack `document_id` until release | **Fixed cleanly:** `ds_escrow_release_revenue` backfills `billable_events.document_id = new.invoice_id`; `run_revenue_leakage_scan` Detector 3b excludes `kind='hold', ref_type='store_order'` backed by `escrow_holds`. |
| `wallet_charge` & `capture_hold` / `capture_wallet_hold` | Low-level helpers have no VAT computation or guarantee whether the caller issues an invoice; `wallet_holds` has zero product callers | **Deferred (Owner Decision):** left untouched to avoid duplicate invoices or uncomputed VAT once 3PL/sourcing callers wire `wallet_holds`. |

### Owner Decisions Needed
1. **Existing merchants with `dropship_order_settings.auto_pay = true`:** Staging currently has `0` rows in `dropship_order_settings` and `0` mandates in `wallet_mandates`. Any merchant with legacy `auto_pay = true` at launch (including `live`) will have automated order debits paused (`AUTOPAY_MANDATE_REQUIRED`) until an owner/admin clicks once in **Wallet -> Auto-debit controls** (one-click banner) to grant an explicit `'dropship'` mandate.
2. **Sample & service-fee legal invoicing (`receipt` vs UAE `commercial_invoice`):** Currently `pay_event` and `create_dropship_sample_order` emit `doc_type = 'receipt'` (`RCT-EV-*` / `RCT-SMP-*`). Decide whether settled `service_requests` / `rfqs` / `create_dropship_sample_order` should remain receipts (alongside `STMT-DS` for samples) or issue full UAE `OCT-*` tax invoices (which requires deduplicating `kind = 'sample'` out of `generate_dropship_weekly_statement` and assigning a division or VAT-exempt rule for `ads`).
3. **High-frequency Advertising CPC receipts:** Currently each captured `record_ad_click` triggers `pay_event` -> 1 `RCT-EV-*` receipt (`division_id = NULL`) for immediate reconciliation cleanliness. For high click volumes, confirm whether per-click receipts should remain or be consolidated into daily/monthly ad receipts.
4. **Unused `wallet_holds` (`capture_hold` / `capture_wallet_hold`) & future `saas_subscriptions` / M329 `subscriptions` renewal cron:** Decide tax/invoice rules for `wallet_holds` captures (or retire in favour of `escrow_holds`), and ensure any future subscription renewal cron uses `pay_event(..., p_mode := 'autopay')` with `service_code = 'saas'`.
5. **Failed-charge `ds10_reweigh_decide` staff policy:** Right now, staff cannot charge an over-tolerance re-weigh automatically unless the merchant holds an active `'dropship'` mandate covering the adjustment amount (otherwise it creates a `failed_charges` row for explicit merchant payment or staff `absorb`). Confirm whether `'dropship'` mandate covers re-weighs or if a dedicated `dropship_reweigh` service code is desired.

---

## 5. Files Changed

- **Migrations:**
  - `supabase/migrations/20261101000338_pv2_autopay_mandates_and_receipts.sql` (**Applied on staging**, `wallet_enabled=true` unchanged; live untouched)
  - `supabase/migrations/down/20261101000338_pv2_autopay_mandates_and_receipts.down.sql`
- **App / UI / Unit Tests:**
  - `lib/core/wallet-helpers.ts`: added `needsLegacyDropshipMandateConversion()`
  - `lib/core/wallet-customer.ts`: reads `dropship_order_settings (payment_mode, auto_pay)` and exposes `legacyDropshipAutoPay`
  - `components/account/wallet-controls-client.tsx` & `app/ods/account/wallet/_components/wallet-controls-ods.tsx`: 1-click explicit conversion banner (`convert-legacy-dropship-mandate-btn`, calls `createMandateAction` with explicit user click only)
  - `app/office/dropship/problems/actions.ts`: `run()` handles `{ ok: false }` JSON return payloads cleanly so `reweighDecideAction` displays `AUTOPAY_MANDATE_REQUIRED` without claiming charge success
  - `tests/unit/pv2-wallet-ui.test.ts`: unit + source contract checks for legacy conversion & `reweighDecideAction`
- **DB & E2E Test Suites:**
  - New: `supabase/tests/pv2-autopay.test.mjs`
  - Pre-323 fixture updates (authorising explicit synthetic mandates where automated happy-path execution is asserted): `supabase/tests/ds8-dropship.test.mjs`, `supabase/tests/ds10-dropship.test.mjs`, `supabase/tests/ds12-dropship.test.mjs`, `supabase/tests/ds-open-access.test.mjs`, `supabase/tests/uae-entity-vat.test.mjs`, `supabase/tests/wallet-credit.test.mjs`, `tests/e2e/ds8-dropship.spec.ts`, `tests/e2e/ds10-dropship.spec.ts`, `tests/e2e/trace/chain-13-ad-click.mjs`
- **Notes:**
  - During testing we discovered and fixed two additional bugs in `pay_event` / `ds_billing_charge`: `pay_event` previously updated `journals.report_line` (now a `GENERATED ALWAYS` column, which broke `'ads'` captures via `pay_event`), and `_pv2_ds_billing_charge_core` now reuses open `dropship_plan_charge` `failed_charges.event_key` / `ds-plan-mandate:` dedupe key across `'grace'` / `'paused'` retries so hourly cron runs remain 1-row idempotent.

---

## 6. Verification & Staging Apply Evidence

Evidence logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Fail-before baseline (`SKIP_338=1 node supabase/tests/pv2-autopay.test.mjs`):** `PV2-Autopay-before.log` (`BEFORE_EXIT=1`; `5` checks failed showing M337 defaulted `auto_pay=true`, debited without mandate, and bypassed limits).
- **Round-trip (`node scripts/check-migration-roundtrip.mjs 338`):**
  - Pre-apply (`PV2-Autopay-roundtrip.log`): `up -> down schema diff is EMPTY (72310 schema items verified identical)`, `RT_EXIT=0`
  - Post-apply (`PV2-Autopay-roundtrip-post.log`): `up -> down schema diff is EMPTY (72310 schema items verified identical)`, `RT_POST_EXIT=0`
- **Staging Apply (`node scripts/db-migrate.mjs --staging`, after `pgrep -f "run-regression.sh"` and `pgrep -f "playwright test"` confirmed empty):** `PV2-Autopay-migrate.log` (`-> 20261101000338_pv2_autopay_mandates_and_receipts.sql ... ok`, `MIGRATE_EXIT=0`).
- **TypeScript (`npx tsc --noEmit -p .`):** `PV2-Autopay-tsc.log` (`TSC_EXIT=0`).
- **Vitest (`npx vitest run`):** `PV2-Autopay-vitest.log` (`147` files / `1487` tests passed, including `tests/unit/pv2-wallet-ui.test.ts`).
- **Post-Apply DB Regression (`PV2-Autopay-all-suites-after.log` — ALL `21` suites `exit=0`, `0` failed assertions):**
  - `pv2-autopay.test.mjs`: `✔29 ✘0` (plus `PV2-Autopay-after.log`)
  - `ds8-dropship.test.mjs`: `✔80 ✘0`
  - `ds10-dropship.test.mjs`: `✔75 ✘0`
  - `ds12-dropship.test.mjs`: `✔134 ✘0`
  - `ds14-dropship.test.mjs`: `✔157 ✘0`
  - `step3.test.mjs`: `✔27 ✘0`
  - `step4.test.mjs`: `✔19 ✘0`
  - `cost-centres.test.mjs`: `✔21 ✘0`
  - `sec0a-w4-escrow-protection.test.mjs`: `✔13 ✘0`
  - `sec0a-w4-refunds-samples.test.mjs`: `✔13 ✘0`
  - `sec0a-w4-wallet-sample-stock.test.mjs`: `✔9 ✘0`
  - `pv2-wallet-gateway.test.mjs`: `✔70 ✘0`
  - `pv2-wallet-management.test.mjs`: `✔65 ✘0`
  - `pv2-billing-protections.test.mjs`: `✔24 ✘0`
  - `pv2-engine.test.mjs`: `✔25 ✘0`
  - `uae-entity-vat.test.mjs`: `✔25 ✘0`
  - `ds-open-access.test.mjs`: `✔31 ✘0`
  - `pv2-leakage.test.mjs`: `✔19 ✘0`
  - `sec0a-w8-no-vat-free-zone.test.mjs`: `✔14 ✘0`
  - `wallet-credit.test.mjs`: `✔12 ✘0`
  - `document-numbering.test.mjs`: `✔17 ✘0`
- **Hidden-column read scan (`node scripts/check-column-reads.mjs`):** zero reads from edited files (`5` pre-existing baseline reads on `shipments.carrier_code` & `rfqs.assigned_to` only).
- **Note on E2E specs:** `tests/e2e/ds8-dropship.spec.ts`, `tests/e2e/ds10-dropship.spec.ts`, and `tests/e2e/trace/chain-13-ad-click.mjs` were updated and type-checked (`tsc` exit `0`), not browser-executed inside this DB worker.
