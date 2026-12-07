# PV2-Schema — Pricing v2 Typed Rate Schema, Projections & Bulk Draft Import (Migrations 327–329)

**Worker:** PV2-Schema  
**Branch:** `feature/pricing-v2`  
**Migrations (Range 327–329):**
- `20261101000327_pv2_schema_sourcing_brand_pools_tk.sql` (+ `down/...`) — Governance helper upgrades, `commercial_rule_versions` typed extensions, Sourcing, Make My Brand (MMB), MOQ Pools, Turnkey.
- `20261101000328_pv2_schema_3pl_shipping_dropship.sql` (+ `down/...`) — 3PL Warehousing, Shipping & Logistics, Peak Surcharge Notices, Insurance (`insurance_rate_versions`), Dropshipping.
- `20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.sql` (+ `down/...`) — Unified Subscription Plans (`47`/`53`), Advertising, FX, Processor Cost (`INTERNAL_COST`), Partner Commissions, Internal Charge Rules, Customer Contracts, Promotions (`stackable`), Min/Max Charge Bounds, Bulk Draft Import RPC, Customer-Safe Projection Views/RPCs, and Readiness Registry Source Mappings.

**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, thresholds, allowances, or operating expenses are seeded or stored in migrations, docs, tests, or logs. All rate columns are `NULLABLE` (`UNSET`) with `CHECK >= 0`, `published = false`, `customer_visible = false`, and `count = 0` after migration. Legacy tables (`fee_versions`, `wh_rate_versions`, `shipping_rate_cards`, `service_prices`, `tk_services`, `wh_materials`, `ad_placements`, `dropship_partner_rules`) retain existing behaviour untouched; `fee_versions.insurance_bp` and `fee_versions_insurance_bp_check` are left untouched.

---

## Architecture & Governance Guarantees
- **Typed columns (no JSON blobs):** Every rate table uses real typed columns (`bigint` minor units, `integer` basis points, `numeric(24,8)` FX/divisors, explicit `unit` checked by `pricing_valid_unit()`, `rounding_code` checked by `pricing_valid_rounding()`, `currency` ISO-3, `accounting_code`, `customer_visible`, `published`, `effective_from`, `effective_to`, `effective_timezone`, `rate_status public.pricing_rate_status`).
- **Generic governance registration:** All 25 new versioned tables are registered in `pricing_governed_tables` and protected by `guard_pricing_governed_version()` (blocking direct `UPDATE`/`DELETE` and locking amounts after submission). `_pricing_governed_whitelist`, `_pricing_inspect_whitelist`, and `_pricing_apply_payload` (upgraded to atomic single-`UPDATE` payload application) empower all governance RPCs (`pricing_create_draft`, `pricing_update_draft`, `pricing_copy_version`, `pricing_submit_version`, `pricing_approve_version`, `pricing_reject_version`, `pricing_withdraw_version`, `pricing_schedule_version`, `pricing_cancel_version`, `pricing_activate_version`, `pricing_activate_scheduled_versions`, `pricing_publish_version`, `pricing_rollback_to_version`, `pricing_diff_versions`, `pricing_version_impact`, `pricing_list_versions`, `pricing_export_versions`) on every new governed table.
- **RLS & M278/M321 Isolation:** Every new table has RLS enabled, `anon`/`public` revoked, staff-only `SELECT` (matching `pricing_can('view')`), and zero direct write policies (writes via `SECURITY DEFINER` RPCs only). Pure CHECK/DEFAULT validators (`pricing_valid_unit`, `pricing_valid_rounding`, `pricing_storage_unit_label`) are `IMMUTABLE` and granted to `authenticated, service_role`.
- **Customer-Safe Projections:** `published_*` `security_barrier` views + `get_published_pricing(domain, scope_key, currency)` + `my_contract_pricing()` expose only `status = 'active' AND published = true AND customer_visible = true AND rate_status <> 'INTERNAL_COST'` within `[effective_from, effective_to)`, stripping `INTERNAL_COST`, margins, markups, supplier costs, carrier codes, notes, and staff actors.
- **Bulk Draft Import (`pricing_bulk_create_drafts`):** Accepts JSON arrays or pasted CSV/TSV text; validates negative numbers, decimal precision, unit vocabulary, currency, date/timezone/range validity, shape constraints, and overlapping/gapped intervals all-or-nothing; returns row-numbered validation errors; echoes zero commercial values in `audit_log`; creates `draft` rows only (`published = false`, never activates).

---

## Table → Coverage Row ID Mapping (`docs/pricing-v2/coverage-before.csv`)

### Governance & Global Commercial Rules (327)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `commercial_rule_versions` (extended) | Typed nullable home for ignored settings & hardcoded literals (`sourcing_min_margin_bp`, `rfq_expiry_days`, `quote_validity_days`, `sourcing_deposit_bp`, `catalog_max_markup_bp`, `refund_approval_threshold_minor`, `rfq_trial_allowance_lifetime`, `pool_*`, `pp_abandonment_days`, `tk_*`, `orders_claim_window_days`, `ds_*`, `wallet_*`, `payment_protection_fee_*`, `shipping_freight_markup_type`, `shipping_*_markup_fixed_minor`, `effective_to`, `unit`, `rounding_code`, `accounting_code`, `customer_visible`) | `03a`, `03b`, `04a`, `09a`, `14a`–`14g`, `14-PP1`, `15a`, `17.2`, `17.3`, `20.2`, `21.3`, `37.1`, `37.2`, `44.1`, `46.1`, `55.3`, `55.9`, `55.14`, `56.4`, `site_settings:dropship_markup_and_margins`, `site_settings:deposits_and_validity`, `site_settings:approval_thresholds`, `site_settings:windows_and_pool_rules`, `site_settings:ignored_commercial_keys`, `CTRL-APPROVAL.1` |

### Sourcing & Services (327)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `service_rate_versions` (governed) | Unified versioned service rates (`rfq`, `sample`, `qc`, `factory_audit`, `certification`, `media`, `media_photo`, `media_video`, `media_package`, `dropship_request`, `doc_coo`, `doc_legalization`, `doc_export_decl`, `doc_bl_amendment`, `visit_china_standalone`); priority & special-line RFQ fields, lifetime trial allowance config, independent reset period, sample credit eligibility/max bp/qty cap, QC manday, audit location tier, cert scope, media SKU/asset/package rates | `01a`, `01c`, `01d`, `01e`, `01f`, `04a`, `04c`, `05a`, `05c`, `06a`, `06.1`, `07a`, `08`, `09b`, `39.2`, `50.1`, `service_prices:core_per_request_fees` |
| `service_rate_tiers` (child) | Disjoint quantity/line tier brackets for `TIERED` service rates (`pricing_set_rate_tiers`) | `01e`, `05a`, `06a`, `07a`, `08` |
| `purchasing_commission_versions` (governed) | Purchasing commission (`bp`/`flat`/`max_of`/`sum`/`tiered`), floor/cap, min margin floor, customer disclosure flag | `02`, `03b` |
| `purchasing_commission_tiers` (child) | Disjoint order-value brackets with per-tier floor (`floor_amount_minor`) | `02` |
| `rfq_credit_balances`, `rfq_credit_ledger` | Structural RFQ credit unit wallet & audit ledger | `01b` |
| `rfq_trial_usage` | Lifetime per-org trial RFQ allowance (`used_count <= allowance_granted`) | `01c` |
| `org_service_allowances` | Allowance counter with `reset_period` & `independent_of_billing_period = true` | `01c`, `47.3` |
| `rfqs` (extended) | `priority_tier`, `rfq_complexity`, `line_count`, `billing_mode` | `01a`, `01d`, `01e`, `01f`, `50.1` |
| `quotes`, `orders` (extended) | `supplier_cost_minor`, `markup_bp`, `margin_bp` (hidden from customers), `commission_minor`, `commission_bp`, `oem_setup_minor`, `branding_minor`, `sample_credit_minor` | `02`, `03b`, `04a`, `04b`, `10e`, `customer_limits_and_manager_limits:approval_ceilings` |

### Make My Brand / MMB (327)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `brand_rate_versions` (governed) | Package vs standalone artwork fees, logo-only fee, included revisions, extra revision fee, custom packaging setup/unit/MOQ, custom pack labour base/unit, sample setup, deposit bp | `10b`, `10c`, `11a`, `11b`, `13c`, `13e` |
| `brand_method_rates` (governed) | Physical branding methods (`setup_plate_minor`, `per_unit_minor`, `per_colour_minor`, `min_qty`, `extra_lead_days`, `packaging_kind`) | `12a`, `13c` |
| `brand_quotes`, `brand_quote_lines`, `brand_milestones`, `brand_proofs` | Structural MMB quote, cost-isolated line items (`cost_minor` revoked), milestone schedules, and billable proof revision tracking (zero rows) | `10b`, `10c`, `10d`, `11a`, `11b`, `13c`, `13e` |

### MOQ Pools (327)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `pool_rate_versions` (governed) | Participation fee, deposit/balance % (`deposit_bp + balance_bp = 10000`), pool markup & `min_margin_bp`, `enforce_max_unit_price`, expiry/balance windows | `14a`–`14g`, `15a`, `15b` |
| `pools`, `pool_pledges` (extended) | `rate_version_id`, `enforce_max_unit_price`, hidden `pool_markup_bp`/`pool_margin_bp`; pledge `max_unit_price_enforced`/`breached`/`price_guard_checked_at` | `14c`, `15a`, `15b` |

### Turnkey (327)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `tk_service_versions` (governed) | Consultation/report, drawings/free allowance/extra drawing/revision fees, process QC, PSI, factory audit, account manager & waiver threshold, coordination %, equipment markup %, Visit China & extras + `standalone_allowed` | `05c`, `06b`, `09a`, `09b`, `09.1`–`09.5`, `16.2`, `16.3`, `17.1`–`17.3`, `18.1`, `19.1`, `19.2`, `20.1`, `20.2`, `21.1`, `21.2`, `21.7`, `tk_services:turnkey_starting_and_project_fees` |
| `tk_person_day_rates` (governed) | Role-based person-day, overtime hourly, and travel allowance rates | `21.6` |
| `tk_quote_milestones`, `tk_project_expenses` | Structural multi-milestone schedules & two-person expense/rebill records (`cost_minor` revoked) | `21.3`, `21.4`, `21.5`, `21.6` |
| `tk_inspections` (extended) | Widened `kind` CHECK to include `'process_qc'` | `18.1` |

### 3PL Warehousing (328)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `wh_rate_versions` (extended) | Additive nullable columns: `receiving_per_pallet_cents`, counts/check-in, labels/relabelling, inbound pickup, kitting, disposal, bin storage, `ageing_replace_day_threshold`, explicit `storage_unit` + synced `storage_unit_label`, `currency`, `published`, `rate_status` | `22a`, `22b`, `23`, `24a`, `24b`, `25`–`36`, `wh_rate_versions:3pl_client_rate_plans` |
| `wh_service_rate_versions` (governed) | Full Pricing v2 governed 3PL rate card with unmistakable `storage_unit` + `storage_unit_label`, `ageing_replace_day_threshold`, and 3PL postage/pallet freight markup | `22a`–`36`, `37.10`, `wh_rate_versions:3pl_client_rate_plans` |
| `wh_storage_age_tiers` (governed) | Disjoint day-interval ageing surcharges WITH `day_threshold_replaces_standard` + `rate_application_mode` (`additive_surcharge` vs `replace_standard_rate` at `min_age_days >= threshold`) + overlap guard trigger | `24a`, `24b`, `32` |
| `wh_storage_class_surcharges` (governed) | Special storage class surcharges (`dg`, `battery`, `liquid`, `magnet`, `powder`, `climate_controlled`, `cold_chain`, `hazmat`, `oversize`) with `storage_unit` + `storage_unit_label` | `33` |
| `wh_material_rate_versions` (governed) | Two-person governed 3PL packaging material unit rates | `13d`, `34`, `wh_materials:3pl_packaging_materials` |
| `wh_inbound_pickups`, `wh_kitting_orders`, extensions on `wh_asns`, `wh_pallet_stays`, `wh_pallets`, `wh_lots`, `wh_returns`, `wh_counts`, `wh_label_prints`, `wh_stock_disposals` | Structural & operational billing hooks: counted cartons/pallets, pallet/stay `volume_cbm` & `storage_class`, `original_lot_id`/`original_received_at`, billable counts vs QC `05` guard, billable labels, disposal `org_id` & kind/charges | `22a`, `22b`, `24a`, `27`, `29`, `30`, `31`, `32`, `33`, `35`, `36` |

### Shipping, Peak Surcharges & Insurance (328)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `shipping_rate_cards` (extended) | `currency`, `division_scope`, `freight_mode`, `dg_surcharge_cents`, `oversize_surcharge_cents`, `signature_fee_cents`, `rate_status`, `published`, `rounding_code`, `effective_to`, `effective_timezone` | `37.3`, `37.4`, `38.4`, `shipping_rate_cards:carrier_rate_cards_and_imports` |
| `shipping_rate_versions` (governed) | Freight markup `type` (`percentage`/`fixed`), per-service `volumetric_divisor` / `step_g` / `rounding_code`, fuel/remote/DG/oversize/signature surcharges | `37.1`–`37.10`, `38.1`, `38.4` |
| `shipping_remote_postcodes` (governed) | Country + postcode prefix/range remote-area surcharge rates | `38.2` |
| `shipping_peak_surcharges` (governed) + `shipping_peak_notices` + `pricing_upsert_peak_notice` | Windowed peak surcharges (overlap-guarded) + dedicated customer notice table (`start_at`, `end_at`, `title`, `message`, `published`) | `38.3` |
| `insurance_rate_versions` (governed) | Shipping & cargo insurance rates (`dropship`, `b2b_sourcing`, `turnkey`, `3pl`, `freight`) with unconstrained non-negative `rate_bp`, `min_premium_minor`, `max_coverage_minor`, `deductible_bp` (old `fee_versions.insurance_bp` untouched) | `41.1`, `41.2`, `44.2` |

### Dropshipping (328)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `fee_versions` (extended) | Explicit split `standard_packaging_cents` vs `protective_packaging_cents`, `insert_handling_cents`, `sticker_handling_cents`, `signature_handling_cents`, `protection_fee_*`, `currency`, `published`, `storage_unit='per_cbm_day'` + synced label, per-field `*_status` (default `UNSET`) | `12b`, `13a`, `13b`, `42.1`–`42.3`, `43.1`–`43.5`, `44.1`, `45.1`, `fee_versions:dropship_processing_and_storage` |
| `dropship_fee_versions` (governed) | Governed Dropship fees incl. first/extra item, standard vs protective vs branded packaging, inserts/stickers/signature, protection fee, private CBM/day storage, `store_integration_minor`, `onboarding_minor`, tolerances | `12b`, `13a`, `13b`, `42.1`–`42.3`, `43.1`–`43.5`, `44.1`, `45.1`, `48.1`, `49.1` |

### Unified Plans, Ads, FX, Processor Cost, Contracts, Promotions, Bounds & Bulk Drafts (329)
| Table / Extension | Role / Key Columns | Coverage IDs Satisfied |
|---|---|---|
| `subscription_plans`, `subscription_plan_versions` (governed), `subscriptions`, `subscription_overrides` | Unifies `47` & `53`: monthly/annual amounts, `seats_limit`, `stores_limit`, `live_products_limit`, `imports_month_limit`, `orders_month_limit`, `ai_usage_limit`, `rfq_allowance_count`, `rfq_allowance_reset_period`, overage columns (all nullable) | `47.1`, `47.2`, `47.3`, `53.1`, `saas_plans:generic_saas_subscriptions`, `dropship_plans:dropship_subscriptions_and_trials` |
| `ad_placement_versions` (governed), `ad_campaigns.pause_reason` | Governed CPC & daily/total budget floors/caps + explicit pause reason separation | `52.1`, `52.2`, `ad_placements:cpc_and_campaign_budgets` |
| `fx_rate_entries` (governed) | Unified multi-currency governed FX table with spread bp & source classification | `54.4`, `54.5`, `54.6`, `fx_rates:platform_usd_cny_and_switch` |
| `processor_cost_versions` (governed) | Payment processor & bank fee `%` / fixed costs strictly guarded as `INTERNAL_COST` (`published = false`, `customer_visible = false`) + surcharge direction support | `54.1`, `54.2`, `54.3`, `payment_provider_settings:provider_fees_and_surcharge` |
| `partner_rule_versions` (governed) | Governed multi-currency partner commission rates & refund clawback rules | `57.1`, `57.2`, `dropship_partner_rules:sales_partner_commissions` |
| `internal_charge_rule_versions` (governed) | Governed inter-division transfer pricing (`from_division_code <> to_division_code`) | `internal_charge_rules:interdivision_transfer_pricing` |
| `customer_contract_rates` (governed) | Contractual per-org/service/plan/warehouse/country/product overrides & discounts | Precedence level 1 (§1.3); all services |
| `promotion_rules` (governed) | Typed promo rules with `stackable boolean default false`, `stack_group`, `max_amount_minor`, `requires_min_margin_check` | Precedence modifier rules (§1.3) |
| `charge_bound_rules` (governed) | Line / order / monthly / invoice / shipment / withdrawal min & max charge rules | Min/max rules (§1.3); `28` |
| `pricing_batch_drafts`, `pricing_bulk_create_drafts`, `pricing_set_rate_tiers` | All-or-nothing bulk CSV/JSON draft creator validating overlaps, gaps, precision, negatives, units, dates; drafts only | Bulk draft config (§1.3) |
| `published_*` views + `get_published_pricing` + `my_contract_pricing` | Customer-safe allow-list projections exposing only `active + published + customer_visible + non-INTERNAL_COST` within effective window | Publication & leak isolation (§5) |

---

## Verification & Evidence
Logs in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Staging Applied (`327–329`):** `PV2-Schema-migrate-staging.log` — moved `327`, `328`, `329` (+ `down/`) into `supabase/migrations/` (+ `down/`) when `pgrep -f "playwright test"` was empty and `326` was the latest applied migration; `node scripts/db-migrate.mjs --staging` applied `327`, `328`, `329` cleanly. `pricing_governed_tables` holds `26` registered governed tables (`1` from `324` + `25` from `327–329`).
- **Official Round-Trip (`327`, `328`, `329`):** `PV2-Schema-roundtrip.log` (sequential pre-apply) and `PV2-Schema-roundtrip-applied.log` (combined post-apply `node scripts/check-migration-roundtrip.mjs 327 328 329`) — PASS (`EXIT=0`), EMPTY schema diff across all 3 migrations (`49564`, `54993`, `60383` schema items verified identical).
- **Before (fail-before):** `PV2-Schema-before.log` (`PV2_NO_MIGRATION=1 node supabase/tests/pv2-schema-rates.test.mjs`, `BEFORE_EXIT=1`, fails on missing tables/RPCs before `327–329`).
- **After (native against applied staging):** `PV2-Schema-after-applied.log` (`node supabase/tests/pv2-schema-rates.test.mjs` — `94` assertions passed, `PV2_SCHEMA_EXIT=0`, everything rolled back). Verified `count = 0` on all `44` new tables, draft create/edit/reload on all `25` new governed tables, `NULL` stays `NULL`, explicit `0` = `FREE`, negative/unit/date/interval-overlap/interval-gap CHECKs, ageing-threshold boundary (`min_age_days = day_threshold_replaces_standard`), full lifecycle across 4 tables, `INTERNAL_COST`/margin isolation, customer projections, unauthorized refusal, and all-or-nothing bulk CSV/JSON draft import with zero values in `audit_log`.
- **TypeScript:** `PV2-Schema-tsc.log` (`npx tsc --noEmit -p .`, `TSC_EXIT=0`).
- **Vitest:** `PV2-Schema-vitest.log` (`npx vitest run` — `142` files, `1443` tests passed, `VITEST_EXIT=0`).
- **Existing DB Suites (post-apply against staging):** `PV2-Schema-final-suites.log`:
  - `pv2-core-governance.test.mjs`: PASS (`EXIT=0`)
  - `w1-warehouse.test.mjs`: PASS (`EXIT=0`)
  - `fee-owner-override.test.mjs`: PASS (`EXIT=0`)
  - `step6b.test.mjs`: PASS (`EXIT=0`)
  - `ds16-owner-decisions.test.mjs`: PASS (`EXIT=0`)
  - `ds10-dropship.test.mjs`: PASS (`EXIT=0`)
  - `cost-centres.test.mjs`: PASS (`EXIT=0`)
  - `sec0a-w11-default-expression-helpers.test.mjs`: PASS (`EXIT=0`)
  - `turnkey-t0-t1.test.mjs`: PASS (`EXIT=0`)
- **Hidden Columns & Customer Columns (`PV2-Schema-customer-columns.log`, `PV2-Schema-hidden-columns.log`):** Zero drift or flagged items on any table/view created or modified in `327–329` (`all 214 hidden columns refused` for anon and customer). Pre-existing drift on 5 legacy tables (`shipments`, `tracking_events`, `ledger_entries`, `store_orders`, `dropship_products`) and legacy section-3 items (`private_pools`, `stock_purchases`, `wh_stock_disposals`, `invoice_lines`) reproduced unchanged from prior baseline.
- **Earlier Legacy Unwind Notes (`PV2-Schema-native-suites.log`):** `w3b-warehouse.test.mjs`, `w5-warehouse.test.mjs`, `turnkey-t7.test.mjs`, `turnkey-t6.test.mjs`, `turnkey-t3.test.mjs` passed their functional checks (`w5`, `t6`, `t7`) and only failed inside their inline multi-migration `unwind()` blocks (`out of shared memory` / `deadlock detected` / pre-existing `invoice_lines_service_check` unwind across 90–130 subsequent migrations).

