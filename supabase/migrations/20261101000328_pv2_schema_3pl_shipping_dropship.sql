-- 328 · Pricing v2 (W2 PV2-Schema): 3PL Warehousing, Shipping & Logistics, Insurance, and Dropshipping
-- typed rate tables, extensions, operational hooks, and peak-surcharge notice table.
--
-- Reversible: docs/pricing-v2/wip/20261101000328_pv2_schema_3pl_shipping_dropship.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278 & 321: explicit REVOKE/GRANT on every function.
-- Commercial-Value Rule: ZERO commercial values seeded; all value columns nullable with CHECK >= 0.
-- Note: fee_versions.insurance_bp and fee_versions_insurance_bp_check are intentionally left untouched.

-- ───────────────────────── 0. Storage Unit Label Sync Helper (Trigger) ─────────────────────────
create or replace function public.sync_pricing_storage_unit_label()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.storage_unit_label is null then
      new.storage_unit_label := public.pricing_storage_unit_label(new.storage_unit);
    end if;
  else
    if new.storage_unit is distinct from old.storage_unit
       and new.storage_unit_label is not distinct from old.storage_unit_label then
      new.storage_unit_label := public.pricing_storage_unit_label(new.storage_unit);
    elsif new.storage_unit_label is null then
      new.storage_unit_label := public.pricing_storage_unit_label(new.storage_unit);
    end if;
  end if;
  return new;
end $$;

revoke all on function public.sync_pricing_storage_unit_label() from public, anon, authenticated;
grant execute on function public.sync_pricing_storage_unit_label() to service_role;

-- ───────────────────────── 1. 3PL Warehousing Extensions & Typed Tables (22–36, 37.10) ─────────────────────────
alter table public.wh_rate_versions
  add column if not exists receiving_per_pallet_cents bigint null check (receiving_per_pallet_cents is null or receiving_per_pallet_cents >= 0),
  add column if not exists count_per_item_cents bigint null check (count_per_item_cents is null or count_per_item_cents >= 0),
  add column if not exists cycle_count_per_sku_cents bigint null check (cycle_count_per_sku_cents is null or cycle_count_per_sku_cents >= 0),
  add column if not exists inbound_count_per_carton_cents bigint null check (inbound_count_per_carton_cents is null or inbound_count_per_carton_cents >= 0),
  add column if not exists label_per_carton_cents bigint null check (label_per_carton_cents is null or label_per_carton_cents >= 0),
  add column if not exists label_per_item_cents bigint null check (label_per_item_cents is null or label_per_item_cents >= 0),
  add column if not exists relabel_per_unit_cents bigint null check (relabel_per_unit_cents is null or relabel_per_unit_cents >= 0),
  add column if not exists inbound_pickup_base_cents bigint null check (inbound_pickup_base_cents is null or inbound_pickup_base_cents >= 0),
  add column if not exists inbound_pickup_per_cbm_cents bigint null check (inbound_pickup_per_cbm_cents is null or inbound_pickup_per_cbm_cents >= 0),
  add column if not exists inbound_pickup_per_kg_cents bigint null check (inbound_pickup_per_kg_cents is null or inbound_pickup_per_kg_cents >= 0),
  add column if not exists kitting_order_base_cents bigint null check (kitting_order_base_cents is null or kitting_order_base_cents >= 0),
  add column if not exists kitting_per_component_cents bigint null check (kitting_per_component_cents is null or kitting_per_component_cents >= 0),
  add column if not exists disposal_base_cents bigint null check (disposal_base_cents is null or disposal_base_cents >= 0),
  add column if not exists disposal_per_unit_cents bigint null check (disposal_per_unit_cents is null or disposal_per_unit_cents >= 0),
  add column if not exists disposal_per_kg_cents bigint null check (disposal_per_kg_cents is null or disposal_per_kg_cents >= 0),
  add column if not exists storage_per_bin_day_cents bigint null check (storage_per_bin_day_cents is null or storage_per_bin_day_cents >= 0),
  add column if not exists ageing_replace_day_threshold integer null check (ageing_replace_day_threshold is null or ageing_replace_day_threshold >= 0),
  add column if not exists storage_unit text not null default 'per_pallet_month' check (storage_unit in ('per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day')),
  add column if not exists storage_unit_label text not null default 'Per pallet per month (3PL monthly)',
  add column if not exists currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  add column if not exists published boolean not null default false,
  add column if not exists effective_to timestamptz null,
  add column if not exists effective_timezone text not null default 'UTC',
  add column if not exists rate_status public.pricing_rate_status not null default 'UNSET';

alter table public.wh_rate_versions
  add constraint wh_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  add constraint wh_rate_versions_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit));

create trigger trg_wh_rate_versions_unit_label
  before insert or update on public.wh_rate_versions
  for each row execute function public.sync_pricing_storage_unit_label();

-- Full Pricing v2 governed 3PL rate card table (wh_rate_versions acts as legacy/mirror)
create table public.wh_service_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_pallet_month' check (public.pricing_valid_unit(unit)),
  storage_unit text not null default 'per_pallet_month' check (storage_unit in ('per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day')),
  storage_unit_label text not null default 'Per pallet per month (3PL monthly)',
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.wh_service_rate_versions(id),
  rollback_of_version_id uuid null references public.wh_service_rate_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Scopes
  plan_code text null references public.wh_rate_plans(code) on update cascade on delete restrict,
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  org_id uuid null references public.organizations(id) on delete cascade,

  -- Typed nullable 3PL fee columns (CHECK >= 0)
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  receiving_per_carton_minor bigint null check (receiving_per_carton_minor is null or receiving_per_carton_minor >= 0),
  receiving_per_pallet_minor bigint null check (receiving_per_pallet_minor is null or receiving_per_pallet_minor >= 0),
  checkin_per_carton_minor bigint null check (checkin_per_carton_minor is null or checkin_per_carton_minor >= 0),
  count_per_item_minor bigint null check (count_per_item_minor is null or count_per_item_minor >= 0),
  cycle_count_per_sku_minor bigint null check (cycle_count_per_sku_minor is null or cycle_count_per_sku_minor >= 0),
  inbound_count_per_carton_minor bigint null check (inbound_count_per_carton_minor is null or inbound_count_per_carton_minor >= 0),
  label_per_carton_minor bigint null check (label_per_carton_minor is null or label_per_carton_minor >= 0),
  label_per_item_minor bigint null check (label_per_item_minor is null or label_per_item_minor >= 0),
  barcode_per_unit_minor bigint null check (barcode_per_unit_minor is null or barcode_per_unit_minor >= 0),
  relabel_per_unit_minor bigint null check (relabel_per_unit_minor is null or relabel_per_unit_minor >= 0),
  inbound_pickup_base_minor bigint null check (inbound_pickup_base_minor is null or inbound_pickup_base_minor >= 0),
  inbound_pickup_per_cbm_minor bigint null check (inbound_pickup_per_cbm_minor is null or inbound_pickup_per_cbm_minor >= 0),
  inbound_pickup_per_kg_minor bigint null check (inbound_pickup_per_kg_minor is null or inbound_pickup_per_kg_minor >= 0),
  storage_per_pallet_month_minor bigint null check (storage_per_pallet_month_minor is null or storage_per_pallet_month_minor >= 0),
  storage_per_cbm_month_minor bigint null check (storage_per_cbm_month_minor is null or storage_per_cbm_month_minor >= 0),
  storage_per_bin_day_minor bigint null check (storage_per_bin_day_minor is null or storage_per_bin_day_minor >= 0),
  ageing_replace_day_threshold integer null check (ageing_replace_day_threshold is null or ageing_replace_day_threshold >= 0),
  pick_pack_first_minor bigint null check (pick_pack_first_minor is null or pick_pack_first_minor >= 0),
  pick_pack_extra_minor bigint null check (pick_pack_extra_minor is null or pick_pack_extra_minor >= 0),
  returns_per_item_minor bigint null check (returns_per_item_minor is null or returns_per_item_minor >= 0),
  kitting_order_base_minor bigint null check (kitting_order_base_minor is null or kitting_order_base_minor >= 0),
  kitting_per_component_minor bigint null check (kitting_per_component_minor is null or kitting_per_component_minor >= 0),
  disposal_base_minor bigint null check (disposal_base_minor is null or disposal_base_minor >= 0),
  disposal_per_unit_minor bigint null check (disposal_per_unit_minor is null or disposal_per_unit_minor >= 0),
  disposal_per_kg_minor bigint null check (disposal_per_kg_minor is null or disposal_per_kg_minor >= 0),
  min_monthly_minor bigint null check (min_monthly_minor is null or min_monthly_minor >= 0),
  freight_postage_markup_bp integer null check (freight_postage_markup_bp is null or freight_postage_markup_bp >= 0),
  freight_pallet_base_minor bigint null check (freight_pallet_base_minor is null or freight_pallet_base_minor >= 0),

  constraint wh_service_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint wh_service_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint wh_service_rate_versions_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit)),
  constraint wh_service_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint wh_service_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint wh_service_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint wh_service_rate_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(
            amount_minor, receiving_per_carton_minor, receiving_per_pallet_minor, checkin_per_carton_minor,
            count_per_item_minor, cycle_count_per_sku_minor, inbound_count_per_carton_minor,
            label_per_carton_minor, label_per_item_minor, barcode_per_unit_minor, relabel_per_unit_minor,
            inbound_pickup_base_minor, inbound_pickup_per_cbm_minor, inbound_pickup_per_kg_minor,
            storage_per_pallet_month_minor, storage_per_cbm_month_minor, storage_per_bin_day_minor,
            pick_pack_first_minor, pick_pack_extra_minor, returns_per_item_minor,
            kitting_order_base_minor, kitting_per_component_minor,
            disposal_base_minor, disposal_per_unit_minor, disposal_per_kg_minor,
            min_monthly_minor, freight_pallet_base_minor
          )
        when rate_status in ('FIXED','USAGE') then
          coalesce(
            amount_minor, receiving_per_carton_minor, receiving_per_pallet_minor, checkin_per_carton_minor,
            count_per_item_minor, cycle_count_per_sku_minor, inbound_count_per_carton_minor,
            label_per_carton_minor, label_per_item_minor, barcode_per_unit_minor, relabel_per_unit_minor,
            inbound_pickup_base_minor, inbound_pickup_per_cbm_minor, inbound_pickup_per_kg_minor,
            storage_per_pallet_month_minor, storage_per_cbm_month_minor, storage_per_bin_day_minor,
            pick_pack_first_minor, pick_pack_extra_minor, returns_per_item_minor,
            kitting_order_base_minor, kitting_per_component_minor,
            disposal_base_minor, disposal_per_unit_minor, disposal_per_kg_minor,
            min_monthly_minor, freight_pallet_base_minor
          )
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, freight_postage_markup_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, freight_postage_markup_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index wh_service_rate_versions_one_active_idx on public.wh_service_rate_versions (scope_key) where status = 'active';
create index wh_service_rate_versions_scheduled_idx on public.wh_service_rate_versions (effective_from) where status = 'scheduled';

alter table public.wh_service_rate_versions enable row level security;
revoke all on table public.wh_service_rate_versions from public, anon;
grant select on table public.wh_service_rate_versions to authenticated;
create policy wh_service_rate_versions_staff_read on public.wh_service_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_wh_service_rate_versions_unit_label
  before insert or update on public.wh_service_rate_versions
  for each row execute function public.sync_pricing_storage_unit_label();

create trigger trg_guard_wh_service_rate_versions
  before update or delete on public.wh_service_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('wh_service_rate_versions', 'warehouse')
on conflict (table_name) do nothing;

-- 3PL Storage Ageing Tiers WITH configurable day-threshold at which standard storage rate is replaced (32)
create table public.wh_storage_age_tiers (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_pallet_month' check (public.pricing_valid_unit(unit)),
  storage_unit text not null default 'per_pallet_month' check (storage_unit in ('per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day')),
  storage_unit_label text not null default 'Per pallet per month (3PL monthly)',
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.wh_storage_age_tiers(id),
  rollback_of_version_id uuid null references public.wh_storage_age_tiers(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Scopes & Day Bracket
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  plan_code text null references public.wh_rate_plans(code) on update cascade on delete restrict,
  org_id uuid null references public.organizations(id) on delete cascade,
  min_age_days integer null check (min_age_days is null or min_age_days >= 0),
  max_age_days integer null check (max_age_days is null or (min_age_days is not null and max_age_days >= min_age_days)),
  day_threshold_replaces_standard integer null check (day_threshold_replaces_standard is null or day_threshold_replaces_standard >= 0),
  rate_application_mode text not null default 'additive_surcharge' check (rate_application_mode in ('additive_surcharge','replace_standard_rate')),

  -- Value cols
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  replacement_rate_minor bigint null check (replacement_rate_minor is null or replacement_rate_minor >= 0),

  constraint wh_storage_age_tiers_scope_ver_uniq unique (scope_key, version),
  constraint wh_storage_age_tiers_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint wh_storage_age_tiers_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit)),
  constraint wh_storage_age_tiers_replace_threshold_chk check (
    rate_application_mode <> 'replace_standard_rate'
    or day_threshold_replaces_standard is null
    or min_age_days is null
    or min_age_days >= day_threshold_replaces_standard
  ),
  constraint wh_storage_age_tiers_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint wh_storage_age_tiers_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint wh_storage_age_tiers_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint wh_storage_age_tiers_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(amount_minor, replacement_rate_minor)
        when rate_status in ('FIXED','USAGE') then coalesce(amount_minor, replacement_rate_minor)
        else amount_minor
      end,
      rate_bp,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index wh_storage_age_tiers_one_active_idx on public.wh_storage_age_tiers (scope_key) where status = 'active';
create index wh_storage_age_tiers_scheduled_idx on public.wh_storage_age_tiers (effective_from) where status = 'scheduled';

alter table public.wh_storage_age_tiers enable row level security;
revoke all on table public.wh_storage_age_tiers from public, anon;
grant select on table public.wh_storage_age_tiers to authenticated;
create policy wh_storage_age_tiers_staff_read on public.wh_storage_age_tiers
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create or replace function public.guard_wh_storage_age_tier_intervals()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.min_age_days is not null and new.status in ('draft','submitted','approved','scheduled','active') then
    if exists (
      select 1 from public.wh_storage_age_tiers t
       where t.id <> new.id
         and t.scope_key <> new.scope_key
         and t.status in ('draft','submitted','approved','scheduled','active')
         and coalesce(t.warehouse_code, '*') = coalesce(new.warehouse_code, '*')
         and coalesce(t.plan_code, '*') = coalesce(new.plan_code, '*')
         and coalesce(t.org_id::text, '*') = coalesce(new.org_id::text, '*')
         and t.storage_unit = new.storage_unit
         and t.min_age_days is not null
         and new.min_age_days <= coalesce(t.max_age_days, 2147483647)
         and coalesce(new.max_age_days, 2147483647) >= t.min_age_days
         and coalesce(new.effective_from, '-infinity'::timestamptz) < coalesce(t.effective_to, 'infinity'::timestamptz)
         and coalesce(new.effective_to, 'infinity'::timestamptz) > coalesce(t.effective_from, '-infinity'::timestamptz)
    ) then
      raise exception 'OVERLAPPING_INTERVAL: ageing day interval overlaps an existing tier for this scope';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.guard_wh_storage_age_tier_intervals() from public, anon, authenticated;
grant execute on function public.guard_wh_storage_age_tier_intervals() to service_role;

create trigger trg_wh_storage_age_tiers_unit_label
  before insert or update on public.wh_storage_age_tiers
  for each row execute function public.sync_pricing_storage_unit_label();

create trigger trg_guard_wh_storage_age_tiers_intervals
  before insert or update on public.wh_storage_age_tiers
  for each row execute function public.guard_wh_storage_age_tier_intervals();

create trigger trg_guard_wh_storage_age_tiers
  before update or delete on public.wh_storage_age_tiers
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('wh_storage_age_tiers', 'warehouse')
on conflict (table_name) do nothing;

-- 3PL Special Storage Class Surcharges (33)
create table public.wh_storage_class_surcharges (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_pallet_month' check (public.pricing_valid_unit(unit)),
  storage_unit text not null default 'per_pallet_month' check (storage_unit in ('per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day')),
  storage_unit_label text not null default 'Per pallet per month (3PL monthly)',
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.wh_storage_class_surcharges(id),
  rollback_of_version_id uuid null references public.wh_storage_class_surcharges(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  plan_code text null references public.wh_rate_plans(code) on update cascade on delete restrict,
  storage_class text not null default 'general' check (
    storage_class in ('general','dg','battery','liquid','magnet','powder','climate_controlled','cold_chain','hazmat','oversize')
  ),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  surcharge_per_pallet_month_minor bigint null check (surcharge_per_pallet_month_minor is null or surcharge_per_pallet_month_minor >= 0),
  surcharge_per_cbm_month_minor bigint null check (surcharge_per_cbm_month_minor is null or surcharge_per_cbm_month_minor >= 0),
  surcharge_per_cbm_day_minor bigint null check (surcharge_per_cbm_day_minor is null or surcharge_per_cbm_day_minor >= 0),

  constraint wh_storage_class_surcharges_scope_ver_uniq unique (scope_key, version),
  constraint wh_storage_class_surcharges_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint wh_storage_class_surcharges_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit)),
  constraint wh_storage_class_surcharges_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint wh_storage_class_surcharges_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint wh_storage_class_surcharges_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint wh_storage_class_surcharges_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, surcharge_per_pallet_month_minor, surcharge_per_cbm_month_minor, surcharge_per_cbm_day_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, surcharge_per_pallet_month_minor, surcharge_per_cbm_month_minor, surcharge_per_cbm_day_minor)
        else amount_minor
      end,
      rate_bp,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index wh_storage_class_surcharges_one_active_idx on public.wh_storage_class_surcharges (scope_key) where status = 'active';
create index wh_storage_class_surcharges_scheduled_idx on public.wh_storage_class_surcharges (effective_from) where status = 'scheduled';

alter table public.wh_storage_class_surcharges enable row level security;
revoke all on table public.wh_storage_class_surcharges from public, anon;
grant select on table public.wh_storage_class_surcharges to authenticated;
create policy wh_storage_class_surcharges_staff_read on public.wh_storage_class_surcharges
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_wh_storage_class_surcharges_unit_label
  before insert or update on public.wh_storage_class_surcharges
  for each row execute function public.sync_pricing_storage_unit_label();

create trigger trg_guard_wh_storage_class_surcharges
  before update or delete on public.wh_storage_class_surcharges
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('wh_storage_class_surcharges', 'warehouse')
on conflict (table_name) do nothing;

-- 3PL Packaging Materials Governed Rate Versions (13d / 34)
create table public.wh_material_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_unit' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.wh_material_rate_versions(id),
  rollback_of_version_id uuid null references public.wh_material_rate_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  material_id uuid null references public.wh_materials(id) on delete cascade,
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  material_code text null,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  constraint wh_material_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint wh_material_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint wh_material_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint wh_material_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint wh_material_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint wh_material_rate_versions_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index wh_material_rate_versions_one_active_idx on public.wh_material_rate_versions (scope_key) where status = 'active';
create index wh_material_rate_versions_scheduled_idx on public.wh_material_rate_versions (effective_from) where status = 'scheduled';

alter table public.wh_material_rate_versions enable row level security;
revoke all on table public.wh_material_rate_versions from public, anon;
grant select on table public.wh_material_rate_versions to authenticated;
create policy wh_material_rate_versions_staff_read on public.wh_material_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_wh_material_rate_versions
  before update or delete on public.wh_material_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('wh_material_rate_versions', 'warehouse')
on conflict (table_name) do nothing;

-- Structural 3PL Operational Hook Tables (31, 35) & Extensions (22, 24, 27, 29, 30, 32, 33, 36)
create table public.wh_inbound_pickups (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  org_id uuid not null references public.organizations(id) on delete restrict,
  asn_id uuid null references public.wh_asns(id) on delete set null,
  warehouse_code text not null references public.warehouses(code) on update cascade on delete restrict,
  pickup_address jsonb not null default '{}'::jsonb,
  volume_cbm numeric(12,4) null check (volume_cbm is null or volume_cbm >= 0),
  weight_kg numeric(12,3) null check (weight_kg is null or weight_kg >= 0),
  rate_version_id uuid null references public.wh_service_rate_versions(id) on delete set null,
  quote_cents bigint null check (quote_cents is null or quote_cents >= 0),
  charge_cents bigint null check (charge_cents is null or charge_cents >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'requested' check (status in ('requested','quoted','scheduled','picked_up','received','cancelled')),
  billable boolean not null default false,
  document_id uuid null references public.documents(id) on delete set null,
  invoiced_at timestamptz null,
  created_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.wh_inbound_pickups enable row level security;
revoke all on table public.wh_inbound_pickups from public, anon;
grant select on table public.wh_inbound_pickups to authenticated;
create policy wh_inbound_pickups_staff_read on public.wh_inbound_pickups
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.wh_kitting_orders (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  org_id uuid not null references public.organizations(id) on delete restrict,
  warehouse_code text not null references public.warehouses(code) on update cascade on delete restrict,
  kit_item_id uuid null references public.item_master(id) on delete set null,
  qty_kits integer not null check (qty_kits > 0),
  component_count integer not null default 0 check (component_count >= 0),
  rate_version_id uuid null references public.wh_service_rate_versions(id) on delete set null,
  base_charge_cents bigint null check (base_charge_cents is null or base_charge_cents >= 0),
  component_charge_cents bigint null check (component_charge_cents is null or component_charge_cents >= 0),
  total_charge_cents bigint null check (total_charge_cents is null or total_charge_cents >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'draft' check (status in ('draft','approved','in_progress','completed','cancelled')),
  document_id uuid null references public.documents(id) on delete set null,
  invoiced_at timestamptz null,
  created_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.wh_kitting_orders enable row level security;
revoke all on table public.wh_kitting_orders from public, anon;
grant select on table public.wh_kitting_orders to authenticated;
create policy wh_kitting_orders_staff_read on public.wh_kitting_orders
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

alter table public.wh_asns
  add column if not exists counted_cartons integer null check (counted_cartons is null or counted_cartons >= 0),
  add column if not exists counted_pallets integer null check (counted_pallets is null or counted_pallets >= 0);

alter table public.wh_pallet_stays
  add column if not exists volume_cbm numeric(12,4) null check (volume_cbm is null or volume_cbm >= 0),
  add column if not exists storage_class text null check (
    storage_class is null or storage_class in ('general','dg','battery','liquid','magnet','powder','climate_controlled','cold_chain','hazmat','oversize')
  ),
  add column if not exists rate_version_id uuid null references public.wh_rate_versions(id) on delete set null;

alter table public.wh_pallets
  add column if not exists volume_cbm numeric(12,4) null check (volume_cbm is null or volume_cbm >= 0),
  add column if not exists storage_class text null check (
    storage_class is null or storage_class in ('general','dg','battery','liquid','magnet','powder','climate_controlled','cold_chain','hazmat','oversize')
  );

alter table public.wh_lots
  add column if not exists original_lot_id uuid null references public.wh_lots(id) on delete set null,
  add column if not exists original_received_at timestamptz null;

alter table public.wh_returns
  add column if not exists rate_version_id uuid null references public.wh_rate_versions(id) on delete set null;

alter table public.wh_counts
  add column if not exists billable boolean not null default false,
  add column if not exists billable_units integer null check (billable_units is null or billable_units >= 0),
  add column if not exists rate_version_id uuid null references public.wh_rate_versions(id) on delete set null,
  add column if not exists qc_covered_order_id uuid null references public.orders(id) on delete set null;

alter table public.wh_label_prints
  add column if not exists org_id uuid null references public.organizations(id) on delete set null,
  add column if not exists billable boolean not null default false,
  add column if not exists unit_cents bigint null check (unit_cents is null or unit_cents >= 0),
  add column if not exists rate_version_id uuid null references public.wh_rate_versions(id) on delete set null,
  add column if not exists invoiced_at timestamptz null;

alter table public.wh_stock_disposals
  add column if not exists org_id uuid null references public.organizations(id) on delete set null,
  add column if not exists disposal_kind text null check (disposal_kind is null or disposal_kind in ('write_off','rts','discarded_return')),
  add column if not exists weight_kg numeric(12,3) null check (weight_kg is null or weight_kg >= 0),
  add column if not exists charge_cents bigint null check (charge_cents is null or charge_cents >= 0),
  add column if not exists currency char(3) null check (currency is null or currency ~ '^[A-Z]{3}$'),
  add column if not exists rate_version_id uuid null references public.wh_rate_versions(id) on delete set null,
  add column if not exists invoiced_at timestamptz null;

-- ───────────────────────── 2. Shipping, Remote Postcodes, Peak Notices & Insurance (37–41) ─────────────────────────
alter table public.shipping_rate_cards
  add column if not exists currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  add column if not exists division_scope text not null default 'DS' check (division_scope in ('ALL','DS','SRC','TK','3PL','SHIP')),
  add column if not exists freight_mode text not null default 'parcel' check (freight_mode in ('parcel','air_freight','sea_fcl','sea_lcl','express_courier','rail','truck')),
  add column if not exists dg_surcharge_cents bigint null check (dg_surcharge_cents is null or dg_surcharge_cents >= 0),
  add column if not exists oversize_surcharge_cents bigint null check (oversize_surcharge_cents is null or oversize_surcharge_cents >= 0),
  add column if not exists signature_fee_cents bigint null check (signature_fee_cents is null or signature_fee_cents >= 0),
  add column if not exists rate_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists published boolean not null default false,
  add column if not exists rounding_code text not null default 'ceil_step' check (public.pricing_valid_rounding(rounding_code)),
  add column if not exists effective_to timestamptz null check (effective_to is null or effective_to > effective_from),
  add column if not exists effective_timezone text not null default 'UTC';

grant select (
  currency, division_scope, freight_mode, dg_surcharge_cents, oversize_surcharge_cents,
  signature_fee_cents, rate_status, published, rounding_code, effective_to, effective_timezone
) on public.shipping_rate_cards to authenticated;

-- Full Pricing v2 governed shipping / freight rate versions (freight markup percentage/fixed + divisor/rounding)
create table public.shipping_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_step_g' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'ceil_step' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.shipping_rate_versions(id),
  rollback_of_version_id uuid null references public.shipping_rate_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Scopes
  division_code text null check (division_code is null or division_code in ('ALL','DS','SRC','TK','3PL','SHIP')),
  freight_mode text null check (freight_mode is null or freight_mode in ('parcel','air_freight','sea_fcl','sea_lcl','express_courier','rail','truck')),
  method text null check (method is null or method in ('economy','standard','express')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  carrier_code text null,
  carrier_service_code text null,
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,

  -- Typed nullable rate columns (CHECK >= 0)
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  per_step_minor bigint null check (per_step_minor is null or per_step_minor >= 0),
  step_g integer null check (step_g is null or step_g > 0),
  max_weight_g integer null check (max_weight_g is null or max_weight_g > 0),
  volumetric_divisor numeric(10,2) null check (volumetric_divisor is null or volumetric_divisor > 0),
  freight_markup_type text null check (freight_markup_type is null or freight_markup_type in ('percentage','fixed')),
  freight_markup_bp integer null check (freight_markup_bp is null or freight_markup_bp >= 0),
  freight_markup_fixed_minor bigint null check (freight_markup_fixed_minor is null or freight_markup_fixed_minor >= 0),
  fuel_surcharge_bp integer null check (fuel_surcharge_bp is null or (fuel_surcharge_bp >= 0 and fuel_surcharge_bp <= 10000)),
  remote_area_fee_minor bigint null check (remote_area_fee_minor is null or remote_area_fee_minor >= 0),
  dg_surcharge_minor bigint null check (dg_surcharge_minor is null or dg_surcharge_minor >= 0),
  oversize_surcharge_minor bigint null check (oversize_surcharge_minor is null or oversize_surcharge_minor >= 0),
  signature_fee_minor bigint null check (signature_fee_minor is null or signature_fee_minor >= 0),
  days_min integer null check (days_min is null or days_min > 0),
  days_max integer null check (days_max is null or (days_min is not null and days_max >= days_min)),

  constraint shipping_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint shipping_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint shipping_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint shipping_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint shipping_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint shipping_rate_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, per_step_minor, freight_markup_fixed_minor, remote_area_fee_minor, dg_surcharge_minor, oversize_surcharge_minor, signature_fee_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, per_step_minor, freight_markup_fixed_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, freight_markup_bp, fuel_surcharge_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, freight_markup_bp, fuel_surcharge_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index shipping_rate_versions_one_active_idx on public.shipping_rate_versions (scope_key) where status = 'active';
create index shipping_rate_versions_scheduled_idx on public.shipping_rate_versions (effective_from) where status = 'scheduled';

alter table public.shipping_rate_versions enable row level security;
revoke all on table public.shipping_rate_versions from public, anon;
grant select on table public.shipping_rate_versions to authenticated;
create policy shipping_rate_versions_staff_read on public.shipping_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_shipping_rate_versions
  before update or delete on public.shipping_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('shipping_rate_versions', 'shipping')
on conflict (table_name) do nothing;

-- Remote area postcode lookups & surcharges (38.2)
create table public.shipping_remote_postcodes (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'fixed_flat' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.shipping_remote_postcodes(id),
  rollback_of_version_id uuid null references public.shipping_remote_postcodes(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  postcode_prefix text null,
  postcode_from text null,
  postcode_to text null,
  carrier_code text null,
  zone_label text null,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  constraint shipping_remote_postcodes_scope_ver_uniq unique (scope_key, version),
  constraint shipping_remote_postcodes_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint shipping_remote_postcodes_pc_range check (postcode_to is null or postcode_from is null or postcode_to >= postcode_from),
  constraint shipping_remote_postcodes_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint shipping_remote_postcodes_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint shipping_remote_postcodes_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint shipping_remote_postcodes_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index shipping_remote_postcodes_one_active_idx on public.shipping_remote_postcodes (scope_key) where status = 'active';
create index shipping_remote_postcodes_scheduled_idx on public.shipping_remote_postcodes (effective_from) where status = 'scheduled';

alter table public.shipping_remote_postcodes enable row level security;
revoke all on table public.shipping_remote_postcodes from public, anon;
grant select on table public.shipping_remote_postcodes to authenticated;
create policy shipping_remote_postcodes_staff_read on public.shipping_remote_postcodes
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_shipping_remote_postcodes
  before update or delete on public.shipping_remote_postcodes
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('shipping_remote_postcodes', 'shipping')
on conflict (table_name) do nothing;

-- Peak / Seasonal Surcharges + Notice Table (38.3)
create table public.shipping_peak_surcharges (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_kg' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.shipping_peak_surcharges(id),
  rollback_of_version_id uuid null references public.shipping_peak_surcharges(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  season_code text null,
  division_code text null check (division_code is null or division_code in ('ALL','DS','SRC','TK','3PL','SHIP')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  method text null check (method is null or method in ('economy','standard','express')),
  freight_mode text null check (freight_mode is null or freight_mode in ('parcel','air_freight','sea_fcl','sea_lcl','express_courier','rail','truck')),
  carrier_code text null,
  notice_title text null,
  notice_message text null,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  constraint shipping_peak_surcharges_scope_ver_uniq unique (scope_key, version),
  constraint shipping_peak_surcharges_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint shipping_peak_surcharges_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint shipping_peak_surcharges_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint shipping_peak_surcharges_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint shipping_peak_surcharges_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index shipping_peak_surcharges_one_active_idx on public.shipping_peak_surcharges (scope_key) where status = 'active';
create index shipping_peak_surcharges_scheduled_idx on public.shipping_peak_surcharges (effective_from) where status = 'scheduled';

alter table public.shipping_peak_surcharges enable row level security;
revoke all on table public.shipping_peak_surcharges from public, anon;
grant select on table public.shipping_peak_surcharges to authenticated;
create policy shipping_peak_surcharges_staff_read on public.shipping_peak_surcharges
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create or replace function public.guard_shipping_peak_intervals()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.effective_from is not null and new.status in ('draft','submitted','approved','scheduled','active') then
    if exists (
      select 1 from public.shipping_peak_surcharges p
       where p.id <> new.id
         and p.scope_key <> new.scope_key
         and p.status in ('draft','submitted','approved','scheduled','active')
         and coalesce(p.division_code, '*') = coalesce(new.division_code, '*')
         and coalesce(p.country, '*') = coalesce(new.country, '*')
         and coalesce(p.method, '*') = coalesce(new.method, '*')
         and coalesce(p.freight_mode, '*') = coalesce(new.freight_mode, '*')
         and coalesce(p.carrier_code, '*') = coalesce(new.carrier_code, '*')
         and p.effective_from is not null
         and new.effective_from < coalesce(p.effective_to, 'infinity'::timestamptz)
         and coalesce(new.effective_to, 'infinity'::timestamptz) > p.effective_from
    ) then
      raise exception 'OVERLAPPING_INTERVAL: peak surcharge date window overlaps an existing peak window for this lane';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.guard_shipping_peak_intervals() from public, anon, authenticated;
grant execute on function public.guard_shipping_peak_intervals() to service_role;

create trigger trg_guard_shipping_peak_intervals
  before insert or update on public.shipping_peak_surcharges
  for each row execute function public.guard_shipping_peak_intervals();

create trigger trg_guard_shipping_peak_surcharges
  before update or delete on public.shipping_peak_surcharges
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('shipping_peak_surcharges', 'shipping')
on conflict (table_name) do nothing;

-- Dedicated peak-surcharge notice table (start_at, end_at, message, published)
create table public.shipping_peak_notices (
  id uuid primary key default gen_random_uuid(),
  peak_surcharge_id uuid null references public.shipping_peak_surcharges(id) on delete set null,
  division_code text null check (division_code is null or division_code in ('ALL','DS','SRC','TK','3PL','SHIP')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  method text null check (method is null or method in ('economy','standard','express')),
  freight_mode text null check (freight_mode is null or freight_mode in ('parcel','air_freight','sea_fcl','sea_lcl','express_courier','rail','truck')),
  start_at timestamptz not null,
  end_at timestamptz null,
  effective_timezone text not null default 'UTC',
  title text not null check (btrim(title) <> ''),
  message text not null check (btrim(message) <> ''),
  published boolean not null default false,
  created_by uuid null,
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shipping_peak_notices_window check (end_at is null or end_at > start_at)
);

alter table public.shipping_peak_notices enable row level security;
revoke all on table public.shipping_peak_notices from public, anon;
grant select on table public.shipping_peak_notices to authenticated;
create policy shipping_peak_notices_staff_read on public.shipping_peak_notices
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

-- Shipping & Cargo Insurance Rate Versions (41.1 & 41.2; NO insurance_bp = 0 constraint!)
create table public.insurance_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'percentage_bp' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.insurance_rate_versions(id),
  rollback_of_version_id uuid null references public.insurance_rate_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  insurance_scope text not null default 'all' check (insurance_scope in ('all','dropship','b2b_sourcing','turnkey','3pl','freight')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  freight_mode text null check (freight_mode is null or freight_mode in ('parcel','air_freight','sea_fcl','sea_lcl','express_courier','rail','truck')),
  underwriter_code text null,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or (rate_bp >= 0 and rate_bp <= 10000)),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  min_premium_minor bigint null check (min_premium_minor is null or min_premium_minor >= 0),
  max_coverage_minor bigint null check (max_coverage_minor is null or max_coverage_minor >= 0),
  deductible_bp integer null check (deductible_bp is null or (deductible_bp >= 0 and deductible_bp <= 10000)),

  constraint insurance_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint insurance_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint insurance_rate_versions_coverage_bounds check (min_premium_minor is null or max_coverage_minor is null or max_coverage_minor >= min_premium_minor),
  constraint insurance_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint insurance_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint insurance_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint insurance_rate_versions_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index insurance_rate_versions_one_active_idx on public.insurance_rate_versions (scope_key) where status = 'active';
create index insurance_rate_versions_scheduled_idx on public.insurance_rate_versions (effective_from) where status = 'scheduled';

alter table public.insurance_rate_versions enable row level security;
revoke all on table public.insurance_rate_versions from public, anon;
grant select on table public.insurance_rate_versions to authenticated;
create policy insurance_rate_versions_staff_read on public.insurance_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_insurance_rate_versions
  before update or delete on public.insurance_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('insurance_rate_versions', 'insurance')
on conflict (table_name) do nothing;

-- ───────────────────────── 3. Dropshipping Extensions & Governed Fee Table (12b, 13, 42–51) ─────────────────────────
-- Leave fee_versions.insurance_bp and fee_versions_insurance_bp_check untouched!
alter table public.fee_versions
  add column if not exists standard_packaging_cents bigint null check (standard_packaging_cents is null or standard_packaging_cents >= 0),
  add column if not exists protective_packaging_cents bigint null check (protective_packaging_cents is null or protective_packaging_cents >= 0),
  add column if not exists insert_handling_cents bigint null check (insert_handling_cents is null or insert_handling_cents >= 0),
  add column if not exists sticker_handling_cents bigint null check (sticker_handling_cents is null or sticker_handling_cents >= 0),
  add column if not exists signature_handling_cents bigint null check (signature_handling_cents is null or signature_handling_cents >= 0),
  add column if not exists protection_fee_bp integer null check (protection_fee_bp is null or (protection_fee_bp >= 0 and protection_fee_bp <= 10000)),
  add column if not exists protection_fee_fixed_cents bigint null check (protection_fee_fixed_cents is null or protection_fee_fixed_cents >= 0),
  add column if not exists currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  add column if not exists published boolean not null default false,
  add column if not exists storage_unit text not null default 'per_cbm_day' check (storage_unit = 'per_cbm_day'),
  add column if not exists storage_unit_label text not null default 'Per CBM per day (Private stock daily)',
  add column if not exists pick_pack_first_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists pick_pack_extra_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists standard_packaging_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists protective_packaging_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists branded_packaging_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists insert_handling_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists sticker_handling_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists signature_handling_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists storage_per_cbm_day_status public.pricing_rate_status not null default 'UNSET',
  add column if not exists return_handling_status public.pricing_rate_status not null default 'UNSET';

alter table public.fee_versions
  add constraint fee_versions_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit));

create trigger trg_fee_versions_unit_label
  before insert or update on public.fee_versions
  for each row execute function public.sync_pricing_storage_unit_label();

-- Full Pricing v2 governed Dropship fee versions (incl. onboarding, store integration, protection fee, packaging split)
create table public.dropship_fee_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_order' check (public.pricing_valid_unit(unit)),
  storage_unit text not null default 'per_cbm_day' check (storage_unit = 'per_cbm_day'),
  storage_unit_label text not null default 'Per CBM per day (Private stock daily)',
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.dropship_fee_versions(id),
  rollback_of_version_id uuid null references public.dropship_fee_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  plan_code text null,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  pick_pack_first_minor bigint null check (pick_pack_first_minor is null or pick_pack_first_minor >= 0),
  pick_pack_extra_minor bigint null check (pick_pack_extra_minor is null or pick_pack_extra_minor >= 0),
  standard_packaging_minor bigint null check (standard_packaging_minor is null or standard_packaging_minor >= 0),
  protective_packaging_minor bigint null check (protective_packaging_minor is null or protective_packaging_minor >= 0),
  branded_packaging_minor bigint null check (branded_packaging_minor is null or branded_packaging_minor >= 0),
  insert_handling_minor bigint null check (insert_handling_minor is null or insert_handling_minor >= 0),
  sticker_handling_minor bigint null check (sticker_handling_minor is null or sticker_handling_minor >= 0),
  signature_handling_minor bigint null check (signature_handling_minor is null or signature_handling_minor >= 0),
  return_handling_minor bigint null check (return_handling_minor is null or return_handling_minor >= 0),
  storage_per_cbm_day_minor bigint null check (storage_per_cbm_day_minor is null or storage_per_cbm_day_minor >= 0),
  protection_fee_bp integer null check (protection_fee_bp is null or (protection_fee_bp >= 0 and protection_fee_bp <= 10000)),
  protection_fee_fixed_minor bigint null check (protection_fee_fixed_minor is null or protection_fee_fixed_minor >= 0),
  store_integration_minor bigint null check (store_integration_minor is null or store_integration_minor >= 0),
  onboarding_minor bigint null check (onboarding_minor is null or onboarding_minor >= 0),
  weigh_tolerance_g integer null check (weigh_tolerance_g is null or weigh_tolerance_g >= 0),
  weigh_tolerance_pct numeric(5,2) null check (weigh_tolerance_pct is null or (weigh_tolerance_pct >= 0 and weigh_tolerance_pct <= 100)),
  dispute_window_days integer null check (dispute_window_days is null or (dispute_window_days >= 0 and dispute_window_days <= 90)),

  constraint dropship_fee_versions_scope_ver_uniq unique (scope_key, version),
  constraint dropship_fee_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint dropship_fee_versions_storage_unit_label_chk check (storage_unit_label = public.pricing_storage_unit_label(storage_unit)),
  constraint dropship_fee_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint dropship_fee_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint dropship_fee_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint dropship_fee_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(
            amount_minor, pick_pack_first_minor, pick_pack_extra_minor, standard_packaging_minor,
            protective_packaging_minor, branded_packaging_minor, insert_handling_minor, sticker_handling_minor,
            signature_handling_minor, return_handling_minor, storage_per_cbm_day_minor, protection_fee_fixed_minor,
            store_integration_minor, onboarding_minor
          )
        when rate_status in ('FIXED','USAGE') then
          coalesce(
            amount_minor, pick_pack_first_minor, pick_pack_extra_minor, standard_packaging_minor,
            protective_packaging_minor, branded_packaging_minor, insert_handling_minor, sticker_handling_minor,
            signature_handling_minor, return_handling_minor, storage_per_cbm_day_minor, protection_fee_fixed_minor,
            store_integration_minor, onboarding_minor
          )
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, protection_fee_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, protection_fee_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index dropship_fee_versions_one_active_idx on public.dropship_fee_versions (scope_key) where status = 'active';
create index dropship_fee_versions_scheduled_idx on public.dropship_fee_versions (effective_from) where status = 'scheduled';

alter table public.dropship_fee_versions enable row level security;
revoke all on table public.dropship_fee_versions from public, anon;
grant select on table public.dropship_fee_versions to authenticated;
create policy dropship_fee_versions_staff_read on public.dropship_fee_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_dropship_fee_versions_unit_label
  before insert or update on public.dropship_fee_versions
  for each row execute function public.sync_pricing_storage_unit_label();

create trigger trg_guard_dropship_fee_versions
  before update or delete on public.dropship_fee_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('dropship_fee_versions', 'dropship')
on conflict (table_name) do nothing;
