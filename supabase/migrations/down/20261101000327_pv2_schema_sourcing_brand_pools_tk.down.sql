-- Down migration for 327 · Pricing v2 (W2 PV2-Schema): Sourcing, Brand, Pools, Turnkey

-- 7. Restore tk_inspections.kind check
alter table public.tk_inspections drop constraint if exists tk_inspections_kind_check;
alter table public.tk_inspections add constraint tk_inspections_kind_check
  check (kind = any (array['factory_audit'::text, 'pre_shipment'::text]));

drop table if exists public.tk_project_expenses;
drop table if exists public.tk_quote_milestones;

delete from public.pricing_governed_tables where table_name in (
  'tk_person_day_rates','tk_service_versions','pool_rate_versions',
  'brand_method_rates','brand_rate_versions','purchasing_commission_versions','service_rate_versions'
);

drop trigger if exists trg_guard_tk_person_day_rates on public.tk_person_day_rates;
drop table if exists public.tk_person_day_rates;

drop trigger if exists trg_guard_tk_service_versions on public.tk_service_versions;
drop table if exists public.tk_service_versions;

-- 6. Pools
alter table public.pool_pledges
  drop column if exists price_guard_checked_at,
  drop column if exists max_unit_price_breached,
  drop column if exists max_unit_price_enforced;

alter table public.pools
  drop column if exists pool_margin_bp,
  drop column if exists pool_markup_bp,
  drop column if exists enforce_max_unit_price,
  drop column if exists rate_version_id;

drop trigger if exists trg_guard_pool_rate_versions on public.pool_rate_versions;
drop table if exists public.pool_rate_versions;

-- 5. Make My Brand
drop table if exists public.brand_proofs;
drop table if exists public.brand_milestones;
drop table if exists public.brand_quote_lines;
drop table if exists public.brand_quotes;

drop trigger if exists trg_guard_brand_method_rates on public.brand_method_rates;
drop table if exists public.brand_method_rates;

drop trigger if exists trg_guard_brand_rate_versions on public.brand_rate_versions;
drop table if exists public.brand_rate_versions;

-- 4. Sourcing
alter table public.orders
  drop column if exists sample_credit_minor,
  drop column if exists commission_bp,
  drop column if exists commission_minor,
  drop column if exists margin_bp,
  drop column if exists markup_bp,
  drop column if exists supplier_cost_minor;

alter table public.quotes
  drop column if exists branding_minor,
  drop column if exists oem_setup_minor,
  drop column if exists commission_bp,
  drop column if exists commission_minor,
  drop column if exists margin_bp,
  drop column if exists markup_bp,
  drop column if exists supplier_cost_minor;

alter table public.rfqs
  drop column if exists billing_mode,
  drop column if exists line_count,
  drop column if exists rfq_complexity,
  drop column if exists priority_tier;

drop table if exists public.org_service_allowances;
drop table if exists public.rfq_trial_usage;
drop table if exists public.rfq_credit_ledger;
drop table if exists public.rfq_credit_balances;

drop trigger if exists trg_guard_purchasing_commission_tiers on public.purchasing_commission_tiers;
drop function if exists public.guard_purchasing_commission_tiers();
drop table if exists public.purchasing_commission_tiers;

drop trigger if exists trg_guard_purchasing_comm_versions on public.purchasing_commission_versions;
drop table if exists public.purchasing_commission_versions;

drop trigger if exists trg_guard_service_rate_tiers on public.service_rate_tiers;
drop function if exists public.guard_service_rate_tiers();
drop table if exists public.service_rate_tiers;

drop trigger if exists trg_guard_service_rate_versions on public.service_rate_versions;
drop table if exists public.service_rate_versions;

-- 3. Revert commercial_rule_versions extensions
alter table public.commercial_rule_versions
  drop constraint if exists commercial_rule_versions_ds_ship_fix_check,
  drop constraint if exists commercial_rule_versions_ship_3pl_fix_check,
  drop constraint if exists commercial_rule_versions_ship_tk_fix_check,
  drop constraint if exists commercial_rule_versions_ship_b2b_fix_check,
  drop constraint if exists commercial_rule_versions_ship_markup_type_check,
  drop constraint if exists commercial_rule_versions_pp_fee_fix_check,
  drop constraint if exists commercial_rule_versions_pp_fee_bp_check,
  drop constraint if exists commercial_rule_versions_wallet_wd_fix_check,
  drop constraint if exists commercial_rule_versions_wallet_wd_bp_check,
  drop constraint if exists commercial_rule_versions_wallet_wd_min_check,
  drop constraint if exists commercial_rule_versions_wallet_topup_fix_check,
  drop constraint if exists commercial_rule_versions_wallet_topup_bp_check,
  drop constraint if exists commercial_rule_versions_ds_sup_30d_bp_check,
  drop constraint if exists commercial_rule_versions_ds_sup_auto_bp_check,
  drop constraint if exists commercial_rule_versions_ds_reweigh_days_check,
  drop constraint if exists commercial_rule_versions_ds_lost_days_check,
  drop constraint if exists commercial_rule_versions_ds_claim_days_check,
  drop constraint if exists commercial_rule_versions_orders_claim_days_check,
  drop constraint if exists commercial_rule_versions_tk_fee_cap_check,
  drop constraint if exists commercial_rule_versions_tk_trip_max_pick_check,
  drop constraint if exists commercial_rule_versions_tk_trip_max_trav_check,
  drop constraint if exists commercial_rule_versions_tk_trip_max_days_check,
  drop constraint if exists commercial_rule_versions_tk_passport_days_check,
  drop constraint if exists commercial_rule_versions_tk_extra_draw_bp_check,
  drop constraint if exists commercial_rule_versions_tk_free_drawings_check,
  drop constraint if exists commercial_rule_versions_tk_deposit_custom_check,
  drop constraint if exists commercial_rule_versions_pp_abandon_days_check,
  drop constraint if exists commercial_rule_versions_pool_balance_hrs_check,
  drop constraint if exists commercial_rule_versions_pool_max_buyers_check,
  drop constraint if exists commercial_rule_versions_pool_min_pledge_check,
  drop constraint if exists commercial_rule_versions_rfq_trial_life_check,
  drop constraint if exists commercial_rule_versions_refund_appr_thresh_check,
  drop constraint if exists commercial_rule_versions_catalog_max_markup_check,
  drop constraint if exists commercial_rule_versions_sourcing_deposit_bp_check,
  drop constraint if exists commercial_rule_versions_quote_validity_days_check,
  drop constraint if exists commercial_rule_versions_rfq_expiry_days_check,
  drop constraint if exists commercial_rule_versions_sourcing_min_margin_check,
  drop constraint if exists commercial_rule_versions_internal_invisible,
  drop constraint if exists commercial_rule_versions_accounting_code_check,
  drop constraint if exists commercial_rule_versions_rounding_check,
  drop constraint if exists commercial_rule_versions_unit_check,
  drop constraint if exists commercial_rule_versions_effective_window_check;

alter table public.commercial_rule_versions
  drop column if exists ds_shipping_markup_fixed_minor,
  drop column if exists shipping_3pl_markup_fixed_minor,
  drop column if exists shipping_tk_markup_fixed_minor,
  drop column if exists shipping_b2b_markup_fixed_minor,
  drop column if exists shipping_freight_markup_type,
  drop column if exists payment_protection_fee_fixed_minor,
  drop column if exists payment_protection_fee_bp,
  drop column if exists wallet_withdrawal_fee_fixed_minor,
  drop column if exists wallet_withdrawal_fee_bp,
  drop column if exists wallet_withdrawal_min_minor,
  drop column if exists wallet_topup_fee_fixed_minor,
  drop column if exists wallet_topup_fee_bp,
  drop column if exists ds_supplier_price_30d_bp,
  drop column if exists ds_supplier_price_auto_bp,
  drop column if exists ds_reweigh_dispute_days,
  drop column if exists ds_lost_after_days,
  drop column if exists ds_claim_window_days,
  drop column if exists orders_claim_window_days,
  drop column if exists tk_fee_cap_minor,
  drop column if exists tk_trip_max_pickups,
  drop column if exists tk_trip_max_travellers,
  drop column if exists tk_trip_max_days,
  drop column if exists tk_passport_retention_days,
  drop column if exists tk_extra_drawing_bp,
  drop column if exists tk_free_drawing_allowance,
  drop column if exists tk_deposit_custom_bp,
  drop column if exists pp_abandonment_days,
  drop column if exists pool_balance_window_hours,
  drop column if exists pool_max_buyers_default,
  drop column if exists pool_min_pledge_default,
  drop column if exists rfq_trial_allowance_lifetime,
  drop column if exists refund_approval_threshold_minor,
  drop column if exists catalog_max_markup_bp,
  drop column if exists sourcing_deposit_bp,
  drop column if exists quote_validity_days,
  drop column if exists rfq_expiry_days,
  drop column if exists sourcing_min_margin_bp,
  drop column if exists customer_visible,
  drop column if exists accounting_code,
  drop column if exists rounding_code,
  drop column if exists unit,
  drop column if exists effective_to;

-- 2. Restore exact 324 definitions of _pricing_governed_whitelist, _pricing_inspect_whitelist, _pricing_apply_payload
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
  if v_tbl not in (
    'commercial_rule_versions',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions'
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
  if v_tbl not in (
    'commercial_rule_versions',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions',
    'fee_versions',
    'wh_rate_versions',
    'shipping_rate_cards'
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
    'id','scope_key','version','status','published','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_key text;
  v_udt text;
  v_sql_type text;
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
      execute format('update public.%I set %I = null, updated_at = now() where id = $1', v_tbl, v_key)
        using p_id;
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
      execute format('update public.%I set %I = ($1 -> %L), updated_at = now() where id = $2', v_tbl, v_key, v_key)
        using p_payload, p_id;
    elsif v_sql_type = '_text' then
      execute format(
        'update public.%I set %I = coalesce((select array_agg(x) from jsonb_array_elements_text($1 -> %L) x), ''{}''::text[]), updated_at = now() where id = $2',
        v_tbl, v_key, v_key
      ) using p_payload, p_id;
    elsif v_sql_type = '_uuid' then
      execute format(
        'update public.%I set %I = coalesce((select array_agg(x::uuid) from jsonb_array_elements_text($1 -> %L) x), ''{}''::uuid[]), updated_at = now() where id = $2',
        v_tbl, v_key, v_key
      ) using p_payload, p_id;
    else
      execute format(
        'update public.%I set %I = ($1 ->> %L)::%s, updated_at = now() where id = $2',
        v_tbl, v_key, v_key, v_sql_type
      ) using p_payload, p_id;
    end if;
  end loop;
end $$;

revoke all on function public._pricing_apply_payload(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public._pricing_apply_payload(text, uuid, jsonb) to service_role;

-- 1. Drop helper functions
drop function if exists public.pricing_storage_unit_label(text);
drop function if exists public.pricing_valid_rounding(text);
drop function if exists public.pricing_valid_unit(text);
