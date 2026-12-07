-- Down migration for 329 · Pricing v2 (W2 PV2-Schema): Plans, Ads, FX, Processor, Contracts, Promotions, Bounds, Bulk Drafts, Projections

-- 7. Remove newly added W2 source mappings and restore exact 325 _pricing_eval_source_row
delete from public.pricing_registry_sources
 where source_table in (
   'service_rate_versions','purchasing_commission_versions','brand_rate_versions','brand_method_rates',
   'pool_rate_versions','tk_service_versions','tk_person_day_rates',
   'wh_service_rate_versions','wh_storage_age_tiers','wh_storage_class_surcharges','wh_material_rate_versions',
   'shipping_rate_versions','shipping_remote_postcodes','shipping_peak_surcharges','insurance_rate_versions',
   'dropship_fee_versions','subscription_plan_versions','ad_placement_versions','processor_cost_versions',
   'fx_rate_entries','partner_rule_versions','internal_charge_rule_versions'
 );

create or replace function public._pricing_eval_source_row(
  p_source_table text,
  p_value_column text,
  p_status_column text,
  p_enabled_column text,
  p_version_column text,
  p_scope_col text,
  p_scope_val text
)
returns table (
  live_state text,
  pending_count integer,
  active_version_count integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed_tables text[] := array[
    'commercial_rule_versions',
    'service_prices',
    'fee_versions',
    'wh_rate_versions',
    'shipping_rate_cards',
    'tk_services',
    'wh_materials',
    'ad_placements',
    'dropship_partner_rules',
    'payment_provider_settings',
    'payment_option_settings',
    'saas_plans',
    'dropship_plans',
    'dropship_products',
    'dropship_price_tiers',
    'price_tiers',
    'customer_credit_terms',
    'fx_rates',
    'dropship_fx_rates',
    'internal_charge_rules',
    'tk_stage_fee_rules',
    'dropship_pricing_rules',
    'wh_rate_plans',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'brand_method_rates',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions',
    'customer_contract_rates',
    'promotion_rules',
    'operating_expenses'
  ];
  v_has_val boolean := false;
  v_has_status boolean := false;
  v_status_udt text;
  v_has_enabled boolean := false;
  v_has_rate_status boolean := false;
  v_has_effective boolean := false;
  v_has_created boolean := false;
  v_has_id boolean := false;
  v_has_scope boolean := false;
  v_where text := 'true';
  v_active_where text;
  v_order text := '';
  v_pending integer := 0;
  v_active_vers integer := 0;
  v_cnt_total integer := 0;
  v_cnt_enabled integer := 0;
  v_cnt_disabled integer := 0;
  v_cnt_quote_req integer := 0;
  v_cnt_unset integer := 0;
  v_cnt_free integer := 0;
  v_cnt_pos integer := 0;
  v_state text := 'unconfigured';
  v_sql text;
  v_latest_state text;
begin
  if p_source_table is null or not (p_source_table = any(v_allowed_tables)) then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  if to_regclass(format('public.%I', p_source_table)) is null then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  -- Validate every mapped column against information_schema.columns (never trust raw identifiers).
  if p_value_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_value_column
    ) into v_has_val;
    if not v_has_val then
      live_state := 'unconfigured'; pending_count := 0; active_version_count := 0; return next; return;
    end if;
  end if;

  if p_status_column is not null then
    select c.udt_name into v_status_udt
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_source_table and c.column_name = p_status_column;
    v_has_status := (v_status_udt is not null);
  end if;

  if p_enabled_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_enabled_column and udt_name = 'bool'
    ) into v_has_enabled;
  end if;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'rate_status' and udt_name = 'pricing_rate_status'
  ) into v_has_rate_status;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'effective_from'
  ) into v_has_effective;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'created_at'
  ) into v_has_created;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'id'
  ) into v_has_id;

  if p_scope_col is not null and p_scope_val is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_scope_col
    ) into v_has_scope;
    if v_has_scope then
      v_where := format('%I::text = $1', p_scope_col);
    end if;
  end if;

  -- Pending approval count
  if v_has_status then
    if v_has_scope then
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending using p_scope_val;
    else
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending;
    end if;
  end if;

  -- Active version count (if versioned)
  if p_version_column is not null then
    if v_has_status then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers;
      end if;
    elsif v_has_enabled then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers;
      end if;
    end if;
  end if;

  -- Active row filter for rate-state evaluation
  v_active_where := v_where;
  if v_has_status then
    v_active_where := v_active_where || format(' and %I::text = ''active''', p_status_column);
  end if;
  if v_has_effective then
    v_active_where := v_active_where || ' and (effective_from is null or effective_from <= now())';
  end if;

  -- Special handling for time-effective unversioned price tables like service_prices when scoped to a service_code.
  if p_source_table = 'service_prices' and v_has_val and v_has_effective and v_has_scope then
    if v_has_scope and exists (select 1 from public.services sv where sv.code = p_scope_val and sv.active = false) then
      live_state := 'disabled';
      pending_count := v_pending;
      active_version_count := v_active_vers;
      return next;
      return;
    end if;
    v_order := 'order by effective_from desc' || case when v_has_created then ', created_at desc' else '' end || case when v_has_id then ', id desc' else '' end;
    v_sql := format(
      'select case when %I is null then ''unconfigured'' when %I = 0 then ''explicitly_free'' else ''configured'' end from public.%I where %s %s limit 1',
      p_value_column, p_value_column, p_source_table, v_active_where, v_order
    );
    if v_has_scope then
      execute v_sql into v_latest_state using p_scope_val;
    else
      execute v_sql into v_latest_state;
    end if;
    v_state := coalesce(v_latest_state, 'unconfigured');
    live_state := v_state;
    pending_count := v_pending;
    active_version_count := v_active_vers;
    return next;
    return;
  end if;

  -- Aggregate counts ONLY (zero commercial values retrieved)
  v_sql := format(
    'select '
    'count(*)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int '
    'from public.%I where %s',
    case when v_has_enabled then format('%I = true', p_enabled_column) else 'true' end,
    case
      when v_has_rate_status and v_has_enabled then format('(rate_status = ''DISABLED'' or %I = false)', p_enabled_column)
      when v_has_rate_status then 'rate_status = ''DISABLED'''
      when v_has_enabled then format('%I = false', p_enabled_column)
      else 'false'
    end,
    case when v_has_rate_status then 'rate_status = ''QUOTE_REQUIRED''' else 'false' end,
    case
      when v_has_val and v_has_rate_status then format('(%I is null and rate_status = ''UNSET'') or (%I is null and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'',''INCLUDED'',''TIERED'',''PASS_THROUGH''))', p_value_column, p_value_column)
      when v_has_val then format('%I is null', p_value_column)
      else 'true'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I = 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I = 0', p_value_column)
      else 'false'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I > 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I > 0', p_value_column)
      when v_has_rate_status then 'rate_status in (''INCLUDED'',''TIERED'',''PASS_THROUGH'')'
      else 'false'
    end,
    p_source_table,
    v_active_where
  );

  if v_has_scope then
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos
      using p_scope_val;
  else
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos;
  end if;

  if v_cnt_total = 0 then
    v_state := 'unconfigured';
  elsif v_cnt_pos > 0 then
    v_state := 'configured';
  elsif v_cnt_free > 0 then
    v_state := 'explicitly_free';
  elsif v_cnt_quote_req > 0 then
    v_state := 'quote_required';
  elsif v_cnt_disabled > 0 and v_cnt_enabled = 0 then
    v_state := 'disabled';
  else
    v_state := 'unconfigured';
  end if;

  live_state := v_state;
  pending_count := v_pending;
  active_version_count := v_active_vers;
  return next;
end $$;

revoke all on function public._pricing_eval_source_row(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public._pricing_eval_source_row(text, text, text, text, text, text, text) to service_role;

-- 6. Drop Customer-Safe Projection Views & RPCs
drop function if exists public.get_published_pricing(text, text, text);
drop function if exists public.my_contract_pricing();

drop view if exists public.published_promotions;
drop view if exists public.published_ad_placements;
drop view if exists public.published_subscription_plans;
drop view if exists public.published_dropship_fees;
drop view if exists public.published_insurance_rates;
drop view if exists public.published_shipping_peak_notices;
drop view if exists public.published_shipping_rates;
drop view if exists public.published_wh_material_rates;
drop view if exists public.published_wh_storage_class_surcharges;
drop view if exists public.published_wh_storage_age_tiers;
drop view if exists public.published_wh_service_rates;
drop view if exists public.published_pool_rates;
drop view if exists public.published_brand_method_rates;
drop view if exists public.published_brand_rates;
drop view if exists public.published_tk_service_rates;
drop view if exists public.published_service_rates;

-- 5. Drop Bulk Drafts, Tiers, Plans, Notice RPCs & Table
drop function if exists public.pricing_bulk_create_drafts(text, jsonb, text, text, text, boolean);
drop function if exists public._pricing_parse_csv_to_jsonb(text);
drop function if exists public.pricing_set_rate_tiers(text, uuid, jsonb);
drop function if exists public.pricing_upsert_peak_notice(uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, boolean);
drop function if exists public.pricing_upsert_subscription_plan(text, text, text, text, integer, boolean);
drop table if exists public.pricing_batch_drafts;

delete from public.pricing_governed_tables where table_name in (
  'charge_bound_rules','promotion_rules','customer_contract_rates',
  'internal_charge_rule_versions','partner_rule_versions','processor_cost_versions','fx_rate_entries',
  'ad_placement_versions','subscription_plan_versions'
);

-- 4. Contracts, Promotions, Bounds
drop trigger if exists trg_guard_charge_bound_rules on public.charge_bound_rules;
drop table if exists public.charge_bound_rules;

drop trigger if exists trg_guard_promotion_rules on public.promotion_rules;
drop table if exists public.promotion_rules;

drop trigger if exists trg_guard_customer_contract_rates on public.customer_contract_rates;
drop table if exists public.customer_contract_rates;

-- 3. FX, Processor, Partner, Internal Charge
drop trigger if exists trg_guard_internal_charge_rule_versions on public.internal_charge_rule_versions;
drop table if exists public.internal_charge_rule_versions;

drop trigger if exists trg_guard_partner_rule_versions on public.partner_rule_versions;
drop table if exists public.partner_rule_versions;

drop trigger if exists trg_guard_processor_cost_versions on public.processor_cost_versions;
drop table if exists public.processor_cost_versions;

drop trigger if exists trg_guard_fx_rate_entries on public.fx_rate_entries;
drop table if exists public.fx_rate_entries;

-- 2. Advertising
alter table public.ad_campaigns drop column if exists pause_reason;
drop trigger if exists trg_guard_ad_placement_versions on public.ad_placement_versions;
drop table if exists public.ad_placement_versions;

-- 1. Subscriptions
drop table if exists public.subscription_overrides;
drop table if exists public.subscriptions;
drop trigger if exists trg_guard_subscription_plan_versions on public.subscription_plan_versions;
drop table if exists public.subscription_plan_versions;
drop table if exists public.subscription_plans;
