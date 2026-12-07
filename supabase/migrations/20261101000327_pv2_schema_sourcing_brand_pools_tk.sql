-- 327 · Pricing v2 (W2 PV2-Schema): Governance helper upgrades, commercial_rule_versions extensions,
-- and typed rate/structural tables for Sourcing, Make My Brand (MMB), MOQ Pools, and Turnkey.
--
-- Reversible: docs/pricing-v2/wip/20261101000327_pv2_schema_sourcing_brand_pools_tk.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278 & 321: explicit REVOKE/GRANT on every function; immutable CHECK/DEFAULT helpers executable by authenticated.
-- Commercial-Value Rule: ZERO commercial values seeded; all value columns nullable with CHECK >= 0.

-- ───────────────────────── 1. Pure Immutable Unit & Rounding Validators (M321 Safe) ─────────────────────────
create or replace function public.pricing_valid_unit(p_unit text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_unit = any (array[
    'unset',
    'per_rfq','per_request','per_line','per_order','per_item','per_unit',
    'per_carton','per_pallet','per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day',
    'per_kg','per_100g','per_step_g','per_day','per_person_day','per_traveller_day','per_trip',
    'per_month','per_year','per_sku','per_asset','per_package','per_certificate',
    'per_revision','per_drawing','per_colour','per_label','per_kitting_order','per_component',
    'per_disposal','per_click','percentage_bp','fixed_flat','per_transaction','per_payout',
    'per_milestone','per_document','per_account','per_store','per_seat','per_import'
  ]);
$$;

revoke all on function public.pricing_valid_unit(text) from public, anon;
grant execute on function public.pricing_valid_unit(text) to authenticated, service_role;

create or replace function public.pricing_valid_rounding(p_rounding text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_rounding = any (array['half_up','ceil_step','floor','exact_intermediate','none']);
$$;

revoke all on function public.pricing_valid_rounding(text) from public, anon;
grant execute on function public.pricing_valid_rounding(text) to authenticated, service_role;

create or replace function public.pricing_storage_unit_label(p_unit text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_unit
    when 'per_pallet_month' then 'Per pallet per month (3PL monthly)'
    when 'per_cbm_month'    then 'Per CBM per month (3PL monthly)'
    when 'per_cbm_day'      then 'Per CBM per day (Private stock daily)'
    when 'per_bin_day'      then 'Per bin per day (Daily bin)'
    else null
  end;
$$;

revoke all on function public.pricing_storage_unit_label(text) from public, anon;
grant execute on function public.pricing_storage_unit_label(text) to authenticated, service_role;

-- ───────────────────────── 2. Governance Whitelists & Atomic Payload Helper ─────────────────────────
create or replace function public._pricing_governed_whitelist(p_table text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := coalesce(nullif(btrim(coalesce(p_table, '')), ''), 'commercial_rule_versions');
begin
  if not exists (
    select 1 from public.pricing_governed_tables gt where gt.table_name = v_tbl
  ) then
    raise exception 'INVALID_GOVERNED_TABLE: % is not governed by Pricing v2', v_tbl;
  end if;
  if to_regclass(format('public.%I', v_tbl)) is null then
    raise exception 'TABLE_NOT_DEPLOYED: % does not exist yet', v_tbl;
  end if;
  return v_tbl;
end $$;

revoke all on function public._pricing_governed_whitelist(text) from public, anon, authenticated;
grant execute on function public._pricing_governed_whitelist(text) to service_role;

create or replace function public._pricing_inspect_whitelist(p_table text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := coalesce(nullif(btrim(coalesce(p_table, '')), ''), 'commercial_rule_versions');
begin
  if v_tbl not in ('fee_versions', 'wh_rate_versions', 'shipping_rate_cards')
     and not exists (
       select 1 from public.pricing_governed_tables gt where gt.table_name = v_tbl
     ) then
    raise exception 'INVALID_INSPECT_TABLE: % is not a whitelisted pricing table', v_tbl;
  end if;
  if to_regclass(format('public.%I', v_tbl)) is null then
    raise exception 'TABLE_NOT_DEPLOYED: % does not exist yet', v_tbl;
  end if;
  return v_tbl;
end $$;

revoke all on function public._pricing_inspect_whitelist(text) from public, anon, authenticated;
grant execute on function public._pricing_inspect_whitelist(text) to service_role;

create or replace function public._pricing_apply_payload(
  p_table text,
  p_id uuid,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_protected text[] := array[
    'id','scope_key','version','status','published',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_key text;
  v_udt text;
  v_sql_type text;
  v_sets text[] := array['updated_at = now()'];
begin
  if p_payload is null or p_payload = '{}'::jsonb then
    return;
  end if;
  if jsonb_typeof(p_payload) <> 'object' then
    raise exception 'INVALID_PAYLOAD: expected JSON object';
  end if;

  for v_key in select key from jsonb_object_keys(p_payload) as key loop
    if v_key = any(v_protected) then
      raise exception 'FORBIDDEN_FIELD: governance column % cannot be set in payload', v_key;
    end if;

    select c.udt_name into v_udt
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_tbl
       and c.column_name = v_key;

    if v_udt is null then
      raise exception 'INVALID_FIELD: column %.% does not exist', v_tbl, v_key;
    end if;

    if jsonb_typeof(p_payload -> v_key) = 'null' then
      v_sets := array_append(v_sets, format('%I = null', v_key));
      continue;
    end if;

    v_sql_type := case v_udt
      when 'int2' then 'smallint'
      when 'int4' then 'integer'
      when 'int8' then 'bigint'
      when 'numeric' then 'numeric'
      when 'bool' then 'boolean'
      when 'text' then 'text'
      when 'bpchar' then 'text'
      when 'uuid' then 'uuid'
      when 'timestamptz' then 'timestamptz'
      when 'date' then 'date'
      when 'pricing_rate_status' then 'public.pricing_rate_status'
      when 'jsonb' then 'jsonb'
      when '_text' then '_text'
      when '_uuid' then '_uuid'
      else null
    end;

    if v_sql_type is null then
      raise exception 'UNSUPPORTED_FIELD_TYPE: column %.% (%)', v_tbl, v_key, v_udt;
    end if;

    if v_sql_type = 'jsonb' then
      v_sets := array_append(v_sets, format('%I = ($1 -> %L)', v_key, v_key));
    elsif v_sql_type = '_text' then
      v_sets := array_append(
        v_sets,
        format('%I = coalesce((select array_agg(x) from jsonb_array_elements_text($1 -> %L) x), ''{}''::text[])', v_key, v_key)
      );
    elsif v_sql_type = '_uuid' then
      v_sets := array_append(
        v_sets,
        format('%I = coalesce((select array_agg(x::uuid) from jsonb_array_elements_text($1 -> %L) x), ''{}''::uuid[])', v_key, v_key)
      );
    elsif v_sql_type = 'timestamptz' then
      v_sets := array_append(
        v_sets,
        format('%I = ($1 ->> %L)::timestamptz', v_key, v_key)
      );
    else
      if v_key = 'effective_timezone' then
        if not exists (select 1 from pg_timezone_names where name = ($1 ->> 'effective_timezone')) then
          raise exception 'INVALID_TIMEZONE: unknown timezone %', ($1 ->> 'effective_timezone');
        end if;
      end if;
      v_sets := array_append(
        v_sets,
        format('%I = ($1 ->> %L)::%s', v_key, v_key, v_sql_type)
      );
    end if;
  end loop;

  execute format('update public.%I set %s where id = $2', v_tbl, array_to_string(v_sets, ', '))
    using p_payload, p_id;
end $$;

revoke all on function public._pricing_apply_payload(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public._pricing_apply_payload(text, uuid, jsonb) to service_role;

-- ───────────────────────── 3. Extend commercial_rule_versions (Typed Home for Ignored/Literal Settings) ─────────────────────────
alter table public.commercial_rule_versions
  add column if not exists effective_to timestamptz null,
  add column if not exists unit text not null default 'unset',
  add column if not exists rounding_code text not null default 'half_up',
  add column if not exists accounting_code text null,
  add column if not exists customer_visible boolean not null default false,
  add column if not exists sourcing_min_margin_bp integer null,
  add column if not exists rfq_expiry_days integer null,
  add column if not exists quote_validity_days integer null,
  add column if not exists sourcing_deposit_bp integer null,
  add column if not exists catalog_max_markup_bp integer null,
  add column if not exists refund_approval_threshold_minor bigint null,
  add column if not exists rfq_trial_allowance_lifetime integer null,
  add column if not exists pool_min_pledge_default integer null,
  add column if not exists pool_max_buyers_default integer null,
  add column if not exists pool_balance_window_hours integer null,
  add column if not exists pp_abandonment_days integer null,
  add column if not exists tk_deposit_custom_bp integer null,
  add column if not exists tk_free_drawing_allowance integer null,
  add column if not exists tk_extra_drawing_bp integer null,
  add column if not exists tk_passport_retention_days integer null,
  add column if not exists tk_trip_max_days integer null,
  add column if not exists tk_trip_max_travellers integer null,
  add column if not exists tk_trip_max_pickups integer null,
  add column if not exists tk_fee_cap_minor bigint null,
  add column if not exists orders_claim_window_days integer null,
  add column if not exists ds_claim_window_days integer null,
  add column if not exists ds_lost_after_days integer null,
  add column if not exists ds_reweigh_dispute_days integer null,
  add column if not exists ds_supplier_price_auto_bp integer null,
  add column if not exists ds_supplier_price_30d_bp integer null,
  add column if not exists wallet_topup_fee_bp integer null,
  add column if not exists wallet_topup_fee_fixed_minor bigint null,
  add column if not exists wallet_withdrawal_min_minor bigint null,
  add column if not exists wallet_withdrawal_fee_bp integer null,
  add column if not exists wallet_withdrawal_fee_fixed_minor bigint null,
  add column if not exists payment_protection_fee_bp integer null,
  add column if not exists payment_protection_fee_fixed_minor bigint null,
  add column if not exists shipping_freight_markup_type text null,
  add column if not exists shipping_b2b_markup_fixed_minor bigint null,
  add column if not exists shipping_tk_markup_fixed_minor bigint null,
  add column if not exists shipping_3pl_markup_fixed_minor bigint null,
  add column if not exists ds_shipping_markup_fixed_minor bigint null;

alter table public.commercial_rule_versions
  add constraint commercial_rule_versions_effective_window_check check (effective_to is null or effective_from is null or effective_to > effective_from),
  add constraint commercial_rule_versions_unit_check check (public.pricing_valid_unit(unit)),
  add constraint commercial_rule_versions_rounding_check check (public.pricing_valid_rounding(rounding_code)),
  add constraint commercial_rule_versions_accounting_code_check check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  add constraint commercial_rule_versions_internal_invisible check (rate_status <> 'INTERNAL_COST' or customer_visible = false),
  add constraint commercial_rule_versions_sourcing_min_margin_check check (sourcing_min_margin_bp is null or sourcing_min_margin_bp >= 0),
  add constraint commercial_rule_versions_rfq_expiry_days_check check (rfq_expiry_days is null or rfq_expiry_days >= 1),
  add constraint commercial_rule_versions_quote_validity_days_check check (quote_validity_days is null or quote_validity_days >= 1),
  add constraint commercial_rule_versions_sourcing_deposit_bp_check check (sourcing_deposit_bp is null or (sourcing_deposit_bp >= 0 and sourcing_deposit_bp <= 10000)),
  add constraint commercial_rule_versions_catalog_max_markup_check check (catalog_max_markup_bp is null or catalog_max_markup_bp >= 0),
  add constraint commercial_rule_versions_refund_appr_thresh_check check (refund_approval_threshold_minor is null or refund_approval_threshold_minor >= 0),
  add constraint commercial_rule_versions_rfq_trial_life_check check (rfq_trial_allowance_lifetime is null or rfq_trial_allowance_lifetime >= 0),
  add constraint commercial_rule_versions_pool_min_pledge_check check (pool_min_pledge_default is null or pool_min_pledge_default >= 1),
  add constraint commercial_rule_versions_pool_max_buyers_check check (pool_max_buyers_default is null or pool_max_buyers_default >= 1),
  add constraint commercial_rule_versions_pool_balance_hrs_check check (pool_balance_window_hours is null or pool_balance_window_hours >= 1),
  add constraint commercial_rule_versions_pp_abandon_days_check check (pp_abandonment_days is null or pp_abandonment_days >= 0),
  add constraint commercial_rule_versions_tk_deposit_custom_check check (tk_deposit_custom_bp is null or (tk_deposit_custom_bp >= 0 and tk_deposit_custom_bp <= 10000)),
  add constraint commercial_rule_versions_tk_free_drawings_check check (tk_free_drawing_allowance is null or tk_free_drawing_allowance >= 0),
  add constraint commercial_rule_versions_tk_extra_draw_bp_check check (tk_extra_drawing_bp is null or tk_extra_drawing_bp >= 0),
  add constraint commercial_rule_versions_tk_passport_days_check check (tk_passport_retention_days is null or tk_passport_retention_days >= 1),
  add constraint commercial_rule_versions_tk_trip_max_days_check check (tk_trip_max_days is null or tk_trip_max_days >= 1),
  add constraint commercial_rule_versions_tk_trip_max_trav_check check (tk_trip_max_travellers is null or tk_trip_max_travellers >= 1),
  add constraint commercial_rule_versions_tk_trip_max_pick_check check (tk_trip_max_pickups is null or tk_trip_max_pickups >= 1),
  add constraint commercial_rule_versions_tk_fee_cap_check check (tk_fee_cap_minor is null or tk_fee_cap_minor >= 0),
  add constraint commercial_rule_versions_orders_claim_days_check check (orders_claim_window_days is null or orders_claim_window_days >= 0),
  add constraint commercial_rule_versions_ds_claim_days_check check (ds_claim_window_days is null or ds_claim_window_days >= 0),
  add constraint commercial_rule_versions_ds_lost_days_check check (ds_lost_after_days is null or ds_lost_after_days >= 0),
  add constraint commercial_rule_versions_ds_reweigh_days_check check (ds_reweigh_dispute_days is null or ds_reweigh_dispute_days >= 0),
  add constraint commercial_rule_versions_ds_sup_auto_bp_check check (ds_supplier_price_auto_bp is null or ds_supplier_price_auto_bp >= 0),
  add constraint commercial_rule_versions_ds_sup_30d_bp_check check (ds_supplier_price_30d_bp is null or ds_supplier_price_30d_bp >= 0),
  add constraint commercial_rule_versions_wallet_topup_bp_check check (wallet_topup_fee_bp is null or wallet_topup_fee_bp >= 0),
  add constraint commercial_rule_versions_wallet_topup_fix_check check (wallet_topup_fee_fixed_minor is null or wallet_topup_fee_fixed_minor >= 0),
  add constraint commercial_rule_versions_wallet_wd_min_check check (wallet_withdrawal_min_minor is null or wallet_withdrawal_min_minor >= 0),
  add constraint commercial_rule_versions_wallet_wd_bp_check check (wallet_withdrawal_fee_bp is null or wallet_withdrawal_fee_bp >= 0),
  add constraint commercial_rule_versions_wallet_wd_fix_check check (wallet_withdrawal_fee_fixed_minor is null or wallet_withdrawal_fee_fixed_minor >= 0),
  add constraint commercial_rule_versions_pp_fee_bp_check check (payment_protection_fee_bp is null or (payment_protection_fee_bp >= 0 and payment_protection_fee_bp <= 10000)),
  add constraint commercial_rule_versions_pp_fee_fix_check check (payment_protection_fee_fixed_minor is null or payment_protection_fee_fixed_minor >= 0),
  add constraint commercial_rule_versions_ship_markup_type_check check (shipping_freight_markup_type is null or shipping_freight_markup_type in ('percentage','fixed')),
  add constraint commercial_rule_versions_ship_b2b_fix_check check (shipping_b2b_markup_fixed_minor is null or shipping_b2b_markup_fixed_minor >= 0),
  add constraint commercial_rule_versions_ship_tk_fix_check check (shipping_tk_markup_fixed_minor is null or shipping_tk_markup_fixed_minor >= 0),
  add constraint commercial_rule_versions_ship_3pl_fix_check check (shipping_3pl_markup_fixed_minor is null or shipping_3pl_markup_fixed_minor >= 0),
  add constraint commercial_rule_versions_ds_ship_fix_check check (ds_shipping_markup_fixed_minor is null or ds_shipping_markup_fixed_minor >= 0);

-- ───────────────────────── 4. Sourcing & Service Rate Tables (01–08, 39.2, 50) ─────────────────────────
create table public.service_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'unset' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.service_rate_versions(id),
  rollback_of_version_id uuid null references public.service_rate_versions(id),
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
  service_code text null check (
    service_code is null or service_code in (
      'rfq','sample','qc','factory_audit','certification','media','media_photo','media_video','media_package',
      'dropship_request','doc_coo','doc_legalization','doc_export_decl','doc_bl_amendment','visit_china_standalone','3pl','dropship'
    )
  ),
  division_code text null check (division_code is null or division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  plan_code text null,

  -- Typed nullable rate columns (CHECK >= 0)
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  priority_surcharge_minor bigint null check (priority_surcharge_minor is null or priority_surcharge_minor >= 0),
  priority_surcharge_bp integer null check (priority_surcharge_bp is null or priority_surcharge_bp >= 0),
  special_line_minor bigint null check (special_line_minor is null or special_line_minor >= 0),
  included_lines_cap integer null check (included_lines_cap is null or included_lines_cap >= 0),
  rfq_tier text null check (rfq_tier is null or rfq_tier in ('standard','special','priority')),
  trial_allowance_lifetime integer null check (trial_allowance_lifetime is null or trial_allowance_lifetime >= 0),
  allowance_reset_period text null check (allowance_reset_period is null or allowance_reset_period in ('none','daily','weekly','monthly','quarterly','annual','lifetime')),
  credit_unit_value_minor bigint null check (credit_unit_value_minor is null or credit_unit_value_minor >= 0),
  sample_credit_eligible boolean not null default false,
  sample_credit_max_bp integer null check (sample_credit_max_bp is null or (sample_credit_max_bp >= 0 and sample_credit_max_bp <= 10000)),
  sample_max_qty integer null check (sample_max_qty is null or sample_max_qty >= 1),
  per_manday_minor bigint null check (per_manday_minor is null or per_manday_minor >= 0),
  per_sku_minor bigint null check (per_sku_minor is null or per_sku_minor >= 0),
  per_asset_minor bigint null check (per_asset_minor is null or per_asset_minor >= 0),
  package_minor bigint null check (package_minor is null or package_minor >= 0),
  location_tier text null check (location_tier is null or location_tier in ('local_factory','province','remote_province','cross_border')),
  certificate_scope text null check (certificate_scope is null or certificate_scope in ('doc_check','lab_test','compliance_audit','market_clearance')),
  media_scope text null check (media_scope is null or media_scope in ('photo','video','photo_video_package','lifestyle')),

  constraint service_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint service_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint service_rate_versions_internal_unpublishable check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint service_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint service_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint service_rate_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, priority_surcharge_minor, special_line_minor, credit_unit_value_minor, per_manday_minor, per_sku_minor, per_asset_minor, package_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, per_manday_minor, per_sku_minor, per_asset_minor, package_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(rate_bp, priority_surcharge_bp, sample_credit_max_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index service_rate_versions_one_active_idx on public.service_rate_versions (scope_key) where status = 'active';
create index service_rate_versions_scheduled_idx on public.service_rate_versions (effective_from) where status = 'scheduled';
create index service_rate_versions_lookup_idx on public.service_rate_versions (service_code, status, published);

alter table public.service_rate_versions enable row level security;
revoke all on table public.service_rate_versions from public, anon;
grant select on table public.service_rate_versions to authenticated;
create policy service_rate_versions_staff_read on public.service_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_service_rate_versions
  before update or delete on public.service_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('service_rate_versions', 'sourcing')
on conflict (table_name) do nothing;

-- Child bracket table for TIERED service rates (non-overlapping interval trigger)
create table public.service_rate_tiers (
  id uuid primary key default gen_random_uuid(),
  rate_version_id uuid not null references public.service_rate_versions(id) on delete cascade,
  tier_order integer not null check (tier_order > 0),
  min_qty numeric(18,4) not null check (min_qty >= 0),
  max_qty numeric(18,4) null check (max_qty is null or max_qty >= min_qty),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  constraint service_rate_tiers_order_uniq unique (rate_version_id, tier_order),
  constraint service_rate_tiers_value_present check (amount_minor is not null or rate_bp is not null)
);

alter table public.service_rate_tiers enable row level security;
revoke all on table public.service_rate_tiers from public, anon;
grant select on table public.service_rate_tiers to authenticated;
create policy service_rate_tiers_staff_read on public.service_rate_tiers
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create or replace function public.guard_service_rate_tiers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_vid uuid := coalesce(new.rate_version_id, old.rate_version_id);
begin
  if coalesce(current_setting('octopus.allow_pricing_version_transition', true), '') <> 'true' then
    raise exception 'PRICING_TIERS_IMMUTABLE: use pricing_set_rate_tiers RPC';
  end if;

  select status into v_status from public.service_rate_versions where id = v_vid;
  if v_status is null then
    raise exception 'NOT_FOUND: parent rate version missing';
  end if;
  if v_status <> 'draft' then
    raise exception 'PRICING_NOT_DRAFT: tiers can only be modified while parent version is draft (got %)', v_status;
  end if;

  if tg_op in ('INSERT','UPDATE') then
    if exists (
      select 1 from public.service_rate_tiers t
       where t.rate_version_id = new.rate_version_id
         and t.id <> new.id
         and new.min_qty <= coalesce(t.max_qty, 999999999999::numeric)
         and coalesce(new.max_qty, 999999999999::numeric) >= t.min_qty
    ) then
      raise exception 'OVERLAPPING_INTERVAL: tier bracket overlaps an existing tier on this rate version';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end $$;

revoke all on function public.guard_service_rate_tiers() from public, anon, authenticated;
grant execute on function public.guard_service_rate_tiers() to service_role;

create trigger trg_guard_service_rate_tiers
  before insert or update or delete on public.service_rate_tiers
  for each row execute function public.guard_service_rate_tiers();

-- Purchasing commission versions & tiers (02 & 03b)
create table public.purchasing_commission_versions (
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
  supersedes_version_id uuid null references public.purchasing_commission_versions(id),
  rollback_of_version_id uuid null references public.purchasing_commission_versions(id),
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

  org_id uuid null references public.organizations(id) on delete cascade,
  division_code text null check (division_code is null or division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  category_id uuid null references public.categories(id) on delete set null,
  commission_mode text null check (commission_mode is null or commission_mode in ('bp','flat','max_of','sum','tiered')),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  min_order_value_minor bigint null check (min_order_value_minor is null or min_order_value_minor >= 0),
  max_order_value_minor bigint null check (max_order_value_minor is null or max_order_value_minor >= 0),
  min_margin_bp integer null check (min_margin_bp is null or min_margin_bp >= 0),
  disclose_to_customer boolean not null default false,

  constraint purchasing_comm_versions_scope_ver_uniq unique (scope_key, version),
  constraint purchasing_comm_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint purchasing_comm_versions_order_range check (max_order_value_minor is null or min_order_value_minor is null or max_order_value_minor >= min_order_value_minor),
  constraint purchasing_comm_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint purchasing_comm_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint purchasing_comm_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint purchasing_comm_versions_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index purchasing_comm_versions_one_active_idx on public.purchasing_commission_versions (scope_key) where status = 'active';
create index purchasing_comm_versions_scheduled_idx on public.purchasing_commission_versions (effective_from) where status = 'scheduled';

alter table public.purchasing_commission_versions enable row level security;
revoke all on table public.purchasing_commission_versions from public, anon;
grant select on table public.purchasing_commission_versions to authenticated;
create policy purchasing_comm_versions_staff_read on public.purchasing_commission_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_purchasing_comm_versions
  before update or delete on public.purchasing_commission_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('purchasing_commission_versions', 'sourcing')
on conflict (table_name) do nothing;

create table public.purchasing_commission_tiers (
  id uuid primary key default gen_random_uuid(),
  rate_version_id uuid not null references public.purchasing_commission_versions(id) on delete cascade,
  tier_order integer not null check (tier_order > 0),
  min_order_value_minor bigint not null check (min_order_value_minor >= 0),
  max_order_value_minor bigint null check (max_order_value_minor is null or max_order_value_minor >= min_order_value_minor),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  floor_amount_minor bigint null check (floor_amount_minor is null or floor_amount_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  constraint purchasing_comm_tiers_order_uniq unique (rate_version_id, tier_order),
  constraint purchasing_comm_tiers_value_present check (amount_minor is not null or rate_bp is not null)
);

alter table public.purchasing_commission_tiers enable row level security;
revoke all on table public.purchasing_commission_tiers from public, anon;
grant select on table public.purchasing_commission_tiers to authenticated;
create policy purchasing_comm_tiers_staff_read on public.purchasing_commission_tiers
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create or replace function public.guard_purchasing_commission_tiers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_vid uuid := coalesce(new.rate_version_id, old.rate_version_id);
begin
  if coalesce(current_setting('octopus.allow_pricing_version_transition', true), '') <> 'true' then
    raise exception 'PRICING_TIERS_IMMUTABLE: use pricing_set_rate_tiers RPC';
  end if;

  select status into v_status from public.purchasing_commission_versions where id = v_vid;
  if v_status is null then
    raise exception 'NOT_FOUND: parent rate version missing';
  end if;
  if v_status <> 'draft' then
    raise exception 'PRICING_NOT_DRAFT: tiers can only be modified while parent version is draft (got %)', v_status;
  end if;

  if tg_op in ('INSERT','UPDATE') then
    if exists (
      select 1 from public.purchasing_commission_tiers t
       where t.rate_version_id = new.rate_version_id
         and t.id <> new.id
         and new.min_order_value_minor <= coalesce(t.max_order_value_minor, 9223372036854775807::bigint)
         and coalesce(new.max_order_value_minor, 9223372036854775807::bigint) >= t.min_order_value_minor
    ) then
      raise exception 'OVERLAPPING_INTERVAL: commission tier overlaps an existing bracket';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end $$;

revoke all on function public.guard_purchasing_commission_tiers() from public, anon, authenticated;
grant execute on function public.guard_purchasing_commission_tiers() to service_role;

create trigger trg_guard_purchasing_commission_tiers
  before insert or update or delete on public.purchasing_commission_tiers
  for each row execute function public.guard_purchasing_commission_tiers();

-- Structural RFQ credit / lifetime trial / independent allowance tables (01b, 01c, 47.3)
create table public.rfq_credit_balances (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  credits_remaining integer not null default 0 check (credits_remaining >= 0),
  updated_at timestamptz not null default now()
);

alter table public.rfq_credit_balances enable row level security;
revoke all on table public.rfq_credit_balances from public, anon;
grant select on table public.rfq_credit_balances to authenticated;
create policy rfq_credit_balances_staff_read on public.rfq_credit_balances
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.is_admin())
  );

create table public.rfq_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  delta integer not null check (delta <> 0),
  reason text not null check (btrim(reason) <> ''),
  ref_type text null,
  ref_id text null,
  billable_event_id uuid null references public.billable_events(id) on delete set null,
  created_by uuid null,
  created_at timestamptz not null default now()
);

alter table public.rfq_credit_ledger enable row level security;
revoke all on table public.rfq_credit_ledger from public, anon;
grant select on table public.rfq_credit_ledger to authenticated;
create policy rfq_credit_ledger_staff_read on public.rfq_credit_ledger
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.is_admin())
  );

create table public.rfq_trial_usage (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  allowance_granted integer null check (allowance_granted is null or allowance_granted >= 0),
  used_count integer not null default 0 check (used_count >= 0),
  granted_at timestamptz null,
  updated_at timestamptz not null default now(),
  constraint rfq_trial_usage_cap check (allowance_granted is null or used_count <= allowance_granted)
);

alter table public.rfq_trial_usage enable row level security;
revoke all on table public.rfq_trial_usage from public, anon;
grant select on table public.rfq_trial_usage to authenticated;
create policy rfq_trial_usage_staff_read on public.rfq_trial_usage
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.is_admin())
  );

create table public.org_service_allowances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  service_code text not null check (btrim(service_code) <> ''),
  plan_code text null,
  allowance_limit integer null check (allowance_limit is null or allowance_limit >= 0),
  used_count integer not null default 0 check (used_count >= 0),
  reset_period text not null default 'none' check (reset_period in ('none','daily','weekly','monthly','quarterly','annual','lifetime')),
  allowance_period_start timestamptz not null default now(),
  allowance_period_end timestamptz null,
  independent_of_billing_period boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint org_service_allowances_period check (allowance_period_end is null or allowance_period_end > allowance_period_start),
  constraint org_service_allowances_cap check (allowance_limit is null or used_count <= allowance_limit),
  constraint org_service_allowances_org_svc_uniq unique (org_id, service_code)
);

alter table public.org_service_allowances enable row level security;
revoke all on table public.org_service_allowances from public, anon;
grant select on table public.org_service_allowances to authenticated;
create policy org_service_allowances_staff_read on public.org_service_allowances
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.is_admin())
  );

-- Extend rfqs, quotes, orders (nullable columns; internal cost/margin revoked from anon/auth)
alter table public.rfqs
  add column if not exists priority_tier text null check (priority_tier is null or priority_tier in ('standard','priority')),
  add column if not exists rfq_complexity text null check (rfq_complexity is null or rfq_complexity in ('standard','special')),
  add column if not exists line_count integer null check (line_count is null or line_count >= 1),
  add column if not exists billing_mode text null check (billing_mode is null or billing_mode in ('trial','credit','free','fee','quote_required'));

grant select (priority_tier, rfq_complexity, line_count, billing_mode) on public.rfqs to authenticated;

alter table public.quotes
  add column if not exists supplier_cost_minor bigint null check (supplier_cost_minor is null or supplier_cost_minor >= 0),
  add column if not exists markup_bp integer null check (markup_bp is null or markup_bp >= 0),
  add column if not exists margin_bp integer null check (margin_bp is null or margin_bp >= 0),
  add column if not exists commission_minor bigint null check (commission_minor is null or commission_minor >= 0),
  add column if not exists commission_bp integer null check (commission_bp is null or commission_bp >= 0),
  add column if not exists oem_setup_minor bigint null check (oem_setup_minor is null or oem_setup_minor >= 0),
  add column if not exists branding_minor bigint null check (branding_minor is null or branding_minor >= 0);

revoke select (supplier_cost_minor, markup_bp, margin_bp) on public.quotes from public, anon, authenticated;
grant select (commission_minor, commission_bp, oem_setup_minor, branding_minor) on public.quotes to authenticated;

alter table public.orders
  add column if not exists supplier_cost_minor bigint null check (supplier_cost_minor is null or supplier_cost_minor >= 0),
  add column if not exists markup_bp integer null check (markup_bp is null or markup_bp >= 0),
  add column if not exists margin_bp integer null check (margin_bp is null or margin_bp >= 0),
  add column if not exists commission_minor bigint null check (commission_minor is null or commission_minor >= 0),
  add column if not exists commission_bp integer null check (commission_bp is null or commission_bp >= 0),
  add column if not exists sample_credit_minor bigint null check (sample_credit_minor is null or sample_credit_minor >= 0);

revoke select (supplier_cost_minor, markup_bp, margin_bp) on public.orders from public, anon, authenticated;
grant select (commission_minor, commission_bp, sample_credit_minor) on public.orders to authenticated;

-- ───────────────────────── 5. Make My Brand (MMB) Typed Tables (10–13) ─────────────────────────
create table public.brand_rate_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_package' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.brand_rate_versions(id),
  rollback_of_version_id uuid null references public.brand_rate_versions(id),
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
  product_id uuid null references public.products(id) on delete set null,
  division_code text null check (division_code is null or division_code in ('MMB','SRC','DS')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  plan_code text null,

  -- Typed nullable rate columns
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  artwork_package_minor bigint null check (artwork_package_minor is null or artwork_package_minor >= 0),
  artwork_standalone_minor bigint null check (artwork_standalone_minor is null or artwork_standalone_minor >= 0),
  logo_only_minor bigint null check (logo_only_minor is null or logo_only_minor >= 0),
  included_revisions integer null check (included_revisions is null or included_revisions >= 0),
  extra_revision_minor bigint null check (extra_revision_minor is null or extra_revision_minor >= 0),
  custom_packaging_setup_minor bigint null check (custom_packaging_setup_minor is null or custom_packaging_setup_minor >= 0),
  custom_packaging_unit_minor bigint null check (custom_packaging_unit_minor is null or custom_packaging_unit_minor >= 0),
  custom_packaging_moq integer null check (custom_packaging_moq is null or custom_packaging_moq >= 1),
  pack_labour_unit_minor bigint null check (pack_labour_unit_minor is null or pack_labour_unit_minor >= 0),
  pack_labour_base_minor bigint null check (pack_labour_base_minor is null or pack_labour_base_minor >= 0),
  sample_setup_minor bigint null check (sample_setup_minor is null or sample_setup_minor >= 0),
  deposit_bp integer null check (deposit_bp is null or (deposit_bp >= 0 and deposit_bp <= 10000)),

  constraint brand_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint brand_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint brand_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint brand_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint brand_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint brand_rate_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, artwork_package_minor, artwork_standalone_minor, logo_only_minor, extra_revision_minor, custom_packaging_setup_minor, custom_packaging_unit_minor, pack_labour_unit_minor, pack_labour_base_minor, sample_setup_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, artwork_package_minor, artwork_standalone_minor, logo_only_minor, extra_revision_minor, custom_packaging_setup_minor, custom_packaging_unit_minor, pack_labour_unit_minor, pack_labour_base_minor, sample_setup_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, deposit_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, deposit_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index brand_rate_versions_one_active_idx on public.brand_rate_versions (scope_key) where status = 'active';
create index brand_rate_versions_scheduled_idx on public.brand_rate_versions (effective_from) where status = 'scheduled';

alter table public.brand_rate_versions enable row level security;
revoke all on table public.brand_rate_versions from public, anon;
grant select on table public.brand_rate_versions to authenticated;
create policy brand_rate_versions_staff_read on public.brand_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_brand_rate_versions
  before update or delete on public.brand_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('brand_rate_versions', 'brand')
on conflict (table_name) do nothing;

create table public.brand_method_rates (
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
  supersedes_version_id uuid null references public.brand_method_rates(id),
  rollback_of_version_id uuid null references public.brand_method_rates(id),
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

  method_code text null check (method_code is null or method_code in ('pad','laser','uv','screen','emboss','deboss','woven_label','heat_transfer','box','inserts','sticker','custom')),
  packaging_kind text null check (packaging_kind is null or packaging_kind in ('standard','colour_box','gift_box','custom_mailer','polybag')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  setup_plate_minor bigint null check (setup_plate_minor is null or setup_plate_minor >= 0),
  per_unit_minor bigint null check (per_unit_minor is null or per_unit_minor >= 0),
  per_colour_minor bigint null check (per_colour_minor is null or per_colour_minor >= 0),
  min_qty integer null check (min_qty is null or min_qty >= 1),
  extra_lead_days integer null check (extra_lead_days is null or extra_lead_days >= 0),

  constraint brand_method_rates_scope_ver_uniq unique (scope_key, version),
  constraint brand_method_rates_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint brand_method_rates_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint brand_method_rates_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint brand_method_rates_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint brand_method_rates_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, setup_plate_minor, per_unit_minor, per_colour_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, setup_plate_minor, per_unit_minor, per_colour_minor)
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

create unique index brand_method_rates_one_active_idx on public.brand_method_rates (scope_key) where status = 'active';
create index brand_method_rates_scheduled_idx on public.brand_method_rates (effective_from) where status = 'scheduled';

alter table public.brand_method_rates enable row level security;
revoke all on table public.brand_method_rates from public, anon;
grant select on table public.brand_method_rates to authenticated;
create policy brand_method_rates_staff_read on public.brand_method_rates
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_brand_method_rates
  before update or delete on public.brand_method_rates
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('brand_method_rates', 'brand')
on conflict (table_name) do nothing;

-- MMB Structural Quote / Line / Milestone / Proof Tables (zero commercial values seeded)
create table public.brand_quotes (
  id uuid primary key default gen_random_uuid(),
  brand_project_id uuid not null references public.brand_projects(id) on delete cascade,
  version integer not null check (version > 0),
  status text not null default 'draft' check (status in ('draft','pending_approval','sent','accepted','rejected','superseded','cancelled','expired')),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint null check (subtotal_minor is null or subtotal_minor >= 0),
  total_minor bigint null check (total_minor is null or total_minor >= 0),
  deposit_minor bigint null check (deposit_minor is null or deposit_minor >= 0),
  rate_version_id uuid null references public.brand_rate_versions(id) on delete set null,
  calc_freeze_id uuid null references public.pricing_quote_freezes(id) on delete set null,
  valid_until timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  sent_by uuid null,
  sent_at timestamptz null,
  decided_by uuid null,
  decided_at timestamptz null,
  created_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint brand_quotes_proj_ver_uniq unique (brand_project_id, version)
);

alter table public.brand_quotes enable row level security;
revoke all on table public.brand_quotes from public, anon;
grant select on table public.brand_quotes to authenticated;
create policy brand_quotes_staff_read on public.brand_quotes
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.brand_quote_lines (
  id uuid primary key default gen_random_uuid(),
  brand_quote_id uuid not null references public.brand_quotes(id) on delete cascade,
  line_order integer not null check (line_order > 0),
  line_kind text not null check (line_kind in ('design','revision','setup_plate','unit_branding','packaging','pack_labour','sample','other')),
  description text not null check (btrim(description) <> ''),
  qty numeric(18,4) not null check (qty >= 0),
  unit text not null check (public.pricing_valid_unit(unit)),
  unit_minor bigint null check (unit_minor is null or unit_minor >= 0),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  cost_minor bigint null check (cost_minor is null or cost_minor >= 0),
  method_rate_id uuid null references public.brand_method_rates(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint brand_quote_lines_order_uniq unique (brand_quote_id, line_order)
);

alter table public.brand_quote_lines enable row level security;
revoke all on table public.brand_quote_lines from public, anon, authenticated;
grant select (id, brand_quote_id, line_order, line_kind, description, qty, unit, unit_minor, amount_minor, method_rate_id, created_at)
  on public.brand_quote_lines to authenticated;
create policy brand_quote_lines_staff_read on public.brand_quote_lines
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.brand_milestones (
  id uuid primary key default gen_random_uuid(),
  brand_quote_id uuid not null references public.brand_quotes(id) on delete cascade,
  brand_project_id uuid not null references public.brand_projects(id) on delete cascade,
  milestone_order integer not null check (milestone_order > 0),
  milestone_code text not null check (milestone_code in ('design','sample','deposit','production','balance','delivery','custom')),
  label text not null check (btrim(label) <> ''),
  percentage_bp integer null check (percentage_bp is null or (percentage_bp >= 0 and percentage_bp <= 10000)),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending' check (status in ('pending','invoiced','paid','waived','cancelled')),
  document_id uuid null references public.documents(id) on delete set null,
  due_at timestamptz null,
  paid_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint brand_milestones_order_uniq unique (brand_quote_id, milestone_order)
);

alter table public.brand_milestones enable row level security;
revoke all on table public.brand_milestones from public, anon;
grant select on table public.brand_milestones to authenticated;
create policy brand_milestones_staff_read on public.brand_milestones
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.brand_proofs (
  id uuid primary key default gen_random_uuid(),
  brand_project_id uuid not null references public.brand_projects(id) on delete cascade,
  version integer not null check (version > 0),
  file_path text not null check (btrim(file_path) <> ''),
  is_billable_revision boolean not null default false,
  revision_fee_minor bigint null check (revision_fee_minor is null or revision_fee_minor >= 0),
  currency char(3) null check (currency is null or currency ~ '^[A-Z]{3}$'),
  status text not null default 'shared' check (status in ('shared','approved','changes_requested','superseded')),
  document_id uuid null references public.documents(id) on delete set null,
  created_by uuid null,
  decided_by uuid null,
  decided_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint brand_proofs_proj_ver_uniq unique (brand_project_id, version)
);

alter table public.brand_proofs enable row level security;
revoke all on table public.brand_proofs from public, anon;
grant select on table public.brand_proofs to authenticated;
create policy brand_proofs_staff_read on public.brand_proofs
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

-- ───────────────────────── 6. MOQ Pools Rate Versions & Enforcement Hooks (14–15) ─────────────────────────
create table public.pool_rate_versions (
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
  supersedes_version_id uuid null references public.pool_rate_versions(id),
  rollback_of_version_id uuid null references public.pool_rate_versions(id),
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

  product_id uuid null references public.products(id) on delete set null,
  category_id uuid null references public.categories(id) on delete set null,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  participation_fee_minor bigint null check (participation_fee_minor is null or participation_fee_minor >= 0),
  deposit_bp integer null check (deposit_bp is null or (deposit_bp >= 0 and deposit_bp <= 10000)),
  balance_bp integer null check (balance_bp is null or (balance_bp >= 0 and balance_bp <= 10000)),
  min_margin_bp integer null check (min_margin_bp is null or min_margin_bp >= 0),
  enforce_max_unit_price boolean not null default true,
  pledge_expiry_minutes integer null check (pledge_expiry_minutes is null or pledge_expiry_minutes >= 0),
  balance_due_hours integer null check (balance_due_hours is null or balance_due_hours >= 0),

  constraint pool_rate_versions_scope_ver_uniq unique (scope_key, version),
  constraint pool_rate_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint pool_rate_versions_split_100 check (deposit_bp is null or balance_bp is null or (deposit_bp + balance_bp = 10000)),
  constraint pool_rate_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint pool_rate_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint pool_rate_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint pool_rate_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(amount_minor, participation_fee_minor)
        when rate_status in ('FIXED','USAGE') then coalesce(amount_minor, participation_fee_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, deposit_bp, balance_bp, min_margin_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, deposit_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index pool_rate_versions_one_active_idx on public.pool_rate_versions (scope_key) where status = 'active';
create index pool_rate_versions_scheduled_idx on public.pool_rate_versions (effective_from) where status = 'scheduled';

alter table public.pool_rate_versions enable row level security;
revoke all on table public.pool_rate_versions from public, anon;
grant select on table public.pool_rate_versions to authenticated;
create policy pool_rate_versions_staff_read on public.pool_rate_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_pool_rate_versions
  before update or delete on public.pool_rate_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('pool_rate_versions', 'pools')
on conflict (table_name) do nothing;

alter table public.pools
  add column if not exists rate_version_id uuid null references public.pool_rate_versions(id) on delete set null,
  add column if not exists enforce_max_unit_price boolean not null default true,
  add column if not exists pool_markup_bp integer null check (pool_markup_bp is null or pool_markup_bp >= 0),
  add column if not exists pool_margin_bp integer null check (pool_margin_bp is null or pool_margin_bp >= 0);

revoke select (pool_markup_bp, pool_margin_bp) on public.pools from public, anon, authenticated;
grant select (rate_version_id, enforce_max_unit_price) on public.pools to authenticated;

alter table public.pool_pledges
  add column if not exists max_unit_price_enforced boolean not null default false,
  add column if not exists max_unit_price_breached boolean not null default false,
  add column if not exists price_guard_checked_at timestamptz null;

grant select (max_unit_price_enforced, max_unit_price_breached, price_guard_checked_at) on public.pool_pledges to authenticated;

-- ───────────────────────── 7. Turnkey Typed Tables & Extensions (09, 16–21) ─────────────────────────
create table public.tk_service_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'unset' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.tk_service_versions(id),
  rollback_of_version_id uuid null references public.tk_service_versions(id),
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

  service_code text null check (
    service_code is null or service_code in (
      'consultation','consultation_report','layout_drawing','process_qc','pre_shipment_inspection',
      'factory_audit','account_manager','sourcing_quotes','equipment','coordination',
      'visit_china','visa_letter','car_driver','airport_pickup','hotel_help'
    )
  ),
  stage text null check (stage is null or stage in ('enquiry','consultation','design','sourcing','production_qc','pre_shipment','handover','trip','standalone')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  division_code text null check (division_code is null or division_code in ('TK','SRC')),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  included_travellers integer null check (included_travellers is null or included_travellers >= 0),
  extra_traveller_day_minor bigint null check (extra_traveller_day_minor is null or extra_traveller_day_minor >= 0),
  free_drawings_allowance integer null check (free_drawings_allowance is null or free_drawings_allowance >= 0),
  extra_drawing_minor bigint null check (extra_drawing_minor is null or extra_drawing_minor >= 0),
  extra_drawing_bp integer null check (extra_drawing_bp is null or extra_drawing_bp >= 0),
  extra_revision_minor bigint null check (extra_revision_minor is null or extra_revision_minor >= 0),
  coordination_bp integer null check (coordination_bp is null or coordination_bp >= 0),
  equipment_markup_bp integer null check (equipment_markup_bp is null or equipment_markup_bp >= 0),
  am_waiver_threshold_minor bigint null check (am_waiver_threshold_minor is null or am_waiver_threshold_minor >= 0),
  approval_multiplier numeric(10,4) null check (approval_multiplier is null or approval_multiplier >= 0),
  standalone_allowed boolean not null default false,

  constraint tk_service_versions_scope_ver_uniq unique (scope_key, version),
  constraint tk_service_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint tk_service_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint tk_service_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint tk_service_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint tk_service_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, extra_traveller_day_minor, extra_drawing_minor, extra_revision_minor, am_waiver_threshold_minor)
        when rate_status in ('FIXED','USAGE') then
          coalesce(amount_minor, extra_traveller_day_minor, extra_drawing_minor, extra_revision_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(rate_bp, extra_drawing_bp, coordination_bp, equipment_markup_bp)
        when rate_status = 'PERCENTAGE' then
          coalesce(rate_bp, extra_drawing_bp, coordination_bp, equipment_markup_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index tk_service_versions_one_active_idx on public.tk_service_versions (scope_key) where status = 'active';
create index tk_service_versions_scheduled_idx on public.tk_service_versions (effective_from) where status = 'scheduled';

alter table public.tk_service_versions enable row level security;
revoke all on table public.tk_service_versions from public, anon;
grant select on table public.tk_service_versions to authenticated;
create policy tk_service_versions_staff_read on public.tk_service_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_tk_service_versions
  before update or delete on public.tk_service_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('tk_service_versions', 'turnkey')
on conflict (table_name) do nothing;

create table public.tk_person_day_rates (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_person_day' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.tk_person_day_rates(id),
  rollback_of_version_id uuid null references public.tk_person_day_rates(id),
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

  role_code text null check (role_code is null or role_code in ('engineer','qc_inspector','project_manager','translator','sourcing_specialist','auditor')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  city text null,

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  overtime_hourly_minor bigint null check (overtime_hourly_minor is null or overtime_hourly_minor >= 0),
  travel_allowance_day_minor bigint null check (travel_allowance_day_minor is null or travel_allowance_day_minor >= 0),

  constraint tk_person_day_rates_scope_ver_uniq unique (scope_key, version),
  constraint tk_person_day_rates_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint tk_person_day_rates_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint tk_person_day_rates_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint tk_person_day_rates_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint tk_person_day_rates_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index tk_person_day_rates_one_active_idx on public.tk_person_day_rates (scope_key) where status = 'active';
create index tk_person_day_rates_scheduled_idx on public.tk_person_day_rates (effective_from) where status = 'scheduled';

alter table public.tk_person_day_rates enable row level security;
revoke all on table public.tk_person_day_rates from public, anon;
grant select on table public.tk_person_day_rates to authenticated;
create policy tk_person_day_rates_staff_read on public.tk_person_day_rates
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_tk_person_day_rates
  before update or delete on public.tk_person_day_rates
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('tk_person_day_rates', 'turnkey')
on conflict (table_name) do nothing;

-- Turnkey milestone & expense structural tables (zero commercial values seeded)
create table public.tk_quote_milestones (
  id uuid primary key default gen_random_uuid(),
  tk_quote_id uuid not null references public.tk_client_quotes(id) on delete cascade,
  project_id uuid not null references public.tk_client_projects(id) on delete cascade,
  milestone_order integer not null check (milestone_order > 0),
  milestone_code text not null check (milestone_code in ('deposit','design','tooling','production','pre_shipment','handover','balance','custom')),
  label text not null check (btrim(label) <> ''),
  percentage_bp integer null check (percentage_bp is null or (percentage_bp >= 0 and percentage_bp <= 10000)),
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending' check (status in ('pending','invoiced','paid','waived','cancelled')),
  document_id uuid null references public.documents(id) on delete set null,
  due_at timestamptz null,
  paid_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tk_quote_milestones_order_uniq unique (tk_quote_id, milestone_order)
);

alter table public.tk_quote_milestones enable row level security;
revoke all on table public.tk_quote_milestones from public, anon;
grant select on table public.tk_quote_milestones to authenticated;
create policy tk_quote_milestones_staff_read on public.tk_quote_milestones
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.tk_project_expenses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.tk_client_projects(id) on delete cascade,
  person_day_rate_id uuid null references public.tk_person_day_rates(id) on delete set null,
  expense_kind text not null check (expense_kind in ('person_day','travel','accommodation','lab_test','sample','equipment_freight','other')),
  description text not null check (btrim(description) <> ''),
  qty numeric(12,2) not null check (qty > 0),
  unit text not null check (public.pricing_valid_unit(unit)),
  cost_minor bigint null check (cost_minor is null or cost_minor >= 0),
  rebill_minor bigint null check (rebill_minor is null or rebill_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'draft' check (status in ('draft','submitted','approved','invoiced','paid','rejected','cancelled')),
  document_id uuid null references public.documents(id) on delete set null,
  proposed_by uuid null,
  approved_by uuid null,
  approved_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tk_project_expenses_two_person check (approved_by is null or approved_by <> proposed_by)
);

alter table public.tk_project_expenses enable row level security;
revoke all on table public.tk_project_expenses from public, anon, authenticated;
grant select (id, project_id, person_day_rate_id, expense_kind, description, qty, unit, rebill_minor, currency, status, document_id, proposed_by, approved_by, approved_at, created_at, updated_at)
  on public.tk_project_expenses to authenticated;
create policy tk_project_expenses_staff_read on public.tk_project_expenses
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

-- Widen tk_inspections.kind check to include 'process_qc' (18.1)
alter table public.tk_inspections drop constraint if exists tk_inspections_kind_check;
alter table public.tk_inspections add constraint tk_inspections_kind_check
  check (kind = any (array['factory_audit'::text, 'pre_shipment'::text, 'process_qc'::text]));
