-- Reconstitute only the governed freight and quote storage from the staging catalogue.
-- Do not import price lists, staff, grants, overrides or test records.
do $baseline$
begin
  if to_regclass('public.shipping_rate_versions') is not null then
    if exists (select from unnest(array['shipping_rate_versions','shipping_remote_postcodes','shipping_peak_surcharges','insurance_rate_versions','commercial_rule_versions','pricing_calculations','pricing_quote_freezes','pricing_quote_acceptances']) n where to_regclass('public.'||n) is null)
      then raise exception 'Partial pricing installation'; end if;
    return;
  end if;
  perform set_config('search_path','public,pg_catalog',true);
  create type public.pricing_rate_status as enum ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED','FIXED','USAGE','PERCENTAGE','TIERED','PASS_THROUGH','INTERNAL_COST');

CREATE FUNCTION public.pricing_currency_exponent(p_currency text)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_cur text := upper(btrim(coalesce(nullif(btrim(coalesce(p_currency, '')), ''), 'USD')));
begin
  if v_cur !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_CURRENCY: currency must be a 3-letter ISO code (got %)', p_currency;
  end if;
  return case v_cur
    when 'KWD' then 3
    when 'BHD' then 3
    when 'OMR' then 3
    when 'JOD' then 3
    when 'TND' then 3
    when 'JPY' then 0
    when 'KRW' then 0
    when 'VND' then 0
    else 2
  end;
end $function$
;
revoke all on function public.pricing_currency_exponent(text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_convert_weight(p_value numeric, p_from_unit text, p_to_unit text)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
end $function$
;
revoke all on function public.pricing_convert_weight(numeric, text, text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_convert_length(p_value numeric, p_from_unit text, p_to_unit text)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
end $function$
;
revoke all on function public.pricing_convert_length(numeric, text, text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_round_half_up(p_amount numeric)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select case when p_amount is null then null else round(p_amount)::bigint end;
$function$
;
revoke all on function public.pricing_round_half_up(numeric) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_round_half_up(p_amount numeric, p_currency text)
 RETURNS bigint
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
begin
  perform public.pricing_currency_exponent(p_currency);
  if p_amount is null then
    return null;
  end if;
  return round(p_amount)::bigint;
end $function$
;
revoke all on function public.pricing_round_half_up(numeric, text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_apply_bp(p_base_minor bigint, p_rate_bp integer, p_currency text DEFAULT 'USD'::text)
 RETURNS bigint
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
begin
  perform public.pricing_currency_exponent(p_currency);
  if p_base_minor is null or p_rate_bp is null then
    return null;
  end if;
  if p_base_minor < 0 or p_rate_bp < 0 then
    raise exception 'INVALID_RATE_VALUE: base_minor and rate_bp must be non-negative';
  end if;
  return public.pricing_round_half_up((p_base_minor::numeric(24,8) * p_rate_bp::numeric) / 10000.0, p_currency);
end $function$
;
revoke all on function public.pricing_apply_bp(bigint, integer, text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_classify(p_value_minor bigint, p_status pricing_rate_status DEFAULT NULL::pricing_rate_status)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
begin
  if p_value_minor is not null and p_value_minor < 0 then
    raise exception 'INVALID_RATE_VALUE: negative commercial values are rejected (%)', p_value_minor;
  end if;

  return case
    when p_status = 'DISABLED' then 'DISABLED'
    when p_status = 'INCLUDED' then 'INCLUDED'
    when p_status = 'QUOTE_REQUIRED' then 'QUOTE_REQUIRED'
    when p_status = 'INTERNAL_COST' then 'INTERNAL_COST'
    when p_status = 'UNSET' then 'UNSET'
    when p_status in ('TIERED', 'PASS_THROUGH') then
      case when p_value_minor = 0 then 'FREE' else 'CHARGEABLE' end
    else
      case
        when p_value_minor is null then 'UNSET'
        when p_value_minor = 0 then 'FREE'
        else 'CHARGEABLE'
      end
  end;
end $function$
;
revoke all on function public.pricing_classify(bigint, pricing_rate_status) from public,anon,authenticated,service_role;

CREATE FUNCTION public._pricing_is_row_effective(p_status text, p_approved_by uuid, p_effective_from timestamp with time zone, p_effective_to timestamp with time zone, p_as_of timestamp with time zone, p_simulate_scheduled boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select (
    p_status = 'active'
    or (coalesce(p_simulate_scheduled, false) and p_status = 'scheduled' and p_effective_from is not null and p_effective_from <= p_as_of)
  )
  and p_approved_by is not null
  and (p_effective_from is null or p_effective_from <= p_as_of)
  and (p_effective_to is null or p_effective_to > p_as_of);
$function$
;
revoke all on function public._pricing_is_row_effective(text, uuid, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_rate_shape_valid(p_status pricing_rate_status, p_amount_minor bigint, p_rate_bp integer, p_currency text, p_min_amount_minor bigint, p_max_amount_minor bigint, p_published boolean)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select
    (p_amount_minor is null or p_amount_minor >= 0)
    and (p_rate_bp is null or p_rate_bp >= 0)
    and (p_min_amount_minor is null or p_min_amount_minor >= 0)
    and (p_max_amount_minor is null or (p_max_amount_minor >= 0 and (p_min_amount_minor is null or p_max_amount_minor >= p_min_amount_minor)))
    and (
      p_status not in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED')
      or (p_amount_minor is null and p_rate_bp is null and p_min_amount_minor is null and p_max_amount_minor is null)
    )
    and (
      p_status not in ('FIXED', 'USAGE')
      or (p_amount_minor is not null and p_amount_minor >= 0 and nullif(btrim(coalesce(p_currency, '')), '') is not null)
    )
    and (
      p_status <> 'PERCENTAGE'
      or (p_rate_bp is not null and p_rate_bp >= 0)
    )
    and (
      p_status <> 'TIERED'
      or p_amount_minor is null
    )
    and (
      p_status <> 'PASS_THROUGH'
      or (p_amount_minor is null and (p_rate_bp is null or p_rate_bp >= 0))
    )
    and (
      p_status <> 'INTERNAL_COST'
      or coalesce(p_published, false) = false
    );
$function$
;
revoke all on function public.pricing_rate_shape_valid(pricing_rate_status, bigint, integer, text, bigint, bigint, boolean) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_valid_rounding(p_rounding text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select p_rounding = any (array['half_up','ceil_step','floor','exact_intermediate','none']);
$function$
;
revoke all on function public.pricing_valid_rounding(text) from public,anon,authenticated,service_role;

CREATE FUNCTION public.pricing_valid_unit(p_unit text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
$function$
;
revoke all on function public.pricing_valid_unit(text) from public,anon,authenticated,service_role;

CREATE FUNCTION public._pricing_json_hash(p_val jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select encode(sha256(convert_to(coalesce(p_val, '{}'::jsonb)::text, 'UTF8')), 'hex');
$function$
;
revoke all on function public._pricing_json_hash(jsonb) from public,anon,authenticated,service_role;

create table public.commercial_rule_versions (
  id uuid default gen_random_uuid() not null,
  scope_key text default 'default'::text not null,
  version integer not null,
  status text default 'draft'::text not null,
  rate_status pricing_rate_status default 'UNSET'::pricing_rate_status not null,
  currency character(3) default 'USD'::bpchar not null,
  published boolean default false not null,
  effective_from timestamp with time zone,
  effective_timezone text default 'UTC'::text not null,
  superseded_at timestamp with time zone,
  supersedes_version_id uuid,
  rollback_of_version_id uuid,
  note text,
  reject_reason text,
  proposed_by uuid not null,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_kind text,
  override_reason text,
  published_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  sourcing_commission_bp integer,
  sourcing_commission_flat_minor bigint,
  sourcing_commission_mode text,
  default_catalog_markup_bp integer,
  pool_markup_bp integer,
  pool_min_margin_bp integer,
  pool_deposit_bp integer,
  pool_pledge_expiry_minutes integer,
  pool_default_free_storage_days integer,
  tk_am_waiver_threshold_minor bigint,
  tk_deposit_bp integer,
  tk_approval_multiplier numeric(10,4),
  tk_interest_threshold_minor bigint,
  shipping_b2b_markup_bp integer,
  shipping_tk_markup_bp integer,
  shipping_3pl_markup_bp integer,
  ds_shipping_markup_bp integer,
  ds_markup_bp integer,
  ds_min_margin_bp integer,
  ds_handling_days integer,
  fx_spread_bp integer,
  wallet_min_topup_minor bigint,
  wallet_max_topup_minor bigint,
  wallet_auto_release_days integer,
  escrow_auto_release_days integer,
  late_fee_enabled boolean default false not null,
  late_fee_bp integer,
  late_fee_grace_days integer,
  pay_later_grace_days integer,
  approval_threshold_minor bigint,
  approval_threshold_currency character(3),
  internal_cost_only_note text,
  effective_to timestamp with time zone,
  unit text default 'unset'::text not null,
  rounding_code text default 'half_up'::text not null,
  accounting_code text,
  customer_visible boolean default false not null,
  sourcing_min_margin_bp integer,
  rfq_expiry_days integer,
  quote_validity_days integer,
  sourcing_deposit_bp integer,
  catalog_max_markup_bp integer,
  refund_approval_threshold_minor bigint,
  rfq_trial_allowance_lifetime integer,
  pool_min_pledge_default integer,
  pool_max_buyers_default integer,
  pool_balance_window_hours integer,
  pp_abandonment_days integer,
  tk_deposit_custom_bp integer,
  tk_free_drawing_allowance integer,
  tk_extra_drawing_bp integer,
  tk_passport_retention_days integer,
  tk_trip_max_days integer,
  tk_trip_max_travellers integer,
  tk_trip_max_pickups integer,
  tk_fee_cap_minor bigint,
  orders_claim_window_days integer,
  ds_claim_window_days integer,
  ds_lost_after_days integer,
  ds_reweigh_dispute_days integer,
  ds_supplier_price_auto_bp integer,
  ds_supplier_price_30d_bp integer,
  wallet_topup_fee_bp integer,
  wallet_topup_fee_fixed_minor bigint,
  wallet_withdrawal_min_minor bigint,
  wallet_withdrawal_fee_bp integer,
  wallet_withdrawal_fee_fixed_minor bigint,
  payment_protection_fee_bp integer,
  payment_protection_fee_fixed_minor bigint,
  shipping_freight_markup_type text,
  shipping_b2b_markup_fixed_minor bigint,
  shipping_tk_markup_fixed_minor bigint,
  shipping_3pl_markup_fixed_minor bigint,
  ds_shipping_markup_fixed_minor bigint,
  subscription_proration_rule text,
  subscription_downgrade_rule text,
  allowance_rollover_enabled boolean,
  allowance_rollover_cap integer,
  pool_rollover_rule text,
  rfq_fee_refund_rule text,
  service_fee_refund_rule text,
  subscription_refund_rule text,
  disputed_rules_status text,
  constraint commercial_rule_versions_allowance_rollover_cap_check CHECK (((allowance_rollover_cap IS NULL) OR (allowance_rollover_cap >= 0))),
  constraint commercial_rule_versions_approval_kind_check CHECK (((approval_kind IS NULL) OR (approval_kind = ANY (ARRAY['second_person'::text, 'owner_override'::text, 'rollback_restore'::text])))),
  constraint commercial_rule_versions_approval_threshold_currency_check CHECK (((approval_threshold_currency IS NULL) OR (approval_threshold_currency ~ '^[A-Z]{3}$'::text))),
  constraint commercial_rule_versions_approval_threshold_minor_check CHECK (((approval_threshold_minor IS NULL) OR (approval_threshold_minor >= 0))),
  constraint commercial_rule_versions_catalog_max_markup_check CHECK (((catalog_max_markup_bp IS NULL) OR (catalog_max_markup_bp >= 0))),
  constraint commercial_rule_versions_check CHECK (((wallet_max_topup_minor IS NULL) OR ((wallet_max_topup_minor >= 0) AND ((wallet_min_topup_minor IS NULL) OR (wallet_max_topup_minor >= wallet_min_topup_minor))))),
  constraint commercial_rule_versions_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint commercial_rule_versions_default_catalog_markup_bp_check CHECK (((default_catalog_markup_bp IS NULL) OR (default_catalog_markup_bp >= 0))),
  constraint commercial_rule_versions_disputed_rules_status_check CHECK (((disputed_rules_status IS NULL) OR (disputed_rules_status = ANY (ARRAY['pending_approval'::text, 'approved'::text, 'off'::text])))),
  constraint commercial_rule_versions_ds_claim_days_check CHECK (((ds_claim_window_days IS NULL) OR (ds_claim_window_days >= 0))),
  constraint commercial_rule_versions_ds_handling_days_check CHECK (((ds_handling_days IS NULL) OR (ds_handling_days >= 0))),
  constraint commercial_rule_versions_ds_lost_days_check CHECK (((ds_lost_after_days IS NULL) OR (ds_lost_after_days >= 0))),
  constraint commercial_rule_versions_ds_markup_bp_check CHECK (((ds_markup_bp IS NULL) OR (ds_markup_bp >= 0))),
  constraint commercial_rule_versions_ds_min_margin_bp_check CHECK (((ds_min_margin_bp IS NULL) OR (ds_min_margin_bp >= 0))),
  constraint commercial_rule_versions_ds_reweigh_days_check CHECK (((ds_reweigh_dispute_days IS NULL) OR (ds_reweigh_dispute_days >= 0))),
  constraint commercial_rule_versions_ds_ship_fix_check CHECK (((ds_shipping_markup_fixed_minor IS NULL) OR (ds_shipping_markup_fixed_minor >= 0))),
  constraint commercial_rule_versions_ds_shipping_markup_bp_check CHECK (((ds_shipping_markup_bp IS NULL) OR (ds_shipping_markup_bp >= 0))),
  constraint commercial_rule_versions_ds_sup_30d_bp_check CHECK (((ds_supplier_price_30d_bp IS NULL) OR (ds_supplier_price_30d_bp >= 0))),
  constraint commercial_rule_versions_ds_sup_auto_bp_check CHECK (((ds_supplier_price_auto_bp IS NULL) OR (ds_supplier_price_auto_bp >= 0))),
  constraint commercial_rule_versions_effective_window_check CHECK (((effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to > effective_from))),
  constraint commercial_rule_versions_escrow_auto_release_days_check CHECK (((escrow_auto_release_days IS NULL) OR (escrow_auto_release_days >= 0))),
  constraint commercial_rule_versions_fx_spread_bp_check CHECK (((fx_spread_bp IS NULL) OR (fx_spread_bp >= 0))),
  constraint commercial_rule_versions_internal_invisible CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR (customer_visible = false))),
  constraint commercial_rule_versions_internal_unpublishable CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR (published = false))),
  constraint commercial_rule_versions_late_fee_bp_check CHECK (((late_fee_bp IS NULL) OR (late_fee_bp >= 0))),
  constraint commercial_rule_versions_late_fee_grace_days_check CHECK (((late_fee_grace_days IS NULL) OR (late_fee_grace_days >= 0))),
  constraint commercial_rule_versions_orders_claim_days_check CHECK (((orders_claim_window_days IS NULL) OR (orders_claim_window_days >= 0))),
  constraint commercial_rule_versions_override_reason_check CHECK (((override_reason IS NULL) OR ((length(btrim(override_reason)) >= 10) AND (length(btrim(override_reason)) <= 1000)))),
  constraint commercial_rule_versions_override_shape CHECK (((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) = (override_reason IS NOT NULL))),
  constraint commercial_rule_versions_pay_later_grace_days_check CHECK (((pay_later_grace_days IS NULL) OR (pay_later_grace_days >= 0))),
  constraint commercial_rule_versions_pkey PRIMARY KEY (id),
  constraint commercial_rule_versions_pool_balance_hrs_check CHECK (((pool_balance_window_hours IS NULL) OR (pool_balance_window_hours >= 1))),
  constraint commercial_rule_versions_pool_default_free_storage_days_check CHECK (((pool_default_free_storage_days IS NULL) OR (pool_default_free_storage_days >= 0))),
  constraint commercial_rule_versions_pool_deposit_bp_check CHECK (((pool_deposit_bp IS NULL) OR ((pool_deposit_bp >= 0) AND (pool_deposit_bp <= 10000)))),
  constraint commercial_rule_versions_pool_markup_bp_check CHECK (((pool_markup_bp IS NULL) OR (pool_markup_bp >= 0))),
  constraint commercial_rule_versions_pool_max_buyers_check CHECK (((pool_max_buyers_default IS NULL) OR (pool_max_buyers_default >= 1))),
  constraint commercial_rule_versions_pool_min_margin_bp_check CHECK (((pool_min_margin_bp IS NULL) OR (pool_min_margin_bp >= 0))),
  constraint commercial_rule_versions_pool_min_pledge_check CHECK (((pool_min_pledge_default IS NULL) OR (pool_min_pledge_default >= 1))),
  constraint commercial_rule_versions_pool_pledge_expiry_minutes_check CHECK (((pool_pledge_expiry_minutes IS NULL) OR (pool_pledge_expiry_minutes >= 0))),
  constraint commercial_rule_versions_pool_rollover_rule_check CHECK (((pool_rollover_rule IS NULL) OR (pool_rollover_rule = ANY (ARRAY['off'::text, 'auto_successor'::text, 'manual_opt_in'::text])))),
  constraint commercial_rule_versions_pp_abandon_days_check CHECK (((pp_abandonment_days IS NULL) OR (pp_abandonment_days >= 0))),
  constraint commercial_rule_versions_pp_fee_bp_check CHECK (((payment_protection_fee_bp IS NULL) OR ((payment_protection_fee_bp >= 0) AND (payment_protection_fee_bp <= 10000)))),
  constraint commercial_rule_versions_pp_fee_fix_check CHECK (((payment_protection_fee_fixed_minor IS NULL) OR (payment_protection_fee_fixed_minor >= 0))),
  constraint commercial_rule_versions_quote_validity_days_check CHECK (((quote_validity_days IS NULL) OR (quote_validity_days >= 1))),
  constraint commercial_rule_versions_refund_appr_thresh_check CHECK (((refund_approval_threshold_minor IS NULL) OR (refund_approval_threshold_minor >= 0))),
  constraint commercial_rule_versions_rfq_expiry_days_check CHECK (((rfq_expiry_days IS NULL) OR (rfq_expiry_days >= 1))),
  constraint commercial_rule_versions_rfq_fee_refund_rule_check CHECK (((rfq_fee_refund_rule IS NULL) OR (rfq_fee_refund_rule = ANY (ARRAY['off'::text, 'octopus_cancel_only'::text, 'always'::text, 'never'::text])))),
  constraint commercial_rule_versions_rfq_trial_life_check CHECK (((rfq_trial_allowance_lifetime IS NULL) OR (rfq_trial_allowance_lifetime >= 0))),
  constraint commercial_rule_versions_accounting_code_check CHECK (((accounting_code IS NULL) OR (accounting_code ~ '^[a-z0-9_:]+$'::text))),
  constraint commercial_rule_versions_rounding_check CHECK (pricing_valid_rounding(rounding_code)),
  constraint commercial_rule_versions_scope_ver_uniq UNIQUE (scope_key, version),
  constraint commercial_rule_versions_service_fee_refund_rule_check CHECK (((service_fee_refund_rule IS NULL) OR (service_fee_refund_rule = ANY (ARRAY['off'::text, 'before_start_only'::text, 'octopus_cancel_only'::text, 'never'::text])))),
  constraint commercial_rule_versions_ship_3pl_fix_check CHECK (((shipping_3pl_markup_fixed_minor IS NULL) OR (shipping_3pl_markup_fixed_minor >= 0))),
  constraint commercial_rule_versions_ship_b2b_fix_check CHECK (((shipping_b2b_markup_fixed_minor IS NULL) OR (shipping_b2b_markup_fixed_minor >= 0))),
  constraint commercial_rule_versions_ship_markup_type_check CHECK (((shipping_freight_markup_type IS NULL) OR (shipping_freight_markup_type = ANY (ARRAY['percentage'::text, 'fixed'::text])))),
  constraint commercial_rule_versions_ship_tk_fix_check CHECK (((shipping_tk_markup_fixed_minor IS NULL) OR (shipping_tk_markup_fixed_minor >= 0))),
  constraint commercial_rule_versions_shipping_3pl_markup_bp_check CHECK (((shipping_3pl_markup_bp IS NULL) OR (shipping_3pl_markup_bp >= 0))),
  constraint commercial_rule_versions_shipping_b2b_markup_bp_check CHECK (((shipping_b2b_markup_bp IS NULL) OR (shipping_b2b_markup_bp >= 0))),
  constraint commercial_rule_versions_shipping_tk_markup_bp_check CHECK (((shipping_tk_markup_bp IS NULL) OR (shipping_tk_markup_bp >= 0))),
  constraint commercial_rule_versions_sourcing_commission_bp_check CHECK (((sourcing_commission_bp IS NULL) OR (sourcing_commission_bp >= 0))),
  constraint commercial_rule_versions_sourcing_commission_flat_minor_check CHECK (((sourcing_commission_flat_minor IS NULL) OR (sourcing_commission_flat_minor >= 0))),
  constraint commercial_rule_versions_sourcing_commission_mode_check CHECK (((sourcing_commission_mode IS NULL) OR (sourcing_commission_mode = ANY (ARRAY['bp'::text, 'flat'::text, 'max_of'::text, 'sum'::text])))),
  constraint commercial_rule_versions_sourcing_deposit_bp_check CHECK (((sourcing_deposit_bp IS NULL) OR ((sourcing_deposit_bp >= 0) AND (sourcing_deposit_bp <= 10000)))),
  constraint commercial_rule_versions_sourcing_min_margin_check CHECK (((sourcing_min_margin_bp IS NULL) OR (sourcing_min_margin_bp >= 0))),
  constraint commercial_rule_versions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'scheduled'::text, 'active'::text, 'superseded'::text, 'rejected'::text, 'withdrawn'::text, 'cancelled'::text]))),
  constraint commercial_rule_versions_subscription_downgrade_rule_check CHECK (((subscription_downgrade_rule IS NULL) OR (subscription_downgrade_rule = ANY (ARRAY['off'::text, 'end_of_period'::text, 'immediate_prorate'::text])))),
  constraint commercial_rule_versions_subscription_proration_rule_check CHECK (((subscription_proration_rule IS NULL) OR (subscription_proration_rule = ANY (ARRAY['off'::text, 'pro_rata_half_up'::text, 'next_cycle'::text, 'none'::text])))),
  constraint commercial_rule_versions_subscription_refund_rule_check CHECK (((subscription_refund_rule IS NULL) OR (subscription_refund_rule = ANY (ARRAY['off'::text, 'prorated'::text, 'unused_full_days'::text, 'non_refundable'::text])))),
  constraint commercial_rule_versions_tk_am_waiver_threshold_minor_check CHECK (((tk_am_waiver_threshold_minor IS NULL) OR (tk_am_waiver_threshold_minor >= 0))),
  constraint commercial_rule_versions_tk_approval_multiplier_check CHECK (((tk_approval_multiplier IS NULL) OR (tk_approval_multiplier >= (0)::numeric))),
  constraint commercial_rule_versions_tk_deposit_bp_check CHECK (((tk_deposit_bp IS NULL) OR ((tk_deposit_bp >= 0) AND (tk_deposit_bp <= 10000)))),
  constraint commercial_rule_versions_tk_deposit_custom_check CHECK (((tk_deposit_custom_bp IS NULL) OR ((tk_deposit_custom_bp >= 0) AND (tk_deposit_custom_bp <= 10000)))),
  constraint commercial_rule_versions_tk_extra_draw_bp_check CHECK (((tk_extra_drawing_bp IS NULL) OR (tk_extra_drawing_bp >= 0))),
  constraint commercial_rule_versions_tk_fee_cap_check CHECK (((tk_fee_cap_minor IS NULL) OR (tk_fee_cap_minor >= 0))),
  constraint commercial_rule_versions_tk_free_drawings_check CHECK (((tk_free_drawing_allowance IS NULL) OR (tk_free_drawing_allowance >= 0))),
  constraint commercial_rule_versions_tk_interest_threshold_minor_check CHECK (((tk_interest_threshold_minor IS NULL) OR (tk_interest_threshold_minor >= 0))),
  constraint commercial_rule_versions_tk_passport_days_check CHECK (((tk_passport_retention_days IS NULL) OR (tk_passport_retention_days >= 1))),
  constraint commercial_rule_versions_tk_trip_max_days_check CHECK (((tk_trip_max_days IS NULL) OR (tk_trip_max_days >= 1))),
  constraint commercial_rule_versions_tk_trip_max_pick_check CHECK (((tk_trip_max_pickups IS NULL) OR (tk_trip_max_pickups >= 1))),
  constraint commercial_rule_versions_tk_trip_max_trav_check CHECK (((tk_trip_max_travellers IS NULL) OR (tk_trip_max_travellers >= 1))),
  constraint commercial_rule_versions_two_person CHECK (((approved_by IS NULL) OR (approved_by <> proposed_by) OR ((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) AND (override_reason IS NOT NULL)))),
  constraint commercial_rule_versions_unit_check CHECK (pricing_valid_unit(unit)),
  constraint commercial_rule_versions_version_check CHECK ((version > 0)),
  constraint commercial_rule_versions_wallet_auto_release_days_check CHECK (((wallet_auto_release_days IS NULL) OR (wallet_auto_release_days >= 0))),
  constraint commercial_rule_versions_wallet_min_topup_minor_check CHECK (((wallet_min_topup_minor IS NULL) OR (wallet_min_topup_minor >= 0))),
  constraint commercial_rule_versions_wallet_topup_bp_check CHECK (((wallet_topup_fee_bp IS NULL) OR (wallet_topup_fee_bp >= 0))),
  constraint commercial_rule_versions_wallet_topup_fix_check CHECK (((wallet_topup_fee_fixed_minor IS NULL) OR (wallet_topup_fee_fixed_minor >= 0))),
  constraint commercial_rule_versions_wallet_wd_bp_check CHECK (((wallet_withdrawal_fee_bp IS NULL) OR (wallet_withdrawal_fee_bp >= 0))),
  constraint commercial_rule_versions_wallet_wd_fix_check CHECK (((wallet_withdrawal_fee_fixed_minor IS NULL) OR (wallet_withdrawal_fee_fixed_minor >= 0))),
  constraint commercial_rule_versions_wallet_wd_min_check CHECK (((wallet_withdrawal_min_minor IS NULL) OR (wallet_withdrawal_min_minor >= 0)))
);
alter table public.commercial_rule_versions enable row level security;
revoke all on public.commercial_rule_versions from public,anon,authenticated,service_role;

create table public.insurance_rate_versions (
  id uuid default gen_random_uuid() not null,
  scope_key text default 'default'::text not null,
  version integer not null,
  status text default 'draft'::text not null,
  rate_status pricing_rate_status default 'UNSET'::pricing_rate_status not null,
  currency character(3) default 'USD'::bpchar not null,
  unit text default 'percentage_bp'::text not null,
  rounding_code text default 'half_up'::text not null,
  accounting_code text,
  customer_visible boolean default false not null,
  published boolean default false not null,
  effective_from timestamp with time zone,
  effective_to timestamp with time zone,
  effective_timezone text default 'UTC'::text not null,
  superseded_at timestamp with time zone,
  supersedes_version_id uuid,
  rollback_of_version_id uuid,
  note text,
  reject_reason text,
  proposed_by uuid not null,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_kind text,
  override_reason text,
  published_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  insurance_scope text default 'all'::text not null,
  country character(2),
  freight_mode text,
  underwriter_code text,
  amount_minor bigint,
  rate_bp integer,
  min_amount_minor bigint,
  max_amount_minor bigint,
  min_premium_minor bigint,
  max_coverage_minor bigint,
  deductible_bp integer,
  constraint insurance_rate_versions_accounting_code_check CHECK (((accounting_code IS NULL) OR (accounting_code ~ '^[a-z0-9_:]+$'::text))),
  constraint insurance_rate_versions_amount_minor_check CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  constraint insurance_rate_versions_approval_kind_check CHECK (((approval_kind IS NULL) OR (approval_kind = ANY (ARRAY['second_person'::text, 'owner_override'::text, 'rollback_restore'::text])))),
  constraint insurance_rate_versions_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
  constraint insurance_rate_versions_coverage_bounds CHECK (((min_premium_minor IS NULL) OR (max_coverage_minor IS NULL) OR (max_coverage_minor >= min_premium_minor))),
  constraint insurance_rate_versions_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint insurance_rate_versions_deductible_bp_check CHECK (((deductible_bp IS NULL) OR ((deductible_bp >= 0) AND (deductible_bp <= 10000)))),
  constraint insurance_rate_versions_effective_window CHECK (((effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to > effective_from))),
  constraint insurance_rate_versions_freight_mode_check CHECK (((freight_mode IS NULL) OR (freight_mode = ANY (ARRAY['parcel'::text, 'air_freight'::text, 'sea_fcl'::text, 'sea_lcl'::text, 'express_courier'::text, 'rail'::text, 'truck'::text])))),
  constraint insurance_rate_versions_insurance_scope_check CHECK ((insurance_scope = ANY (ARRAY['all'::text, 'dropship'::text, 'b2b_sourcing'::text, 'turnkey'::text, '3pl'::text, 'freight'::text]))),
  constraint insurance_rate_versions_internal_unpub CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR ((published = false) AND (customer_visible = false)))),
  constraint insurance_rate_versions_max_amount_minor_check CHECK (((max_amount_minor IS NULL) OR (max_amount_minor >= 0))),
  constraint insurance_rate_versions_max_coverage_minor_check CHECK (((max_coverage_minor IS NULL) OR (max_coverage_minor >= 0))),
  constraint insurance_rate_versions_min_amount_minor_check CHECK (((min_amount_minor IS NULL) OR (min_amount_minor >= 0))),
  constraint insurance_rate_versions_min_premium_minor_check CHECK (((min_premium_minor IS NULL) OR (min_premium_minor >= 0))),
  constraint insurance_rate_versions_override_reason_check CHECK (((override_reason IS NULL) OR ((length(btrim(override_reason)) >= 10) AND (length(btrim(override_reason)) <= 1000)))),
  constraint insurance_rate_versions_override_shape CHECK (((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) = (override_reason IS NOT NULL))),
  constraint insurance_rate_versions_pkey PRIMARY KEY (id),
  constraint insurance_rate_versions_rate_bp_check CHECK (((rate_bp IS NULL) OR ((rate_bp >= 0) AND (rate_bp <= 10000)))),
  constraint insurance_rate_versions_rounding_code_check CHECK (pricing_valid_rounding(rounding_code)),
  constraint insurance_rate_versions_scope_ver_uniq UNIQUE (scope_key, version),
  constraint insurance_rate_versions_shape CHECK (pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, (currency)::text, min_amount_minor, max_amount_minor, published)),
  constraint insurance_rate_versions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'scheduled'::text, 'active'::text, 'superseded'::text, 'rejected'::text, 'withdrawn'::text, 'cancelled'::text]))),
  constraint insurance_rate_versions_two_person CHECK (((approved_by IS NULL) OR (approved_by <> proposed_by) OR ((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) AND (override_reason IS NOT NULL)))),
  constraint insurance_rate_versions_unit_check CHECK (pricing_valid_unit(unit)),
  constraint insurance_rate_versions_version_check CHECK ((version > 0))
);
alter table public.insurance_rate_versions enable row level security;
revoke all on public.insurance_rate_versions from public,anon,authenticated,service_role;

create table public.pricing_calculations (
  id uuid default gen_random_uuid() not null,
  org_id uuid,
  calc_code text not null,
  calculation_version integer default 1 not null,
  inputs jsonb default '{}'::jsonb not null,
  inputs_hash text not null,
  scope_hash text not null,
  output_hash text not null,
  currency character(3) default 'USD'::bpchar not null,
  fx_rate_id uuid,
  rate_version_ids uuid[] default '{}'::uuid[] not null,
  rate_version_refs jsonb default '[]'::jsonb not null,
  commercial_rule_version_id uuid,
  lines jsonb default '[]'::jsonb not null,
  inclusions jsonb default '[]'::jsonb not null,
  exclusions jsonb default '[]'::jsonb not null,
  assumptions jsonb default '[]'::jsonb not null,
  formula_summary text,
  subtotal_minor bigint,
  discount_minor bigint default 0 not null,
  surcharge_minor bigint default 0 not null,
  tax_minor bigint default 0 not null,
  total_due_now_minor bigint,
  total_due_later_minor bigint,
  total_minor bigint,
  requires_quote boolean default false not null,
  blocked_reasons text[] default '{}'::text[] not null,
  valid_until timestamp with time zone,
  staff_only_details jsonb default '{}'::jsonb not null,
  caller_audience text default 'customer'::text not null,
  staff_only_calc boolean default false not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint pricing_calculations_calc_code_check CHECK ((btrim(calc_code) <> ''::text)),
  constraint pricing_calculations_calculation_version_check CHECK ((calculation_version > 0)),
  constraint pricing_calculations_caller_audience_check CHECK ((caller_audience = ANY (ARRAY['customer'::text, 'staff'::text]))),
  constraint pricing_calculations_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint pricing_calculations_discount_minor_check CHECK ((discount_minor >= 0)),
  constraint pricing_calculations_inputs_hash_check CHECK ((btrim(inputs_hash) <> ''::text)),
  constraint pricing_calculations_output_hash_check CHECK ((btrim(output_hash) <> ''::text)),
  constraint pricing_calculations_pkey PRIMARY KEY (id),
  constraint pricing_calculations_scope_hash_check CHECK ((btrim(scope_hash) <> ''::text)),
  constraint pricing_calculations_subtotal_minor_check CHECK (((subtotal_minor IS NULL) OR (subtotal_minor >= 0))),
  constraint pricing_calculations_surcharge_minor_check CHECK ((surcharge_minor >= 0)),
  constraint pricing_calculations_tax_minor_check CHECK ((tax_minor >= 0)),
  constraint pricing_calculations_total_due_later_minor_check CHECK (((total_due_later_minor IS NULL) OR (total_due_later_minor >= 0))),
  constraint pricing_calculations_total_due_now_minor_check CHECK (((total_due_now_minor IS NULL) OR (total_due_now_minor >= 0))),
  constraint pricing_calculations_total_minor_check CHECK (((total_minor IS NULL) OR (total_minor >= 0)))
);
alter table public.pricing_calculations enable row level security;
revoke all on public.pricing_calculations from public,anon,authenticated,service_role;

create table public.pricing_quote_acceptances (
  id uuid default gen_random_uuid() not null,
  freeze_id uuid not null,
  target_type text not null,
  target_id uuid not null,
  revision_no integer not null,
  calculation_id uuid not null,
  scope_hash text not null,
  output_hash text not null,
  accepted_by uuid,
  accepted_at timestamp with time zone default now() not null,
  constraint pricing_quote_acceptances_output_hash_check CHECK ((btrim(output_hash) <> ''::text)),
  constraint pricing_quote_acceptances_pkey PRIMARY KEY (id),
  constraint pricing_quote_acceptances_revision_no_check CHECK ((revision_no > 0)),
  constraint pricing_quote_acceptances_scope_hash_check CHECK ((btrim(scope_hash) <> ''::text)),
  constraint pricing_quote_acceptances_uniq UNIQUE (target_type, target_id, revision_no)
);
alter table public.pricing_quote_acceptances enable row level security;
revoke all on public.pricing_quote_acceptances from public,anon,authenticated,service_role;

create table public.pricing_quote_freezes (
  id uuid default gen_random_uuid() not null,
  target_type text not null,
  target_id uuid not null,
  calc_code text not null,
  calculation_version integer default 1 not null,
  calculation_id uuid,
  rate_version_table text default 'commercial_rule_versions'::text not null,
  rate_version_ids uuid[] default '{}'::uuid[] not null,
  commercial_rule_version_id uuid,
  fx_rate_id uuid,
  currency character(3) default 'USD'::bpchar not null,
  inputs_snapshot jsonb default '{}'::jsonb not null,
  frozen_payload jsonb default '{}'::jsonb not null,
  frozen_by uuid,
  frozen_at timestamp with time zone default now() not null,
  constraint pricing_quote_freezes_calculation_version_check CHECK ((calculation_version > 0)),
  constraint pricing_quote_freezes_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint pricing_quote_freezes_pkey PRIMARY KEY (id),
  constraint pricing_quote_freezes_target_type_check CHECK ((target_type = ANY (ARRAY['quote'::text, 'order'::text, 'store_order'::text, 'brand_quote'::text, 'tk_quote'::text, 'pool'::text, 'proforma'::text, 'invoice'::text, 'service_request'::text, 'rfq'::text]))),
  constraint pricing_quote_freezes_target_uniq UNIQUE (target_type, target_id)
);
alter table public.pricing_quote_freezes enable row level security;
revoke all on public.pricing_quote_freezes from public,anon,authenticated,service_role;

create table public.shipping_peak_surcharges (
  id uuid default gen_random_uuid() not null,
  scope_key text default 'default'::text not null,
  version integer not null,
  status text default 'draft'::text not null,
  rate_status pricing_rate_status default 'UNSET'::pricing_rate_status not null,
  currency character(3) default 'USD'::bpchar not null,
  unit text default 'per_kg'::text not null,
  rounding_code text default 'half_up'::text not null,
  accounting_code text,
  customer_visible boolean default false not null,
  published boolean default false not null,
  effective_from timestamp with time zone,
  effective_to timestamp with time zone,
  effective_timezone text default 'UTC'::text not null,
  superseded_at timestamp with time zone,
  supersedes_version_id uuid,
  rollback_of_version_id uuid,
  note text,
  reject_reason text,
  proposed_by uuid not null,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_kind text,
  override_reason text,
  published_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  season_code text,
  division_code text,
  country character(2),
  method text,
  freight_mode text,
  carrier_code text,
  notice_title text,
  notice_message text,
  amount_minor bigint,
  rate_bp integer,
  min_amount_minor bigint,
  max_amount_minor bigint,
  constraint shipping_peak_surcharges_accounting_code_check CHECK (((accounting_code IS NULL) OR (accounting_code ~ '^[a-z0-9_:]+$'::text))),
  constraint shipping_peak_surcharges_amount_minor_check CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  constraint shipping_peak_surcharges_approval_kind_check CHECK (((approval_kind IS NULL) OR (approval_kind = ANY (ARRAY['second_person'::text, 'owner_override'::text, 'rollback_restore'::text])))),
  constraint shipping_peak_surcharges_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
  constraint shipping_peak_surcharges_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint shipping_peak_surcharges_division_code_check CHECK (((division_code IS NULL) OR (division_code = ANY (ARRAY['ALL'::text, 'DS'::text, 'SRC'::text, 'TK'::text, '3PL'::text, 'SHIP'::text])))),
  constraint shipping_peak_surcharges_effective_window CHECK (((effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to > effective_from))),
  constraint shipping_peak_surcharges_freight_mode_check CHECK (((freight_mode IS NULL) OR (freight_mode = ANY (ARRAY['parcel'::text, 'air_freight'::text, 'sea_fcl'::text, 'sea_lcl'::text, 'express_courier'::text, 'rail'::text, 'truck'::text])))),
  constraint shipping_peak_surcharges_internal_unpub CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR ((published = false) AND (customer_visible = false)))),
  constraint shipping_peak_surcharges_max_amount_minor_check CHECK (((max_amount_minor IS NULL) OR (max_amount_minor >= 0))),
  constraint shipping_peak_surcharges_method_check CHECK (((method IS NULL) OR (method = ANY (ARRAY['economy'::text, 'standard'::text, 'express'::text])))),
  constraint shipping_peak_surcharges_min_amount_minor_check CHECK (((min_amount_minor IS NULL) OR (min_amount_minor >= 0))),
  constraint shipping_peak_surcharges_override_reason_check CHECK (((override_reason IS NULL) OR ((length(btrim(override_reason)) >= 10) AND (length(btrim(override_reason)) <= 1000)))),
  constraint shipping_peak_surcharges_override_shape CHECK (((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) = (override_reason IS NOT NULL))),
  constraint shipping_peak_surcharges_pkey PRIMARY KEY (id),
  constraint shipping_peak_surcharges_rate_bp_check CHECK (((rate_bp IS NULL) OR (rate_bp >= 0))),
  constraint shipping_peak_surcharges_rounding_code_check CHECK (pricing_valid_rounding(rounding_code)),
  constraint shipping_peak_surcharges_scope_ver_uniq UNIQUE (scope_key, version),
  constraint shipping_peak_surcharges_shape CHECK (pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, (currency)::text, min_amount_minor, max_amount_minor, published)),
  constraint shipping_peak_surcharges_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'scheduled'::text, 'active'::text, 'superseded'::text, 'rejected'::text, 'withdrawn'::text, 'cancelled'::text]))),
  constraint shipping_peak_surcharges_two_person CHECK (((approved_by IS NULL) OR (approved_by <> proposed_by) OR ((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) AND (override_reason IS NOT NULL)))),
  constraint shipping_peak_surcharges_unit_check CHECK (pricing_valid_unit(unit)),
  constraint shipping_peak_surcharges_version_check CHECK ((version > 0))
);
alter table public.shipping_peak_surcharges enable row level security;
revoke all on public.shipping_peak_surcharges from public,anon,authenticated,service_role;

create table public.shipping_rate_versions (
  id uuid default gen_random_uuid() not null,
  scope_key text default 'default'::text not null,
  version integer not null,
  status text default 'draft'::text not null,
  rate_status pricing_rate_status default 'UNSET'::pricing_rate_status not null,
  currency character(3) default 'USD'::bpchar not null,
  unit text default 'per_step_g'::text not null,
  rounding_code text default 'ceil_step'::text not null,
  accounting_code text,
  customer_visible boolean default false not null,
  published boolean default false not null,
  effective_from timestamp with time zone,
  effective_to timestamp with time zone,
  effective_timezone text default 'UTC'::text not null,
  superseded_at timestamp with time zone,
  supersedes_version_id uuid,
  rollback_of_version_id uuid,
  note text,
  reject_reason text,
  proposed_by uuid not null,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_kind text,
  override_reason text,
  published_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  division_code text,
  freight_mode text,
  method text,
  country character(2),
  carrier_code text,
  carrier_service_code text,
  warehouse_code text,
  amount_minor bigint,
  rate_bp integer,
  min_amount_minor bigint,
  max_amount_minor bigint,
  per_step_minor bigint,
  step_g integer,
  max_weight_g integer,
  volumetric_divisor numeric(10,2),
  freight_markup_type text,
  freight_markup_bp integer,
  freight_markup_fixed_minor bigint,
  fuel_surcharge_bp integer,
  remote_area_fee_minor bigint,
  dg_surcharge_minor bigint,
  oversize_surcharge_minor bigint,
  signature_fee_minor bigint,
  days_min integer,
  days_max integer,
  constraint shipping_rate_versions_accounting_code_check CHECK (((accounting_code IS NULL) OR (accounting_code ~ '^[a-z0-9_:]+$'::text))),
  constraint shipping_rate_versions_amount_minor_check CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  constraint shipping_rate_versions_approval_kind_check CHECK (((approval_kind IS NULL) OR (approval_kind = ANY (ARRAY['second_person'::text, 'owner_override'::text, 'rollback_restore'::text])))),
  constraint shipping_rate_versions_check CHECK (((days_max IS NULL) OR ((days_min IS NOT NULL) AND (days_max >= days_min)))),
  constraint shipping_rate_versions_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
  constraint shipping_rate_versions_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
  constraint shipping_rate_versions_days_min_check CHECK (((days_min IS NULL) OR (days_min > 0))),
  constraint shipping_rate_versions_dg_surcharge_minor_check CHECK (((dg_surcharge_minor IS NULL) OR (dg_surcharge_minor >= 0))),
  constraint shipping_rate_versions_division_code_check CHECK (((division_code IS NULL) OR (division_code = ANY (ARRAY['ALL'::text, 'DS'::text, 'SRC'::text, 'TK'::text, '3PL'::text, 'SHIP'::text])))),
  constraint shipping_rate_versions_effective_window CHECK (((effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to > effective_from))),
  constraint shipping_rate_versions_freight_markup_bp_check CHECK (((freight_markup_bp IS NULL) OR (freight_markup_bp >= 0))),
  constraint shipping_rate_versions_freight_markup_fixed_minor_check CHECK (((freight_markup_fixed_minor IS NULL) OR (freight_markup_fixed_minor >= 0))),
  constraint shipping_rate_versions_freight_markup_type_check CHECK (((freight_markup_type IS NULL) OR (freight_markup_type = ANY (ARRAY['percentage'::text, 'fixed'::text])))),
  constraint shipping_rate_versions_freight_mode_check CHECK (((freight_mode IS NULL) OR (freight_mode = ANY (ARRAY['parcel'::text, 'air_freight'::text, 'sea_fcl'::text, 'sea_lcl'::text, 'express_courier'::text, 'rail'::text, 'truck'::text])))),
  constraint shipping_rate_versions_fuel_surcharge_bp_check CHECK (((fuel_surcharge_bp IS NULL) OR ((fuel_surcharge_bp >= 0) AND (fuel_surcharge_bp <= 10000)))),
  constraint shipping_rate_versions_internal_unpub CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR ((published = false) AND (customer_visible = false)))),
  constraint shipping_rate_versions_max_amount_minor_check CHECK (((max_amount_minor IS NULL) OR (max_amount_minor >= 0))),
  constraint shipping_rate_versions_max_weight_g_check CHECK (((max_weight_g IS NULL) OR (max_weight_g > 0))),
  constraint shipping_rate_versions_method_check CHECK (((method IS NULL) OR (method = ANY (ARRAY['economy'::text, 'standard'::text, 'express'::text])))),
  constraint shipping_rate_versions_min_amount_minor_check CHECK (((min_amount_minor IS NULL) OR (min_amount_minor >= 0))),
  constraint shipping_rate_versions_override_reason_check CHECK (((override_reason IS NULL) OR ((length(btrim(override_reason)) >= 10) AND (length(btrim(override_reason)) <= 1000)))),
  constraint shipping_rate_versions_override_shape CHECK (((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) = (override_reason IS NOT NULL))),
  constraint shipping_rate_versions_oversize_surcharge_minor_check CHECK (((oversize_surcharge_minor IS NULL) OR (oversize_surcharge_minor >= 0))),
  constraint shipping_rate_versions_per_step_minor_check CHECK (((per_step_minor IS NULL) OR (per_step_minor >= 0))),
  constraint shipping_rate_versions_pkey PRIMARY KEY (id),
  constraint shipping_rate_versions_rate_bp_check CHECK (((rate_bp IS NULL) OR (rate_bp >= 0))),
  constraint shipping_rate_versions_remote_area_fee_minor_check CHECK (((remote_area_fee_minor IS NULL) OR (remote_area_fee_minor >= 0))),
  constraint shipping_rate_versions_rounding_code_check CHECK (pricing_valid_rounding(rounding_code)),
  constraint shipping_rate_versions_scope_ver_uniq UNIQUE (scope_key, version),
  constraint shipping_rate_versions_shape CHECK (pricing_rate_shape_valid(rate_status,
CASE
    WHEN (rate_status = ANY (ARRAY['UNSET'::pricing_rate_status, 'DISABLED'::pricing_rate_status, 'INCLUDED'::pricing_rate_status, 'QUOTE_REQUIRED'::pricing_rate_status])) THEN COALESCE(amount_minor, per_step_minor, freight_markup_fixed_minor, remote_area_fee_minor, dg_surcharge_minor, oversize_surcharge_minor, signature_fee_minor)
    WHEN (rate_status = ANY (ARRAY['FIXED'::pricing_rate_status, 'USAGE'::pricing_rate_status])) THEN COALESCE(amount_minor, per_step_minor, freight_markup_fixed_minor)
    ELSE amount_minor
END,
CASE
    WHEN (rate_status = ANY (ARRAY['UNSET'::pricing_rate_status, 'DISABLED'::pricing_rate_status, 'INCLUDED'::pricing_rate_status, 'QUOTE_REQUIRED'::pricing_rate_status])) THEN COALESCE(rate_bp, freight_markup_bp, fuel_surcharge_bp)
    WHEN (rate_status = 'PERCENTAGE'::pricing_rate_status) THEN COALESCE(rate_bp, freight_markup_bp, fuel_surcharge_bp)
    ELSE rate_bp
END, (currency)::text, min_amount_minor, max_amount_minor, published)),
  constraint shipping_rate_versions_signature_fee_minor_check CHECK (((signature_fee_minor IS NULL) OR (signature_fee_minor >= 0))),
  constraint shipping_rate_versions_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'scheduled'::text, 'active'::text, 'superseded'::text, 'rejected'::text, 'withdrawn'::text, 'cancelled'::text]))),
  constraint shipping_rate_versions_step_g_check CHECK (((step_g IS NULL) OR (step_g > 0))),
  constraint shipping_rate_versions_two_person CHECK (((approved_by IS NULL) OR (approved_by <> proposed_by) OR ((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) AND (override_reason IS NOT NULL)))),
  constraint shipping_rate_versions_unit_check CHECK (pricing_valid_unit(unit)),
  constraint shipping_rate_versions_version_check CHECK ((version > 0)),
  constraint shipping_rate_versions_volumetric_divisor_check CHECK (((volumetric_divisor IS NULL) OR (volumetric_divisor > (0)::numeric)))
);
alter table public.shipping_rate_versions enable row level security;
revoke all on public.shipping_rate_versions from public,anon,authenticated,service_role;

create table public.shipping_remote_postcodes (
  id uuid default gen_random_uuid() not null,
  scope_key text default 'default'::text not null,
  version integer not null,
  status text default 'draft'::text not null,
  rate_status pricing_rate_status default 'UNSET'::pricing_rate_status not null,
  currency character(3) default 'USD'::bpchar not null,
  unit text default 'fixed_flat'::text not null,
  rounding_code text default 'half_up'::text not null,
  accounting_code text,
  customer_visible boolean default false not null,
  published boolean default false not null,
  effective_from timestamp with time zone,
  effective_to timestamp with time zone,
  effective_timezone text default 'UTC'::text not null,
  superseded_at timestamp with time zone,
  supersedes_version_id uuid,
  rollback_of_version_id uuid,
  note text,
  reject_reason text,
  proposed_by uuid not null,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_kind text,
  override_reason text,
  published_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  country character(2),
  postcode_prefix text,
  postcode_from text,
  postcode_to text,
  carrier_code text,
  zone_label text,
  amount_minor bigint,
  rate_bp integer,
  min_amount_minor bigint,
  max_amount_minor bigint,
  constraint shipping_remote_postcodes_version_check CHECK ((version > 0)),
  constraint shipping_remote_postcodes_effective_window CHECK (((effective_to IS NULL) OR (effective_from IS NULL) OR (effective_to > effective_from))),
  constraint shipping_remote_postcodes_internal_unpub CHECK (((rate_status <> 'INTERNAL_COST'::pricing_rate_status) OR ((published = false) AND (customer_visible = false)))),
  constraint shipping_remote_postcodes_max_amount_minor_check CHECK (((max_amount_minor IS NULL) OR (max_amount_minor >= 0))),
  constraint shipping_remote_postcodes_min_amount_minor_check CHECK (((min_amount_minor IS NULL) OR (min_amount_minor >= 0))),
  constraint shipping_remote_postcodes_override_reason_check CHECK (((override_reason IS NULL) OR ((length(btrim(override_reason)) >= 10) AND (length(btrim(override_reason)) <= 1000)))),
  constraint shipping_remote_postcodes_override_shape CHECK (((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) = (override_reason IS NOT NULL))),
  constraint shipping_remote_postcodes_pc_range CHECK (((postcode_to IS NULL) OR (postcode_from IS NULL) OR (postcode_to >= postcode_from))),
  constraint shipping_remote_postcodes_pkey PRIMARY KEY (id),
  constraint shipping_remote_postcodes_rate_bp_check CHECK (((rate_bp IS NULL) OR (rate_bp >= 0))),
  constraint shipping_remote_postcodes_rounding_code_check CHECK (pricing_valid_rounding(rounding_code)),
  constraint shipping_remote_postcodes_scope_ver_uniq UNIQUE (scope_key, version),
  constraint shipping_remote_postcodes_shape CHECK (pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, (currency)::text, min_amount_minor, max_amount_minor, published)),
  constraint shipping_remote_postcodes_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'scheduled'::text, 'active'::text, 'superseded'::text, 'rejected'::text, 'withdrawn'::text, 'cancelled'::text]))),
  constraint shipping_remote_postcodes_two_person CHECK (((approved_by IS NULL) OR (approved_by <> proposed_by) OR ((approval_kind = ANY (ARRAY['owner_override'::text, 'rollback_restore'::text])) AND (override_reason IS NOT NULL)))),
  constraint shipping_remote_postcodes_unit_check CHECK (pricing_valid_unit(unit)),
  constraint shipping_remote_postcodes_accounting_code_check CHECK (((accounting_code IS NULL) OR (accounting_code ~ '^[a-z0-9_:]+$'::text))),
  constraint shipping_remote_postcodes_amount_minor_check CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  constraint shipping_remote_postcodes_approval_kind_check CHECK (((approval_kind IS NULL) OR (approval_kind = ANY (ARRAY['second_person'::text, 'owner_override'::text, 'rollback_restore'::text])))),
  constraint shipping_remote_postcodes_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
  constraint shipping_remote_postcodes_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text))
);
alter table public.shipping_remote_postcodes enable row level security;
revoke all on public.shipping_remote_postcodes from public,anon,authenticated,service_role;

alter table public.commercial_rule_versions add constraint commercial_rule_versions_rollback_of_version_id_fkey FOREIGN KEY (rollback_of_version_id) REFERENCES commercial_rule_versions(id);
alter table public.shipping_peak_surcharges add constraint shipping_peak_surcharges_rollback_of_version_id_fkey FOREIGN KEY (rollback_of_version_id) REFERENCES shipping_peak_surcharges(id);
alter table public.pricing_calculations add constraint pricing_calculations_commercial_rule_version_id_fkey FOREIGN KEY (commercial_rule_version_id) REFERENCES commercial_rule_versions(id) ON DELETE SET NULL;
alter table public.pricing_quote_freezes add constraint pricing_quote_freezes_commercial_rule_version_id_fkey FOREIGN KEY (commercial_rule_version_id) REFERENCES commercial_rule_versions(id);
alter table public.insurance_rate_versions add constraint insurance_rate_versions_rollback_of_version_id_fkey FOREIGN KEY (rollback_of_version_id) REFERENCES insurance_rate_versions(id);
alter table public.commercial_rule_versions add constraint commercial_rule_versions_supersedes_version_id_fkey FOREIGN KEY (supersedes_version_id) REFERENCES commercial_rule_versions(id);
alter table public.shipping_rate_versions add constraint shipping_rate_versions_warehouse_code_fkey FOREIGN KEY (warehouse_code) REFERENCES warehouses(code) ON UPDATE CASCADE ON DELETE RESTRICT;
alter table public.pricing_quote_acceptances add constraint pricing_quote_acceptances_calculation_id_fkey FOREIGN KEY (calculation_id) REFERENCES pricing_calculations(id) ON DELETE RESTRICT;
alter table public.pricing_calculations add constraint pricing_calculations_org_id_fkey FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE SET NULL;
alter table public.pricing_quote_acceptances add constraint pricing_quote_acceptances_freeze_id_fkey FOREIGN KEY (freeze_id) REFERENCES pricing_quote_freezes(id) ON DELETE RESTRICT;
alter table public.insurance_rate_versions add constraint insurance_rate_versions_supersedes_version_id_fkey FOREIGN KEY (supersedes_version_id) REFERENCES insurance_rate_versions(id);
alter table public.shipping_remote_postcodes add constraint shipping_remote_postcodes_rollback_of_version_id_fkey FOREIGN KEY (rollback_of_version_id) REFERENCES shipping_remote_postcodes(id);
alter table public.shipping_rate_versions add constraint shipping_rate_versions_supersedes_version_id_fkey FOREIGN KEY (supersedes_version_id) REFERENCES shipping_rate_versions(id);
alter table public.shipping_remote_postcodes add constraint shipping_remote_postcodes_supersedes_version_id_fkey FOREIGN KEY (supersedes_version_id) REFERENCES shipping_remote_postcodes(id);
alter table public.shipping_peak_surcharges add constraint shipping_peak_surcharges_supersedes_version_id_fkey FOREIGN KEY (supersedes_version_id) REFERENCES shipping_peak_surcharges(id);
alter table public.shipping_rate_versions add constraint shipping_rate_versions_rollback_of_version_id_fkey FOREIGN KEY (rollback_of_version_id) REFERENCES shipping_rate_versions(id);
CREATE UNIQUE INDEX commercial_rule_versions_one_active_idx ON public.commercial_rule_versions USING btree (scope_key) WHERE (status = 'active'::text);
CREATE INDEX commercial_rule_versions_scheduled_idx ON public.commercial_rule_versions USING btree (effective_from) WHERE (status = 'scheduled'::text);
CREATE UNIQUE INDEX insurance_rate_versions_one_active_idx ON public.insurance_rate_versions USING btree (scope_key) WHERE (status = 'active'::text);
CREATE INDEX insurance_rate_versions_scheduled_idx ON public.insurance_rate_versions USING btree (effective_from) WHERE (status = 'scheduled'::text);
CREATE INDEX pricing_calculations_org_idx ON public.pricing_calculations USING btree (org_id, created_at DESC);
CREATE INDEX pricing_calculations_hash_idx ON public.pricing_calculations USING btree (output_hash);
CREATE INDEX pricing_calculations_scope_idx ON public.pricing_calculations USING btree (scope_hash);
CREATE UNIQUE INDEX shipping_peak_surcharges_one_active_idx ON public.shipping_peak_surcharges USING btree (scope_key) WHERE (status = 'active'::text);
CREATE INDEX shipping_peak_surcharges_scheduled_idx ON public.shipping_peak_surcharges USING btree (effective_from) WHERE (status = 'scheduled'::text);
CREATE UNIQUE INDEX shipping_rate_versions_one_active_idx ON public.shipping_rate_versions USING btree (scope_key) WHERE (status = 'active'::text);
CREATE INDEX shipping_rate_versions_scheduled_idx ON public.shipping_rate_versions USING btree (effective_from) WHERE (status = 'scheduled'::text);
CREATE UNIQUE INDEX shipping_remote_postcodes_one_active_idx ON public.shipping_remote_postcodes USING btree (scope_key) WHERE (status = 'active'::text);
CREATE INDEX shipping_remote_postcodes_scheduled_idx ON public.shipping_remote_postcodes USING btree (effective_from) WHERE (status = 'scheduled'::text);
CREATE FUNCTION public.guard_pricing_governed_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old jsonb;
  v_new jsonb;
  v_meta text[] := array[
    'status','published','published_by','published_at','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','reject_reason','updated_at'
  ];
  v_old_vals jsonb;
  v_new_vals jsonb;
begin
  if tg_op = 'DELETE' then
    raise exception 'PRICING_VERSION_IMMUTABLE: version rows cannot be deleted';
  end if;

  if coalesce(current_setting('octopus.allow_pricing_version_transition', true), '') <> 'true' then
    raise exception 'PRICING_VERSION_IMMUTABLE: use pricing_* governance RPCs to modify or transition versions';
  end if;

  v_old := to_jsonb(old);
  v_new := to_jsonb(new);

  if (v_new ->> 'version') is distinct from (v_old ->> 'version')
     or (v_new ->> 'scope_key') is distinct from (v_old ->> 'scope_key')
     or (v_new ->> 'proposed_by') is distinct from (v_old ->> 'proposed_by')
     or (v_new ->> 'rollback_of_version_id') is distinct from (v_old ->> 'rollback_of_version_id')
     or ((v_old ->> 'supersedes_version_id') is not null and (v_new ->> 'supersedes_version_id') is distinct from (v_old ->> 'supersedes_version_id')) then
    raise exception 'PRICING_VERSION_IMMUTABLE: version number, scope_key, proposer, and lineage cannot be altered';
  end if;

  v_old_vals := v_old - v_meta - array['note'];
  v_new_vals := v_new - v_meta - array['note'];

  if old.status = 'draft' then
    if new.status not in ('draft', 'submitted', 'withdrawn', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: draft can only transition to draft, submitted, withdrawn, or cancelled (got %)', new.status;
    end if;
    if new.status <> 'draft' and v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: commercial values cannot change during status transition';
    end if;
  elsif old.status = 'submitted' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: submitted version values are locked';
    end if;
    if new.status not in ('approved', 'scheduled', 'active', 'rejected', 'withdrawn', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: submitted cannot transition to %', new.status;
    end if;
  elsif old.status = 'approved' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: approved version values are locked';
    end if;
    if new.status not in ('approved', 'scheduled', 'active', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: approved cannot transition to %', new.status;
    end if;
  elsif old.status = 'scheduled' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: scheduled version values are locked';
    end if;
    if new.status not in ('scheduled', 'active', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: scheduled cannot transition to %', new.status;
    end if;
  elsif old.status = 'active' then
    if new.status = 'active' then
      if v_new_vals is distinct from v_old_vals then
        raise exception 'PRICING_VERSION_IMMUTABLE: active version values are locked';
      end if;
      -- Only publication flag toggle via pricing_publish_version is allowed while remaining active
      if (v_new - array['published','published_by','published_at','updated_at'])
         is distinct from (v_old - array['published','published_by','published_at','updated_at']) then
        raise exception 'PRICING_ACTIVE_LOCKED: active version cannot alter approval or effective fields';
      end if;
    elsif new.status = 'superseded' then
      if (v_new_vals - array['effective_to']) is distinct from (v_old_vals - array['effective_to']) then
        raise exception 'PRICING_VERSION_IMMUTABLE: active version values are locked';
      end if;
      if (v_new ->> 'approved_by') is distinct from (v_old ->> 'approved_by')
         or (v_new ->> 'effective_from') is distinct from (v_old ->> 'effective_from')
         or (v_new ->> 'approval_kind') is distinct from (v_old ->> 'approval_kind')
         or (v_new ->> 'override_reason') is distinct from (v_old ->> 'override_reason') then
        raise exception 'PRICING_ACTIVE_LOCKED: active->superseded cannot alter approval metadata';
      end if;
    else
      raise exception 'PRICING_ACTIVE_LOCKED: active version can only transition to superseded (got %)', new.status;
    end if;
  else
    raise exception 'PRICING_VERSION_TERMINAL: % version is terminal and immutable', old.status;
  end if;

  return new;
end $function$
;
revoke all on function public.guard_pricing_governed_version() from public,anon,authenticated,service_role;

CREATE FUNCTION public.guard_pricing_quote_freezes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  raise exception 'PRICING_FREEZE_IMMUTABLE: frozen quote calculation references cannot be altered or deleted';
end $function$
;
revoke all on function public.guard_pricing_quote_freezes() from public,anon,authenticated,service_role;

CREATE FUNCTION public.guard_shipping_peak_intervals()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
end $function$
;
revoke all on function public.guard_shipping_peak_intervals() from public,anon,authenticated,service_role;

CREATE FUNCTION public.guard_pricing_calculations()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'UPDATE'
     and old.org_id is not null
     and new.org_id is null
     and (to_jsonb(new) - 'org_id') is not distinct from (to_jsonb(old) - 'org_id')
     and not exists (select 1 from public.organizations o where o.id = old.org_id) then
    return new;
  end if;
  raise exception 'PRICING_CALCULATION_IMMUTABLE: pricing_calculations rows cannot be updated or deleted';
end $function$
;
revoke all on function public.guard_pricing_calculations() from public,anon,authenticated,service_role;

CREATE TRIGGER trg_guard_commercial_rule_versions BEFORE DELETE OR UPDATE ON public.commercial_rule_versions FOR EACH ROW EXECUTE FUNCTION guard_pricing_governed_version();
CREATE TRIGGER trg_guard_insurance_rate_versions BEFORE DELETE OR UPDATE ON public.insurance_rate_versions FOR EACH ROW EXECUTE FUNCTION guard_pricing_governed_version();
CREATE TRIGGER trg_guard_pricing_calculations BEFORE DELETE OR UPDATE ON public.pricing_calculations FOR EACH ROW EXECUTE FUNCTION guard_pricing_calculations();
CREATE TRIGGER trg_guard_pricing_quote_acceptances BEFORE DELETE OR UPDATE ON public.pricing_quote_acceptances FOR EACH ROW EXECUTE FUNCTION guard_pricing_quote_freezes();
CREATE TRIGGER trg_guard_pricing_quote_freezes BEFORE DELETE OR UPDATE ON public.pricing_quote_freezes FOR EACH ROW EXECUTE FUNCTION guard_pricing_quote_freezes();
CREATE TRIGGER trg_guard_shipping_peak_intervals BEFORE INSERT OR UPDATE ON public.shipping_peak_surcharges FOR EACH ROW EXECUTE FUNCTION guard_shipping_peak_intervals();
CREATE TRIGGER trg_guard_shipping_peak_surcharges BEFORE DELETE OR UPDATE ON public.shipping_peak_surcharges FOR EACH ROW EXECUTE FUNCTION guard_pricing_governed_version();
CREATE TRIGGER trg_guard_shipping_rate_versions BEFORE DELETE OR UPDATE ON public.shipping_rate_versions FOR EACH ROW EXECUTE FUNCTION guard_pricing_governed_version();
CREATE TRIGGER trg_guard_shipping_remote_postcodes BEFORE DELETE OR UPDATE ON public.shipping_remote_postcodes FOR EACH ROW EXECUTE FUNCTION guard_pricing_governed_version();
end;
$baseline$;
