-- Down migration for 328 · Pricing v2 (W2 PV2-Schema): 3PL, Shipping, Insurance, Dropshipping

delete from public.pricing_governed_tables where table_name in (
  'dropship_fee_versions','insurance_rate_versions','shipping_peak_surcharges','shipping_remote_postcodes',
  'shipping_rate_versions','wh_material_rate_versions','wh_storage_class_surcharges',
  'wh_storage_age_tiers','wh_service_rate_versions'
);

-- 3. Dropshipping
drop trigger if exists trg_guard_dropship_fee_versions on public.dropship_fee_versions;
drop trigger if exists trg_dropship_fee_versions_unit_label on public.dropship_fee_versions;
drop table if exists public.dropship_fee_versions;

drop trigger if exists trg_fee_versions_unit_label on public.fee_versions;
alter table public.fee_versions drop constraint if exists fee_versions_storage_unit_label_chk;
alter table public.fee_versions
  drop column if exists return_handling_status,
  drop column if exists storage_per_cbm_day_status,
  drop column if exists signature_handling_status,
  drop column if exists sticker_handling_status,
  drop column if exists insert_handling_status,
  drop column if exists branded_packaging_status,
  drop column if exists protective_packaging_status,
  drop column if exists standard_packaging_status,
  drop column if exists pick_pack_extra_status,
  drop column if exists pick_pack_first_status,
  drop column if exists storage_unit_label,
  drop column if exists storage_unit,
  drop column if exists published,
  drop column if exists currency,
  drop column if exists protection_fee_fixed_cents,
  drop column if exists protection_fee_bp,
  drop column if exists signature_handling_cents,
  drop column if exists sticker_handling_cents,
  drop column if exists insert_handling_cents,
  drop column if exists protective_packaging_cents,
  drop column if exists standard_packaging_cents;

-- 2. Shipping & Insurance
drop trigger if exists trg_guard_insurance_rate_versions on public.insurance_rate_versions;
drop table if exists public.insurance_rate_versions;

drop table if exists public.shipping_peak_notices;

drop trigger if exists trg_guard_shipping_peak_surcharges on public.shipping_peak_surcharges;
drop trigger if exists trg_guard_shipping_peak_intervals on public.shipping_peak_surcharges;
drop function if exists public.guard_shipping_peak_intervals();
drop table if exists public.shipping_peak_surcharges;

drop trigger if exists trg_guard_shipping_remote_postcodes on public.shipping_remote_postcodes;
drop table if exists public.shipping_remote_postcodes;

drop trigger if exists trg_guard_shipping_rate_versions on public.shipping_rate_versions;
drop table if exists public.shipping_rate_versions;

alter table public.shipping_rate_cards
  drop column if exists effective_timezone,
  drop column if exists effective_to,
  drop column if exists rounding_code,
  drop column if exists published,
  drop column if exists rate_status,
  drop column if exists signature_fee_cents,
  drop column if exists oversize_surcharge_cents,
  drop column if exists dg_surcharge_cents,
  drop column if exists freight_mode,
  drop column if exists division_scope,
  drop column if exists currency;

-- 1. 3PL Warehousing
alter table public.wh_stock_disposals
  drop column if exists invoiced_at,
  drop column if exists rate_version_id,
  drop column if exists currency,
  drop column if exists charge_cents,
  drop column if exists weight_kg,
  drop column if exists disposal_kind,
  drop column if exists org_id;

alter table public.wh_label_prints
  drop column if exists invoiced_at,
  drop column if exists rate_version_id,
  drop column if exists unit_cents,
  drop column if exists billable,
  drop column if exists org_id;

alter table public.wh_counts
  drop column if exists qc_covered_order_id,
  drop column if exists rate_version_id,
  drop column if exists billable_units,
  drop column if exists billable;

alter table public.wh_returns
  drop column if exists rate_version_id;

alter table public.wh_lots
  drop column if exists original_received_at,
  drop column if exists original_lot_id;

alter table public.wh_pallets
  drop column if exists storage_class,
  drop column if exists volume_cbm;

alter table public.wh_pallet_stays
  drop column if exists rate_version_id,
  drop column if exists storage_class,
  drop column if exists volume_cbm;

alter table public.wh_asns
  drop column if exists counted_pallets,
  drop column if exists counted_cartons;

drop table if exists public.wh_kitting_orders;
drop table if exists public.wh_inbound_pickups;

drop trigger if exists trg_guard_wh_material_rate_versions on public.wh_material_rate_versions;
drop table if exists public.wh_material_rate_versions;

drop trigger if exists trg_guard_wh_storage_class_surcharges on public.wh_storage_class_surcharges;
drop trigger if exists trg_wh_storage_class_surcharges_unit_label on public.wh_storage_class_surcharges;
drop table if exists public.wh_storage_class_surcharges;

drop trigger if exists trg_guard_wh_storage_age_tiers on public.wh_storage_age_tiers;
drop trigger if exists trg_guard_wh_storage_age_tiers_intervals on public.wh_storage_age_tiers;
drop trigger if exists trg_wh_storage_age_tiers_unit_label on public.wh_storage_age_tiers;
drop function if exists public.guard_wh_storage_age_tier_intervals();
drop table if exists public.wh_storage_age_tiers;

drop trigger if exists trg_guard_wh_service_rate_versions on public.wh_service_rate_versions;
drop trigger if exists trg_wh_service_rate_versions_unit_label on public.wh_service_rate_versions;
drop table if exists public.wh_service_rate_versions;

drop trigger if exists trg_wh_rate_versions_unit_label on public.wh_rate_versions;
alter table public.wh_rate_versions
  drop constraint if exists wh_rate_versions_storage_unit_label_chk,
  drop constraint if exists wh_rate_versions_effective_window;
alter table public.wh_rate_versions
  drop column if exists rate_status,
  drop column if exists effective_timezone,
  drop column if exists effective_to,
  drop column if exists published,
  drop column if exists currency,
  drop column if exists storage_unit_label,
  drop column if exists storage_unit,
  drop column if exists ageing_replace_day_threshold,
  drop column if exists storage_per_bin_day_cents,
  drop column if exists disposal_per_kg_cents,
  drop column if exists disposal_per_unit_cents,
  drop column if exists disposal_base_cents,
  drop column if exists kitting_per_component_cents,
  drop column if exists kitting_order_base_cents,
  drop column if exists inbound_pickup_per_kg_cents,
  drop column if exists inbound_pickup_per_cbm_cents,
  drop column if exists inbound_pickup_base_cents,
  drop column if exists relabel_per_unit_cents,
  drop column if exists label_per_item_cents,
  drop column if exists label_per_carton_cents,
  drop column if exists inbound_count_per_carton_cents,
  drop column if exists cycle_count_per_sku_cents,
  drop column if exists count_per_item_cents,
  drop column if exists receiving_per_pallet_cents;

-- 0. Drop helper
drop function if exists public.sync_pricing_storage_unit_label();
