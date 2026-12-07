# Octopus B2B — Pricing v2 Empty Release Configuration Checklist

**Branch:** `feature/pricing-v2` (Staging at migration `337`; Live untouched at `309`)  
**Scope & Rule:** **EMPTY release configuration checklist** derived via read-only introspection of `public.pricing_governed_tables` (`27` governed tables + `2` tier child tables) and `information_schema.columns`. **Zero commercial values** (prices, fees, rates, percentages, limits, allowances, discounts, thresholds, or operating expenses) appear anywhere in this file. Every `Value`, `Approver`, and `Effective date` cell is intentionally blank for management completion at release.

## Owner Rules & Status Semantics
- **Explicit Zero = `FREE`:** `rate_status IN ('FIXED', 'USAGE')` with explicit stored zero (`CHECK >= 0`). Shown to customers as `Free`. Revisable any time via versioned approval.
- **`NULL` = `UNSET` (`QUOTE_REQUIRED`):** No value stored (`NULL`). Never charges, never coerces to zero, never looks free; routes to `'Request a quote'` (blocks instant checkout).
- **Unpublished / Off by Default:** All `27` governed rate tables start empty at release (`active = 0`, `published = false`); all `10` department launch switches (`enabled`, `published`, `auto_debit_enabled`, `live_billing_enabled`) start `OFF`.
- **Production Untouched:** Live remains at migration `309` with zero live billing or auto-debit activation until owner sign-off.

## Canonical Vocabularies (`pricing_rate_status`, `pricing_valid_unit`, `pricing_valid_rounding`)
- **`pricing_rate_status` (10 stored states):** `UNSET`, `DISABLED`, `INCLUDED`, `QUOTE_REQUIRED`, `FIXED`, `USAGE`, `PERCENTAGE`, `TIERED`, `PASS_THROUGH`, `INTERNAL_COST` (`INTERNAL_COST` enforces `published = false` and `customer_visible = false`).
- **`pricing_valid_unit` (44 vocabulary names):** `unset`, `per_rfq`, `per_request`, `per_line`, `per_order`, `per_item`, `per_unit`, `per_carton`, `per_pallet`, `per_pallet_month`, `per_cbm_month`, `per_cbm_day`, `per_bin_day`, `per_kg`, `per_100g`, `per_step_g`, `per_day`, `per_person_day`, `per_traveller_day`, `per_trip`, `per_month`, `per_year`, `per_sku`, `per_asset`, `per_package`, `per_certificate`, `per_revision`, `per_drawing`, `per_colour`, `per_label`, `per_kitting_order`, `per_component`, `per_disposal`, `per_click`, `percentage_bp`, `fixed_flat`, `per_transaction`, `per_payout`, `per_milestone`, `per_document`, `per_account`, `per_store`, `per_seat`, `per_import`.
- **`pricing_storage_unit_label` (4 storage units):** `per_pallet_month` (`Per pallet per month (3PL monthly)`), `per_cbm_month` (`Per CBM per month (3PL monthly)`), `per_cbm_day` (`Per CBM per day (Private stock daily)`), `per_bin_day` (`Per bin per day (Daily bin)`).
- **`pricing_valid_rounding` (5 rules):** `half_up`, `ceil_step`, `floor`, `exact_intermediate`, `none`.

---

## Order of Activation (Per Department)

1. **Configure:** Create a versioned `draft` in `/admin/pricing/rates/[department]` or `/admin/pricing/versions` (or all-or-nothing bulk import via `pricing_bulk_create_drafts`). Assign exact `rate_status`, `currency`, `unit` (and `storage_unit` where required), and numeric fields (`NULL` = `UNSET` / request quote; explicit zero on `FIXED`/`USAGE` = `FREE`; internal costs marked `INTERNAL_COST` with `customer_visible = false`).
2. **Validate:** Run `/admin/pricing/readiness` (`pricing_readiness_counts`) and `/admin/pricing/launch` (`pricing_launch_checks(department)`). Confirm zero `UNSET` blockers on non-quote items, zero `MISSING_DB_FIELDS`/`HARDCODED_PRICING_LITERALS`, and inspect `pricing_version_impact()`.
3. **Simulate:** Dry-run Calculators A–L (`pricing_calculate` / `/admin/pricing/calculators`) and Revenue Leakage preview (`/admin/pricing/leakage`) using synthetic non-live payloads to confirm deterministic precedence, rounding, and zero customer leaks.
4. **Approve:** Submit draft (`draft` → `submitted`, locking values) and complete two-person maker≠checker approval with MFA step-up (`require_step_up()`), or an audited admin `owner_override` if `pricing_other_approvers() = 0` (`BO-003`).
5. **Schedule:** Call `pricing_schedule_version` with explicit UTC `effective_from` (plus IANA `effective_timezone` and optional `effective_to`) and mark `pricing_publish_version(..., true)` for customer-safe visibility (`INTERNAL_COST` remains strictly unpublishable).
6. **Switch ON:** Propose and two-person approve the department toggle in `/admin/pricing/launch` (`pricing_propose_department_switch` → `pricing_approve_department_switch`). Switching a department `enabled`/`published` ON does **not** flip `auto_debit_enabled`, `live_billing_enabled`, or `wallet_enabled` — those controls remain isolated and `OFF` until explicitly authorised. Rollback via `launch_rollback_department()` / `pricing_rollback_to_version()` never alters accepted frozen quotes or ledger entries.

---

## Dependency Checks per Department (from `pricing_launch_checks` & Baseline Readiness)

| Department | Required Active Rate / Config Dependencies | Carrier / Provider / Wallet Dependencies | Legal Entity & Tax (`charges_vat`) | Second Approver (`pricing_other_approvers`) | Current Staging vs Live Status (Counts Only) |
|---|---|---|---|---|---|
| **All (`SRC`..`WALLET`)** | Registry blockers = 0; `UNCONFIGURED_NON_QUOTE_RATES` = 0 | `DEP_M322_WALLET_GATEWAY_MISSING` (`pay_event`, `billing_controls`, `billable_events`); `DEP_M323_WALLET_MANDATES_MISSING` (`wallet_mandates`) | `DEP_LEGAL_ENTITY_MISSING`: >= 1 `legal_entities.status = 'active'` + VAT rule (`FIN-019`) | `DEP_SECOND_APPROVER_MISSING` warning if `0` (requires 2nd MFA staff approver or audited `owner_override`) | Staging: `2` active legal entities (`charges_vat=false`), `other_approvers=52`; Live (`309`): `2` active legal entities, `2` `user_roles` rows (`BO-003` single MFA approver noted in Phase 0A), M310–337 not deployed |
| **SRC** | `service_rate_versions`, `purchasing_commission_versions`, tier tables (`service_rate_tiers`, `purchasing_commission_tiers`), `commercial_rule_versions` sourcing defaults | Wallet gateway + billable events for RFQ/service charges (`wallet_enabled` gated) | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging: `0` active PV2 rate rows; Live: `wallet_enabled=false`, legacy `service_prices` zero-valued |
| **MMB** | `brand_rate_versions`, `brand_method_rates` | Wallet gateway + proforma/milestone deposit gating (`brand_project_paid`) | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging & Live: `0` active PV2 MMB rate rows |
| **POOL** | `pool_rate_versions` + `DEP_ACTIVE_FEE_VERSION_MISSING` (`fee_versions` active) + `commercial_rule_versions` `pool_*` | Wallet gateway / escrow pool holds + checkout validation | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging: `1` active `fee_versions`; Live: `0` active `fee_versions`, `0` `pool_rate_versions` |
| **TK** | `tk_service_versions`, `tk_person_day_rates`, `commercial_rule_versions` `tk_*` | Wallet gateway / proforma + `tk_services` published mirror | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging & Live: `0` active PV2 Turnkey rate rows |
| **3PL** | `DEP_ACTIVE_WH_RATES_MISSING` (`wh_rate_versions` active) + `wh_service_rate_versions`, `wh_storage_age_tiers`, `wh_storage_class_surcharges`, `wh_material_rate_versions` | Wallet gateway + `wh_carrier_accounts` if postage billed | Active `legal_entities` | 2nd admin (`wh_rate_versions` / `wh_material_rate_versions` strict 2-person) | Staging & Live: `0` active `wh_rate_versions`, `0` `wh_carrier_accounts` |
| **SHIP** | `DEP_ACTIVE_RATE_CARDS_MISSING` (`shipping_rate_cards` active) + `shipping_rate_versions`, `shipping_remote_postcodes`, `shipping_peak_surcharges`, `insurance_rate_versions` | Active `wh_carrier_accounts`, carrier adapters (`lib/integrations/<slug>/`), `YUNEXPRESS_WEBHOOK_SECRET` | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging: `22` active `shipping_rate_cards`, `0` `wh_carrier_accounts`; Live: `0` `shipping_rate_cards`, `0` `wh_carrier_accounts` |
| **DS** | `DEP_ACTIVE_FEE_VERSION_MISSING` (`fee_versions` active) + `DEP_ACTIVE_RATE_CARDS_MISSING` (`shipping_rate_cards` active) + `dropship_fee_versions`, `partner_rule_versions` | Wallet gateway + `wallet_mandates` for autopay/reweighs + `wh_carrier_accounts` | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging: `1` active `fee_versions`, `22` `shipping_rate_cards`; Live: `0` active `fee_versions`, `0` `shipping_rate_cards` |
| **ADS** | `ad_placement_versions` | Wallet gateway + `wallet_enabled` for CPC budget/click debits | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging & Live: `0` active `ad_placement_versions` |
| **SAAS** | `subscription_plan_versions` + `subscription_plans` | Wallet gateway + `wallet_mandates` + `saas_billing_settings.enabled` | Active `legal_entities` | 2nd approver or audited `owner_override` | Staging & Live: `0` active `subscription_plan_versions`; Live: `saas_billing_settings.enabled=false` |
| **WALLET** | `fx_rate_entries`, `processor_cost_versions` (`INTERNAL_COST`), `commercial_rule_versions` wallet/credit/threshold defaults | `billing_controls.new_debits_enabled`, `wallet_enabled`, `wallet_mandate_terms`, `payment_provider_settings` (`stripe`/`airwallex` enabled; `mock` disabled in prod), `PAYMENT_WEBHOOK_SECRET` | Active `legal_entities` + `FIN-019` VAT ruling | 2nd Finance/Admin approver with MFA (mandatory for adjustments/payouts) | Staging: `stripe=false`, `airwallex=false`, `mock=true`; Live: `wallet_enabled=false`, all `3` providers `false` |

---

## Typed Rate Configuration Checklists (One Table per Department)

### SRC — Sourcing & Services

- **`service_rate_versions`:** Scope keys: `scope_key`, `service_code`, `division_code`, `country`, `warehouse_code`, `plan_code`, `rfq_tier`, `location_tier`, `certificate_scope`, `media_scope`. Also review `commercial_rule_versions` sourcing/catalog/RFQ defaults under `PLATFORM`.
- **`service_rate_tiers`:** Child bracket table for `service_rate_versions` when `rate_status = 'TIERED'` (linked via `rate_version_id`, ordered by `tier_order`).
- **`purchasing_commission_versions`:** Scope keys: `scope_key`, `org_id`, `division_code`, `category_id`, `commission_mode`.
- **`purchasing_commission_tiers`:** Child bracket table for `purchasing_commission_versions` when `rate_status = 'TIERED'` or `commission_mode = 'tiered'`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| SRC | `service_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SRC | `service_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SRC | `service_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SRC | `service_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SRC | `service_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SRC | `service_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SRC | `service_rate_versions` | `service_code` | `text` | `enum_code` | rfq, sample, qc, factory_audit, certification, media, media_photo, media_video, media_package, dropship_request, doc_coo, doc_legalization, doc_export_decl, doc_bl_amendment, visit_china_standalone, 3pl, dropship | optional |  |  |  |
| SRC | `service_rate_versions` | `division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| SRC | `service_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `priority_surcharge_minor` | `int8 (bigint)` | `per_rfq` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `priority_surcharge_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `special_line_minor` | `int8 (bigint)` | `per_line` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `included_lines_cap` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| SRC | `service_rate_versions` | `rfq_tier` | `text` | `enum_code` | standard, special, priority | optional |  |  |  |
| SRC | `service_rate_versions` | `trial_allowance_lifetime` | `int4 (integer)` | `text_code` | nullable configuration value | optional |  |  |  |
| SRC | `service_rate_versions` | `allowance_reset_period` | `text` | `enum_code` | none, daily, weekly, monthly, quarterly, annual, lifetime | optional |  |  |  |
| SRC | `service_rate_versions` | `credit_unit_value_minor` | `int8 (bigint)` | `per_rfq` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `sample_credit_eligible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SRC | `service_rate_versions` | `sample_credit_max_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `sample_max_qty` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| SRC | `service_rate_versions` | `per_manday_minor` | `int8 (bigint)` | `per_person_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `per_sku_minor` | `int8 (bigint)` | `per_sku` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `per_asset_minor` | `int8 (bigint)` | `per_asset` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `package_minor` | `int8 (bigint)` | `per_package` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_versions` | `location_tier` | `text` | `enum_code` | local_factory, province, remote_province, cross_border | optional |  |  |  |
| SRC | `service_rate_versions` | `certificate_scope` | `text` | `enum_code` | doc_check, lab_test, compliance_audit, market_clearance | optional |  |  |  |
| SRC | `service_rate_versions` | `media_scope` | `text` | `enum_code` | photo, video, photo_video_package, lifestyle | optional |  |  |  |
| SRC | `service_rate_tiers` | `min_qty` | `numeric` | `tier_quantity` | TIERED bracket lower bound (required) | yes |  |  |  |
| SRC | `service_rate_tiers` | `max_qty` | `numeric` | `tier_quantity` | nullable configuration value | optional |  |  |  |
| SRC | `service_rate_tiers` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | TIERED bracket (NULL, explicit zero = FREE, positive) | optional |  |  |  |
| SRC | `service_rate_tiers` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `service_rate_tiers` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `commission_mode` | `text` | `enum_code` | bp, flat, max_of, sum, tiered | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `min_order_value_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | yes |  |  |  |
| SRC | `purchasing_commission_versions` | `max_order_value_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_versions` | `disclose_to_customer` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SRC | `purchasing_commission_tiers` | `min_order_value_minor` | `int8 (bigint)` | `per_order` | TIERED bracket (NULL, explicit zero = FREE, positive) | yes |  |  |  |
| SRC | `purchasing_commission_tiers` | `max_order_value_minor` | `int8 (bigint)` | `per_order` | TIERED bracket (NULL, explicit zero = FREE, positive) | optional |  |  |  |
| SRC | `purchasing_commission_tiers` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | TIERED bracket (NULL, explicit zero = FREE, positive) | optional |  |  |  |
| SRC | `purchasing_commission_tiers` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SRC | `purchasing_commission_tiers` | `floor_amount_minor` | `int8 (bigint)` | `per_order` | TIERED bracket (NULL, explicit zero = FREE, positive) | optional |  |  |  |
| SRC | `purchasing_commission_tiers` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |

### MMB — Make My Brand

- **`brand_rate_versions`:** Scope keys: `scope_key`, `product_id`, `division_code`, `country`, `plan_code`.
- **`brand_method_rates`:** Scope keys: `scope_key`, `method_code`, `packaging_kind`, `country`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| MMB | `brand_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| MMB | `brand_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| MMB | `brand_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| MMB | `brand_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| MMB | `brand_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| MMB | `brand_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| MMB | `brand_rate_versions` | `division_code` | `text` | `enum_code` | MMB, SRC, DS | optional |  |  |  |
| MMB | `brand_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `artwork_package_minor` | `int8 (bigint)` | `per_package` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `artwork_standalone_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `logo_only_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `included_revisions` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| MMB | `brand_rate_versions` | `extra_revision_minor` | `int8 (bigint)` | `per_revision` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `custom_packaging_setup_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `custom_packaging_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `custom_packaging_moq` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| MMB | `brand_rate_versions` | `pack_labour_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `pack_labour_base_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `sample_setup_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_rate_versions` | `deposit_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| MMB | `brand_method_rates` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| MMB | `brand_method_rates` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| MMB | `brand_method_rates` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| MMB | `brand_method_rates` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| MMB | `brand_method_rates` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| MMB | `brand_method_rates` | `method_code` | `text` | `enum_code` | pad, laser, uv, screen, emboss, deboss, woven_label, heat_transfer, box, inserts, sticker, custom | optional |  |  |  |
| MMB | `brand_method_rates` | `packaging_kind` | `text` | `enum_code` | standard, colour_box, gift_box, custom_mailer, polybag | optional |  |  |  |
| MMB | `brand_method_rates` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `setup_plate_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `per_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `per_colour_minor` | `int8 (bigint)` | `per_colour` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| MMB | `brand_method_rates` | `min_qty` | `int4 (integer)` | `count` | nullable configuration value | yes |  |  |  |
| MMB | `brand_method_rates` | `extra_lead_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |

### POOL — MOQ Pools

- **`pool_rate_versions`:** Scope keys: `scope_key`, `product_id`, `category_id`, `country`. Also review `commercial_rule_versions` `pool_*` and `pp_abandonment_days` defaults under `PLATFORM`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| POOL | `pool_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| POOL | `pool_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| POOL | `pool_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| POOL | `pool_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| POOL | `pool_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| POOL | `pool_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| POOL | `pool_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `participation_fee_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `deposit_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `balance_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| POOL | `pool_rate_versions` | `enforce_max_unit_price` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| POOL | `pool_rate_versions` | `pledge_expiry_minutes` | `int4 (integer)` | `minutes` | nullable configuration value | optional |  |  |  |
| POOL | `pool_rate_versions` | `balance_due_hours` | `int4 (integer)` | `hours` | nullable configuration value | optional |  |  |  |

### TK — Turnkey & Visit China

- **`tk_service_versions`:** Scope keys: `scope_key`, `service_code`, `stage`, `country`, `division_code`. Also review `commercial_rule_versions` `tk_*` defaults under `PLATFORM`.
- **`tk_person_day_rates`:** Scope keys: `scope_key`, `role_code`, `country`, `city`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| TK | `tk_service_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| TK | `tk_service_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| TK | `tk_service_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| TK | `tk_service_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| TK | `tk_service_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| TK | `tk_service_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| TK | `tk_service_versions` | `service_code` | `text` | `enum_code` | consultation, consultation_report, layout_drawing, process_qc, pre_shipment_inspection, factory_audit, account_manager, sourcing_quotes, equipment, coordination, visit_china, visa_letter, car_driver, airport_pickup, hotel_help | optional |  |  |  |
| TK | `tk_service_versions` | `stage` | `text` | `enum_code` | enquiry, consultation, design, sourcing, production_qc, pre_shipment, handover, trip, standalone | optional |  |  |  |
| TK | `tk_service_versions` | `division_code` | `text` | `enum_code` | TK, SRC | optional |  |  |  |
| TK | `tk_service_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `included_travellers` | `int4 (integer)` | `travellers` | nullable configuration value | optional |  |  |  |
| TK | `tk_service_versions` | `extra_traveller_day_minor` | `int8 (bigint)` | `per_traveller_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `free_drawings_allowance` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| TK | `tk_service_versions` | `extra_drawing_minor` | `int8 (bigint)` | `per_drawing` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `extra_drawing_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `extra_revision_minor` | `int8 (bigint)` | `per_revision` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `coordination_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `equipment_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `am_waiver_threshold_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_service_versions` | `approval_multiplier` | `numeric` | `multiplier` | nullable configuration value | optional |  |  |  |
| TK | `tk_service_versions` | `standalone_allowed` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| TK | `tk_person_day_rates` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| TK | `tk_person_day_rates` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| TK | `tk_person_day_rates` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| TK | `tk_person_day_rates` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| TK | `tk_person_day_rates` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| TK | `tk_person_day_rates` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| TK | `tk_person_day_rates` | `role_code` | `text` | `enum_code` | engineer, qc_inspector, project_manager, translator, sourcing_specialist, auditor | optional |  |  |  |
| TK | `tk_person_day_rates` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_person_day_rates` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_person_day_rates` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_person_day_rates` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_person_day_rates` | `overtime_hourly_minor` | `int8 (bigint)` | `per_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| TK | `tk_person_day_rates` | `travel_allowance_day_minor` | `int8 (bigint)` | `per_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |

### 3PL — Warehouse (3PL)

- **`wh_service_rate_versions`:** Scope keys: `scope_key`, `plan_code`, `warehouse_code`, `org_id`. Distinguish `per_carton` vs `per_pallet` receiving and `per_pallet_month` / `per_cbm_month` monthly storage vs `per_bin_day` daily storage.
- **`wh_storage_age_tiers`:** Scope keys: `scope_key`, `warehouse_code`, `plan_code`, `org_id`, `rate_application_mode`. Intervals `[min_age_days, max_age_days]` must be non-overlapping.
- **`wh_storage_class_surcharges`:** Scope keys: `scope_key`, `warehouse_code`, `plan_code`, `storage_class`.
- **`wh_material_rate_versions`:** Scope keys: `scope_key`, `material_id`, `warehouse_code`, `material_code`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| 3PL | `wh_service_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `storage_unit` | `text` | `per_pallet_month / per_cbm_month / per_cbm_day / per_bin_day` | per_pallet_month, per_cbm_month, per_cbm_day, per_bin_day | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `storage_unit_label` | `text` | `storage_unit_label_text` | DB trigger-synced text label (read-only) | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| 3PL | `wh_service_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `receiving_per_carton_minor` | `int8 (bigint)` | `per_carton` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `receiving_per_pallet_minor` | `int8 (bigint)` | `per_pallet` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `checkin_per_carton_minor` | `int8 (bigint)` | `per_carton` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `count_per_item_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `cycle_count_per_sku_minor` | `int8 (bigint)` | `per_sku` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `inbound_count_per_carton_minor` | `int8 (bigint)` | `per_carton` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `label_per_carton_minor` | `int8 (bigint)` | `per_carton` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `label_per_item_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `barcode_per_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `relabel_per_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `inbound_pickup_base_minor` | `int8 (bigint)` | `per_request` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `inbound_pickup_per_cbm_minor` | `int8 (bigint)` | `per_cbm_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `inbound_pickup_per_kg_minor` | `int8 (bigint)` | `per_kg` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `storage_per_pallet_month_minor` | `int8 (bigint)` | `per_pallet_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `storage_per_cbm_month_minor` | `int8 (bigint)` | `per_cbm_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `storage_per_bin_day_minor` | `int8 (bigint)` | `per_bin_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `ageing_replace_day_threshold` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `pick_pack_first_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `pick_pack_extra_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `returns_per_item_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `kitting_order_base_minor` | `int8 (bigint)` | `per_kitting_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `kitting_per_component_minor` | `int8 (bigint)` | `per_component` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `disposal_base_minor` | `int8 (bigint)` | `per_disposal` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `disposal_per_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `disposal_per_kg_minor` | `int8 (bigint)` | `per_kg` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `min_monthly_minor` | `int8 (bigint)` | `per_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `freight_postage_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_service_rate_versions` | `freight_pallet_base_minor` | `int8 (bigint)` | `per_pallet` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `storage_unit` | `text` | `per_pallet_month / per_cbm_month / per_cbm_day / per_bin_day` | per_pallet_month, per_cbm_month, per_cbm_day, per_bin_day | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `storage_unit_label` | `text` | `storage_unit_label_text` | DB trigger-synced text label (read-only) | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `min_age_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `max_age_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `day_threshold_replaces_standard` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `rate_application_mode` | `text` | `enum_code` | additive_surcharge, replace_standard_rate | yes |  |  |  |
| 3PL | `wh_storage_age_tiers` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_age_tiers` | `replacement_rate_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `storage_unit` | `text` | `per_pallet_month / per_cbm_month / per_cbm_day / per_bin_day` | per_pallet_month, per_cbm_month, per_cbm_day, per_bin_day | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `storage_unit_label` | `text` | `storage_unit_label_text` | DB trigger-synced text label (read-only) | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `storage_class` | `text` | `enum_code` | general, dg, battery, liquid, magnet, powder, climate_controlled, cold_chain, hazmat, oversize | yes |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `surcharge_per_pallet_month_minor` | `int8 (bigint)` | `per_pallet_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `surcharge_per_cbm_month_minor` | `int8 (bigint)` | `per_cbm_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_storage_class_surcharges` | `surcharge_per_cbm_day_minor` | `int8 (bigint)` | `per_cbm_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_material_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| 3PL | `wh_material_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| 3PL | `wh_material_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| 3PL | `wh_material_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| 3PL | `wh_material_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| 3PL | `wh_material_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| 3PL | `wh_material_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_material_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_material_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| 3PL | `wh_material_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |

### SHIP — Shipping, Surcharges & Insurance

- **`shipping_rate_versions`:** Scope keys: `scope_key`, `division_code`, `freight_mode`, `method`, `country`, `carrier_code`, `carrier_service_code`, `warehouse_code`.
- **`shipping_remote_postcodes`:** Scope keys: `scope_key`, `country`, `postcode_prefix`, `postcode_from`, `postcode_to`, `carrier_code`, `zone_label`.
- **`shipping_peak_surcharges`:** Scope keys: `scope_key`, `season_code`, `division_code`, `country`, `method`, `freight_mode`, `carrier_code`, `notice_title`, `notice_message`. Effective windows cannot overlap within the same scope.
- **`insurance_rate_versions`:** Scope keys: `scope_key`, `insurance_scope`, `country`, `freight_mode`, `underwriter_code`. Replaces legacy zero-locked `fee_versions.insurance_bp`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| SHIP | `shipping_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SHIP | `shipping_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SHIP | `shipping_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SHIP | `shipping_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SHIP | `shipping_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SHIP | `shipping_rate_versions` | `division_code` | `text` | `enum_code` | ALL, DS, SRC, TK, 3PL, SHIP | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `freight_mode` | `text` | `enum_code` | parcel, air_freight, sea_fcl, sea_lcl, express_courier, rail, truck | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `method` | `text` | `enum_code` | economy, standard, express | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `per_step_minor` | `int8 (bigint)` | `per_step_g` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `step_g` | `int4 (integer)` | `grams` | nullable configuration value | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `max_weight_g` | `int4 (integer)` | `grams` | nullable configuration value | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `volumetric_divisor` | `numeric` | `cm3_per_kg_divisor` | nullable configuration value | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `freight_markup_type` | `text` | `enum_code` | percentage, fixed | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `freight_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `freight_markup_fixed_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `fuel_surcharge_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `remote_area_fee_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `dg_surcharge_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `oversize_surcharge_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `signature_fee_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `days_min` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| SHIP | `shipping_rate_versions` | `days_max` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| SHIP | `shipping_remote_postcodes` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SHIP | `shipping_remote_postcodes` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SHIP | `shipping_remote_postcodes` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SHIP | `shipping_remote_postcodes` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SHIP | `shipping_remote_postcodes` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SHIP | `shipping_remote_postcodes` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SHIP | `shipping_remote_postcodes` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_remote_postcodes` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_remote_postcodes` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_remote_postcodes` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SHIP | `shipping_peak_surcharges` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SHIP | `shipping_peak_surcharges` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SHIP | `shipping_peak_surcharges` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SHIP | `shipping_peak_surcharges` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SHIP | `shipping_peak_surcharges` | `division_code` | `text` | `enum_code` | ALL, DS, SRC, TK, 3PL, SHIP | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `method` | `text` | `enum_code` | economy, standard, express | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `freight_mode` | `text` | `enum_code` | parcel, air_freight, sea_fcl, sea_lcl, express_courier, rail, truck | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `shipping_peak_surcharges` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `insurance_scope` | `text` | `enum_code` | all, dropship, b2b_sourcing, turnkey, 3pl, freight | yes |  |  |  |
| SHIP | `insurance_rate_versions` | `freight_mode` | `text` | `enum_code` | parcel, air_freight, sea_fcl, sea_lcl, express_courier, rail, truck | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `min_premium_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `max_coverage_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SHIP | `insurance_rate_versions` | `deductible_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |

### DS — Dropshipping & Sales Partners

- **`dropship_fee_versions`:** Scope keys: `scope_key`, `plan_code`, `country`, `warehouse_code`. Private-stock storage uses `per_cbm_day` strictly (never monthly). `standard_packaging_minor` and `protective_packaging_minor` are explicitly split.
- **`partner_rule_versions`:** Scope keys: `scope_key`, `partner_id`, `rule_kind`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| DS | `dropship_fee_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| DS | `dropship_fee_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| DS | `dropship_fee_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| DS | `dropship_fee_versions` | `storage_unit` | `text` | `per_cbm_day` | per_pallet_month, per_cbm_month, per_cbm_day, per_bin_day | yes |  |  |  |
| DS | `dropship_fee_versions` | `storage_unit_label` | `text` | `storage_unit_label_text` | DB trigger-synced text label (read-only) | yes |  |  |  |
| DS | `dropship_fee_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| DS | `dropship_fee_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| DS | `dropship_fee_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| DS | `dropship_fee_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `pick_pack_first_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `pick_pack_extra_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `standard_packaging_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `protective_packaging_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `branded_packaging_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `insert_handling_minor` | `int8 (bigint)` | `per_label` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `sticker_handling_minor` | `int8 (bigint)` | `per_label` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `signature_handling_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `return_handling_minor` | `int8 (bigint)` | `per_item` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `storage_per_cbm_day_minor` | `int8 (bigint)` | `per_cbm_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `protection_fee_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `protection_fee_fixed_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `store_integration_minor` | `int8 (bigint)` | `per_store` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `onboarding_minor` | `int8 (bigint)` | `per_account` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `dropship_fee_versions` | `weigh_tolerance_g` | `int4 (integer)` | `grams` | nullable configuration value | optional |  |  |  |
| DS | `dropship_fee_versions` | `weigh_tolerance_pct` | `numeric` | `percentage_ratio` | nullable configuration value | optional |  |  |  |
| DS | `dropship_fee_versions` | `dispute_window_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| DS | `partner_rule_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| DS | `partner_rule_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| DS | `partner_rule_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| DS | `partner_rule_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| DS | `partner_rule_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| DS | `partner_rule_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| DS | `partner_rule_versions` | `rule_kind` | `text` | `enum_code` | percent_of_plan_fee, fixed_per_merchant, percent_of_gmv | optional |  |  |  |
| DS | `partner_rule_versions` | `amount_minor` | `int8 (bigint)` | `per_payout` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `partner_rule_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| DS | `partner_rule_versions` | `min_amount_minor` | `int8 (bigint)` | `per_payout` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `partner_rule_versions` | `max_amount_minor` | `int8 (bigint)` | `per_payout` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| DS | `partner_rule_versions` | `duration_months` | `int4 (integer)` | `months` | nullable configuration value | optional |  |  |  |
| DS | `partner_rule_versions` | `clawback_on_refund` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |

### ADS — Advertising

- **`ad_placement_versions`:** Scope keys: `scope_key`, `placement_code`, `country`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| ADS | `ad_placement_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| ADS | `ad_placement_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| ADS | `ad_placement_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| ADS | `ad_placement_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| ADS | `ad_placement_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| ADS | `ad_placement_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| ADS | `ad_placement_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `min_cpc_minor` | `int8 (bigint)` | `per_click` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `max_cpc_minor` | `int8 (bigint)` | `per_click` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `min_daily_budget_minor` | `int8 (bigint)` | `per_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `max_daily_budget_minor` | `int8 (bigint)` | `per_day` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `min_total_budget_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| ADS | `ad_placement_versions` | `max_total_budget_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |

### SAAS — SaaS & Unified Subscription Plans

- **`subscription_plan_versions`:** Scope keys: `scope_key`, `plan_code`, `service_scope`, `billing_interval`, `country`, `features` (`text[]`). Parent plans live in `subscription_plans`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| SAAS | `subscription_plan_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| SAAS | `subscription_plan_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| SAAS | `subscription_plan_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| SAAS | `subscription_plan_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| SAAS | `subscription_plan_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| SAAS | `subscription_plan_versions` | `service_scope` | `text` | `enum_code` | platform, dropship, sourcing, warehouse, brand, turnkey, all | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `billing_interval` | `text` | `enum_code` | monthly, annual | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `annual_amount_minor` | `int8 (bigint)` | `per_year` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `seats_limit` | `int4 (integer)` | `per_seat` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `stores_limit` | `int4 (integer)` | `per_store` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `live_products_limit` | `int4 (integer)` | `per_sku` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `imports_month_limit` | `int4 (integer)` | `per_import` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `orders_month_limit` | `int4 (integer)` | `per_order` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `ai_usage_limit` | `int4 (integer)` | `per_unit` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `rfq_allowance_count` | `int4 (integer)` | `per_rfq` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `rfq_allowance_reset_period` | `text` | `enum_code` | none, daily, weekly, monthly, quarterly, annual, lifetime | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `trial_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_seat_minor` | `int8 (bigint)` | `per_seat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_store_minor` | `int8 (bigint)` | `per_store` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_import_minor` | `int8 (bigint)` | `per_import` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_order_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_ai_unit_minor` | `int8 (bigint)` | `per_unit` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| SAAS | `subscription_plan_versions` | `overage_rfq_minor` | `int8 (bigint)` | `per_rfq` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |

### WALLET — Wallet, FX & Payment Processors

- **`fx_rate_entries`:** Scope keys: `scope_key`, `base_currency`, `quote_currency`, `source_name`. Also review `commercial_rule_versions` `fx_spread_bp`, `wallet_*`, `escrow_*`, `payment_protection_*`, `late_fee_*` under `PLATFORM`.
- **`processor_cost_versions`:** Scope keys: `scope_key`, `provider_code`, `payment_method`, `country`, `fee_direction`. Internal processor costs (`cost_internal`) must remain `INTERNAL_COST` (`published = false`, `customer_visible = false`).

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| WALLET | `fx_rate_entries` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| WALLET | `fx_rate_entries` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| WALLET | `fx_rate_entries` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| WALLET | `fx_rate_entries` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| WALLET | `fx_rate_entries` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| WALLET | `fx_rate_entries` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| WALLET | `fx_rate_entries` | `base_currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| WALLET | `fx_rate_entries` | `quote_currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| WALLET | `fx_rate_entries` | `source_name` | `text` | `enum_code` | ecb, central_bank_peg, manual, provider_feed, internal_treasury | optional |  |  |  |
| WALLET | `fx_rate_entries` | `amount_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| WALLET | `fx_rate_entries` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| WALLET | `fx_rate_entries` | `min_amount_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| WALLET | `fx_rate_entries` | `max_amount_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| WALLET | `fx_rate_entries` | `exchange_rate` | `numeric` | `exchange_rate_ratio` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| WALLET | `fx_rate_entries` | `inverse_rate` | `numeric` | `exchange_rate_ratio` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| WALLET | `processor_cost_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | INTERNAL_COST, UNSET, DISABLED (cost_internal requires INTERNAL_COST) | yes |  |  |  |
| WALLET | `processor_cost_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| WALLET | `processor_cost_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| WALLET | `processor_cost_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| WALLET | `processor_cost_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| WALLET | `processor_cost_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | false (forced by INTERNAL_COST) | yes |  |  |  |
| WALLET | `processor_cost_versions` | `provider_code` | `text` | `enum_code` | stripe, airwallex, mock, bank_wire, alipay, wechat_pay | optional |  |  |  |
| WALLET | `processor_cost_versions` | `fee_direction` | `text` | `enum_code` | cost_internal, customer_surcharge | yes |  |  |  |
| WALLET | `processor_cost_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | INTERNAL_COST, UNSET, FIXED, USAGE | optional |  |  |  |
| WALLET | `processor_cost_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| WALLET | `processor_cost_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | INTERNAL_COST, UNSET, FIXED, USAGE | optional |  |  |  |
| WALLET | `processor_cost_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | INTERNAL_COST, UNSET, FIXED, USAGE | optional |  |  |  |
| WALLET | `processor_cost_versions` | `fixed_cost_minor` | `int8 (bigint)` | `per_transaction` | INTERNAL_COST, UNSET, FIXED, USAGE | optional |  |  |  |
| WALLET | `processor_cost_versions` | `settlement_delay_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |

### PLATFORM — Platform Rules, Transfers, Contracts, Promos, Bounds & OpEx

- **`commercial_rule_versions`:** Platform-wide typed defaults (`scope_key`) replacing legacy `site_settings` blobs and hardcoded literals, plus the 9 dormant billing policy columns (`M335`).
- **`internal_charge_rule_versions`:** Scope keys: `scope_key`, `rule_code`, `from_division_code`, `to_division_code` (must differ), `charge_kind`.
- **`customer_contract_rates`:** Scope keys: `scope_key`, `org_id`, `service_code`, `plan_code`, `warehouse_code`, `country`, `product_id`, `division_code`, `precedence_priority`.
- **`promotion_rules`:** Scope keys: `scope_key`, `promo_code`, `service_code`, `division_code`, `plan_code`, `country`, `org_id`, `discount_kind`, `stack_group`.
- **`charge_bound_rules`:** Scope keys: `scope_key`, `target_scope`, `division_code`, `service_code`, `org_id`, `warehouse_code`, `plan_code`, `country`.
- **`operating_expenses`:** Scope keys: `scope_key`, `category`, `period`, `period_month`, `department_scope`, `cost_centre`. Strictly `INTERNAL_COST` (`published = false`, `customer_visible = false`); `NULL` keeps profitability `unknown`.

| Department | Table | Field | Type | Unit | Status options | Required for launch? | Value | Approver | Effective date |
|---|---|---|---|---|---|---|---|---|---|
| PLATFORM | `commercial_rule_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `sourcing_commission_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `sourcing_commission_flat_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `sourcing_commission_mode` | `text` | `enum_code` | bp, flat, max_of, sum | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `default_catalog_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_deposit_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_pledge_expiry_minutes` | `int4 (integer)` | `minutes` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_default_free_storage_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_am_waiver_threshold_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_deposit_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_approval_multiplier` | `numeric` | `multiplier` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_interest_threshold_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_b2b_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_tk_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_3pl_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_shipping_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_handling_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `fx_spread_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_min_topup_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_max_topup_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_auto_release_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `escrow_auto_release_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `late_fee_enabled` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `late_fee_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `late_fee_grace_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pay_later_grace_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `approval_threshold_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `approval_threshold_currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `commercial_rule_versions` | `sourcing_min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `rfq_expiry_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `quote_validity_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `sourcing_deposit_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `catalog_max_markup_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `refund_approval_threshold_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `rfq_trial_allowance_lifetime` | `int4 (integer)` | `per_rfq` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_min_pledge_default` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_max_buyers_default` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_balance_window_hours` | `int4 (integer)` | `hours` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pp_abandonment_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_deposit_custom_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_free_drawing_allowance` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_extra_drawing_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_passport_retention_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_trip_max_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_trip_max_travellers` | `int4 (integer)` | `travellers` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_trip_max_pickups` | `int4 (integer)` | `pickups` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `tk_fee_cap_minor` | `int8 (bigint)` | `fixed_flat` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `orders_claim_window_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_claim_window_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_lost_after_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_reweigh_dispute_days` | `int4 (integer)` | `days` | nullable configuration value | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_supplier_price_auto_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_supplier_price_30d_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_topup_fee_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_topup_fee_fixed_minor` | `int8 (bigint)` | `per_transaction` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_withdrawal_min_minor` | `int8 (bigint)` | `per_payout` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_withdrawal_fee_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `wallet_withdrawal_fee_fixed_minor` | `int8 (bigint)` | `per_payout` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `payment_protection_fee_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `payment_protection_fee_fixed_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_freight_markup_type` | `text` | `enum_code` | percentage, fixed | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_b2b_markup_fixed_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_tk_markup_fixed_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `shipping_3pl_markup_fixed_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `ds_shipping_markup_fixed_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `commercial_rule_versions` | `subscription_proration_rule` | `text` | `enum_code` | off, pro_rata_half_up, next_cycle, none | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `subscription_downgrade_rule` | `text` | `enum_code` | off, end_of_period, immediate_prorate | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `allowance_rollover_enabled` | `bool (boolean)` | `boolean_flag` | true, false | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `allowance_rollover_cap` | `int4 (integer)` | `count` | nullable configuration value | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `pool_rollover_rule` | `text` | `enum_code` | off, auto_successor, manual_opt_in | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `rfq_fee_refund_rule` | `text` | `enum_code` | off, octopus_cancel_only, always, never | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `service_fee_refund_rule` | `text` | `enum_code` | off, before_start_only, octopus_cancel_only, never | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `subscription_refund_rule` | `text` | `enum_code` | off, prorated, unused_full_days, non_refundable | no |  |  |  |
| PLATFORM | `commercial_rule_versions` | `disputed_rules_status` | `text` | `enum_code` | dormant, owner_reviewed, active | no |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `from_division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `to_division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS (must differ from from_division_code) | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `charge_kind` | `text` | `enum_code` | pick_pack_handling, outbound_freight_passthrough, sourcing_goods_transfer, return_restocking | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `internal_charge_rule_versions` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| PLATFORM | `customer_contract_rates` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `customer_contract_rates` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| PLATFORM | `customer_contract_rates` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| PLATFORM | `customer_contract_rates` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `customer_contract_rates` | `service_code` | `text` | `enum_code` | Any active service code (text) | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `discount_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `min_margin_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `customer_contract_rates` | `min_monthly_minor` | `int8 (bigint)` | `per_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `promotion_rules` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| PLATFORM | `promotion_rules` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `promotion_rules` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| PLATFORM | `promotion_rules` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| PLATFORM | `promotion_rules` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| PLATFORM | `promotion_rules` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `promotion_rules` | `service_code` | `text` | `enum_code` | Any active service code (text) | optional |  |  |  |
| PLATFORM | `promotion_rules` | `division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| PLATFORM | `promotion_rules` | `discount_kind` | `text` | `enum_code` | percentage, fixed, free_trial_extension, waiver | optional |  |  |  |
| PLATFORM | `promotion_rules` | `stackable` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `promotion_rules` | `requires_min_margin_check` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `promotion_rules` | `min_order_minor` | `int8 (bigint)` | `per_order` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `promotion_rules` | `max_redemptions` | `int4 (integer)` | `count` | nullable configuration value | optional |  |  |  |
| PLATFORM | `promotion_rules` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `promotion_rules` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `promotion_rules` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `promotion_rules` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | UNSET, DISABLED, INCLUDED, QUOTE_REQUIRED, FIXED, USAGE, PERCENTAGE, TIERED, PASS_THROUGH, INTERNAL_COST (explicit zero on FIXED/USAGE = FREE) | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `unit` | `text` | `pricing_valid_unit` | pricing_valid_unit vocabulary (default unset) | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `rounding_code` | `text` | `rounding_vocabulary` | half_up, ceil_step, floor, exact_intermediate, none | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `accounting_code` | `text` | `gl_account_code` | GL account code (`^[a-z0-9_:]+$`) | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `customer_visible` | `bool (boolean)` | `boolean_flag` | true, false | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `target_scope` | `text` | `enum_code` | line, order, monthly_account, invoice, shipment, withdrawal | yes |  |  |  |
| PLATFORM | `charge_bound_rules` | `division_code` | `text` | `enum_code` | SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `service_code` | `text` | `enum_code` | Any active service code (text) | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `rate_bp` | `int4 (integer)` | `percentage_bp` | UNSET (NULL), PERCENTAGE, PASS_THROUGH, TIERED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `min_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `max_amount_minor` | `int8 (bigint)` | `table unit (pricing_valid_unit)` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `min_monthly_minor` | `int8 (bigint)` | `per_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `charge_bound_rules` | `max_monthly_minor` | `int8 (bigint)` | `per_month` | UNSET (NULL), FIXED, USAGE (explicit zero = FREE), TIERED, QUOTE_REQUIRED, DISABLED, INCLUDED, INTERNAL_COST | optional |  |  |  |
| PLATFORM | `operating_expenses` | `rate_status` | `pricing_rate_status (USER-DEFINED)` | `status_enum` | INTERNAL_COST (enforced; published = false, customer_visible = false) | yes |  |  |  |
| PLATFORM | `operating_expenses` | `currency` | `bpchar (character)` | `iso_currency_3` | ISO-3 code | yes |  |  |  |
| PLATFORM | `operating_expenses` | `customer_visible` | `bool (boolean)` | `boolean_flag` | false (forced by INTERNAL_COST) | yes |  |  |  |
| PLATFORM | `operating_expenses` | `category` | `text` | `text_code` | nullable configuration value | yes |  |  |  |
| PLATFORM | `operating_expenses` | `period` | `text` | `enum_code` | daily, monthly | yes |  |  |  |
| PLATFORM | `operating_expenses` | `period_month` | `date` | `calendar_month` | nullable configuration value | optional |  |  |  |
| PLATFORM | `operating_expenses` | `amount_minor` | `int8 (bigint)` | `per_month / per_day` | INTERNAL_COST (NULL = unknown) | optional |  |  |  |
| PLATFORM | `operating_expenses` | `department_scope` | `text` | `enum_code` | ALL, SRC, MMB, POOL, TK, 3PL, SHIP, DS, ADS, SAAS, WALLET | optional |  |  |  |
| PLATFORM | `operating_expenses` | `cost_centre` | `text` | `enum_code` | dropshipping, warehousing, shipping, shared | optional |  |  |  |

---

## Open Owner Decisions (from `design.md §9`, `CHECKLIST.md`, `REMEDIATION_REPORT_PHASE_0A.md`, `PV2-Leak.md`, `PV2-Fix.md`)

| # | Decision Topic | Context & Options | Current Default / State | Owner Decision (Blank) |
|---|---|---|---|---|
| 1 | Zero-valued services (`'Free · quoted later'`) | Confirm per service (legacy `service_prices` on live and `dropship_request`) whether existing zero-valued rows stay explicit zero (`FREE`) per the 7 Dec 02:52 decision or should be converted to `UNSET` (`NULL` → `QUOTE_REQUIRED`) before Launch Wizard step 1. | Existing zero rows preserved as `FREE`; `tk_services.hotel_help` kept `FREE`; no automatic conversion to `NULL`. |  |
| 2 | Legacy permissive RLS tightening (Rule 5) | Approve a follow-up migration tightening legacy `SELECT` policies (`sp_read`, `saas_plans_read`, `wh_rate_versions_read`, `tk_services_read`, `payment_provider_settings`, sensitive `site_settings.is_public=true`, and `SEC-012` storage policies) to staff-only behind `published_*` / RPC mirrors. | Blocked by Rule 5 (no existing RLS policy edits without explicit owner permission). |  |
| 3 | Duty & UAE VAT treatment (`FIN-019`) | Confirm duty stays `EXCLUDED` (informational DDP/DAP only), confirm `charges_vat` on each active `legal_entities` row, and record UAE accountant ruling on VAT for wallet charges and payment surcharges. | `EXCLUDED` for duty; `AE-SANFORD` and `SZ-OCTOPUS` currently `charges_vat = false` on staging (`charges_vat` not yet on live `309`). |  |
| 4 | Dropship `packaging_cents` split (`13b`/`43.2`) | Confirm retiring ambiguous `fee_versions.packaging_cents` in favour of split `standard_packaging_minor` vs `protective_packaging_minor` on `dropship_fee_versions` / `fee_versions`. | Split columns added as `NULL` (`UNSET`) in M327/M328. |  |
| 5 | Subscription proration, downgrades & allowance/pool rollover (`47`/`53`, `14c`) | Confirm policy values for the 9 dormant columns on `commercial_rule_versions` (`subscription_proration_rule`, `subscription_downgrade_rule`, `allowance_rollover_enabled`, `allowance_rollover_cap`, `pool_rollover_rule`, `rfq_fee_refund_rule`, `service_fee_refund_rule`, `subscription_refund_rule`, `disputed_rules_status`) and `enforce_max_unit_price` vs `rollover_next`. | All 9 columns default `NULL` / `'dormant'`; design recommends half-up pro-rata upgrades, end-of-period downgrades, no allowance rollover, hide `rollover_next` until successor pools exist. |  |
| 6 | Rounding rule (`pricing_round_half_up`) | Confirm `numeric(24,8)` intermediate calculations with half-up rounding only at final quote/invoice lines (and `ceil_step` for shipping weight steps). | Implemented in M324 / M330. |  |
| 7 | Legacy ignored settings migration | Confirm migrating legacy unused keys (`late_fee_*`, `tk_interest_threshold_minor`, `ds_handling_days`) into `commercial_rule_versions` as `DISABLED`, `published = false` until configured. | Columns exist as `NULL` / `late_fee_enabled = false`. |  |
| 8 | RFQ/service fee refund policy & partial bypass audit | Confirm whether RFQ/service fees refund only on Octopus cancellation/inability to source, and confirm retaining the two `pricing_refund_cap_audit()` partial bypasses (`decide_finance_approval` when `order_id IS NULL` or unpaid credit-note AR write-off; `tk_void_fee_document` for unpaid proformas only). | Implemented in M335; awaiting owner confirmation. |  |
| 9 | Unified approval threshold & single-staff live account (`FIN-017` / `BO-003`) | Choose and enter the unified `approval_threshold_minor` and `refund_approval_threshold_minor` in `commercial_rule_versions` (retiring conflicting legacy `site_settings` keys), and onboard a second MFA-verified Finance/Admin approver on live or approve audited M301 `owner_override`. | Threshold fields `NULL`; live has single active staff constraint (`BO-003` in Phase 0A). |  |
| 10 | MCP endpoint authentication (`ARC-003`) | Decide whether to keep the contained static key (`integration_logs` + constant-time compare) or redesign to per-user OAuth with rate limits. | Contained in Phase 0A; OAuth redesign awaiting owner decision. |  |
| 11 | Refund accounting policy (`FIN-013`) & draft timezone UI follow-up | Align case refunds (`exp:refunds`) vs cancellation revenue reversals with accountant (`FIN-013`), and optionally enable `effective_timezone` in `lib/pricing/rate-forms.ts` draft payloads now that M336 fixed `_pricing_apply_payload`. | Deferred to accountant review (`FIN-013`) / optional UI clean-up. |  |
| 12 | Production rollout gating (`309` → `310–337`) | Approve staged deployment order: Phase 0A (`310–321`) + webhook secrets (`PAYMENT_WEBHOOK_SECRET`, `YUNEXPRESS_WEBHOOK_SECRET`) + disabling mock payment paths, followed by Pricing v2 (`322–337`) with all switches `OFF` and all rate tables empty. | Production untouched at `309`. |  |

*Introspection summary: 11 department tables covering 566 typed rate, status, unit, rounding, policy, and parameter columns across all 27 `pricing_governed_tables` and 2 child tier tables.*
