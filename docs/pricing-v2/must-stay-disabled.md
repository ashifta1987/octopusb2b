# Octopus B2B — Services & Features That Must Stay Disabled Until Management Review

**Branch:** `feature/pricing-v2` (HEAD `d64daf6`)  
**Commercial-Value Rule:** Zero commercial values (no prices, fees, rates, percentages, limits, allowances, discounts, thresholds, or operating expenses) appear anywhere in this file.  
**Verification Basis:** Read-only PostgreSQL checks executed on **staging** (`migrations 322–337` applied) and **live** (`migration 309`, **untouched**) via `rq.cjs`, plus source inspection of `app/`, `components/`, `lib/`, and `supabase/migrations/`.

---

## 1. Verified Switch & Flag States (Staging vs Live)

| Check / Table / Key | Staging State (Verified `rq.cjs staging`) | Live State (Verified `rq.cjs live`, Untouched at M309) |
|---|---|---|
| `public._migrations` latest | `20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql` | `20261101000309_duty_cleanup.sql` (unmodified) |
| `pricing_department_switches` (`10` departments) | **All `10/10` OFF:** `enabled = false`, `published = false`, `auto_debit_enabled = false`, `live_billing_enabled = false` | Table does not exist on live yet |
| `billing_controls.new_debits_enabled` (singleton `id=1`) | `true` (emergency stop not active; `paused_at = null`, `emergency_stop_reason = null`) | Table does not exist on live yet |
| `site_settings.wallet_enabled` | `true` *(staging E2E/test environment only)* | **`false`** (untouched) |
| `saas_billing_settings.enabled` | **`false`** | **`false`** |
| `payment_provider_settings` (`stripe`, `airwallex`, `mock`) | `stripe = false`, `airwallex = false`, `mock = true` *(staging E2E only; `mock` returns `404` on production)* | **`stripe = false`**, **`airwallex = false`**, **`mock = false`** |
| `wallet_mandates` | `0` rows (`0` active) | Table does not exist on live yet |
| `wallet_mandate_terms` | `0` rows | Table does not exist on live yet |
| `wallet_withdrawals` | `0` rows | `0` rows (feature not built) |
| `wh_carrier_accounts` | `0` rows | `0` rows |
| `store_connections` | `0` rows | Not queried (Shopify fulfilment push not built) |
| Governed rate & opex tables (`27` + `operating_expenses`) | **`0` active rows** across all tables | Tables do not exist on live yet |

> **Important:** Live was **not touched** (`309` unchanged). On staging, `site_settings.wallet_enabled = true` and `payment_provider_settings.mock.enabled = true` exist solely so staging DB/Playwright tests can exercise wallet & mock checkout paths inside isolated test runs (`TRI.md`, `PV2-A.md`). On **live/production**, wallet funding/spending, all online payment providers, all 10 department launch switches, auto-debits, and live billing **MUST stay disabled** until explicit management review and approval.

---

## 2. Mandatory Disabled Checklist (Per-Service / Feature Matrix)

### 2.1 Per-Department Pricing Launch Switches (`pricing_department_switches` — All `10` OFF)

Verified via `rq.cjs staging`: every row in `public.pricing_department_switches` has `enabled = false`, `published = false`, `auto_debit_enabled = false`, and `live_billing_enabled = false`:

| Code | Department | `enabled` | `published` | `auto_debit_enabled` | `live_billing_enabled` | Why It Must Stay Disabled |
|---|---|---|---|---|---|---|
| `SRC` | Sourcing & Catalog | `false` | `false` | `false` | `false` | Governed rate tables (`service_rate_versions`, `purchasing_commission_versions`) have `0` active rows; commercial rates unapproved |
| `MMB` | Make My Brand | `false` | `false` | `false` | `false` | `brand_rate_versions` & `brand_method_rates` empty (`0` rows); brand payment/proof gates pending rate review |
| `POOL` | MOQ Pools | `false` | `false` | `false` | `false` | `pool_rate_versions` empty (`0` rows); pool margin & online pledge checkout pending review |
| `TK` | Turnkey | `false` | `false` | `false` | `false` | `tk_service_versions` & `tk_person_day_rates` empty (`0` rows); phase/milestone/AM waiver rates unapproved |
| `3PL` | Warehouse (3PL) | `false` | `false` | `false` | `false` | `wh_service_rate_versions` (`0` active) & `wh_rate_versions` (`0` rows) unconfigured; 3PL billing inactive |
| `SHIP` | Shipping & Freight | `false` | `false` | `false` | `false` | `shipping_rate_versions` (`0` active), `insurance_rate_versions` (`0`), `shipping_remote_postcodes` (`0`), `shipping_peak_surcharges` (`0`); live carrier accounts `0` |
| `DS` | Dropshipping | `false` | `false` | `false` | `false` | `dropship_fee_versions` (`0` active); live `fee_versions` active = `0` (`summary-B7-dropship.md`) |
| `ADS` | Advertising | `false` | `false` | `false` | `false` | `ad_placement_versions` (`0` active); CPC bounds & advertiser billing unapproved |
| `SAAS` | SaaS & Plans | `false` | `false` | `false` | `false` | `subscription_plans` (`0`), `subscription_plan_versions` (`0`), `saas_billing_settings.enabled = false` |
| `WALLET` | Wallet, Credit & FX | `false` | `false` | `false` | `false` | `fx_rate_entries` (`0`), `processor_cost_versions` (`0` active), `wallet_enabled = false` on live |

- **Where Admin enables later:** `/admin/pricing/launch` (and `/ods/admin/pricing/launch`) — 6-step Launch Wizard (`components/pricing/launch-client.tsx` + `app/admin/pricing/actions.ts`):
  - `proposeDeptSwitchAction` → `pricing_propose_department_switch(p_department, p_enabled, p_published, p_effective_from, p_note)`
  - Two-person approval (`maker <> checker`, `require_step_up()`) via `approveDeptSwitchAction` → `pricing_approve_department_switch(...)` (instant disable via `rollbackDeptSwitchAction` → `pricing_rollback_department_switch`).
  - Trigger `trg_guard_pricing_department_switches` (`20261101000326_pv2_department_switches.sql`) **physically forbids** department switch RPCs from modifying `auto_debit_enabled` or `live_billing_enabled`.
- **Where Customer consents / interacts:** No customer switch for department launch flags. While `OFF`, customer calculator routes (`/account/calculators/[code]`, `/ods/account/calculators/[code]`) and embeds show **`Preview / Available at launch`**. Once a department is enabled & published, customers explicitly accept quotes or submit service/order requests on the corresponding portal page (and may freeze/re-accept via `freezeCustomerCalculationAction` / `reacceptCustomerCalculationAction` → `pricing_freeze_from_calculation` / `pricing_reaccept_quote_freeze`).

---

### 2.2 Auto-Debit (Service-Wise Mandates)
- **Current State:** `pricing_department_switches.auto_debit_enabled = false` across all 10 departments; `wallet_mandates` = `0` rows (`0` active); `wallet_mandate_terms` = `0` rows on staging (tables absent on live at `309`). Supported mandate service codes (`AUTO_DEBIT_SERVICES` in `lib/core/wallet-helpers.ts`): `dropship`, `saas`, `ads`, `rfq`, `sample`, `qc`, `factory_audit`, `certification`, `3pl`, `dropship_request`.
- **Why it must stay disabled:** `pay_event(..., p_mode => 'autopay')` fails closed (`AUTOPAY_MANDATE_REQUIRED`) without an active matching mandate validated by `wallet_mandate_ok()` / `wallet_mandate_for_store_ok()`; commercial rates and terms versions are not yet approved by management.
- **Where Admin enables later:**
  1. Global wallet switch ON at `/admin/wallet` (`/ods/admin/wallet`) via `wallet_enabled` (`setSetting` in `app/admin/actions.ts`).
  2. Service activation at `/admin/services` (`services.active`), `/admin/finance/saas` (`saas_billing_settings.enabled`), `/admin/ads` (`site_settings.ads_enabled`).
  3. Optional mandatory terms/price version pinning via `set_wallet_mandate_terms_requirement(...)` (requires step-up 2FA).
  4. Explicit management authorization & schema/control release to enable `auto_debit_enabled` (currently locked `false` by `guard_pricing_department_switches`).
- **Where Customer consents:** `/account/wallet#auto-debit` (Classic `components/account/wallet-controls-client.tsx`) and `/ods/account/wallet#auto-debit` (ODS `app/ods/account/wallet/_components/wallet-controls-ods.tsx`), plus `/account/dropship/wallet#auto-debit`. Only an organization `owner` or `admin` can select a service + currency + optional limits/expiry, explicitly tick the terms-acceptance checkbox, and submit `createMandateAction` → `create_mandate(p_accepted_terms => true, ...)`. Customers can revoke immediately via `revokeMandateAction` → `revoke_mandate()`.

---

### 2.3 Live Billing (`live_billing_enabled`, Recurring SaaS & Scheduled Charges)
- **Current State:** `pricing_department_switches.live_billing_enabled = false` across all 10 departments; `saas_billing_settings.enabled = false` (staging & live); all 27 governed rate tables have `0` active rows on staging (`0` commercial rates).
- **Why it must stay disabled:** Activating recurring or automated billing without owner-approved rates, VAT/accounting rulings (`FIN-019`, `FIN-013`), and a second live staff approver (`BO-003`) risks unintended or unapproved charges.
- **Where Admin enables later:**
  1. Approve & publish commercial rates per department at `/admin/pricing/rates/[department]` and `/admin/pricing/versions` (`/ods/admin/pricing/...`) via `pricing_submit_version`, `pricing_approve_version`, `pricing_schedule_version`, `pricing_publish_version` (two-person + `require_step_up()`).
  2. Toggle `saas_billing_settings.enabled` at `/admin/finance/saas` (when authorized).
  3. Separate management authorization required to unlock `live_billing_enabled` (currently blocked from `pricing_department_switches` updates by `guard_pricing_department_switches`).
- **Where Customer consents:** Explicit per-order / per-invoice / per-subscription confirmation on `/account/orders/[id]` (`ChooseHowToPay`), `/ods/account/orders/[ref]`, `/account/invoices` (`pay_service_proforma` / `create_payment_checkout`), `/account/dropship/billing` (`subscribe_saas_plan`), `/pool/[code]` (`join_pool`), or `/request/[type]` (`core_submit_rfq` / `core_request_service`).

---

### 2.4 Global Wallet Switch (`wallet_enabled`) on Live
- **Current State:** **`false` on live** (`rq.cjs live`, untouched at M309). (`true` on staging only for sandbox E2E/DB suites.)
- **Why it must stay disabled on live:** Live has `0` active `fee_versions`, `0` `shipping_rate_cards`, `wallet_enabled = false`, and migrations `310–337` (including `322–323` wallet gateway/emergency stop/mandates) are not yet applied on live (`REMEDIATION_REPORT_PHASE_0A.md`, `summary-B7-dropship.md`, `summary-B9-wallet.md`).
- **Where Admin enables later:** `/admin/wallet` (Classic `app/admin/wallet/page.tsx`) or `/ods/admin/wallet` (`app/ods/admin/wallet/_components/wallet-screen.tsx`) — Admin-only `"Wallet system"` switch calling `setSetting('wallet_enabled', ...)` (`app/admin/actions.ts`, updating `site_settings`).
- **Where Customer consents:** No global consent; when `wallet_enabled = true`, customers explicitly upload bank-transfer slips (`submitTransfer` → `submit_bank_transfer` at `/account/wallet` or `submitDropshipTransfer` → `submit_dropship_bank_transfer` at `/account/dropship/wallet`), authorise auto-debit mandates at `/account/wallet#auto-debit`, or select wallet checkout on individual orders/invoices (`ChooseHowToPay` / `pay_service_proforma`).

---

### 2.5 Card / Online Payment Providers (`stripe`, `airwallex`, `mock`) — No Card Form Exists
- **Current State:**
  - **Live:** `stripe = false`, `airwallex = false`, `mock = false` (`rq.cjs live`).
  - **Staging:** `stripe = false`, `airwallex = false`, `mock = true` (`rq.cjs staging`; `mock` and `/pay/mock` are strictly staging-only and return `404` / throw `Not available` on production per `INT-002` and `TestPaymentAdapter`).
  - **UI state:** No live card entry form exists (`app/ods/shop/checkout/page.tsx` is a placeholder noting `"the card provider isn't chosen yet"`; `app/account/dropship/wallet/wallet-panel.tsx` displays `"Online payment: available soon"`).
- **Why it must stay disabled:** Card provider selection, live API credentials (`STRIPE_*` / `AIRWALLEX_*`), `PAYMENT_WEBHOOK_SECRET`, and the customer card checkout UI are not yet built/configured for production (`REMEDIATION_REPORT_PHASE_0A.md` §6, `summary-B7-dropship.md`, `summary-B8-finance.md`).
- **Where Admin enables later:** `/admin/settings/payment` (`app/admin/settings/payment/page.tsx` + `matrix-client.tsx`) and `/ods/admin/settings/payment` (`app/ods/admin/settings/payment/page.tsx`), using `updatePaymentProviderSettingAction` (`payment_provider_settings`) and `updatePaymentOptionSettingAction` (`payment_option_settings`, company-wide Finance `edit` or Admin), after deploying live provider credentials, webhook secret, and the card checkout UI.
- **Where Customer consents:** When an active live provider is built and enabled, customers initiate online checkout per order/proforma on `/account/orders/[id]` (`ChooseHowToPay` → `startOnlineCheckoutAction` → `create_payment_checkout`), `/ods/account/orders/[ref]`, `/account/invoices`, or future `/shop/checkout`.

---

### 2.6 Carrier Live Labels (`YunExpress` & `4PX` Live Adapters)
- **Current State:** `wh_carrier_accounts = 0` on both staging and live (`rq.cjs`).
  - `YunExpressAdapter` (`lib/adapters/index.ts`): live WOS shipping/label integration is `NOT_BUILT` / throws `'Carrier not connected'` outside staging without `YUNEXPRESS_MODE=live` and live keys (`summary-B6-logistics.md`).
  - `FourPxAdapter` (`lib/carriers/fourpx.ts`): documented skeleton — `"NOT VERIFIED against a real 4PX account (staging has no credentials)"`; refuses with `NOT_CONNECTED` without `${prefix}_APP_KEY` and `${prefix}_APP_SECRET`.
- **Why it must stay disabled:** Live carrier credentials, verified 4PX signing/method alignment, and production `YUNEXPRESS_WEBHOOK_SECRET` are not configured (`REMEDIATION_REPORT_PHASE_0A.md` §6, `summary-B6-logistics.md`).
- **Where Admin enables later:** Provision carrier account rows in `wh_carrier_accounts` and server env vars (`YUNEXPRESS_*`, `${prefix}_APP_KEY`/`_APP_SECRET`, `YUNEXPRESS_WEBHOOK_SECRET`), verify sandbox/live carrier tests, and generate labels via Warehouse / B2B shipment dispatch screens (`/office/shipping/b2b-shipments`, `/office/warehouse`, with rate cards managed in `/office/shipping/rates` & `/ods/office/shipping/rates`).
- **Where Customer consents:** Customers choose delivery vs self-ship (`FCA`) on order/checkout screens (`/account/orders/[id]`, `/pool/[code]`, Dropship order settings); customers never invoke carrier label endpoints directly.

---

### 2.7 Wallet Withdrawals (Not Built)
- **Current State:** `wallet_withdrawals` table has `0` rows on staging (`rq.cjs staging`). There is **no customer withdrawal request RPC**, `decide_finance_approval('withdrawal')` posts no debit journal, `app/admin/finance/actions.ts` has no `withdrawal` handler, and ODS `/account/wallet` disables the `Withdraw` button (`"Ask us in Support — finance arranges withdrawals"` in `app/ods/account/wallet/_components/wallet-view.tsx`).
- **Why it must stay disabled:** Withdrawal execution, ledger debit posting, and two-person Finance approval flow are not implemented (`summary-B8-finance.md`, `summary-B9-wallet.md`).
- **Where Admin enables later:** Requires implementing withdrawal request/debit/two-person approval RPCs and Finance payout controls on `/admin/wallet` (`/ods/admin/wallet`) and `/admin/finance` before enabling online withdrawals.
- **Where Customer consents:** Currently disabled (`Withdraw` button disabled on `/ods/account/wallet`, directing customers to Support). Once built, customer consent would happen on `/account/wallet` / `/ods/account/wallet`.

---

### 2.8 Shopify Fulfilment Push (Not Built)
- **Current State:** `lib/connectors/shopify-tracking.ts` states `"Shopify fulfilment is not built yet"`; `lib/connectors/runtime.ts` excludes `'shopify'` from active fulfilment dispatch (`p !== 'shopify'`); `lib/connectors/webhook.ts` returns `notFound` for `'shopify'`; `store_connections = 0` on staging (`rq.cjs staging`).
- **Why it must stay disabled:** Shopify `fulfillmentCreate` integration and Shopify app production credentials (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `CONNECTOR_TOKEN_KEY`) are not built/deployed (`lib/connectors/platforms.ts`, `lib/connectors/shopify-tracking.ts`). Any future build must enforce the white-label invariant via `shopifyTrackingInfo()` (`company = 'Other'`, `WS-…` reference, `/t/<token>`).
- **Where Admin enables later:** Complete Shopify fulfilment push implementation in `lib/connectors/`, configure Shopify app env vars, and verify `tests/integration/whitelabel-tracking-invariant.test.ts` before enabling for merchants.
- **Where Customer consents:** Merchants connect their store and manage store channel settings at `/account/dropship/integrations` and `/account/dropship/integrations/shopify` (`app/account/dropship/integrations/`).

---

### 2.9 Emergency Stop Usage (`billing_controls.new_debits_enabled`)
- **Current State:** `billing_controls` (`id = 1`) on staging has `new_debits_enabled = true`, `emergency_stop_reason = null`, `paused_at = null` (`rq.cjs staging`). Table does not exist on live (`309`).
- **Operational Rule:** Do **not** leave emergency stop toggled in normal operations, and **do** keep its toggle strictly restricted to Admin (`is_admin()` + `require_step_up()` + mandatory audit reason `>= 3` chars). Activating emergency stop (`new_debits_enabled = false`) immediately halts all new wallet debits, holds, and hold captures (`pay_event`, `wallet_charge`, `place_hold`, `capture_hold`, `reserve_wallet_hold`, `capture_wallet_hold`, `ds_order_charge_core`, `ds_billing_charge`, `record_ad_click`, `join_pool`, `pay_service_proforma`, `record_payment`) while leaving refunds, hold releases, mandate revocations, credit adjustments, and statement history working.
- **Where Admin controls it (pause / resume):** `/admin/wallet` (`StaffWalletPv2Client` `"Emergency stop · New wallet debits"` panel in `components/admin/wallet-pv2-client.tsx`) and `/ods/admin/wallet` (`OdsEmergencyStopPanel`), via `toggleNewDebitsEnabledAction` (`app/admin/wallet/pv2-actions.ts`) → `admin_set_new_debits_enabled(p_enabled, p_reason)`.
- **Where Customer sees notice:** No customer switch; when `new_debits_enabled = false`, `EmergencyStopBanner` (`components/wallet/emergency-stop-banner.tsx`) automatically renders on `/account/wallet`, `/ods/account/wallet`, and `/account/orders/[id]` (`"New debits paused — refunds and history unaffected"`).
