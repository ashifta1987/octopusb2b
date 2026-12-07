# PV2-Engine — Pricing v2 Core Engine, Calculators A–L & Legacy-Fallback Wiring (Migrations 330–332)

**Worker:** PV2-Engine  
**Branch:** `feature/pricing-v2`  
**Migrations (Range 330–332 in `supabase/migrations/` + `supabase/migrations/down/`):**
- `supabase/migrations/20261101000330_pv2_core_engine.sql` (+ `.down.sql`) — Unit conversion helpers (`g`/`kg`/`lb`/`oz`, `mm`/`cm`/`m`/`in`/`ft`, `cm3`/`m3`/`cbm`/`in3`/`ft3`, `per_day`/`per_week`/`per_month`/`per_year`), immutable `pricing_calculations` + customer-safe `my_pricing_calculations` view, `pricing_quote_acceptances`, deterministic SHA-256 `inputs_hash` / `scope_hash` / `output_hash`, server-side caller-audience isolation, recursive customer JSON sanitizer, 5-level scope precedence + 5-step charge-event evaluation, non-stacking highest-saving discounts + `stackable` groups + margin floor clamp, `charge_bound_rules`, `pricing_calculate`, `pricing_customer_quote`, `pricing_staff_quote`, `pricing_freeze_from_calculation`, `pricing_reaccept_quote_freeze`.
- `supabase/migrations/20261101000331_pv2_calculators_a_l.sql` (+ `.down.sql`) — Calculators A–L backends and named RPC wrappers (`pricing_calc_*`) dispatched via `_pricing_compute_core`.
- `supabase/migrations/20261101000332_pv2_wiring_legacy_fallback.sql` (+ `.down.sql`) — Legacy-fallback wiring for `core_submit_rfq`, `core_request_service`, `create_dropship_product_request`, `get_dropship_order_quote`, `wh_invoice_compute` (and `wh_invoice_preview` / `wh_invoice_board` / `wh_invoice_issue`), `quote_carrier_rates`, `dropship_rate_estimate`, `create_payment_checkout`.

**Commercial-Value Rule:** Zero commercial values, rates, percentages, limits, or opex numbers appear in code, migrations, docs, or tests (tests use transient synthetic numbers strictly inside rolled-back transactions).

---

## Core Engine Guarantees (330)
- **Authoritative Runtime:** PostgreSQL `SECURITY DEFINER` (`pricing_calculate(p_request jsonb)`), `authenticated + service_role` only (`public` & `anon` revoked). Thin TS facade in `lib/pricing/engine.ts` and types in `lib/pricing/types.ts` with zero pricing logic in TS.
- **Exact Precision:** `bigint` minor units, `numeric(24,8)` intermediates, `pricing_round_half_up` only at final lines, honoring `pricing_currency_exponent`.
- **Server-Side Audience Projection:** Caller audience (`'staff'` vs `'customer'`) is resolved strictly from JWT/session/role/AAL2/permissions (`_pricing_caller_context`) — never from request fields (`audience`, `is_staff`, `include_costs` are stripped in both TS and SQL).
- **Deterministic Precedence & Fail-Closed Boundaries:**
  1. `customer_contract_rates` (org + target)
  2. `membership/plan + location`
  3. `location/route/method`
  4. `division/service default`
  5. `commercial_rule_versions` platform fallback
  - Explicit `UNSET` / `QUOTE_REQUIRED` or `DISABLED` at the winning scope stops resolution (never falls back to lower levels or coerces `NULL` to `0`).
  - Explicit `0` on `FIXED` / `USAGE` evaluates as `FREE` (`amount_minor = 0`, `display_state = 'FREE'`).
  - Allowance/entitlement (`INCLUDED`, trial, credits, free days, free drawings) stops first without stacking discounts.
- **Non-Stacking Promos & Bounds:** Non-stacking (`stackable = false`) picks the single highest-saving candidate across contract, membership, and promo rules (tie-breaker: `contract > membership > promo`, then `promo_code ASC`). `stackable = true` permits max 1 winner per `stack_group`, clamped by `min_margin_bp` floor and `charge_bound_rules`.
- **Immutable Audit & Quote Freeze:** `pricing_calculations` has a `BEFORE UPDATE OR DELETE` trigger (`PRICING_CALCULATION_IMMUTABLE`). Freezing via `pricing_freeze_from_calculation` locks rates in `pricing_quote_freezes`; later rate version activations never reprice accepted quotes; scope changes trigger `SCOPE_CHANGED_REACCEPTANCE_REQUIRED` until explicitly re-accepted via `pricing_reaccept_quote_freeze`.

---

## Calculator Inventory Table (A–L, Migration 331)

| Code | Calculator | Authoritative RPC (Engine `calc_type`) | Inputs & Units | Legacy Fallback | Visibility (Staff vs Customer) |
|---|---|---|---|---|---|
| **A** | Membership & Plan Comparison | `pricing_calc_membership` (`A` / `membership`) | `org_id`, `service_scope`, `billing_interval` (`monthly`\|`annual`), `current_plan_code`, `actual_usage` (`seats`, `stores`, `live_products`, `imports_month`, `orders_month`, `ai_usage`, `rfqs_month`), `currency` | `dropship_plans`, `saas_plans` | Customer & Staff (published/active eligible totals; `auto_upgraded=false`) |
| **B** | RFQ & Sample | `pricing_calc_rfq_sample` (`B` / `rfq_sample`) | `org_id`, `request_kind` (`rfq`\|`dropship_request`\|`sample`), `priority_tier`, `rfq_complexity`, `line_count` (lines), `qty` (units), `sample_unit_price_minor`, `follow_on_order_minor`, `country`, `currency` | `current_service_price` | Customer & Staff (trial/credit/FREE/QUOTE_REQUIRED/PRICED) |
| **C** | Sourcing (Commission Tiers/Floors & Resale) | `pricing_calc_sourcing` (`C` / `sourcing`) | `org_id`, `product_id`, `category_id`, `qty` (units), `mode` (`commission`\|`resale`\|`auto`), `order_value_minor`, `supplier_cost_minor` (staff), `markup_bp` (staff), `country`, `currency` | `price_tiers`, `product_costs` | Customer: sell price / disclosed commission; Staff: supplier cost, markup, margin, floor |
| **D** | Branding (Package vs Standalone) | `pricing_calc_branding` (`D` / `branding`) | `org_id`, `product_id`, `artwork_route` (`package`\|`standalone`\|`logo_only`), `revision_no` (count), `qty` (units), `methods[]` (`method_code`, `colours`, `qty`, `packaging_kind`), `custom_packaging`, `pack_labour`, `sample_setup`, `currency` | None (pure PV2 typed tables) | Customer: itemized lines, inclusions, milestones; Staff: cost & margin |
| **E** | Turnkey & China Visits | `pricing_calc_turnkey` (`E` / `turnkey`) | `org_id`, `mode` (`project`\|`visit_china`\|`both`), `service_code`, `custom_branded`, `drawing_version`, `proposed_fee_minor`, `quote_lines[]`, `person_days[]`, `expenses[]`, `include_coordination`, `start_on`, `end_on` (dates), `travellers`, `visa_letters`, `car_days`, `airport_pickups`, `hotel_help`, `currency` | `tk_trip_estimate`, `tk_deposit_pct`, `tk_deposit_pct_custom` | Customer: itemized trip/quote/waivers/deposit; Staff: factory cost & approval multiplier |
| **F** | MOQ Pool | `pricing_calc_moq_pool` (`F` / `moq_pool`) | `org_id`, `pool_id`, `product_id`, `pledge_qty`, `funded_qty`, `reserved_qty`, `target_qty`, `max_unit_price_minor`, `paid_deposit_minor`, `pool_status`, `supplier_unit_cost_minor` (staff), `country`, `currency` | `pool_unit_price` | Customer: unit price, funded/shortage, deposit/balance/refund; Staff: cost, markup, margin |
| **G** | Dropship (Fulfilment, Landed, Private Stock & Retail Profit) | `pricing_calc_dropship` (`G` / `dropship`) | `org_id`, `quote_mode` (`order`\|`catalogue`\|`retail`\|`private_stock`), `lines[]` (`variant_id`/`qty`/`unit_sell_minor`), `country`, `postcode`, `method` (`economy`\|`standard`\|`express`\|`self_ship`), `incoterm`, `packaging_type` (`standard`\|`protective`\|`branded`), `add_insert`/`sticker`/`signature`, `include_protection`, `retail_price_minor`, `retail_rule`, `box_l/w/h` (`cm`/`in`), `free_days`, `currency` | `get_dropship_order_quote`, `ds_self_ship_quote`, `dropship_rate_estimate`, `ds_price_compute`, `ds_profit_bp` | Merchant/Customer: landed & merchant profit (Octopus margin stripped); Staff: goods/carrier cost & Octopus margin |
| **H** | Warehouse (3PL Monthly & Lot Occupancy) | `pricing_calc_warehouse` (`H` / `warehouse`) | `org_id`, `mode` (`invoice_preview`\|`estimate`), `plan_code`, `warehouse_code`, `period` (`YYYY-MM-DD`), `days_in_month` (factor), `inbound_cartons`, `inbound_pallets`, `lots[]` (`lot_id`, `original_received_at`, `age_days`, `stay_days`, `free_days`, `pallets`, `cbm`, `bins`, `storage_unit`, `storage_class`), `orders_count`, `items_count`, `returns_count`, `materials[]`, `kitting_orders[]`, `currency` | `wh_invoice_compute`, `wh_rate_at` | Customer: published rates, own invoice preview & pre-app estimate; Staff: full simulator |
| **I** | Shipping & Freight | `pricing_calc_shipping` (`I` / `shipping`) | `org_id`, `division_code`, `country`, `postcode`, `method` (`economy`\|`standard`\|`express`\|`self_ship`), `freight_mode`, `carrier_code` (staff), `parcels[]` (`actual_weight_g`/`weight_unit`, `length`/`width`/`height`/`dim_unit`, `has_battery`/`liquid`/`magnet`/`powder`, `oversize`, `signature_required`), `insured_value_minor`, `duty_already_included`, `currency` | `shipping_rate_cards`, `quote_carrier_rates` | Customer: sell quote only (white-label, duty excluded); Staff: carrier cost, carrier code, markup, card ID |
| **J** | Advertising & Shared Finance | `pricing_calc_ads_finance` (`J` / `ads_finance`) | `org_id`, `mode` (`full`\|`ad_budget`\|`fx_conversion`\|`provider_checkout`\|`provider_cost`\|`partner_payout`), `placement_code`, `max_cpc_minor`, `daily_budget_minor`, `valid_clicks`, `spent_today_minor`, `base_minor`, `currency`, `to_currency`, `exchange_rate`, `provider_code`, `partner_id`, `paid_minor`, `already_refunded_minor`, `pending_refund_minor` | `convert_amount`, `payment_provider_settings`, `dropship_partner_rules` | Customer: ad clicks, converted FX, surcharge, refundable balance (zero `INTERNAL_COST`); Staff: processor cost, FX spread, partner payout (`partner_payout`/`provider_cost` staff-only) |
| **K** | Internal Profitability & Break-Even | `pricing_calc_profitability` (`K` / `profitability`) | `mode` (`estimated`\|`actual`\|`department_report`), `from_date`, `to_date`, `revenue_minor`, `goods_cost_minor`, `goods_cost_basis`, `carrier_cost_minor`, `warehouse_cost_minor`, `processor_fee_minor`, `bank_fee_minor`, `partner_commission_minor`, `refund_minor`, `fixed_opex_minor`, `currency` | `cc_report`, `division_report` | **Staff-only** (`FORBIDDEN` to customers, anon & support without cost access) |
| **L** | Consolidated Quote Builder | `pricing_calc_consolidated_quote` (`L` / `consolidated_quote`) | `org_id`, `quote_ref`, `primary_division_code`, `items[]` (`calc_type`, `service_code`, `division_code`, `ref_id`, `deposit_paid_minor`, `inputs`), `currency` | None | Customer: consolidated customer-safe breakdown, overlap flags, reconciled deposits, `0` calculator fee; Staff: full view |

---

## Wired Legacy-Fallback Paths (332)
When all new typed PV2 tables have zero active rows for the target scope, every wired function delegates to its exact pre-332 legacy implementation:
- `core_submit_rfq` → falls back to `current_service_price('rfq', v_cur)`
- `core_request_service` → falls back to `current_service_price(p_service, v_cur)`
- `create_dropship_product_request` → falls back to `current_service_price('dropship_request', 'USD')`
- `get_dropship_order_quote` → falls back to `shipping_rate_cards` + `fee_versions` + `ds_self_ship_quote`
- `wh_invoice_compute` (and `wh_invoice_preview`) → falls back to `wh_rate_at` over `wh_rate_versions`
- `quote_carrier_rates` → falls back to `shipping_rate_cards`
- `dropship_rate_estimate` → falls back to `shipping_rate_cards` + `fee_versions`
- `create_payment_checkout` → falls back to `payment_option_settings` + `payment_provider_settings`

---

## Staging Verification & Evidence Logs
All evidence logs are stored under `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`:
- **Fail-before baseline:** `PV2-Engine-before.log` (`PV2_NO_MIGRATION=1 node supabase/tests/pv2-engine.test.mjs` failed before `330–332` with `function public.pricing_convert_weight(...) does not exist`).
- **Pre-apply in-tx & differential legacy parity:** `PV2-Engine-intx.log` (`node supabase/tests/pv2-engine.test.mjs` — all `26` checks passed, including byte-identical before/after differential test across all wired `332` functions).
- **Staging apply (`_migrations` `330`–`332`):** `PV2-Engine-migrate-staging.log` (`node scripts/db-migrate.mjs --staging` exit `0`).
- **Schema round-trip (`330`, `331`, `332`):** `PV2-Engine-roundtrip.log` (`node scripts/check-migration-roundtrip.mjs 330 331 332` — `EMPTY diff` across `70,347`, `71,077`, and `71,101` schema items).
- **Post-apply engine & A–L suite:** `PV2-Engine-after-applied.log` (`node supabase/tests/pv2-engine.test.mjs` — all `25` post-apply checks passed, exit `0`).
- **TypeScript & Vitest:** `PV2-Engine-vitest.log` (`npx tsc --noEmit -p . && npx vitest run` — `144` files / `1453` tests passed, exit `0`, including `tests/unit/pv2-engine-facade.test.ts`).
- **Affected existing DB suites on applied staging:** `PV2-Engine-after-suites.log` & `PV2-Engine-after-w-c0.log` (`ds8-dropship`, `ds10-dropship`, `c0-connectors`, `pv2-wallet-gateway`, `pv2-core-governance`, `step4`, `sec0a-fin010-aggregator-dropship`, `sec0a-fin012-checkout-overpayment`, `ds16-owner-decisions`, `fee-owner-override`, `sec0a-w11-default-expression-helpers`, `payments-three-options` all passed exit `0`; `pv2-schema-rates` hit pre-existing 1 row in `ad_placement_versions` from earlier E2E UI run; `customer-columns` flagged pre-existing hidden-column list drift including `PV2-Leak` WIP column `rfqs.billable_event_id`; `w3b-warehouse`/`w6-warehouse` passed W6 roundtrip verification before hitting Postgres `out of shared memory` on 90+-migration down-unwind).
