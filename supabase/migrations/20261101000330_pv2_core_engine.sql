-- 330 · Pricing v2 (W3 PV2-Engine): Core Pricing Engine, Unit Conversions,
-- Deterministic Precedence, Non-Stacking Promos, Charge Bounds,
-- Immutable pricing_calculations, Customer-Safe Projection, and Quote Freeze Wiring.
--
-- Reversible: docs/pricing-v2/wip/20261101000330_pv2_core_engine.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278 & 321: explicit REVOKE/GRANT on every function; pure helpers IMMUTABLE.
-- Commercial-Value Rule: ZERO commercial values seeded anywhere.

-- ───────────────────────── 1. Pure Unit Conversion Helpers (M321 Safe) ─────────────────────────

create or replace function public.pricing_convert_weight(
  p_value numeric,
  p_from_unit text,
  p_to_unit text
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_from text := lower(btrim(coalesce(p_from_unit, 'g')));
  v_to text := lower(btrim(coalesce(p_to_unit, 'g')));
  v_grams numeric(24,8);
begin
  if p_value is null then
    return null;
  end if;
  if p_value < 0 then
    raise exception 'INVALID_UNIT_VALUE: weight cannot be negative (%)', p_value;
  end if;

  v_grams := case v_from
    when 'g' then p_value::numeric(24,8)
    when 'gram' then p_value::numeric(24,8)
    when 'grams' then p_value::numeric(24,8)
    when 'kg' then (p_value::numeric(24,8) * 1000.0)::numeric(24,8)
    when 'kilogram' then (p_value::numeric(24,8) * 1000.0)::numeric(24,8)
    when 'kilograms' then (p_value::numeric(24,8) * 1000.0)::numeric(24,8)
    when 'lb' then (p_value::numeric(24,8) * 453.59237)::numeric(24,8)
    when 'lbs' then (p_value::numeric(24,8) * 453.59237)::numeric(24,8)
    when 'oz' then (p_value::numeric(24,8) * 28.349523125)::numeric(24,8)
    else null
  end;

  if v_grams is null then
    raise exception 'INVALID_UNIT: unsupported weight unit %', p_from_unit;
  end if;

  return case v_to
    when 'g' then v_grams
    when 'gram' then v_grams
    when 'grams' then v_grams
    when 'kg' then (v_grams / 1000.0)::numeric(24,8)
    when 'kilogram' then (v_grams / 1000.0)::numeric(24,8)
    when 'kilograms' then (v_grams / 1000.0)::numeric(24,8)
    when 'lb' then (v_grams / 453.59237)::numeric(24,8)
    when 'lbs' then (v_grams / 453.59237)::numeric(24,8)
    when 'oz' then (v_grams / 28.349523125)::numeric(24,8)
    else null
  end;
end $$;

revoke all on function public.pricing_convert_weight(numeric, text, text) from public, anon;
grant execute on function public.pricing_convert_weight(numeric, text, text) to authenticated, service_role;

create or replace function public.pricing_convert_length(
  p_value numeric,
  p_from_unit text,
  p_to_unit text
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_from text := lower(btrim(coalesce(p_from_unit, 'cm')));
  v_to text := lower(btrim(coalesce(p_to_unit, 'cm')));
  v_cm numeric(24,8);
begin
  if p_value is null then
    return null;
  end if;
  if p_value < 0 then
    raise exception 'INVALID_UNIT_VALUE: length cannot be negative (%)', p_value;
  end if;

  v_cm := case v_from
    when 'mm' then (p_value::numeric(24,8) / 10.0)::numeric(24,8)
    when 'cm' then p_value::numeric(24,8)
    when 'm' then (p_value::numeric(24,8) * 100.0)::numeric(24,8)
    when 'in' then (p_value::numeric(24,8) * 2.54)::numeric(24,8)
    when 'inch' then (p_value::numeric(24,8) * 2.54)::numeric(24,8)
    when 'inches' then (p_value::numeric(24,8) * 2.54)::numeric(24,8)
    when 'ft' then (p_value::numeric(24,8) * 30.48)::numeric(24,8)
    else null
  end;

  if v_cm is null then
    raise exception 'INVALID_UNIT: unsupported length unit %', p_from_unit;
  end if;

  return case v_to
    when 'mm' then (v_cm * 10.0)::numeric(24,8)
    when 'cm' then v_cm
    when 'm' then (v_cm / 100.0)::numeric(24,8)
    when 'in' then (v_cm / 2.54)::numeric(24,8)
    when 'inch' then (v_cm / 2.54)::numeric(24,8)
    when 'inches' then (v_cm / 2.54)::numeric(24,8)
    when 'ft' then (v_cm / 30.48)::numeric(24,8)
    else null
  end;
end $$;

revoke all on function public.pricing_convert_length(numeric, text, text) from public, anon;
grant execute on function public.pricing_convert_length(numeric, text, text) to authenticated, service_role;

create or replace function public.pricing_convert_volume(
  p_value numeric,
  p_from_unit text,
  p_to_unit text
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_from text := lower(btrim(coalesce(p_from_unit, 'cbm')));
  v_to text := lower(btrim(coalesce(p_to_unit, 'cbm')));
  v_cm3 numeric(24,8);
  v_res numeric(24,8);
begin
  if p_value is null then
    return null;
  end if;
  if p_value < 0 then
    raise exception 'INVALID_UNIT_VALUE: volume cannot be negative (%)', p_value;
  end if;

  v_cm3 := case v_from
    when 'cm3' then p_value::numeric(24,8)
    when 'cc' then p_value::numeric(24,8)
    when 'm3' then (p_value::numeric(24,8) * 1000000.0)::numeric(24,8)
    when 'cbm' then (p_value::numeric(24,8) * 1000000.0)::numeric(24,8)
    when 'in3' then (p_value::numeric(24,8) * 16.387064)::numeric(24,8)
    when 'ft3' then (p_value::numeric(24,8) * 28316.846592)::numeric(24,8)
    else null
  end;

  if v_cm3 is null then
    raise exception 'INVALID_UNIT: unsupported volume unit %', p_from_unit;
  end if;

  v_res := case v_to
    when 'cm3' then v_cm3
    when 'cc' then v_cm3
    when 'm3' then (v_cm3 / 1000000.0)::numeric(24,8)
    when 'cbm' then (v_cm3 / 1000000.0)::numeric(24,8)
    when 'in3' then (v_cm3 / 16.387064)::numeric(24,8)
    when 'ft3' then (v_cm3 / 28316.846592)::numeric(24,8)
    else null
  end;

  if v_res is null then
    raise exception 'INVALID_UNIT: unsupported target volume unit %', p_to_unit;
  end if;
  return v_res;
end $$;

revoke all on function public.pricing_convert_volume(numeric, text, text) from public, anon;
grant execute on function public.pricing_convert_volume(numeric, text, text) to authenticated, service_role;

create or replace function public.pricing_box_volume_cbm(
  p_length numeric,
  p_width numeric,
  p_height numeric,
  p_dim_unit text default 'cm'
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_l numeric(24,8);
  v_w numeric(24,8);
  v_h numeric(24,8);
begin
  if p_length is null or p_width is null or p_height is null then
    return null;
  end if;
  if p_length <= 0 or p_width <= 0 or p_height <= 0 then
    raise exception 'INVALID_UNIT_VALUE: dimensions must be positive';
  end if;
  v_l := public.pricing_convert_length(p_length, p_dim_unit, 'cm');
  v_w := public.pricing_convert_length(p_width, p_dim_unit, 'cm');
  v_h := public.pricing_convert_length(p_height, p_dim_unit, 'cm');
  return ((v_l * v_w * v_h) / 1000000.0)::numeric(24,8);
end $$;

revoke all on function public.pricing_box_volume_cbm(numeric, numeric, numeric, text) from public, anon;
grant execute on function public.pricing_box_volume_cbm(numeric, numeric, numeric, text) to authenticated, service_role;

create or replace function public.pricing_convert_time_rate(
  p_amount numeric,
  p_from_period text,
  p_to_period text,
  p_days_in_month numeric default 30
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_from text := lower(btrim(coalesce(p_from_period, 'per_month')));
  v_to text := lower(btrim(coalesce(p_to_period, 'per_month')));
  v_dim numeric(24,8) := coalesce(p_days_in_month, 30)::numeric(24,8);
  v_from_days numeric(24,8);
  v_to_days numeric(24,8);
  v_per_day numeric(24,8);
begin
  if p_amount is null then
    return null;
  end if;
  if p_amount < 0 then
    raise exception 'INVALID_UNIT_VALUE: rate amount cannot be negative';
  end if;
  if v_dim <= 0 then
    raise exception 'INVALID_UNIT_VALUE: days_in_month factor must be positive';
  end if;

  v_from_days := case v_from
    when 'per_day' then 1.0::numeric(24,8)
    when 'day' then 1.0::numeric(24,8)
    when 'per_week' then 7.0::numeric(24,8)
    when 'week' then 7.0::numeric(24,8)
    when 'per_month' then v_dim
    when 'month' then v_dim
    when 'per_year' then 365.0::numeric(24,8)
    when 'year' then 365.0::numeric(24,8)
    else null
  end;

  v_to_days := case v_to
    when 'per_day' then 1.0::numeric(24,8)
    when 'day' then 1.0::numeric(24,8)
    when 'per_week' then 7.0::numeric(24,8)
    when 'week' then 7.0::numeric(24,8)
    when 'per_month' then v_dim
    when 'month' then v_dim
    when 'per_year' then 365.0::numeric(24,8)
    when 'year' then 365.0::numeric(24,8)
    else null
  end;

  if v_from_days is null or v_to_days is null then
    raise exception 'INVALID_UNIT: unsupported time rate period % -> %', p_from_period, p_to_period;
  end if;

  v_per_day := (p_amount::numeric(24,8) / v_from_days)::numeric(24,8);
  return (v_per_day * v_to_days)::numeric(24,8);
end $$;

revoke all on function public.pricing_convert_time_rate(numeric, text, text, numeric) from public, anon;
grant execute on function public.pricing_convert_time_rate(numeric, text, text, numeric) to authenticated, service_role;

-- ───────────────────────── 2. Immutable Calculation Records & Customer-Safe View ─────────────────────────

create table public.pricing_calculations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid null references public.organizations(id) on delete set null,
  calc_code text not null check (btrim(calc_code) <> ''),
  calculation_version integer not null default 1 check (calculation_version > 0),
  inputs jsonb not null default '{}'::jsonb,
  inputs_hash text not null check (btrim(inputs_hash) <> ''),
  scope_hash text not null check (btrim(scope_hash) <> ''),
  output_hash text not null check (btrim(output_hash) <> ''),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  fx_rate_id uuid null,
  rate_version_ids uuid[] not null default '{}',
  rate_version_refs jsonb not null default '[]'::jsonb,
  commercial_rule_version_id uuid null references public.commercial_rule_versions(id) on delete set null,
  lines jsonb not null default '[]'::jsonb,
  inclusions jsonb not null default '[]'::jsonb,
  exclusions jsonb not null default '[]'::jsonb,
  assumptions jsonb not null default '[]'::jsonb,
  formula_summary text null,
  subtotal_minor bigint null check (subtotal_minor is null or subtotal_minor >= 0),
  discount_minor bigint not null default 0 check (discount_minor >= 0),
  surcharge_minor bigint not null default 0 check (surcharge_minor >= 0),
  tax_minor bigint not null default 0 check (tax_minor >= 0),
  total_due_now_minor bigint null check (total_due_now_minor is null or total_due_now_minor >= 0),
  total_due_later_minor bigint null check (total_due_later_minor is null or total_due_later_minor >= 0),
  total_minor bigint null check (total_minor is null or total_minor >= 0),
  requires_quote boolean not null default false,
  blocked_reasons text[] not null default '{}',
  valid_until timestamptz null,
  staff_only_details jsonb not null default '{}'::jsonb,
  caller_audience text not null default 'customer' check (caller_audience in ('customer','staff')),
  staff_only_calc boolean not null default false,
  created_by uuid null,
  created_at timestamptz not null default now()
);

create index pricing_calculations_org_idx on public.pricing_calculations (org_id, created_at desc);
create index pricing_calculations_hash_idx on public.pricing_calculations (output_hash);
create index pricing_calculations_scope_idx on public.pricing_calculations (scope_hash);

alter table public.pricing_calculations enable row level security;
revoke all on table public.pricing_calculations from public, anon;
grant select on table public.pricing_calculations to authenticated;
create policy pricing_calculations_staff_read
  on public.pricing_calculations
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

create or replace function public.guard_pricing_calculations()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'PRICING_CALCULATION_IMMUTABLE: pricing_calculations rows cannot be updated or deleted';
end $$;

revoke all on function public.guard_pricing_calculations() from public, anon, authenticated;
grant execute on function public.guard_pricing_calculations() to service_role;

create trigger trg_guard_pricing_calculations
  before update or delete on public.pricing_calculations
  for each row execute function public.guard_pricing_calculations();

-- Customer-safe view (strictly excludes staff_only_details, staff_only_calc, created_by, and non-org rows)
create view public.my_pricing_calculations with (security_barrier = true) as
select
  id,
  org_id,
  calc_code,
  calculation_version,
  inputs,
  inputs_hash,
  scope_hash,
  output_hash,
  currency,
  fx_rate_id,
  rate_version_ids,
  lines,
  inclusions,
  exclusions,
  assumptions,
  formula_summary,
  subtotal_minor,
  discount_minor,
  surcharge_minor,
  tax_minor,
  total_due_now_minor,
  total_due_later_minor,
  total_minor,
  requires_quote,
  blocked_reasons,
  valid_until,
  created_at
from public.pricing_calculations
where org_id is not null
  and org_id in (select public.my_org_ids())
  and staff_only_calc = false;

revoke all on public.my_pricing_calculations from public, anon;
grant select on public.my_pricing_calculations to authenticated, service_role;

-- Append-only re-acceptance log linked to immutable pricing_quote_freezes
create table public.pricing_quote_acceptances (
  id uuid primary key default gen_random_uuid(),
  freeze_id uuid not null references public.pricing_quote_freezes(id) on delete restrict,
  target_type text not null,
  target_id uuid not null,
  revision_no integer not null check (revision_no > 0),
  calculation_id uuid not null references public.pricing_calculations(id) on delete restrict,
  scope_hash text not null check (btrim(scope_hash) <> ''),
  output_hash text not null check (btrim(output_hash) <> ''),
  accepted_by uuid null,
  accepted_at timestamptz not null default now(),
  constraint pricing_quote_acceptances_uniq unique (target_type, target_id, revision_no)
);

alter table public.pricing_quote_acceptances enable row level security;
revoke all on table public.pricing_quote_acceptances from public, anon;
grant select on table public.pricing_quote_acceptances to authenticated;
create policy pricing_quote_acceptances_staff_read
  on public.pricing_quote_acceptances
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('orders', 'view')
      or public.is_admin()
    )
  );

create trigger trg_guard_pricing_quote_acceptances
  before update or delete on public.pricing_quote_acceptances
  for each row execute function public.guard_pricing_quote_freezes();

-- ───────────────────────── 3. Internal Auth, Sanitization & Hashing Helpers ─────────────────────────

create or replace function public._pricing_caller_context(p_org_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_is_service boolean := (v_jwt_role = 'service_role' and current_user not in ('anon', 'authenticated'));
  v_is_staff boolean := false;
  v_can_see_costs boolean := false;
  v_audience text := 'customer';
begin
  if not v_is_service then
    if current_user = 'anon' or v_jwt_role = 'anon' or v_uid is null then
      raise exception 'FORBIDDEN: authentication required';
    end if;

    v_is_staff := coalesce(public.is_staff(), false) and not coalesce(public.distributor_restricted(), false);
    if v_is_staff then
      v_can_see_costs := (
        coalesce(public.pricing_can('view'), false)
        or coalesce(public.dropship_can_see_costs(), false)
        or coalesce(public.can('finance', 'view'), false)
      );
      v_audience := case when v_can_see_costs then 'staff' else 'customer' end;
    else
      if p_org_id is not null and not exists (select 1 from public.my_org_ids() m where m = p_org_id) then
        raise exception 'FORBIDDEN: organization access denied';
      end if;
      v_audience := 'customer';
      v_can_see_costs := false;
    end if;
  else
    v_is_staff := true;
    v_can_see_costs := true;
    v_audience := 'staff';
  end if;

  return jsonb_build_object(
    'uid', v_uid,
    'is_service', v_is_service,
    'is_staff', v_is_staff,
    'can_see_costs', v_can_see_costs,
    'audience', v_audience
  );
end $$;

revoke all on function public._pricing_caller_context(uuid) from public, anon, authenticated;
grant execute on function public._pricing_caller_context(uuid) to service_role;

-- Recursive defense-in-depth customer JSON sanitizer: removes INTERNAL_COST lines and any internal/cost/margin keys.
create or replace function public._pricing_sanitize_customer_json(p_val jsonb)
returns jsonb
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  v_bad_keys text[] := array[
    'staff_only_details','internal_lines','internal_cost','internal_cost_only_note',
    'supplier_cost_minor','supplier_unit_cost_minor','goods_cost_minor','goods_cost_cents',
    'carrier_cost_minor','shipping_cost_cents','shipping_cost_minor',
    'markup_bp','shipping_markup_pct','shipping_markup_bp','ds_markup_bp','pool_markup_bp',
    'margin_bp','min_margin_bp','pool_margin_bp','octopus_margin_minor','octopus_margin_bp',
    'provider_fee_minor','provider_cost_minor','provider_rate_bp',
    'fx_spread_minor','fx_spread_bp','partner_commission_minor','partner_payout_minor',
    'fixed_opex_minor','cost_minor','unit_cost_minor','carrier_code','carrier_service_code',
    'override_reason','approved_by','proposed_by','octopus_cost_minor','direct_variable_costs_minor',
    'gross_profit_minor','contribution_minor','operating_profit_minor'
  ];
  v_out jsonb;
  v_k text;
  v_elem jsonb;
  v_arr jsonb := '[]'::jsonb;
begin
  if p_val is null then
    return null;
  end if;
  if jsonb_typeof(p_val) = 'object' then
    if upper(coalesce(p_val ->> 'rate_status', '')) = 'INTERNAL_COST' then
      return null;
    end if;
    v_out := '{}'::jsonb;
    for v_k in select key from jsonb_object_keys(p_val) as key loop
      if v_k = any(v_bad_keys) then
        continue;
      end if;
      v_out := v_out || jsonb_build_object(v_k, public._pricing_sanitize_customer_json(p_val -> v_k));
    end loop;
    return v_out;
  elsif jsonb_typeof(p_val) = 'array' then
    for v_elem in select value from jsonb_array_elements(p_val) loop
      if jsonb_typeof(v_elem) = 'object' and upper(coalesce(v_elem ->> 'rate_status', '')) = 'INTERNAL_COST' then
        continue;
      end if;
      v_arr := v_arr || jsonb_build_array(public._pricing_sanitize_customer_json(v_elem));
    end loop;
    return v_arr;
  end if;
  return p_val;
end $$;

revoke all on function public._pricing_sanitize_customer_json(jsonb) from public, anon, authenticated;
grant execute on function public._pricing_sanitize_customer_json(jsonb) to service_role;

create or replace function public._pricing_json_hash(p_val jsonb)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select encode(sha256(convert_to(coalesce(p_val, '{}'::jsonb)::text, 'UTF8')), 'hex');
$$;

revoke all on function public._pricing_json_hash(jsonb) from public, anon, authenticated;
grant execute on function public._pricing_json_hash(jsonb) to service_role;

create or replace function public._pricing_scope_hash(p_request jsonb)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select public._pricing_json_hash(
    jsonb_strip_nulls(
      coalesce(p_request, '{}'::jsonb)
      - array[
        'as_of','persist','freeze','accept_freeze','frozen_calc_id',
        'freeze_target_type','freeze_target_id','request_id',
        'audience','is_staff','include_costs','simulate_scheduled','idempotency_key'
      ]
    )
  );
$$;

revoke all on function public._pricing_scope_hash(jsonb) from public, anon, authenticated;
grant execute on function public._pricing_scope_hash(jsonb) to service_role;

-- ───────────────────────── 4. Core Precedence, Discount, Bound & Charge-Event Helpers ─────────────────────────

create or replace function public._pricing_is_row_effective(
  p_status text,
  p_approved_by uuid,
  p_effective_from timestamptz,
  p_effective_to timestamptz,
  p_as_of timestamptz,
  p_simulate_scheduled boolean default false
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
    p_status = 'active'
    or (coalesce(p_simulate_scheduled, false) and p_status = 'scheduled' and p_effective_from is not null and p_effective_from <= p_as_of)
  )
  and p_approved_by is not null
  and (p_effective_from is null or p_effective_from <= p_as_of)
  and (p_effective_to is null or p_effective_to > p_as_of);
$$;

revoke all on function public._pricing_is_row_effective(text, uuid, timestamptz, timestamptz, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public._pricing_is_row_effective(text, uuid, timestamptz, timestamptz, timestamptz, boolean) to service_role;

-- Best matching Level-1 customer_contract_rates row (ordered by specificity DESC, precedence_priority ASC, effective_from DESC, version DESC, id DESC)
create or replace function public._pricing_resolve_contract_rate(
  p_org_id uuid,
  p_service_code text default null,
  p_plan_code text default null,
  p_warehouse_code text default null,
  p_country text default null,
  p_product_id uuid default null,
  p_division_code text default null,
  p_as_of timestamptz default now(),
  p_simulate_scheduled boolean default false
)
returns public.customer_contract_rates
language sql
stable
security definer
set search_path = public
as $$
  select c.*
    from public.customer_contract_rates c
   where p_org_id is not null
     and c.org_id = p_org_id
     and public._pricing_is_row_effective(c.status, c.approved_by, c.effective_from, c.effective_to, p_as_of, p_simulate_scheduled)
     and (c.service_code is null or c.service_code = p_service_code)
     and (c.plan_code is null or c.plan_code = p_plan_code)
     and (c.warehouse_code is null or c.warehouse_code = p_warehouse_code)
     and (c.country is null or c.country = upper(nullif(btrim(coalesce(p_country, '')), '')))
     and (c.product_id is null or c.product_id = p_product_id)
     and (c.division_code is null or c.division_code = p_division_code)
   order by
     ((c.product_id is not null)::int
      + (c.warehouse_code is not null)::int
      + (c.country is not null)::int
      + (c.plan_code is not null)::int
      + (c.service_code is not null)::int
      + (c.division_code is not null)::int) desc,
     c.precedence_priority asc,
     c.effective_from desc nulls last,
     c.version desc,
     c.id desc
   limit 1;
$$;

revoke all on function public._pricing_resolve_contract_rate(uuid, text, text, text, text, uuid, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public._pricing_resolve_contract_rate(uuid, text, text, text, text, uuid, text, timestamptz, boolean) to service_role;

-- Apply matching charge_bound_rules (clamping min_amount_minor / max_amount_minor / min_monthly_minor / max_monthly_minor)
create or replace function public._pricing_apply_bounds(
  p_amount_minor bigint,
  p_target_scope text,
  p_org_id uuid default null,
  p_division_code text default null,
  p_service_code text default null,
  p_warehouse_code text default null,
  p_plan_code text default null,
  p_country text default null,
  p_currency text default 'USD',
  p_as_of timestamptz default now(),
  p_simulate_scheduled boolean default false,
  p_line_min_minor bigint default null,
  p_line_max_minor bigint default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cur text := upper(btrim(coalesce(nullif(p_currency, ''), 'USD')));
  v_amt bigint := p_amount_minor;
  v_rule public.charge_bound_rules;
  v_min bigint := p_line_min_minor;
  v_max bigint := p_line_max_minor;
  v_clamped boolean := false;
  v_topup bigint := 0;
  v_reason text := null;
begin
  if v_amt is null then
    return jsonb_build_object('amount_minor', null, 'clamped', false, 'topup_minor', 0, 'bound_rule_id', null);
  end if;

  select b.* into v_rule
    from public.charge_bound_rules b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, p_as_of, p_simulate_scheduled)
     and b.target_scope = p_target_scope
     and b.rate_status not in ('UNSET', 'DISABLED', 'INTERNAL_COST')
     and b.currency = v_cur
     and (b.org_id is null or b.org_id = p_org_id)
     and (b.division_code is null or b.division_code = p_division_code)
     and (b.service_code is null or b.service_code = p_service_code)
     and (b.warehouse_code is null or b.warehouse_code = p_warehouse_code)
     and (b.plan_code is null or b.plan_code = p_plan_code)
     and (b.country is null or b.country = upper(nullif(btrim(coalesce(p_country, '')), '')))
   order by
     ((b.org_id is not null)::int * 8
      + (b.warehouse_code is not null)::int * 4
      + (b.plan_code is not null)::int * 2
      + (b.service_code is not null)::int
      + (b.country is not null)::int
      + (b.division_code is not null)::int) desc,
     b.effective_from desc nulls last,
     b.version desc,
     b.id desc
   limit 1;

  if v_rule.id is not null then
    if p_target_scope = 'monthly_account' and v_rule.min_monthly_minor is not null then
      v_min := coalesce(greatest(v_min, v_rule.min_monthly_minor), v_rule.min_monthly_minor);
    elsif v_rule.min_amount_minor is not null then
      v_min := coalesce(greatest(v_min, v_rule.min_amount_minor), v_rule.min_amount_minor);
    end if;

    if p_target_scope = 'monthly_account' and v_rule.max_monthly_minor is not null then
      v_max := coalesce(least(v_max, v_rule.max_monthly_minor), v_rule.max_monthly_minor);
    elsif v_rule.max_amount_minor is not null then
      v_max := coalesce(least(v_max, v_rule.max_amount_minor), v_rule.max_amount_minor);
    end if;
  end if;

  if v_min is not null and v_amt < v_min then
    v_topup := v_min - v_amt;
    v_amt := v_min;
    v_clamped := true;
    v_reason := 'min_bound';
  end if;
  if v_max is not null and v_amt > v_max then
    v_amt := v_max;
    v_clamped := true;
    v_reason := 'max_bound';
  end if;

  return jsonb_build_object(
    'amount_minor', v_amt,
    'clamped', v_clamped,
    'reason', v_reason,
    'min_applied', v_min,
    'max_applied', v_max,
    'topup_minor', v_topup,
    'bound_rule_id', v_rule.id
  );
end $$;

revoke all on function public._pricing_apply_bounds(bigint, text, uuid, text, text, text, text, text, text, timestamptz, boolean, bigint, bigint) from public, anon, authenticated;
grant execute on function public._pricing_apply_bounds(bigint, text, uuid, text, text, text, text, text, text, timestamptz, boolean, bigint, bigint) to service_role;

-- Evaluate eligible discount candidates (contract, membership, promos) honoring non-stacking default, stackable + stack_group, and min_margin_bp floor
create or replace function public._pricing_apply_discounts(
  p_eligible_subtotal_minor bigint,
  p_org_id uuid default null,
  p_service_code text default null,
  p_division_code text default null,
  p_plan_code text default null,
  p_country text default null,
  p_promo_code text default null,
  p_currency text default 'USD',
  p_as_of timestamptz default now(),
  p_simulate_scheduled boolean default false,
  p_contract_discount_bp integer default null,
  p_membership_discount_bp integer default null,
  p_cost_minor bigint default null,
  p_min_margin_bp integer default null,
  p_promo_codes text[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cur text := upper(btrim(coalesce(nullif(p_currency, ''), 'USD')));
  v_sub bigint := greatest(0::bigint, coalesce(p_eligible_subtotal_minor, 0));
  v_promo text := nullif(upper(btrim(coalesce(p_promo_code, ''))), '');
  v_promos text[] := coalesce(
    (select array_agg(upper(btrim(x))) from unnest(coalesce(p_promo_codes, '{}')) x where btrim(x) <> ''),
    case when v_promo is not null then array[v_promo] else '{}'::text[] end
  );
  v_max_allowed bigint := v_sub;
  v_min_sell numeric(24,8);
  v_best_nonstack_saving bigint := 0;
  v_best_nonstack_source text := null;
  v_best_nonstack_rank integer := 99;
  v_best_nonstack_code text := '';
  v_best_nonstack_id uuid := null;
  v_stack_sum bigint := 0;
  v_stack_ids uuid[] := '{}';
  v_stack_codes text[] := '{}';
  v_cand record;
  v_saving bigint;
  v_final_discount bigint := 0;
  v_applied jsonb := '[]'::jsonb;
  v_floor_clamped boolean := false;
begin
  if v_sub <= 0 then
    return jsonb_build_object(
      'discount_minor', 0,
      'applied_discounts', '[]'::jsonb,
      'floor_clamped', false,
      'promo_ids', '[]'::jsonb
    );
  end if;

  -- Floor: if cost_minor and min_margin_bp are known, net_sell >= cost / (1 - min_margin_bp/10000)
  if p_cost_minor is not null and p_min_margin_bp is not null and p_min_margin_bp > 0 and p_min_margin_bp < 10000 then
    v_min_sell := (p_cost_minor::numeric(24,8) * 10000.0) / (10000 - p_min_margin_bp)::numeric(24,8);
    v_max_allowed := greatest(0::bigint, v_sub - ceil(v_min_sell)::bigint);
  end if;

  -- 1) Contract discount candidate (non-stacking rank 1)
  if coalesce(p_contract_discount_bp, 0) > 0 then
    v_saving := least(v_sub, public.pricing_apply_bp(v_sub, p_contract_discount_bp, v_cur));
    if v_saving > v_best_nonstack_saving or (v_saving = v_best_nonstack_saving and 1 < v_best_nonstack_rank) then
      v_best_nonstack_saving := v_saving;
      v_best_nonstack_source := 'contract';
      v_best_nonstack_rank := 1;
      v_best_nonstack_code := 'CONTRACT';
    end if;
  end if;

  -- 2) Membership discount candidate (non-stacking rank 2)
  if coalesce(p_membership_discount_bp, 0) > 0 then
    v_saving := least(v_sub, public.pricing_apply_bp(v_sub, p_membership_discount_bp, v_cur));
    if v_saving > v_best_nonstack_saving or (v_saving = v_best_nonstack_saving and 2 < v_best_nonstack_rank) then
      v_best_nonstack_saving := v_saving;
      v_best_nonstack_source := 'membership';
      v_best_nonstack_rank := 2;
      v_best_nonstack_code := coalesce(p_plan_code, 'MEMBERSHIP');
    end if;
  end if;

  -- 3) Non-stackable promotion_rules candidates (rank 3, tie-breaker promo_code ASC)
  for v_cand in
    select pr.*
      from public.promotion_rules pr
     where public._pricing_is_row_effective(pr.status, pr.approved_by, pr.effective_from, pr.effective_to, p_as_of, p_simulate_scheduled)
       and pr.rate_status in ('FIXED', 'PERCENTAGE')
       and pr.currency = v_cur
       and pr.stackable = false
       and (pr.org_id is null or pr.org_id = p_org_id)
       and (pr.service_code is null or pr.service_code = p_service_code)
       and (pr.division_code is null or pr.division_code = p_division_code)
       and (pr.plan_code is null or pr.plan_code = p_plan_code)
       and (pr.country is null or pr.country = upper(nullif(btrim(coalesce(p_country, '')), '')))
       and (pr.min_order_minor is null or v_sub >= pr.min_order_minor)
       and (
         (cardinality(v_promos) > 0 and upper(coalesce(pr.promo_code, '')) = any(v_promos))
         or pr.promo_code is null
       )
     order by coalesce(upper(pr.promo_code), '') asc, pr.id asc
  loop
    v_saving := case
      when v_cand.discount_kind = 'waiver' then v_sub
      when v_cand.discount_kind = 'fixed' or (v_cand.discount_kind is null and v_cand.rate_status = 'FIXED') then coalesce(v_cand.amount_minor, 0)
      else coalesce(public.pricing_apply_bp(v_sub, v_cand.rate_bp, v_cur), 0)
    end;
    if v_cand.max_amount_minor is not null then
      v_saving := least(v_saving, v_cand.max_amount_minor);
    end if;
    v_saving := least(v_sub, greatest(0::bigint, v_saving));

    if v_saving > v_best_nonstack_saving
       or (v_saving = v_best_nonstack_saving and 3 = v_best_nonstack_rank and coalesce(upper(v_cand.promo_code), '') < v_best_nonstack_code) then
      v_best_nonstack_saving := v_saving;
      v_best_nonstack_source := 'promo';
      v_best_nonstack_rank := 3;
      v_best_nonstack_code := coalesce(upper(v_cand.promo_code), 'AUTO_PROMO');
      v_best_nonstack_id := v_cand.id;
    end if;
  end loop;

  -- 4) Stackable promotion_rules candidates (max 1 highest-saving winner per stack_group)
  for v_cand in
    with eligible as (
      select pr.*,
             coalesce(pr.stack_group, pr.id::text) as grp,
             least(
               v_sub,
               greatest(0::bigint,
                 least(
                   coalesce(pr.max_amount_minor, v_sub),
                   case
                     when pr.discount_kind = 'waiver' then v_sub
                     when pr.discount_kind = 'fixed' or (pr.discount_kind is null and pr.rate_status = 'FIXED') then coalesce(pr.amount_minor, 0)
                     else coalesce(public.pricing_apply_bp(v_sub, pr.rate_bp, v_cur), 0)
                   end
                 )
               )
             ) as calc_saving
        from public.promotion_rules pr
       where public._pricing_is_row_effective(pr.status, pr.approved_by, pr.effective_from, pr.effective_to, p_as_of, p_simulate_scheduled)
         and pr.rate_status in ('FIXED', 'PERCENTAGE')
         and pr.currency = v_cur
         and pr.stackable = true
         and (pr.org_id is null or pr.org_id = p_org_id)
         and (pr.service_code is null or pr.service_code = p_service_code)
         and (pr.division_code is null or pr.division_code = p_division_code)
         and (pr.plan_code is null or pr.plan_code = p_plan_code)
         and (pr.country is null or pr.country = upper(nullif(btrim(coalesce(p_country, '')), '')))
         and (pr.min_order_minor is null or v_sub >= pr.min_order_minor)
         and (
           (cardinality(v_promos) > 0 and upper(coalesce(pr.promo_code, '')) = any(v_promos))
           or pr.promo_code is null
         )
    )
    select distinct on (grp) id, promo_code, grp, calc_saving
      from eligible
     where calc_saving > 0
     order by grp, calc_saving desc, coalesce(upper(promo_code), '') asc, id asc
  loop
    v_stack_sum := v_stack_sum + v_cand.calc_saving;
    v_stack_ids := array_append(v_stack_ids, v_cand.id);
    v_stack_codes := array_append(v_stack_codes, coalesce(upper(v_cand.promo_code), 'STACK_PROMO'));
  end loop;

  v_stack_sum := least(v_sub, v_stack_sum);

  if v_stack_sum > v_best_nonstack_saving then
    v_final_discount := v_stack_sum;
    for i in 1..coalesce(array_length(v_stack_ids, 1), 0) loop
      v_applied := v_applied || jsonb_build_array(jsonb_build_object(
        'source', 'promo', 'code', v_stack_codes[i], 'promotion_id', v_stack_ids[i], 'stackable', true
      ));
    end loop;
  elsif v_best_nonstack_saving > 0 then
    v_final_discount := v_best_nonstack_saving;
    v_applied := jsonb_build_array(jsonb_build_object(
      'source', v_best_nonstack_source, 'code', v_best_nonstack_code, 'promotion_id', v_best_nonstack_id, 'stackable', false, 'saving_minor', v_best_nonstack_saving
    ));
  end if;

  if v_final_discount > v_max_allowed then
    v_final_discount := v_max_allowed;
    v_floor_clamped := true;
  end if;

  return jsonb_build_object(
    'discount_minor', v_final_discount,
    'applied_discounts', v_applied,
    'floor_clamped', v_floor_clamped,
    'max_allowed_discount_minor', v_max_allowed
  );
end $$;

revoke all on function public._pricing_apply_discounts(bigint, uuid, text, text, text, text, text, text, timestamptz, boolean, integer, integer, bigint, integer, text[]) from public, anon, authenticated;
grant execute on function public._pricing_apply_discounts(bigint, uuid, text, text, text, text, text, text, timestamptz, boolean, integer, integer, bigint, integer, text[]) to service_role;

-- Generic single-charge-event evaluator implementing 5-level scope precedence and 5-step sequence
create or replace function public._pricing_evaluate_charge_event(
  p_request jsonb,
  p_can_see_costs boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_service_code text := nullif(btrim(coalesce(p_request ->> 'service_code', '')), '');
  v_division_code text := nullif(upper(btrim(coalesce(p_request ->> 'division_code', ''))), '');
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_product_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_currency text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_qty numeric(24,8) := coalesce((p_request ->> 'qty')::numeric, 1)::numeric(24,8);
  v_base_input_minor bigint := (p_request ->> 'base_minor')::bigint;
  v_partner_cost_minor bigint := (p_request ->> 'partner_cost_minor')::bigint;
  v_cost_minor bigint := (p_request ->> 'cost_minor')::bigint;
  v_promo_code text := p_request ->> 'promo_code';
  v_promo_codes text[] := (
    select array_agg(x) from jsonb_array_elements_text(
      case when jsonb_typeof(p_request -> 'promo_codes') = 'array' then p_request -> 'promo_codes' else '[]'::jsonb end
    ) x
  );

  v_contract public.customer_contract_rates;
  v_svc public.service_rate_versions;
  v_comm public.commercial_rule_versions;
  v_win_table text := null;
  v_win_id uuid := null;
  v_win_scope_level integer := null;
  v_rate_status public.pricing_rate_status := 'UNSET';
  v_unit text := 'unset';
  v_amount_minor bigint := null;
  v_rate_bp integer := null;
  v_line_min bigint := null;
  v_line_max bigint := null;
  v_min_margin_bp integer := null;

  v_contract_disc_bp integer := null;
  v_mem_disc_bp integer := null;
  v_allowance_covered boolean := false;
  v_allowance_reason text := null;

  v_base_minor bigint := null;
  v_surcharge_minor bigint := 0;
  v_discount_res jsonb;
  v_discount_minor bigint := 0;
  v_bound_res jsonb;
  v_final_minor bigint := null;

  v_requires_quote boolean := false;
  v_blocked_reasons text[] := '{}';
  v_lines jsonb := '[]'::jsonb;
  v_internal_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_formula text := '';
  v_rate_refs jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
begin
  perform public.pricing_currency_exponent(v_currency);

  -- Check allowance-first stop (org_service_allowances / INCLUDED)
  if v_org_id is not null and v_service_code is not null then
    if exists (
      select 1 from public.org_service_allowances a
       where a.org_id = v_org_id
         and a.service_code = v_service_code
         and a.allowance_limit is not null
         and a.used_count < a.allowance_limit
         and (a.allowance_period_end is null or a.allowance_period_end > v_as_of)
    ) then
      v_allowance_covered := true;
      v_allowance_reason := 'org_service_allowance';
    end if;
  end if;

  -- Precedence Level 1: customer_contract_rates
  v_contract := public._pricing_resolve_contract_rate(
    v_org_id, v_service_code, v_plan_code, v_wh_code, v_country, v_product_id, v_division_code, v_as_of, v_sim_sched
  );

  if v_contract.id is not null then
    v_contract_disc_bp := v_contract.discount_bp;
    v_min_margin_bp := coalesce(v_contract.min_margin_bp, v_min_margin_bp);
    if v_contract.rate_status in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED')
       or v_contract.amount_minor is not null
       or (v_contract.rate_status = 'PERCENTAGE' and v_contract.rate_bp is not null) then
      v_win_table := 'customer_contract_rates';
      v_win_id := v_contract.id;
      v_win_scope_level := 1;
      v_rate_status := v_contract.rate_status;
      v_unit := v_contract.unit;
      v_amount_minor := v_contract.amount_minor;
      v_rate_bp := v_contract.rate_bp;
      v_line_min := v_contract.min_amount_minor;
      v_line_max := v_contract.max_amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version, 'scope_level', 1));
    end if;
  end if;

  -- Precedence Levels 2 -> 3 -> 4: service_rate_versions (if no Level 1 winning base)
  if v_win_id is null and v_service_code is not null then
    select s.* into v_svc
      from public.service_rate_versions s
     where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
       and s.service_code = v_service_code
       and s.currency = v_currency
       and (s.plan_code is null or s.plan_code = v_plan_code)
       and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
       and (s.country is null or s.country = v_country)
       and (s.division_code is null or s.division_code = v_division_code)
     order by
       case
         when s.plan_code is not null and (s.warehouse_code is not null or s.country is not null) then 2
         when s.warehouse_code is not null or s.country is not null then 3
         else 4
       end asc,
       ((s.plan_code is not null)::int + (s.warehouse_code is not null)::int + (s.country is not null)::int + (s.division_code is not null)::int) desc,
       s.effective_from desc nulls last,
       s.version desc,
       s.id desc
     limit 1;

    if v_svc.id is not null then
      v_win_table := 'service_rate_versions';
      v_win_id := v_svc.id;
      v_win_scope_level := case
        when v_svc.plan_code is not null and (v_svc.warehouse_code is not null or v_svc.country is not null) then 2
        when v_svc.warehouse_code is not null or v_svc.country is not null then 3
        else 4
      end;
      v_rate_status := v_svc.rate_status;
      v_unit := v_svc.unit;
      v_amount_minor := coalesce(v_svc.amount_minor, v_svc.per_manday_minor, v_svc.per_sku_minor, v_svc.per_asset_minor, v_svc.package_minor);
      v_rate_bp := v_svc.rate_bp;
      v_line_min := v_svc.min_amount_minor;
      v_line_max := v_svc.max_amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_svc.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version, 'scope_level', v_win_scope_level));
    end if;
  end if;

  -- Precedence Level 5: commercial_rule_versions fallback (for platform rules like commission/markup/min_margin)
  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_currency
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc, cr.id desc
   limit 1;

  if v_comm.id is not null then
    v_min_margin_bp := coalesce(v_min_margin_bp, v_comm.sourcing_min_margin_bp, v_comm.ds_min_margin_bp);
    if v_win_id is null then
      v_win_table := 'commercial_rule_versions';
      v_win_id := v_comm.id;
      v_win_scope_level := 5;
      v_rate_status := v_comm.rate_status;
      v_unit := v_comm.unit;
      v_rate_ids := array_append(v_rate_ids, v_comm.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'commercial_rule_versions', 'id', v_comm.id, 'version', v_comm.version, 'scope_level', 5));
    end if;
  end if;

  -- Membership discount check (if org has active plan or plan_code given)
  if v_plan_code is not null then
    select spv.rate_bp into v_mem_disc_bp
      from public.subscription_plan_versions spv
     where public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
       and spv.plan_code = v_plan_code
       and spv.rate_status = 'PERCENTAGE'
       and spv.rate_bp is not null
     order by spv.effective_from desc nulls last, spv.version desc
     limit 1;
  end if;

  -- Step 1: Allowance-first stop
  if v_allowance_covered or v_rate_status = 'INCLUDED' then
    v_base_minor := 0;
    v_final_minor := 0;
    v_formula := coalesce(v_allowance_reason, 'INCLUDED');
    v_inclusions := jsonb_build_array(jsonb_build_object('code', coalesce(v_service_code, 'event'), 'reason', v_formula));
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', case when v_rate_status = 'INCLUDED' then 'INCLUDED' else 'FIXED' end,
      'display_state', case when v_rate_status = 'INCLUDED' then 'INCLUDED' else 'FREE' end,
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', v_formula,
      'base_minor', 0,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', 0,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', 0,
      'due_later_minor', 0,
      'amount_minor', 0
    ));
    return jsonb_build_object(
      'ok', true,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('Allowance/INCLUDED applied first; modifiers skipped'),
      'formula_summary', v_formula,
      'subtotal_minor', 0,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', 0,
      'total_due_later_minor', 0,
      'total_minor', 0,
      'requires_quote', false,
      'blocked_reasons', '[]'::jsonb,
      'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Step 2: Handle rate_status fail-closed states
  if v_win_id is null or v_rate_status in ('UNSET', 'QUOTE_REQUIRED') then
    v_requires_quote := true;
    v_formula := 'QUOTE_REQUIRED';
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', v_rate_status,
      'display_state', 'QUOTE_REQUIRED',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', 'UNSET -> QUOTE_REQUIRED',
      'base_minor', null,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', null,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', null,
      'due_later_minor', null,
      'amount_minor', null
    ));
    return jsonb_build_object(
      'ok', false,
      'route', 'QUOTE_REQUIRED',
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('Rate unset; routed to QUOTE_REQUIRED (never coerced to 0)'),
      'formula_summary', v_formula,
      'subtotal_minor', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', null,
      'total_due_later_minor', null,
      'total_minor', null,
      'requires_quote', true,
      'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_rate_status = 'DISABLED' then
    v_blocked_reasons := array['RATE_DISABLED'];
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', 'DISABLED',
      'display_state', 'DISABLED',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', 'DISABLED',
      'base_minor', null,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', null,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', null,
      'due_later_minor', null,
      'amount_minor', null
    ));
    return jsonb_build_object(
      'ok', false,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', jsonb_build_array(jsonb_build_object('code', coalesce(v_service_code, 'charge_event'), 'reason', 'RATE_DISABLED')),
      'assumptions', jsonb_build_array('Rate explicitly disabled at winning scope; stops fallback'),
      'formula_summary', 'RATE_DISABLED',
      'subtotal_minor', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', null,
      'total_due_later_minor', null,
      'total_minor', null,
      'requires_quote', false,
      'blocked_reasons', to_jsonb(v_blocked_reasons),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_rate_status = 'INTERNAL_COST' then
    v_base_minor := coalesce(v_amount_minor, case when v_base_input_minor is not null and v_rate_bp is not null then public.pricing_apply_bp(v_base_input_minor, v_rate_bp, v_currency) else 0 end);
    v_internal_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'internal_cost'),
      'label', coalesce(v_service_code, 'Internal cost'),
      'rate_status', 'INTERNAL_COST',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'cost_minor', v_base_minor,
      'rate_bp', v_rate_bp,
      'amount_minor', v_base_minor
    ));
    return jsonb_build_object(
      'ok', true,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', '[]'::jsonb,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('INTERNAL_COST isolated from customer projection'),
      'formula_summary', 'INTERNAL_COST',
      'subtotal_minor', 0,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', 0,
      'total_due_later_minor', 0,
      'total_minor', 0,
      'requires_quote', false,
      'blocked_reasons', '[]'::jsonb,
      'staff_only_calc', true,
      'staff_only_details', case when p_can_see_costs then jsonb_build_object('internal_lines', v_internal_lines, 'internal_cost_minor', v_base_minor) else '{}'::jsonb end
    );
  end if;

  if v_rate_status = 'PASS_THROUGH' then
    if v_partner_cost_minor is null or v_partner_cost_minor < 0 then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false,
        'route', 'QUOTE_REQUIRED',
        'currency', v_currency,
        'rate_version_ids', v_rate_ids,
        'rate_version_refs', v_rate_refs,
        'lines', jsonb_build_array(jsonb_build_object(
          'code', coalesce(v_service_code, 'pass_through'),
          'rate_status', 'PASS_THROUGH',
          'display_state', 'QUOTE_REQUIRED',
          'formula', 'PASS_THROUGH missing partner_cost_minor -> QUOTE_REQUIRED',
          'amount_minor', null
        )),
        'inclusions', v_inclusions,
        'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('PASS_THROUGH requires verified partner quote'),
        'formula_summary', 'PARTNER_QUOTE_MISSING',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true,
        'blocked_reasons', jsonb_build_array('PARTNER_QUOTE_MISSING'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_base_minor := v_partner_cost_minor + coalesce(public.pricing_apply_bp(v_partner_cost_minor, v_rate_bp, v_currency), 0);
    v_formula := format('partner_cost(%s) * (1 + %s/10000)', v_partner_cost_minor, coalesce(v_rate_bp, 0));
  elsif v_rate_status = 'TIERED' then
    if v_win_table = 'service_rate_versions' then
      select t.amount_minor, t.rate_bp into v_amount_minor, v_rate_bp
        from public.service_rate_tiers t
       where t.rate_version_id = v_win_id
         and v_qty >= t.min_qty
         and (t.max_qty is null or v_qty <= t.max_qty)
       order by t.min_qty desc
       limit 1;
    end if;
    if v_amount_minor is null and v_rate_bp is null then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false, 'route', 'QUOTE_REQUIRED', 'currency', v_currency,
        'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
        'lines', '[]'::jsonb, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('No matching tier bracket; routed to QUOTE_REQUIRED'),
        'formula_summary', 'TIER_OUT_OF_RANGE',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    if v_amount_minor is not null then
      v_base_minor := public.pricing_round_half_up((v_amount_minor::numeric(24,8) * v_qty), v_currency);
      v_formula := format('tier_unit(%s) * qty(%s)', v_amount_minor, v_qty);
    else
      v_base_minor := public.pricing_apply_bp(coalesce(v_base_input_minor, 0), v_rate_bp, v_currency);
      v_formula := format('tier_bp(%s) of %s', v_rate_bp, coalesce(v_base_input_minor, 0));
    end if;
  elsif v_rate_status = 'PERCENTAGE' then
    if v_base_input_minor is null then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false, 'route', 'QUOTE_REQUIRED', 'currency', v_currency,
        'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
        'lines', '[]'::jsonb, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('PERCENTAGE rate requires base_minor'),
        'formula_summary', 'BASE_UNKNOWN',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_base_minor := public.pricing_apply_bp(v_base_input_minor, v_rate_bp, v_currency);
    v_formula := format('round_half_up(%s * %s / 10000)', v_base_input_minor, v_rate_bp);
  elsif v_rate_status = 'USAGE' then
    v_base_minor := public.pricing_round_half_up((v_amount_minor::numeric(24,8) * v_qty), v_currency);
    v_formula := case when v_amount_minor = 0 then 'FREE' else format('round_half_up(%s * %s)', v_qty, v_amount_minor) end;
  else
    -- FIXED
    v_base_minor := v_amount_minor;
    v_formula := case when v_amount_minor = 0 then 'FREE' else format('fixed(%s)', v_amount_minor) end;
  end if;

  -- Step 4: Discounts (skipped if base = 0 FREE)
  if coalesce(v_base_minor, 0) > 0 then
    v_discount_res := public._pricing_apply_discounts(
      v_base_minor, v_org_id, v_service_code, v_division_code, v_plan_code, v_country,
      v_promo_code, v_currency, v_as_of, v_sim_sched,
      v_contract_disc_bp, v_mem_disc_bp, v_cost_minor, v_min_margin_bp, v_promo_codes
    );
    v_discount_minor := (v_discount_res ->> 'discount_minor')::bigint;
  else
    v_discount_res := jsonb_build_object('discount_minor', 0, 'applied_discounts', '[]'::jsonb, 'floor_clamped', false);
    v_discount_minor := 0;
  end if;

  -- Step 5: Min/Max bounds & final half-up line total
  v_final_minor := greatest(0::bigint, v_base_minor + v_surcharge_minor - v_discount_minor);
  v_bound_res := public._pricing_apply_bounds(
    v_final_minor, 'line', v_org_id, v_division_code, v_service_code, v_wh_code, v_plan_code, v_country,
    v_currency, v_as_of, v_sim_sched, v_line_min, v_line_max
  );
  v_final_minor := (v_bound_res ->> 'amount_minor')::bigint;

  v_lines := jsonb_build_array(jsonb_build_object(
    'code', coalesce(v_service_code, 'charge_event'),
    'label', coalesce(v_service_code, 'Charge event'),
    'rate_status', v_rate_status,
    'display_state', public.pricing_classify(v_final_minor, v_rate_status),
    'rate_table', v_win_table,
    'rate_version_id', v_win_id,
    'scope_level', v_win_scope_level,
    'formula', v_formula,
    'base_minor', v_base_minor,
    'qty', v_qty,
    'unit', v_unit,
    'unit_rate_minor', v_amount_minor,
    'rate_bp', v_rate_bp,
    'discount_minor', v_discount_minor,
    'surcharge_minor', v_surcharge_minor,
    'tax_minor', 0,
    'due_now_minor', v_final_minor,
    'due_later_minor', 0,
    'amount_minor', v_final_minor
  ));

  return jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'rate_version_ids', v_rate_ids,
    'rate_version_refs', v_rate_refs,
    'commercial_rule_version_id', v_comm.id,
    'lines', v_lines,
    'inclusions', v_inclusions,
    'exclusions', v_exclusions,
    'assumptions', jsonb_build_array(format('Winning scope level %s (%s)', v_win_scope_level, v_win_table)),
    'applied_discounts', coalesce(v_discount_res -> 'applied_discounts', '[]'::jsonb),
    'bounds_applied', v_bound_res,
    'formula_summary', v_formula,
    'subtotal_minor', v_base_minor,
    'discount_minor', v_discount_minor,
    'surcharge_minor', v_surcharge_minor,
    'tax_minor', 0,
    'total_due_now_minor', v_final_minor,
    'total_due_later_minor', 0,
    'total_minor', v_final_minor,
    'requires_quote', false,
    'blocked_reasons', '[]'::jsonb,
    'staff_only_details', case
      when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'cost_minor', v_cost_minor,
        'partner_cost_minor', v_partner_cost_minor,
        'min_margin_bp', v_min_margin_bp,
        'floor_clamped', coalesce((v_discount_res ->> 'floor_clamped')::boolean, false)
      ))
      else '{}'::jsonb
    end
  );
end $$;

revoke all on function public._pricing_evaluate_charge_event(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_evaluate_charge_event(jsonb, boolean) to service_role;

-- ───────────────────────── 5. Core Dispatcher & Public Engine RPCs ─────────────────────────

-- STABLE pure computation core (upgraded in 331 to also dispatch calculators A-L)
create or replace function public._pricing_compute_core(
  p_request jsonb,
  p_can_see_costs boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_calc_type text := lower(btrim(coalesce(nullif(p_request ->> 'calc_type', ''), nullif(p_request ->> 'calc_code', ''), nullif(p_request ->> 'calculator', ''), 'event')));
begin
  if v_calc_type in ('event', 'rate_lookup', 'charge_event') then
    return public._pricing_evaluate_charge_event(p_request, p_can_see_costs)
      || jsonb_build_object('calc_code', 'event', 'calculation_version', 1);
  end if;
  raise exception 'UNKNOWN_CALCULATOR: calculator % is not registered yet', v_calc_type;
end $$;

revoke all on function public._pricing_compute_core(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_compute_core(jsonb, boolean) to service_role;

-- Authoritative VOLATILE engine entrypoint (selects audience strictly server-side from caller; persists immutable record & checks freezes)
create or replace function public.pricing_calculate(p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req jsonb := coalesce(p_request, '{}'::jsonb);
  v_org_id uuid := nullif(btrim(coalesce(v_req ->> 'org_id', '')), '')::uuid;
  v_ctx jsonb;
  v_audience text;
  v_can_see_costs boolean;
  v_is_staff boolean;
  v_persist boolean := coalesce((v_req ->> 'persist')::boolean, true);
  v_frozen_calc_id uuid := nullif(btrim(coalesce(v_req ->> 'frozen_calc_id', '')), '')::uuid;
  v_freeze_tt text := nullif(lower(btrim(coalesce(v_req ->> 'freeze_target_type', ''))), '');
  v_freeze_tid uuid := nullif(btrim(coalesce(v_req ->> 'freeze_target_id', '')), '')::uuid;
  v_accept_freeze boolean := coalesce((v_req ->> 'accept_freeze')::boolean, false);
  v_force_customer boolean := coalesce(current_setting('octopus.pricing_force_customer', true), '') = 'true';

  v_clean_req jsonb;
  v_inputs_hash text;
  v_scope_hash text;
  v_freeze_row public.pricing_quote_freezes;
  v_acc_row public.pricing_quote_acceptances;
  v_frozen_scope_hash text;
  v_frozen_org_id uuid;
  v_has_scope_inputs boolean;
  v_frozen_out jsonb;

  v_res jsonb;
  v_calc_code text;
  v_calc_ver integer := 1;
  v_cur text;
  v_calc_id uuid := null;
  v_freeze_id uuid := null;
  v_valid_until timestamptz := coalesce((v_req ->> 'as_of')::timestamptz, date_trunc('minute', now())) + interval '7 days';
  v_staff_only_calc boolean;
  v_staff_details jsonb;
  v_pub_payload jsonb;
  v_hash text;
  v_rate_ids uuid[] := '{}';
  v_blocked text[] := '{}';
begin
  -- Security: NEVER accept audience/is_staff/include_costs from request
  v_clean_req := v_req - array['audience','is_staff','include_costs'];
  v_ctx := public._pricing_caller_context(v_org_id);
  v_is_staff := (v_ctx ->> 'is_staff')::boolean;
  v_can_see_costs := (v_ctx ->> 'can_see_costs')::boolean and not v_force_customer;
  v_audience := case when v_can_see_costs then 'staff' else 'customer' end;

  v_inputs_hash := public._pricing_json_hash(jsonb_strip_nulls(v_clean_req - array['persist','accept_freeze','frozen_calc_id','freeze_target_type','freeze_target_id']));
  v_scope_hash := public._pricing_scope_hash(v_clean_req);

  -- Check frozen quote reference if provided
  if v_frozen_calc_id is not null or (v_freeze_tt is not null and v_freeze_tid is not null and not v_accept_freeze) then
    if v_frozen_calc_id is not null then
      select * into v_freeze_row
        from public.pricing_quote_freezes f
       where f.id = v_frozen_calc_id or f.calculation_id = v_frozen_calc_id
       limit 1;
    else
      select * into v_freeze_row
        from public.pricing_quote_freezes f
       where f.target_type = v_freeze_tt and f.target_id = v_freeze_tid
       limit 1;
    end if;

    if v_freeze_row.id is not null then
      v_frozen_org_id := nullif(v_freeze_row.inputs_snapshot ->> 'org_id', '')::uuid;
      if not v_is_staff and v_frozen_org_id is not null and not exists (select 1 from public.my_org_ids() m where m = v_frozen_org_id) then
        raise exception 'FORBIDDEN: cannot access another organization''s frozen quote';
      end if;

      select * into v_acc_row
        from public.pricing_quote_acceptances a
       where a.freeze_id = v_freeze_row.id
       order by a.revision_no desc
       limit 1;

      v_frozen_scope_hash := coalesce(
        v_acc_row.scope_hash,
        v_freeze_row.inputs_snapshot ->> '_scope_hash',
        case when v_freeze_row.inputs_snapshot <> '{}'::jsonb
             then public._pricing_scope_hash(v_freeze_row.inputs_snapshot - '_inputs_hash' - '_output_hash')
             else null end
      );
      v_has_scope_inputs := (
        jsonb_strip_nulls(
          v_clean_req - array['calc_type','calc_code','calculator','org_id','as_of','persist','freeze','accept_freeze','frozen_calc_id','freeze_target_type','freeze_target_id','request_id','simulate_scheduled','idempotency_key']
        ) <> '{}'::jsonb
      );

      if not v_has_scope_inputs or v_frozen_scope_hash is null or v_scope_hash = v_frozen_scope_hash then
        v_frozen_out := coalesce(v_freeze_row.frozen_payload, '{}'::jsonb);
        if v_audience = 'customer' then
          v_frozen_out := public._pricing_sanitize_customer_json(v_frozen_out - 'staff_only_details');
        end if;
        v_hash := coalesce(v_acc_row.output_hash, v_frozen_out ->> 'hash', public._pricing_json_hash(v_frozen_out));
        return v_frozen_out || jsonb_build_object(
          'frozen', true,
          'freeze_id', v_freeze_row.id,
          'calculation_id', coalesce(v_acc_row.calculation_id, v_freeze_row.calculation_id),
          'revision_no', coalesce(v_acc_row.revision_no, 1),
          'requires_reacceptance', false,
          'later_rate_changes_ignored', true,
          'audience', v_audience,
          'hash', v_hash
        );
      else
        -- Changed scope detected -> re-acceptance required; preview newly computed quote without mutating freeze
        v_res := public._pricing_compute_core(v_clean_req, v_can_see_costs);
        if v_audience = 'customer' then
          v_res := public._pricing_sanitize_customer_json(v_res - 'staff_only_details');
        end if;
        return jsonb_build_object(
          'ok', false,
          'frozen', true,
          'freeze_id', v_freeze_row.id,
          'requires_reacceptance', true,
          'scope_changed', true,
          'blocked_reasons', jsonb_build_array('SCOPE_CHANGED_REACCEPTANCE_REQUIRED'),
          'previous_scope_hash', v_frozen_scope_hash,
          'current_scope_hash', v_scope_hash,
          'proposed_calculation', v_res,
          'audience', v_audience,
          'hash', public._pricing_json_hash(v_res)
        );
      end if;
    end if;
  end if;

  -- Execute authoritative engine computation
  v_res := public._pricing_compute_core(v_clean_req, v_can_see_costs);
  v_calc_code := coalesce(v_res ->> 'calc_code', 'event');
  v_calc_ver := coalesce((v_res ->> 'calculation_version')::integer, 1);
  v_cur := upper(btrim(coalesce(nullif(v_res ->> 'currency', ''), 'USD')));
  v_staff_only_calc := coalesce((v_res ->> 'staff_only_calc')::boolean, false);
  v_staff_details := coalesce(v_res -> 'staff_only_details', '{}'::jsonb);

  if v_staff_only_calc and not v_can_see_costs then
    raise exception 'FORBIDDEN: staff cost access required';
  end if;

  select coalesce(array_agg(x::uuid), '{}'::uuid[])
    into v_rate_ids
    from jsonb_array_elements_text(coalesce(v_res -> 'rate_version_ids', '[]'::jsonb)) x
   where x ~ '^[0-9a-f-]{36}$';

  select coalesce(array_agg(x), '{}'::text[])
    into v_blocked
    from jsonb_array_elements_text(coalesce(v_res -> 'blocked_reasons', '[]'::jsonb)) x;

  -- Build customer-safe stored lines & payload (NEVER persists internal costs/margins in customer columns)
  v_pub_payload := public._pricing_sanitize_customer_json(v_res - 'staff_only_details' - 'staff_only_calc');
  if v_audience = 'staff' then
    v_hash := public._pricing_json_hash(v_pub_payload || jsonb_build_object('staff_only_details', v_staff_details));
  else
    v_hash := public._pricing_json_hash(v_pub_payload);
  end if;

  if v_persist then
    insert into public.pricing_calculations (
      org_id, calc_code, calculation_version, inputs, inputs_hash, scope_hash, output_hash,
      currency, fx_rate_id, rate_version_ids, rate_version_refs, commercial_rule_version_id,
      lines, inclusions, exclusions, assumptions, formula_summary,
      subtotal_minor, discount_minor, surcharge_minor, tax_minor,
      total_due_now_minor, total_due_later_minor, total_minor,
      requires_quote, blocked_reasons, valid_until,
      staff_only_details, caller_audience, staff_only_calc, created_by
    ) values (
      v_org_id, v_calc_code, v_calc_ver, v_clean_req, v_inputs_hash, v_scope_hash, v_hash,
      v_cur,
      nullif(v_res ->> 'fx_rate_id', '')::uuid,
      v_rate_ids,
      coalesce(v_res -> 'rate_version_refs', '[]'::jsonb),
      nullif(v_res ->> 'commercial_rule_version_id', '')::uuid,
      coalesce(v_pub_payload -> 'lines', '[]'::jsonb),
      coalesce(v_pub_payload -> 'inclusions', '[]'::jsonb),
      coalesce(v_pub_payload -> 'exclusions', '[]'::jsonb),
      coalesce(v_pub_payload -> 'assumptions', '[]'::jsonb),
      v_res ->> 'formula_summary',
      (v_res ->> 'subtotal_minor')::bigint,
      coalesce((v_res ->> 'discount_minor')::bigint, 0),
      coalesce((v_res ->> 'surcharge_minor')::bigint, 0),
      coalesce((v_res ->> 'tax_minor')::bigint, 0),
      (v_res ->> 'total_due_now_minor')::bigint,
      (v_res ->> 'total_due_later_minor')::bigint,
      (v_res ->> 'total_minor')::bigint,
      coalesce((v_res ->> 'requires_quote')::boolean, false),
      v_blocked,
      v_valid_until,
      case when v_staff_details <> '{}'::jsonb then v_staff_details else '{}'::jsonb end,
      v_audience,
      v_staff_only_calc,
      (v_ctx ->> 'uid')::uuid
    )
    returning id into v_calc_id;

    if v_accept_freeze and v_freeze_tt is not null and v_freeze_tid is not null then
      v_freeze_id := (public.pricing_freeze_from_calculation(v_calc_id, v_freeze_tt, v_freeze_tid) ->> 'freeze_id')::uuid;
    end if;
  end if;

  if v_audience = 'customer' then
    return v_pub_payload || jsonb_build_object(
      'calculation_id', v_calc_id,
      'freeze_id', v_freeze_id,
      'audience', 'customer',
      'inputs_hash', v_inputs_hash,
      'scope_hash', v_scope_hash,
      'hash', v_hash,
      'valid_until', v_valid_until,
      'frozen', v_freeze_id is not null
    );
  end if;

  return (v_res - 'staff_only_calc') || jsonb_build_object(
    'calculation_id', v_calc_id,
    'freeze_id', v_freeze_id,
    'audience', 'staff',
    'inputs_hash', v_inputs_hash,
    'scope_hash', v_scope_hash,
    'hash', v_hash,
    'valid_until', v_valid_until,
    'frozen', v_freeze_id is not null
  );
end $$;

revoke all on function public.pricing_calculate(jsonb) from public, anon;
grant execute on function public.pricing_calculate(jsonb) to authenticated, service_role;

-- Explicit customer-safe quote entrypoint (even staff callers receive customer-safe projection)
create or replace function public.pricing_customer_quote(p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res jsonb;
begin
  perform set_config('octopus.pricing_force_customer', 'true', true);
  begin
    v_res := public.pricing_calculate(p_request);
  exception when others then
    perform set_config('octopus.pricing_force_customer', '', true);
    raise;
  end;
  perform set_config('octopus.pricing_force_customer', '', true);
  return v_res;
end $$;

revoke all on function public.pricing_customer_quote(jsonb) from public, anon;
grant execute on function public.pricing_customer_quote(jsonb) to authenticated, service_role;

-- Explicit staff-only quote entrypoint (refuses customers, anon, restricted distributors, or missing AAL2)
create or replace function public.pricing_staff_quote(p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_is_service boolean := (v_jwt_role = 'service_role' and current_user not in ('anon', 'authenticated'));
begin
  if not v_is_service and not (auth.uid() is not null and public.is_staff() and not public.distributor_restricted()) then
    raise exception 'FORBIDDEN: 2FA staff access required';
  end if;
  return public.pricing_calculate(p_request);
end $$;

revoke all on function public.pricing_staff_quote(jsonb) from public, anon;
grant execute on function public.pricing_staff_quote(jsonb) to authenticated, service_role;

-- Freeze an existing calculation into pricing_quote_freezes + pricing_quote_acceptances
create or replace function public.pricing_freeze_from_calculation(
  p_calculation_id uuid,
  p_target_type text,
  p_target_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.pricing_calculations;
  v_ctx jsonb;
  v_is_staff boolean;
  v_existing public.pricing_quote_freezes;
  v_latest public.pricing_quote_acceptances;
  v_freeze_id uuid;
  v_payload jsonb;
  v_snapshot jsonb;
  v_tbl text := 'commercial_rule_versions';
begin
  select * into v_c from public.pricing_calculations where id = p_calculation_id;
  if v_c.id is null then
    raise exception 'NOT_FOUND: calculation missing';
  end if;

  v_ctx := public._pricing_caller_context(v_c.org_id);
  v_is_staff := (v_ctx ->> 'is_staff')::boolean;

  if p_target_id is null or nullif(btrim(coalesce(p_target_type, '')), '') is null then
    raise exception 'INVALID_INPUT: target_type and target_id required';
  end if;

  select * into v_existing
    from public.pricing_quote_freezes f
   where f.target_type = p_target_type and f.target_id = p_target_id;

  if v_existing.id is not null then
    select * into v_latest
      from public.pricing_quote_acceptances a
     where a.freeze_id = v_existing.id
     order by a.revision_no desc
     limit 1;

    if coalesce(v_latest.scope_hash, v_existing.inputs_snapshot ->> '_scope_hash') = v_c.scope_hash then
      return jsonb_build_object(
        'ok', true,
        'freeze_id', v_existing.id,
        'already_frozen', true,
        'scope_changed', false,
        'requires_reacceptance', false,
        'revision_no', coalesce(v_latest.revision_no, 1)
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'SCOPE_CHANGED_REACCEPTANCE_REQUIRED',
      'freeze_id', v_existing.id,
      'already_frozen', true,
      'scope_changed', true,
      'requires_reacceptance', true,
      'previous_scope_hash', coalesce(v_latest.scope_hash, v_existing.inputs_snapshot ->> '_scope_hash'),
      'current_scope_hash', v_c.scope_hash
    );
  end if;

  if jsonb_array_length(v_c.rate_version_refs) > 0 then
    v_tbl := coalesce(v_c.rate_version_refs -> 0 ->> 'table', 'commercial_rule_versions');
  end if;

  v_snapshot := v_c.inputs || jsonb_build_object(
    '_inputs_hash', v_c.inputs_hash,
    '_scope_hash', v_c.scope_hash,
    '_output_hash', v_c.output_hash
  );

  v_payload := jsonb_build_object(
    'ok', not v_c.requires_quote and cardinality(v_c.blocked_reasons) = 0,
    'calc_code', v_c.calc_code,
    'calculation_version', v_c.calculation_version,
    'currency', v_c.currency,
    'fx_rate_id', v_c.fx_rate_id,
    'rate_version_ids', to_jsonb(v_c.rate_version_ids),
    'rate_version_refs', v_c.rate_version_refs,
    'commercial_rule_version_id', v_c.commercial_rule_version_id,
    'lines', v_c.lines,
    'inclusions', v_c.inclusions,
    'exclusions', v_c.exclusions,
    'assumptions', v_c.assumptions,
    'formula_summary', v_c.formula_summary,
    'subtotal_minor', v_c.subtotal_minor,
    'discount_minor', v_c.discount_minor,
    'surcharge_minor', v_c.surcharge_minor,
    'tax_minor', v_c.tax_minor,
    'total_due_now_minor', v_c.total_due_now_minor,
    'total_due_later_minor', v_c.total_due_later_minor,
    'total_minor', v_c.total_minor,
    'requires_quote', v_c.requires_quote,
    'blocked_reasons', to_jsonb(v_c.blocked_reasons),
    'staff_only_details', v_c.staff_only_details,
    'hash', v_c.output_hash
  );

  insert into public.pricing_quote_freezes (
    target_type, target_id, calc_code, calculation_version, calculation_id,
    rate_version_table, rate_version_ids, commercial_rule_version_id, fx_rate_id,
    currency, inputs_snapshot, frozen_payload, frozen_by
  ) values (
    p_target_type, p_target_id, v_c.calc_code, v_c.calculation_version, v_c.id,
    v_tbl, coalesce(v_c.rate_version_ids, '{}'), v_c.commercial_rule_version_id, v_c.fx_rate_id,
    v_c.currency, v_snapshot, v_payload, (v_ctx ->> 'uid')::uuid
  )
  returning id into v_freeze_id;

  insert into public.pricing_quote_acceptances (
    freeze_id, target_type, target_id, revision_no, calculation_id, scope_hash, output_hash, accepted_by
  ) values (
    v_freeze_id, p_target_type, p_target_id, 1, v_c.id, v_c.scope_hash, v_c.output_hash, (v_ctx ->> 'uid')::uuid
  );

  perform public.write_audit(
    'pricing.quote_frozen',
    'pricing_quote_freezes',
    v_freeze_id::text,
    jsonb_build_object(
      'target_type', p_target_type,
      'target_id', p_target_id,
      'calculation_id', v_c.id,
      'scope_hash', v_c.scope_hash
    )
  );

  return jsonb_build_object(
    'ok', true,
    'freeze_id', v_freeze_id,
    'already_frozen', false,
    'scope_changed', false,
    'requires_reacceptance', false,
    'revision_no', 1
  );
end $$;

revoke all on function public.pricing_freeze_from_calculation(uuid, text, uuid) from public, anon;
grant execute on function public.pricing_freeze_from_calculation(uuid, text, uuid) to authenticated, service_role;

-- Explicit re-acceptance after scope changes (appends immutable revision; never mutates original freeze row)
create or replace function public.pricing_reaccept_quote_freeze(
  p_target_type text,
  p_target_id uuid,
  p_calculation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.pricing_calculations;
  v_ctx jsonb;
  v_freeze public.pricing_quote_freezes;
  v_next_rev integer;
  v_acc_id uuid;
begin
  select * into v_c from public.pricing_calculations where id = p_calculation_id;
  if v_c.id is null then
    raise exception 'NOT_FOUND: calculation missing';
  end if;

  v_ctx := public._pricing_caller_context(v_c.org_id);

  select * into v_freeze
    from public.pricing_quote_freezes f
   where f.target_type = p_target_type and f.target_id = p_target_id;
  if v_freeze.id is null then
    raise exception 'NOT_FOUND: quote freeze does not exist';
  end if;

  select coalesce(max(revision_no), 1) + 1 into v_next_rev
    from public.pricing_quote_acceptances a
   where a.freeze_id = v_freeze.id;

  insert into public.pricing_quote_acceptances (
    freeze_id, target_type, target_id, revision_no, calculation_id, scope_hash, output_hash, accepted_by
  ) values (
    v_freeze.id, p_target_type, p_target_id, v_next_rev, v_c.id, v_c.scope_hash, v_c.output_hash, (v_ctx ->> 'uid')::uuid
  )
  returning id into v_acc_id;

  perform public.write_audit(
    'pricing.quote_reaccepted',
    'pricing_quote_acceptances',
    v_acc_id::text,
    jsonb_build_object('freeze_id', v_freeze.id, 'revision_no', v_next_rev, 'calculation_id', v_c.id, 'scope_hash', v_c.scope_hash)
  );

  return jsonb_build_object(
    'ok', true,
    'freeze_id', v_freeze.id,
    'acceptance_id', v_acc_id,
    'revision_no', v_next_rev,
    'calculation_id', v_c.id,
    'scope_hash', v_c.scope_hash
  );
end $$;

revoke all on function public.pricing_reaccept_quote_freeze(text, uuid, uuid) from public, anon;
grant execute on function public.pricing_reaccept_quote_freeze(text, uuid, uuid) to authenticated, service_role;
