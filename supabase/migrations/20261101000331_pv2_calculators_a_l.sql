-- 331 · Pricing v2 (W3 PV2-Engine): Calculator Backends A–L (design §7 + W3 spec).
--
-- A: membership/plan comparison (lowest eligible total from actual usage; never silently upgrade)
-- B: RFQ & sample (allowance/trial/credit first -> service_rate_versions -> legacy current_service_price fallback)
-- C: sourcing (commission tiers/floors or resale; bulk tiers)
-- D: branding (package vs standalone, no rebilling of inclusions)
-- E: turnkey & China visits (no duplicate coordination; tk_trip_estimate legacy fallback)
-- F: MOQ pool (funded vs reserved, deposit/balance/shortage/refund, max unit price guard)
-- G: dropship (route/weight/packaging/total fulfilment + merchant profit with Octopus margin private; legacy get_dropship_order_quote/ds_self_ship_quote/dropship_rate_estimate fallback)
-- H: warehouse (inbound, daily occupancy by lot with ORIGINAL lot age, age bands, free period, monthly minimum, returns, special storage, materials, kitting, invoice preview + pre-app estimate; legacy wh_invoice_compute fallback)
-- I: shipping (actual vs volumetric with carrier divisor & per-service rounding, route validity, surcharges, self-ship, multi-parcel; no duty duplication; legacy quote_carrier_rates fallback)
-- J: advertising & shared finance (valid clicks, budget cap, FX/provider cost, partner payout, refundable balance — staff-only internals)
-- K: internal profitability (estimated vs actual, unknown cost => 'unknown', never false profit; staff-only)
-- L: consolidated quote builder (combine compatible services under one reference, single division assignment, overlap flags per §8, deposits reconciled, no fee for using a calculator)
--
-- Reversible: docs/pricing-v2/wip/20261101000331_pv2_calculators_a_l.down.sql
-- Migration-278: explicit REVOKE/GRANT on every function.

-- ───────────────────────── Calculator A: Membership / Plan Comparison ─────────────────────────
create or replace function public._pricing_calc_a_membership(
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
  v_scope text := lower(btrim(coalesce(nullif(p_request ->> 'service_scope', ''), 'all')));
  v_interval text := lower(btrim(coalesce(nullif(p_request ->> 'billing_interval', ''), 'monthly')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_current_plan text := nullif(lower(btrim(coalesce(p_request ->> 'current_plan_code', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_usage jsonb := coalesce(p_request -> 'actual_usage', p_request -> 'usage', '{}'::jsonb);

  v_seats integer := greatest(0, coalesce((v_usage ->> 'seats')::integer, 0));
  v_stores integer := greatest(0, coalesce((v_usage ->> 'stores')::integer, 0));
  v_live_prods integer := greatest(0, coalesce((v_usage ->> 'live_products')::integer, 0));
  v_imports integer := greatest(0, coalesce((v_usage ->> 'imports_month')::integer, 0));
  v_orders integer := greatest(0, coalesce((v_usage ->> 'orders_month')::integer, 0));
  v_ai integer := greatest(0, coalesce((v_usage ->> 'ai_usage')::integer, 0));
  v_rfqs integer := greatest(0, coalesce((v_usage ->> 'rfqs_month')::integer, 0));

  v_has_typed boolean := false;
  v_rec record;
  v_ov public.subscription_overrides;
  v_plans jsonb := '[]'::jsonb;
  v_eligible boolean;
  v_reasons text[];
  v_base bigint;
  v_overage bigint;
  v_total bigint;
  v_disc_res jsonb;
  v_disc bigint;
  v_rec_code text := null;
  v_rec_total bigint := null;
  v_rec_name text := null;
  v_cur_eligible boolean := null;
  v_cur_total bigint := null;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array(
    format('Comparison interval=%s, currency=%s', v_interval, v_cur),
    'Plans exceeding a cap without an overage rate are ineligible; existing plan is never silently upgraded'
  );
  v_req_quote boolean := false;
  v_eff_seats integer;
  v_eff_stores integer;
  v_eff_imports integer;
  v_eff_ai integer;
  v_eff_rfq integer;
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_org_id is not null and v_current_plan is null then
    select s.plan_code into v_current_plan
      from public.subscriptions s
     where s.org_id = v_org_id and s.status in ('active','trialing','grace')
     order by s.updated_at desc
     limit 1;
  end if;

  select exists (
    select 1 from public.subscription_plan_versions spv
    join public.subscription_plans sp on sp.code = spv.plan_code
     where sp.active = true
       and public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
       and (v_scope = 'all' or spv.service_scope = v_scope or sp.service_scope = v_scope or spv.service_scope = 'all')
  ) into v_has_typed;

  if v_has_typed then
    for v_rec in
      select sp.code, sp.name, sp.sort_order, sp.service_scope as catalog_scope, spv.*
        from public.subscription_plans sp
        join public.subscription_plan_versions spv on spv.plan_code = sp.code
       where sp.active = true
         and public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
         and (v_scope = 'all' or coalesce(spv.service_scope, sp.service_scope) in (v_scope, 'all'))
         and (spv.billing_interval is null or spv.billing_interval = v_interval)
         and spv.currency = v_cur
       order by sp.sort_order asc, sp.code asc, spv.effective_from desc nulls last, spv.version desc
    loop
      v_eligible := true;
      v_reasons := '{}';
      v_overage := 0;

      v_ov := null;
      if v_org_id is not null then
        select * into v_ov
          from public.subscription_overrides o
         where o.org_id = v_org_id
           and (o.plan_code is null or o.plan_code = v_rec.code)
           and o.status = 'active'
           and (o.effective_from is null or o.effective_from <= v_as_of)
           and (o.effective_to is null or o.effective_to > v_as_of)
         order by (o.plan_code is not null) desc, o.created_at desc
         limit 1;
      end if;

      v_eff_seats := coalesce(v_ov.seats_limit, v_rec.seats_limit);
      v_eff_stores := coalesce(v_ov.stores_limit, v_rec.stores_limit);
      v_eff_imports := coalesce(v_ov.imports_month_limit, v_rec.imports_month_limit);
      v_eff_ai := coalesce(v_ov.ai_usage_limit, v_rec.ai_usage_limit);
      v_eff_rfq := coalesce(v_ov.rfq_allowance_count, v_rec.rfq_allowance_count);

      if v_rec.rate_status = 'DISABLED' then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'PLAN_DISABLED');
      end if;

      if v_eff_seats is not null and v_seats > v_eff_seats then
        if v_rec.overage_seat_minor is not null then
          v_overage := v_overage + ((v_seats - v_eff_seats)::bigint * v_rec.overage_seat_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'SEATS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_stores is not null and v_stores > v_eff_stores then
        if v_rec.overage_store_minor is not null then
          v_overage := v_overage + ((v_stores - v_eff_stores)::bigint * v_rec.overage_store_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'STORES_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_rec.live_products_limit is not null and v_live_prods > v_rec.live_products_limit then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'LIVE_PRODUCTS_LIMIT_EXCEEDED');
      end if;

      if v_eff_imports is not null and v_imports > v_eff_imports then
        if v_rec.overage_import_minor is not null then
          v_overage := v_overage + ((v_imports - v_eff_imports)::bigint * v_rec.overage_import_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'IMPORTS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_rec.orders_month_limit is not null and v_orders > v_rec.orders_month_limit then
        if v_rec.overage_order_minor is not null then
          v_overage := v_overage + ((v_orders - v_rec.orders_month_limit)::bigint * v_rec.overage_order_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'ORDERS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_ai is not null and v_ai > v_eff_ai then
        if v_rec.overage_ai_unit_minor is not null then
          v_overage := v_overage + ((v_ai - v_eff_ai)::bigint * v_rec.overage_ai_unit_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'AI_USAGE_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_rfq is not null and v_rfqs > v_eff_rfq then
        if v_rec.overage_rfq_minor is not null then
          v_overage := v_overage + ((v_rfqs - v_eff_rfq)::bigint * v_rec.overage_rfq_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'RFQ_ALLOWANCE_EXCEEDED');
        end if;
      end if;

      if v_ov.custom_amount_minor is not null then
        v_base := v_ov.custom_amount_minor;
      elsif v_interval = 'annual' then
        v_base := coalesce(v_rec.annual_amount_minor, case when v_rec.amount_minor is not null then v_rec.amount_minor * 12 else null end);
      else
        v_base := v_rec.amount_minor;
      end if;

      if v_rec.rate_status in ('UNSET', 'QUOTE_REQUIRED') or v_base is null then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'QUOTE_REQUIRED');
        v_total := null;
        v_disc := 0;
        v_req_quote := true;
      else
        v_disc_res := public._pricing_apply_discounts(
          v_base + v_overage, v_org_id, 'subscription', coalesce(v_rec.service_scope, v_rec.catalog_scope), v_rec.code,
          p_request ->> 'country', p_request ->> 'promo_code', v_cur, v_as_of, v_sim_sched,
          null, null, null, null
        );
        v_disc := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
        v_total := greatest(0::bigint, v_base + v_overage - v_disc);
      end if;

      v_rate_ids := array_append(v_rate_ids, v_rec.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'subscription_plan_versions', 'id', v_rec.id, 'plan_code', v_rec.code, 'version', v_rec.version));

      if v_current_plan = v_rec.code then
        v_cur_eligible := v_eligible;
        v_cur_total := v_total;
      end if;

      if v_eligible and v_total is not null then
        if v_rec_total is null or v_total < v_rec_total then
          v_rec_total := v_total;
          v_rec_code := v_rec.code;
          v_rec_name := v_rec.name;
        end if;
      end if;

      v_plans := v_plans || jsonb_build_array(jsonb_build_object(
        'plan_code', v_rec.code,
        'plan_name', v_rec.name,
        'service_scope', coalesce(v_rec.service_scope, v_rec.catalog_scope),
        'billing_interval', v_interval,
        'rate_status', v_rec.rate_status,
        'display_state', public.pricing_classify(v_total, v_rec.rate_status),
        'eligible', v_eligible,
        'ineligible_reasons', to_jsonb(v_reasons),
        'base_minor', v_base,
        'overage_minor', v_overage,
        'discount_minor', v_disc,
        'total_minor', v_total,
        'currency', v_cur,
        'rate_version_id', v_rec.id
      ));
    end loop;
  else
    -- Legacy fallback: dropship_plans + saas_plans (read-only mirror when typed versions empty)
    v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: dropship_plans / saas_plans (typed subscription_plan_versions empty)');
    if v_scope in ('all', 'dropship') then
      for v_rec in
        select * from public.dropship_plans where active = true and currency = v_cur order by sort_order asc, code asc
      loop
        v_eligible := true;
        v_reasons := '{}';
        if v_rec.stores_limit is not null and v_stores > v_rec.stores_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'STORES_LIMIT_EXCEEDED');
        end if;
        if v_rec.live_products_limit is not null and v_live_prods > v_rec.live_products_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'LIVE_PRODUCTS_LIMIT_EXCEEDED');
        end if;
        if v_rec.orders_month_limit is not null and v_orders > v_rec.orders_month_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'ORDERS_LIMIT_EXCEEDED');
        end if;
        v_base := case when v_interval = 'annual' then v_rec.price_cents * 12 else v_rec.price_cents end;
        v_total := v_base;
        if v_current_plan = v_rec.code then v_cur_eligible := v_eligible; v_cur_total := v_total; end if;
        if v_eligible and (v_rec_total is null or v_total < v_rec_total) then
          v_rec_total := v_total; v_rec_code := v_rec.code; v_rec_name := v_rec.name;
        end if;
        v_plans := v_plans || jsonb_build_array(jsonb_build_object(
          'plan_code', v_rec.code, 'plan_name', v_rec.name, 'service_scope', 'dropship',
          'billing_interval', v_interval, 'rate_status', case when v_total = 0 then 'FIXED' else 'FIXED' end,
          'display_state', public.pricing_classify(v_total, 'FIXED'),
          'eligible', v_eligible, 'ineligible_reasons', to_jsonb(v_reasons),
          'base_minor', v_base, 'overage_minor', 0, 'discount_minor', 0, 'total_minor', v_total,
          'currency', v_cur, 'legacy_source', 'dropship_plans'
        ));
      end loop;
    end if;
    if v_scope in ('all', 'platform', 'saas') then
      for v_rec in
        select * from public.saas_plans where active = true and currency = v_cur and billing_interval = v_interval order by sort_order asc, code asc
      loop
        v_eligible := true;
        v_base := v_rec.price_cents;
        v_total := v_base;
        if v_current_plan = v_rec.code then v_cur_eligible := true; v_cur_total := v_total; end if;
        if v_rec_total is null or v_total < v_rec_total then
          v_rec_total := v_total; v_rec_code := v_rec.code; v_rec_name := v_rec.name;
        end if;
        v_plans := v_plans || jsonb_build_array(jsonb_build_object(
          'plan_code', v_rec.code, 'plan_name', v_rec.name, 'service_scope', v_rec.service,
          'billing_interval', v_rec.billing_interval, 'rate_status', 'FIXED',
          'display_state', public.pricing_classify(v_total, 'FIXED'),
          'eligible', true, 'ineligible_reasons', '[]'::jsonb,
          'base_minor', v_base, 'overage_minor', 0, 'discount_minor', 0, 'total_minor', v_total,
          'currency', v_cur, 'legacy_source', 'saas_plans'
        ));
      end loop;
    end if;
  end if;

  if v_rec_code is not null then
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', 'recommended_plan:' || v_rec_code,
      'label', coalesce(v_rec_name, v_rec_code),
      'rate_status', 'FIXED',
      'display_state', public.pricing_classify(v_rec_total, 'FIXED'),
      'formula', format('lowest eligible total for %s (%s)', v_rec_code, v_interval),
      'base_minor', v_rec_total,
      'qty', 1,
      'unit', case when v_interval = 'annual' then 'per_year' else 'per_month' end,
      'unit_rate_minor', v_rec_total,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', v_rec_total,
      'due_later_minor', 0,
      'amount_minor', v_rec_total
    ));
  end if;

  return jsonb_build_object(
    'ok', v_rec_code is not null,
    'calc_code', 'A',
    'calculation_version', 1,
    'currency', v_cur,
    'rate_version_ids', v_rate_ids,
    'rate_version_refs', v_rate_refs,
    'plans', v_plans,
    'recommended_plan_code', v_rec_code,
    'recommended_total_minor', v_rec_total,
    'current_plan_code', v_current_plan,
    'current_plan_eligible', v_cur_eligible,
    'current_plan_total_minor', v_cur_total,
    'auto_upgraded', false,
    'requires_explicit_upgrade_consent', v_current_plan is not null and v_rec_code is not null and v_rec_code <> v_current_plan,
    'lines', v_lines,
    'inclusions', '[]'::jsonb,
    'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions,
    'formula_summary', case when v_rec_code is not null then format('recommended=%s (%s)', v_rec_code, v_rec_total) else 'NO_ELIGIBLE_PLAN' end,
    'subtotal_minor', v_rec_total,
    'discount_minor', 0,
    'surcharge_minor', 0,
    'tax_minor', 0,
    'total_due_now_minor', v_rec_total,
    'total_due_later_minor', 0,
    'total_minor', v_rec_total,
    'requires_quote', v_req_quote and v_rec_code is null,
    'blocked_reasons', case when v_rec_code is null then jsonb_build_array('NO_ELIGIBLE_PLAN') else '[]'::jsonb end,
    'staff_only_details', '{}'::jsonb
  );
end $$;

revoke all on function public._pricing_calc_a_membership(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_a_membership(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator B: RFQ & Sample ─────────────────────────
create or replace function public._pricing_calc_b_rfq_sample(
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
  v_kind text := lower(btrim(coalesce(nullif(p_request ->> 'request_kind', ''), nullif(p_request ->> 'service_code', ''), 'rfq')));
  v_priority text := lower(btrim(coalesce(nullif(p_request ->> 'priority_tier', ''), 'standard')));
  v_complexity text := lower(btrim(coalesce(nullif(p_request ->> 'rfq_complexity', ''), 'standard')));
  v_line_count integer := greatest(1, coalesce((p_request ->> 'line_count')::integer, 1));
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_sample_unit_minor bigint := (p_request ->> 'sample_unit_price_minor')::bigint;
  v_follow_on_minor bigint := (p_request ->> 'follow_on_order_minor')::bigint;
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_contract public.customer_contract_rates;
  v_svc public.service_rate_versions;
  v_trial public.rfq_trial_usage;
  v_cred public.rfq_credit_balances;
  v_billing_mode text := null;
  v_base_minor bigint := null;
  v_surcharge_minor bigint := 0;
  v_goods_minor bigint := 0;
  v_sample_credit_minor bigint := 0;
  v_extra_lines integer := 0;
  v_legacy_fee bigint;
  v_disc_res jsonb;
  v_disc_minor bigint := 0;
  v_total_minor bigint := null;
  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_rate_status public.pricing_rate_status := 'UNSET';
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_kind in ('rfq', 'dropship_request') then
    -- 1) Allowance-first: trial allowance -> RFQ credits (strictly mutual exclusion)
    if v_org_id is not null then
      select * into v_trial from public.rfq_trial_usage where org_id = v_org_id;
      if v_trial.org_id is not null and v_trial.allowance_granted is not null and v_trial.used_count < v_trial.allowance_granted then
        v_billing_mode := 'trial';
        v_lines := jsonb_build_array(jsonb_build_object(
          'code', v_kind, 'label', v_kind || ' (lifetime trial allowance)',
          'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
          'formula', format('trial_remaining=%s', v_trial.allowance_granted - v_trial.used_count),
          'base_minor', 0, 'qty', 1, 'unit', 'per_rfq', 'unit_rate_minor', 0,
          'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'due_now_minor', 0, 'due_later_minor', 0, 'amount_minor', 0
        ));
        return jsonb_build_object(
          'ok', true, 'calc_code', 'B', 'calculation_version', 1, 'currency', v_cur,
          'billing_mode', 'trial', 'pricing_status', 'FREE',
          'trial_remaining', v_trial.allowance_granted - v_trial.used_count,
          'credits_remaining', coalesce((select credits_remaining from public.rfq_credit_balances where org_id = v_org_id), 0),
          'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
          'lines', v_lines, 'inclusions', jsonb_build_array(jsonb_build_object('code', 'rfq_trial', 'reason', 'lifetime_trial_allowance')),
          'exclusions', '[]'::jsonb, 'assumptions', jsonb_build_array('Trial allowance applied first; no promos stacked'),
          'formula_summary', 'TRIAL_ALLOWANCE',
          'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
          'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
        );
      end if;

      select * into v_cred from public.rfq_credit_balances where org_id = v_org_id;
      if v_cred.org_id is not null and v_cred.credits_remaining > 0 then
        v_billing_mode := 'credit';
        v_lines := jsonb_build_array(jsonb_build_object(
          'code', v_kind, 'label', v_kind || ' (1 RFQ credit)',
          'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
          'formula', format('credit_balance=%s -> debit 1', v_cred.credits_remaining),
          'base_minor', 0, 'qty', 1, 'unit', 'per_rfq', 'unit_rate_minor', 0,
          'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'due_now_minor', 0, 'due_later_minor', 0, 'amount_minor', 0
        ));
        return jsonb_build_object(
          'ok', true, 'calc_code', 'B', 'calculation_version', 1, 'currency', v_cur,
          'billing_mode', 'credit', 'pricing_status', 'FREE',
          'trial_remaining', 0,
          'credits_remaining', v_cred.credits_remaining,
          'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
          'lines', v_lines, 'inclusions', jsonb_build_array(jsonb_build_object('code', 'rfq_credit', 'reason', 'credit_balance_consumed')),
          'exclusions', '[]'::jsonb, 'assumptions', jsonb_build_array('Credit unit applied before fee; mutually exclusive with cash fee'),
          'formula_summary', 'RFQ_CREDIT',
          'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
          'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
        );
      end if;
    end if;

    -- 2) Contract / Service Rate Versions
    v_contract := public._pricing_resolve_contract_rate(v_org_id, v_kind, v_plan_code, null, v_country, null, 'SRC', v_as_of, v_sim_sched);
    if v_contract.id is not null and (
      v_contract.rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or v_contract.amount_minor is not null
    ) then
      v_rate_status := v_contract.rate_status;
      v_base_minor := v_contract.amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version));
    else
      select s.* into v_svc
        from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
         and s.service_code = v_kind
         and s.currency = v_cur
         and (s.plan_code is null or s.plan_code = v_plan_code)
         and (s.country is null or s.country = v_country)
       order by (s.plan_code is not null)::int desc, (s.country is not null)::int desc, s.effective_from desc nulls last, s.version desc
       limit 1;

      if v_svc.id is not null then
        v_rate_status := v_svc.rate_status;
        v_base_minor := v_svc.amount_minor;
        v_rate_ids := array_append(v_rate_ids, v_svc.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version));
      else
        -- Legacy fallback: current_service_price(v_kind, v_cur)
        v_legacy_fee := public.current_service_price(v_kind, v_cur);
        v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: current_service_price');
        if v_legacy_fee is null then
          v_rate_status := 'QUOTE_REQUIRED';
          v_base_minor := null;
        elsif v_legacy_fee = 0 then
          v_rate_status := 'FIXED';
          v_base_minor := 0;
        else
          v_rate_status := 'FIXED';
          v_base_minor := v_legacy_fee;
        end if;
      end if;
    end if;

    if v_rate_status = 'DISABLED' then
      v_blocked := array['RATE_DISABLED'];
    elsif v_rate_status in ('UNSET', 'QUOTE_REQUIRED') or (v_rate_status <> 'INCLUDED' and v_rate_status <> 'TIERED' and v_base_minor is null) then
      v_requires_quote := true;
      v_billing_mode := 'quote_required';
      v_blocked := array['QUOTE_REQUIRED'];
    elsif v_rate_status = 'INCLUDED' then
      v_base_minor := 0;
      v_billing_mode := 'free';
    else
      if v_svc.id is not null and v_rate_status = 'TIERED' then
        select t.amount_minor into v_base_minor
          from public.service_rate_tiers t
         where t.rate_version_id = v_svc.id
           and v_line_count >= t.min_qty and (t.max_qty is null or v_line_count <= t.max_qty)
         order by t.min_qty desc limit 1;
        if v_base_minor is null then
          v_requires_quote := true;
          v_billing_mode := 'quote_required';
          v_blocked := array['QUOTE_REQUIRED'];
        end if;
      end if;

      if not v_requires_quote then
        -- Priority & special-line surcharges from service_rate_versions
        if v_svc.id is not null then
          if v_priority = 'priority' then
            v_surcharge_minor := v_surcharge_minor + coalesce(v_svc.priority_surcharge_minor, 0)
              + coalesce(public.pricing_apply_bp(v_base_minor, v_svc.priority_surcharge_bp, v_cur), 0);
          end if;
          if v_complexity = 'special' or (v_svc.included_lines_cap is not null and v_line_count > v_svc.included_lines_cap) then
            v_extra_lines := case
              when v_svc.included_lines_cap is not null then greatest(1, v_line_count - v_svc.included_lines_cap)
              else 1
            end;
            v_surcharge_minor := v_surcharge_minor + (v_extra_lines::bigint * coalesce(v_svc.special_line_minor, 0));
          end if;
        end if;

        if v_base_minor > 0 then
          v_disc_res := public._pricing_apply_discounts(
            v_base_minor, v_org_id, v_kind, 'SRC', v_plan_code, v_country, p_request ->> 'promo_code',
            v_cur, v_as_of, v_sim_sched, v_contract.discount_bp, null, null, null
          );
          v_disc_minor := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
        end if;
        v_total_minor := greatest(0::bigint, v_base_minor + v_surcharge_minor - v_disc_minor);
        v_billing_mode := case when v_total_minor = 0 then 'free' else 'fee' end;
      end if;
    end if;

    v_lines := jsonb_build_array(jsonb_build_object(
      'code', v_kind,
      'label', case when v_kind = 'dropship_request' then 'Dropship product request' else 'Sourcing RFQ' end,
      'rate_status', v_rate_status,
      'display_state', case when v_requires_quote then 'QUOTE_REQUIRED' else public.pricing_classify(v_total_minor, v_rate_status) end,
      'formula', case when v_requires_quote then 'UNSET -> QUOTE_REQUIRED' when v_total_minor = 0 then 'FREE' else format('base(%s)+surcharge(%s)-disc(%s)', v_base_minor, v_surcharge_minor, v_disc_minor) end,
      'base_minor', v_base_minor,
      'qty', v_line_count,
      'unit', 'per_rfq',
      'unit_rate_minor', v_base_minor,
      'discount_minor', v_disc_minor,
      'surcharge_minor', v_surcharge_minor,
      'tax_minor', 0,
      'due_now_minor', v_total_minor,
      'due_later_minor', 0,
      'amount_minor', v_total_minor
    ));

    return jsonb_build_object(
      'ok', not v_requires_quote and cardinality(v_blocked) = 0,
      'calc_code', 'B',
      'calculation_version', 1,
      'currency', v_cur,
      'billing_mode', v_billing_mode,
      'pricing_status', case when v_requires_quote then 'QUOTE_REQUIRED' when coalesce(v_total_minor, 0) = 0 then 'FREE' else 'PRICED' end,
      'trial_remaining', case when v_trial.allowance_granted is not null then greatest(0, v_trial.allowance_granted - v_trial.used_count) else null end,
      'credits_remaining', coalesce(v_cred.credits_remaining, 0),
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', v_assumptions,
      'formula_summary', coalesce(v_lines -> 0 ->> 'formula', ''),
      'subtotal_minor', v_base_minor,
      'discount_minor', v_disc_minor,
      'surcharge_minor', v_surcharge_minor,
      'tax_minor', 0,
      'total_due_now_minor', v_total_minor,
      'total_due_later_minor', 0,
      'total_minor', v_total_minor,
      'requires_quote', v_requires_quote,
      'blocked_reasons', to_jsonb(v_blocked),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Sample handling + sample goods + follow-on sample credit rebate
  select s.* into v_svc
    from public.service_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
     and s.service_code = 'sample'
     and s.currency = v_cur
   order by s.effective_from desc nulls last, s.version desc
   limit 1;

  if v_svc.id is not null then
    v_rate_status := v_svc.rate_status;
    v_base_minor := v_svc.amount_minor;
    v_rate_ids := array_append(v_rate_ids, v_svc.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version));
    if v_svc.sample_max_qty is not null and v_qty > v_svc.sample_max_qty then
      v_blocked := array_append(v_blocked, 'SAMPLE_MAX_QTY_EXCEEDED');
    end if;
  else
    v_legacy_fee := public.current_service_price('sample', v_cur);
    v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: current_service_price(''sample'')');
    if v_legacy_fee is null then
      v_rate_status := 'QUOTE_REQUIRED'; v_base_minor := null; v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
    else
      v_rate_status := 'FIXED'; v_base_minor := v_legacy_fee;
    end if;
  end if;

  v_goods_minor := coalesce(v_sample_unit_minor, 0) * v_qty::bigint;
  if v_svc.id is not null and v_svc.sample_credit_eligible and v_follow_on_minor is not null and v_svc.sample_credit_max_bp is not null then
    v_sample_credit_minor := least(
      coalesce(v_base_minor, 0) + v_goods_minor,
      public.pricing_apply_bp(v_follow_on_minor, v_svc.sample_credit_max_bp, v_cur)
    );
  end if;

  if not v_requires_quote and v_base_minor is not null then
    v_total_minor := v_base_minor + v_goods_minor;
  end if;

  v_lines := jsonb_build_array(jsonb_build_object(
    'code', 'sample_handling', 'label', 'Sample handling fee',
    'rate_status', v_rate_status,
    'display_state', case when v_requires_quote then 'QUOTE_REQUIRED' else public.pricing_classify(v_base_minor, v_rate_status) end,
    'formula', case when v_requires_quote then 'QUOTE_REQUIRED' when v_base_minor = 0 then 'FREE' else format('fixed(%s)', v_base_minor) end,
    'base_minor', v_base_minor, 'qty', 1, 'unit', 'per_request', 'unit_rate_minor', v_base_minor,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'due_now_minor', v_base_minor, 'due_later_minor', 0, 'amount_minor', v_base_minor
  ));
  if v_goods_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'sample_goods', 'label', 'Sample units', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
      'formula', format('%s * %s', v_qty, v_sample_unit_minor), 'base_minor', v_goods_minor, 'qty', v_qty, 'unit', 'per_unit',
      'unit_rate_minor', v_sample_unit_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'due_now_minor', v_goods_minor, 'due_later_minor', 0, 'amount_minor', v_goods_minor
    ));
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'B',
    'calculation_version', 1,
    'currency', v_cur,
    'billing_mode', case when v_requires_quote then 'quote_required' when coalesce(v_total_minor, 0) = 0 then 'free' else 'fee' end,
    'pricing_status', case when v_requires_quote then 'QUOTE_REQUIRED' when coalesce(v_total_minor, 0) = 0 then 'FREE' else 'PRICED' end,
    'sample_credit_rebate_minor', v_sample_credit_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions, 'assumptions', v_assumptions,
    'formula_summary', format('handling(%s)+goods(%s)', coalesce(v_base_minor::text, 'QUOTE_REQUIRED'), v_goods_minor),
    'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
  );
end $$;

revoke all on function public._pricing_calc_b_rfq_sample(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_b_rfq_sample(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator C: Sourcing (Commission Tiers/Floors or Resale) ─────────────────────────
create or replace function public._pricing_calc_c_sourcing(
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
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_cat_id uuid := nullif(btrim(coalesce(p_request ->> 'category_id', '')), '')::uuid;
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'auto')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_sup_cost_unit bigint := (p_request ->> 'supplier_cost_minor')::bigint;
  v_order_val bigint := (p_request ->> 'order_value_minor')::bigint;
  v_tier_unit bigint := null;
  v_tier_cur text;
  v_prod public.products;

  v_contract public.customer_contract_rates;
  v_pcv public.purchasing_commission_versions;
  v_comm public.commercial_rule_versions;
  v_pct public.purchasing_commission_tiers;
  v_comm_mode text;
  v_comm_minor bigint := null;
  v_rate_bp integer := null;
  v_flat_minor bigint := null;
  v_floor_minor bigint := null;
  v_min_margin_bp integer := null;
  v_markup_bp integer := null;
  v_sell_unit bigint := null;
  v_goods_total bigint := null;
  v_total_minor bigint := null;
  v_margin_bp integer := null;
  v_below_min_margin boolean := false;
  v_disclose boolean := true;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_formula text := '';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_prod_id is not null then
    select * into v_prod from public.products where id = v_prod_id;
    v_cat_id := coalesce(v_cat_id, v_prod.category_id);
    select pt.unit_price_cents, pt.currency into v_tier_unit, v_tier_cur
      from public.price_tiers pt
     where pt.product_id = v_prod_id and pt.min_qty <= v_qty
     order by pt.min_qty desc limit 1;
    if v_tier_unit is not null and v_tier_cur <> v_cur then
      v_tier_unit := public.convert_amount(v_tier_unit, v_tier_cur, v_cur, null);
    end if;
    if v_sup_cost_unit is null then
      select pc.supplier_cost_cents into v_sup_cost_unit from public.product_costs pc where pc.product_id = v_prod_id;
    end if;
  end if;

  if v_order_val is null and v_tier_unit is not null then
    v_order_val := v_tier_unit * v_qty::bigint;
  elsif v_order_val is null and v_sup_cost_unit is not null then
    v_order_val := v_sup_cost_unit * v_qty::bigint;
  end if;

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    v_min_margin_bp := v_comm.sourcing_min_margin_bp;
  end if;

  if v_mode = 'resale' or (v_mode = 'auto' and v_sup_cost_unit is not null and (p_request ? 'markup_bp' or v_prod.markup_pct is not null or (v_comm.id is not null and v_comm.default_catalog_markup_bp is not null))) then
    -- Resale mode
    v_contract := public._pricing_resolve_contract_rate(v_org_id, 'sourcing_resale', null, null, v_country, v_prod_id, 'SRC', v_as_of, v_sim_sched);
    if v_contract.id is not null and v_contract.rate_bp is not null then
      v_markup_bp := v_contract.rate_bp;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
    elsif p_request ? 'markup_bp' and (p_request ->> 'markup_bp') is not null then
      v_markup_bp := (p_request ->> 'markup_bp')::integer;
    elsif v_prod.markup_pct is not null then
      v_markup_bp := round(v_prod.markup_pct * 100)::integer;
    elsif v_comm.id is not null and v_comm.default_catalog_markup_bp is not null then
      v_markup_bp := v_comm.default_catalog_markup_bp;
    end if;

    if v_sup_cost_unit is null or v_markup_bp is null then
      v_requires_quote := true;
      v_blocked := array['QUOTE_REQUIRED'];
      v_formula := 'RESALE_UNSET -> QUOTE_REQUIRED';
    else
      if v_comm.id is not null and v_comm.catalog_max_markup_bp is not null and v_markup_bp > v_comm.catalog_max_markup_bp then
        v_markup_bp := v_comm.catalog_max_markup_bp;
      end if;
      v_sell_unit := v_sup_cost_unit + public.pricing_apply_bp(v_sup_cost_unit, v_markup_bp, v_cur);
      if v_prod.min_price_cents is not null then
        v_sell_unit := greatest(v_sell_unit, v_prod.min_price_cents);
      end if;
      v_goods_total := v_sell_unit * v_qty::bigint;
      v_total_minor := v_goods_total;
      if v_sell_unit > 0 then
        v_margin_bp := floor(((v_sell_unit - v_sup_cost_unit)::numeric * 10000.0) / v_sell_unit::numeric)::integer;
        if v_min_margin_bp is not null and v_margin_bp < v_min_margin_bp then
          v_below_min_margin := true;
        end if;
      end if;
      v_formula := format('unit_sell(%s) * qty(%s)', v_sell_unit, v_qty);
      v_lines := jsonb_build_array(jsonb_build_object(
        'code', 'sourcing_resale', 'label', 'Sourcing goods (resale)',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_total_minor, 'USAGE'),
        'formula', v_formula, 'base_minor', v_total_minor, 'qty', v_qty, 'unit', 'per_unit',
        'unit_rate_minor', v_sell_unit, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'due_now_minor', v_total_minor, 'due_later_minor', 0, 'amount_minor', v_total_minor
      ));
    end if;

    return jsonb_build_object(
      'ok', not v_requires_quote, 'calc_code', 'C', 'calculation_version', 1, 'mode', 'resale',
      'currency', v_cur, 'unit_price_minor', v_sell_unit, 'below_min_margin', v_below_min_margin,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', v_assumptions || jsonb_build_array('Resale mode hides supplier cost & markup from customer projection'),
      'formula_summary', v_formula,
      'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
      'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'supplier_cost_minor', case when v_sup_cost_unit is not null then v_sup_cost_unit * v_qty::bigint else null end,
        'markup_bp', v_markup_bp, 'margin_bp', v_margin_bp, 'min_margin_bp', v_min_margin_bp, 'below_min_margin', v_below_min_margin
      )) else '{}'::jsonb end
    );
  end if;

  -- Commission mode: Precedence contract -> purchasing_commission_versions -> commercial_rule_versions
  v_contract := public._pricing_resolve_contract_rate(v_org_id, 'purchasing_commission', null, null, v_country, v_prod_id, 'SRC', v_as_of, v_sim_sched);
  if v_contract.id is not null and (v_contract.rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or v_contract.amount_minor is not null or v_contract.rate_bp is not null) then
    v_rate_ids := array_append(v_rate_ids, v_contract.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version));
    if v_contract.rate_status in ('UNSET','QUOTE_REQUIRED') then
      v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
    elsif v_contract.rate_status = 'DISABLED' then
      v_blocked := array['RATE_DISABLED'];
    elsif v_contract.rate_status = 'INCLUDED' then
      v_comm_minor := 0;
    elsif v_contract.rate_status = 'FIXED' then
      v_comm_minor := v_contract.amount_minor;
    else
      v_rate_bp := v_contract.rate_bp;
      v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_rate_bp, v_cur);
    end if;
    v_min_margin_bp := coalesce(v_contract.min_margin_bp, v_min_margin_bp);
  else
    select p.* into v_pcv
      from public.purchasing_commission_versions p
     where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
       and p.currency = v_cur
       and (p.org_id is null or p.org_id = v_org_id)
       and (p.category_id is null or p.category_id = v_cat_id)
       and (p.min_order_value_minor is null or coalesce(v_order_val, 0) >= p.min_order_value_minor)
       and (p.max_order_value_minor is null or coalesce(v_order_val, 0) <= p.max_order_value_minor)
     order by ((p.org_id is not null)::int * 2 + (p.category_id is not null)::int) desc, p.effective_from desc nulls last, p.version desc
     limit 1;

    if v_pcv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_pcv.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'purchasing_commission_versions', 'id', v_pcv.id, 'version', v_pcv.version));
      v_disclose := v_pcv.disclose_to_customer;
      v_min_margin_bp := coalesce(v_pcv.min_margin_bp, v_min_margin_bp);
      if v_pcv.rate_status = 'DISABLED' then
        v_blocked := array['RATE_DISABLED'];
      elsif v_pcv.rate_status in ('UNSET','QUOTE_REQUIRED') then
        v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
      elsif v_pcv.rate_status = 'INCLUDED' then
        v_comm_minor := 0;
      else
        v_comm_mode := coalesce(v_pcv.commission_mode, case when v_pcv.rate_status = 'TIERED' then 'tiered' when v_pcv.rate_status = 'FIXED' then 'flat' else 'bp' end);
        if v_comm_mode = 'tiered' then
          select t.* into v_pct
            from public.purchasing_commission_tiers t
           where t.rate_version_id = v_pcv.id
             and coalesce(v_order_val, 0) >= t.min_order_value_minor
             and (t.max_order_value_minor is null or coalesce(v_order_val, 0) <= t.max_order_value_minor)
           order by t.min_order_value_minor desc
           limit 1;
          if v_pct.id is null then
            v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
          else
            v_comm_minor := coalesce(v_pct.amount_minor, 0) + coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pct.rate_bp, v_cur), 0);
            if v_pct.floor_amount_minor is not null then
              v_comm_minor := greatest(v_comm_minor, v_pct.floor_amount_minor);
              v_floor_minor := v_pct.floor_amount_minor;
            end if;
          end if;
        elsif v_comm_mode = 'flat' then
          v_comm_minor := v_pcv.amount_minor;
        elsif v_comm_mode = 'max_of' then
          v_comm_minor := greatest(coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur), 0), coalesce(v_pcv.amount_minor, 0));
        elsif v_comm_mode = 'sum' then
          v_comm_minor := coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.amount_minor, 0);
        else
          v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur);
        end if;
        if v_comm_minor is not null then
          if v_pcv.min_amount_minor is not null then v_comm_minor := greatest(v_comm_minor, v_pcv.min_amount_minor); end if;
          if v_pcv.max_amount_minor is not null then v_comm_minor := least(v_comm_minor, v_pcv.max_amount_minor); end if;
        end if;
      end if;
    elsif v_comm.id is not null and (v_comm.sourcing_commission_bp is not null or v_comm.sourcing_commission_flat_minor is not null) then
      v_comm_mode := coalesce(v_comm.sourcing_commission_mode, 'bp');
      if v_comm_mode = 'flat' then v_comm_minor := v_comm.sourcing_commission_flat_minor;
      elsif v_comm_mode = 'max_of' then v_comm_minor := greatest(coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur), 0), coalesce(v_comm.sourcing_commission_flat_minor, 0));
      elsif v_comm_mode = 'sum' then v_comm_minor := coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur), 0) + coalesce(v_comm.sourcing_commission_flat_minor, 0);
      else v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur);
      end if;
    else
      v_requires_quote := true;
      v_blocked := array['QUOTE_REQUIRED'];
    end if;
  end if;

  if not v_requires_quote and cardinality(v_blocked) = 0 and v_comm_minor is not null then
    v_goods_total := coalesce(v_order_val, 0);
    v_total_minor := v_goods_total + v_comm_minor;
    v_formula := format('goods(%s) + commission(%s)', v_goods_total, v_comm_minor);
    v_lines := jsonb_build_array(
      jsonb_build_object(
        'code', 'goods', 'label', 'Goods subtotal', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
        'formula', format('order_value(%s)', v_goods_total), 'base_minor', v_goods_total, 'qty', v_qty, 'unit', 'per_order',
        'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0, 'due_now_minor', v_goods_total, 'due_later_minor', 0, 'amount_minor', v_goods_total
      ),
      jsonb_build_object(
        'code', 'purchasing_commission', 'label', 'Purchasing commission', 'rate_status', case when v_comm_minor = 0 then 'FIXED' else 'PERCENTAGE' end,
        'display_state', public.pricing_classify(v_comm_minor, 'FIXED'),
        'formula', coalesce(v_comm_mode, 'bp') || case when v_floor_minor is not null then format(' (floor %s)', v_floor_minor) else '' end,
        'base_minor', v_comm_minor, 'qty', 1, 'unit', 'per_order',
        'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0, 'due_now_minor', v_comm_minor, 'due_later_minor', 0, 'amount_minor', v_comm_minor
      )
    );
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'C', 'calculation_version', 1, 'mode', 'commission', 'currency', v_cur,
    'commission_minor', case when v_disclose or p_can_see_costs then v_comm_minor else null end,
    'tier_floor_applied', v_floor_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions,
    'formula_summary', coalesce(nullif(v_formula, ''), 'QUOTE_REQUIRED'),
    'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'commission_minor', v_comm_minor, 'min_margin_bp', v_min_margin_bp, 'floor_minor', v_floor_minor
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_c_sourcing(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_c_sourcing(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator D: Branding (Package vs Standalone, No Rebilling of Inclusions) ─────────────────────────
create or replace function public._pricing_calc_d_branding(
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
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_artwork_route text := lower(btrim(coalesce(nullif(p_request ->> 'artwork_route', ''), 'package')));
  v_rev_no integer := greatest(0, coalesce((p_request ->> 'revision_no')::integer, 0));
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_custom_pkg boolean := coalesce((p_request ->> 'custom_packaging')::boolean, false);
  v_pack_labour boolean := coalesce((p_request ->> 'pack_labour')::boolean, false);
  v_sample_setup boolean := coalesce((p_request ->> 'sample_setup')::boolean, false);
  v_methods jsonb := coalesce(p_request -> 'methods', '[]'::jsonb);
  v_cost_minor bigint := (p_request ->> 'cost_minor')::bigint;
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_br public.brand_rate_versions;
  v_bm public.brand_method_rates;
  v_m jsonb;
  v_m_code text;
  v_m_pkg text;
  v_m_qty integer;
  v_m_colours integer;
  v_m_amt bigint;

  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_subtotal bigint := 0;
  v_design_minor bigint := null;
  v_billable_revs integer := 0;
  v_rev_minor bigint := 0;
  v_pkg_minor bigint := 0;
  v_labour_minor bigint := 0;
  v_sample_minor bigint := 0;
  v_deposit_minor bigint := 0;
  v_balance_minor bigint := 0;
  v_disc_res jsonb;
  v_disc_minor bigint := 0;
  v_total_minor bigint := 0;
  v_has_box_method boolean := false;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_overlap_prevented boolean := false;
begin
  perform public.pricing_currency_exponent(v_cur);

  select b.* into v_br
    from public.brand_rate_versions b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, v_as_of, v_sim_sched)
     and b.currency = v_cur
     and (b.product_id is null or b.product_id = v_prod_id)
     and (b.plan_code is null or b.plan_code = v_plan_code)
     and (b.country is null or b.country = v_country)
   order by ((b.product_id is not null)::int * 4 + (b.plan_code is not null)::int * 2 + (b.country is not null)::int) desc,
            b.effective_from desc nulls last, b.version desc
   limit 1;

  if v_br.id is null or v_br.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
    v_requires_quote := true;
    v_blocked := array['QUOTE_REQUIRED'];
    return jsonb_build_object(
      'ok', false, 'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'brand_quote', 'label', 'Make My Brand quote', 'rate_status', 'UNSET',
        'display_state', 'QUOTE_REQUIRED', 'formula', 'UNSET -> QUOTE_REQUIRED', 'amount_minor', null
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Brand rate version unset; routed to QUOTE_REQUIRED'),
      'formula_summary', 'QUOTE_REQUIRED',
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', true, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_br.rate_status = 'DISABLED' then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', array[v_br.id], 'rate_version_refs', '[]'::jsonb,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Brand rate disabled'),
      'formula_summary', 'RATE_DISABLED',
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', jsonb_build_array('RATE_DISABLED'), 'staff_only_details', '{}'::jsonb
    );
  end if;

  v_rate_ids := array_append(v_rate_ids, v_br.id);
  v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'brand_rate_versions', 'id', v_br.id, 'version', v_br.version));

  -- 1) Design / Artwork (Package vs Standalone vs Logo Only; Package includes logo-only and included_revisions — NEVER rebill!)
  if v_artwork_route = 'package' then
    v_design_minor := coalesce(v_br.artwork_package_minor, v_br.amount_minor);
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'ARTWORK_PACKAGE_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'artwork_package', 'label', 'Branding design package',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('package_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
    v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
      'code', 'logo_only', 'reason', 'Included in branding package (never rebilled)'
    ));
    if coalesce((p_request ->> 'include_logo_addon')::boolean, false) then
      v_overlap_prevented := true;
    end if;
  elsif v_artwork_route = 'standalone' then
    v_design_minor := v_br.artwork_standalone_minor;
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'ARTWORK_STANDALONE_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'artwork_standalone', 'label', 'Standalone artwork design',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('standalone_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
  elsif v_artwork_route = 'logo_only' then
    v_design_minor := v_br.logo_only_minor;
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'LOGO_ONLY_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'logo_only', 'label', 'Logo design only',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('logo_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
  end if;

  -- 2) Revisions (first included_revisions are INCLUDED = 0, never rebilled)
  if v_rev_no > 0 then
    v_billable_revs := greatest(0, v_rev_no - coalesce(v_br.included_revisions, 0));
    if v_br.included_revisions is not null and v_br.included_revisions > 0 then
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
        'code', 'included_revisions', 'count', least(v_rev_no, v_br.included_revisions),
        'reason', format('First %s revision(s) included', v_br.included_revisions)
      ));
    end if;
    if v_billable_revs > 0 then
      if v_br.extra_revision_minor is null then
        v_requires_quote := true; v_blocked := array_append(v_blocked, 'EXTRA_REVISION_UNSET');
      else
        v_rev_minor := v_billable_revs::bigint * v_br.extra_revision_minor;
        v_subtotal := v_subtotal + v_rev_minor;
      end if;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'extra_revisions', 'label', 'Extra proof revisions',
        'rate_status', case when v_br.extra_revision_minor is null then 'UNSET' else 'USAGE' end,
        'display_state', case when v_br.extra_revision_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_rev_minor, 'USAGE') end,
        'formula', format('max(0, %s - %s) * %s', v_rev_no, coalesce(v_br.included_revisions, 0), v_br.extra_revision_minor),
        'base_minor', v_rev_minor, 'qty', v_billable_revs, 'unit', 'per_revision', 'amount_minor', case when v_br.extra_revision_minor is null then null else v_rev_minor end
      ));
    else
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'revisions_included', 'label', 'Proof revisions', 'rate_status', 'INCLUDED',
        'display_state', 'INCLUDED', 'formula', format('%s <= %s included', v_rev_no, coalesce(v_br.included_revisions, 0)),
        'base_minor', 0, 'qty', v_rev_no, 'unit', 'per_revision', 'amount_minor', 0
      ));
    end if;
  end if;

  -- 3) Physical branding methods (setup + unit + extra colour)
  for v_m in select value from jsonb_array_elements(v_methods) loop
    v_m_code := lower(btrim(coalesce(v_m ->> 'method_code', '')));
    v_m_pkg := nullif(lower(btrim(coalesce(v_m ->> 'packaging_kind', ''))), '');
    v_m_qty := greatest(1, coalesce((v_m ->> 'qty')::integer, v_qty));
    v_m_colours := greatest(1, coalesce((v_m ->> 'colours')::integer, 1));
    if v_m_code in ('box', 'inserts', 'sticker') then v_has_box_method := true; end if;

    select bm.* into v_bm
      from public.brand_method_rates bm
     where public._pricing_is_row_effective(bm.status, bm.approved_by, bm.effective_from, bm.effective_to, v_as_of, v_sim_sched)
       and bm.currency = v_cur
       and bm.method_code = v_m_code
       and (bm.packaging_kind is null or bm.packaging_kind = v_m_pkg)
       and (bm.country is null or bm.country = v_country)
     order by ((bm.packaging_kind is not null)::int * 2 + (bm.country is not null)::int) desc, bm.effective_from desc nulls last, bm.version desc
     limit 1;

    if v_bm.id is null or v_bm.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'METHOD_UNSET:' || v_m_code);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'method:' || v_m_code, 'label', 'Branding method: ' || v_m_code,
        'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED', 'amount_minor', null
      ));
      continue;
    end if;
    if v_bm.min_qty is not null and v_m_qty < v_bm.min_qty then
      v_blocked := array_append(v_blocked, 'BELOW_MOQ:' || v_m_code);
    end if;

    v_rate_ids := array_append(v_rate_ids, v_bm.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'brand_method_rates', 'id', v_bm.id, 'method_code', v_m_code, 'version', v_bm.version));
    v_m_amt := coalesce(v_bm.setup_plate_minor, 0)
      + (v_m_qty::bigint * coalesce(v_bm.per_unit_minor, v_bm.amount_minor, 0))
      + (greatest(0, v_m_colours - 1)::bigint * coalesce(v_bm.per_colour_minor, 0));
    v_subtotal := v_subtotal + v_m_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'method:' || v_m_code, 'label', 'Physical branding: ' || v_m_code,
      'rate_status', v_bm.rate_status, 'display_state', public.pricing_classify(v_m_amt, v_bm.rate_status),
      'formula', format('setup(%s) + %s*unit(%s) + %s*colour(%s)', coalesce(v_bm.setup_plate_minor, 0), v_m_qty, coalesce(v_bm.per_unit_minor, v_bm.amount_minor, 0), greatest(0, v_m_colours - 1), coalesce(v_bm.per_colour_minor, 0)),
      'base_minor', v_m_amt, 'qty', v_m_qty, 'unit', 'per_unit', 'amount_minor', v_m_amt
    ));
  end loop;

  -- 4) Custom packaging (suppressed as overlap if package/method already provides box/packaging inclusion!)
  if v_custom_pkg then
    if v_artwork_route = 'package' and v_has_box_method then
      v_overlap_prevented := true;
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
        'code', 'custom_packaging', 'reason', 'Already covered by branding method box line (overlap prevented)'
      ));
    else
      if v_br.custom_packaging_moq is not null and v_qty < v_br.custom_packaging_moq then
        v_blocked := array_append(v_blocked, 'BELOW_PACKAGING_MOQ');
      end if;
      v_pkg_minor := coalesce(v_br.custom_packaging_setup_minor, 0) + (v_qty::bigint * coalesce(v_br.custom_packaging_unit_minor, 0));
      v_subtotal := v_subtotal + v_pkg_minor;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'custom_packaging', 'label', 'Custom packaging',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_pkg_minor, 'USAGE'),
        'formula', format('setup(%s) + %s*unit(%s)', coalesce(v_br.custom_packaging_setup_minor, 0), v_qty, coalesce(v_br.custom_packaging_unit_minor, 0)),
        'base_minor', v_pkg_minor, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', v_pkg_minor
      ));
    end if;
  end if;

  -- 5) Pack labour (in package route, included if pack_labour_unit_minor = 0 or included)
  if v_pack_labour then
    if v_artwork_route = 'package' and coalesce(v_br.pack_labour_unit_minor, 0) = 0 and coalesce(v_br.pack_labour_base_minor, 0) = 0 then
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'pack_labour', 'reason', 'Pack labour free/included in package'));
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pack_labour', 'label', 'Custom pack labour', 'rate_status', 'FIXED', 'display_state', 'FREE',
        'formula', 'FREE', 'base_minor', 0, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', 0
      ));
    else
      v_labour_minor := coalesce(v_br.pack_labour_base_minor, 0) + (v_qty::bigint * coalesce(v_br.pack_labour_unit_minor, 0));
      v_subtotal := v_subtotal + v_labour_minor;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pack_labour', 'label', 'Custom pack labour', 'rate_status', 'USAGE',
        'display_state', public.pricing_classify(v_labour_minor, 'USAGE'),
        'formula', format('base(%s)+%s*unit(%s)', coalesce(v_br.pack_labour_base_minor, 0), v_qty, coalesce(v_br.pack_labour_unit_minor, 0)),
        'base_minor', v_labour_minor, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', v_labour_minor
      ));
    end if;
  end if;

  if v_sample_setup and v_br.sample_setup_minor is not null then
    v_sample_minor := v_br.sample_setup_minor;
    v_subtotal := v_subtotal + v_sample_minor;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'sample_setup', 'label', 'Brand sample setup', 'rate_status', 'FIXED',
      'display_state', public.pricing_classify(v_sample_minor, 'FIXED'),
      'formula', format('fixed(%s)', v_sample_minor), 'base_minor', v_sample_minor, 'qty', 1, 'unit', 'per_request', 'amount_minor', v_sample_minor
    ));
  end if;

  v_disc_res := public._pricing_apply_discounts(
    v_subtotal, v_org_id, 'brand', 'MMB', v_plan_code, v_country, p_request ->> 'promo_code',
    v_cur, v_as_of, v_sim_sched, null, null, v_cost_minor, null
  );
  v_disc_minor := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
  v_total_minor := greatest(0::bigint, v_subtotal - v_disc_minor);

  if v_br.deposit_bp is not null and not v_requires_quote then
    v_deposit_minor := public.pricing_apply_bp(v_total_minor, v_br.deposit_bp, v_cur);
    v_balance_minor := v_total_minor - v_deposit_minor;
  else
    v_deposit_minor := v_total_minor;
    v_balance_minor := 0;
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
    'artwork_route', v_artwork_route,
    'overlap_prevented', v_overlap_prevented,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
    'assumptions', v_assumptions || jsonb_build_array('Package route includes logo design and included revisions without rebilling'),
    'formula_summary', format('subtotal(%s) - disc(%s) = %s', v_subtotal, v_disc_minor, v_total_minor),
    'subtotal_minor', v_subtotal, 'discount_minor', v_disc_minor, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', case when v_requires_quote then null else v_deposit_minor end,
    'total_due_later_minor', case when v_requires_quote then null else v_balance_minor end,
    'total_minor', case when v_requires_quote then null else v_total_minor end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs and v_cost_minor is not null then jsonb_build_object(
      'cost_minor', v_cost_minor,
      'margin_bp', case when v_total_minor > 0 then floor(((v_total_minor - v_cost_minor)::numeric * 10000.0) / v_total_minor::numeric)::integer else null end
    ) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_d_branding(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_d_branding(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator E: Turnkey & Visit China ─────────────────────────
create or replace function public._pricing_calc_e_turnkey(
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
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'project')));
  v_service text := nullif(lower(btrim(coalesce(p_request ->> 'service_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_custom_branded boolean := coalesce((p_request ->> 'custom_branded')::boolean, false);
  v_drawing_ver integer := (p_request ->> 'drawing_version')::integer;
  v_proposed_fee bigint := (p_request ->> 'proposed_fee_minor')::bigint;
  v_quote_lines jsonb := coalesce(p_request -> 'quote_lines', '[]'::jsonb);
  v_person_days jsonb := coalesce(p_request -> 'person_days', '[]'::jsonb);
  v_expenses jsonb := coalesce(p_request -> 'expenses', '[]'::jsonb);
  v_include_coord boolean := coalesce((p_request ->> 'include_coordination')::boolean, false);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  -- Visit China params
  v_start_on date := (p_request ->> 'start_on')::date;
  v_end_on date := (p_request ->> 'end_on')::date;
  v_travellers integer := coalesce((p_request ->> 'travellers')::integer, 1);
  v_visa_letters integer := coalesce((p_request ->> 'visa_letters')::integer, 0);
  v_car_days integer := coalesce((p_request ->> 'car_days')::integer, 0);
  v_pickups integer := coalesce((p_request ->> 'airport_pickups')::integer, 0);
  v_hotel_help boolean := coalesce((p_request ->> 'hotel_help')::boolean, false);
  v_days integer;

  v_comm public.commercial_rule_versions;
  v_tv public.tk_service_versions;
  v_tv_extra public.tk_service_versions;
  v_pdr public.tk_person_day_rates;
  v_has_typed_trip boolean := false;
  v_legacy_trip jsonb;

  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_subtotal bigint := 0;
  v_equip_total bigint := 0;
  v_equip_cost bigint := 0;
  v_coord_applied boolean := false;
  v_coord_minor bigint := 0;
  v_coord_duplicate_prevented boolean := false;
  v_am_waived boolean := false;
  v_needs_approval boolean := false;
  v_mult numeric := null;
  v_dep_bp integer := null;
  v_deposit_minor bigint := null;
  v_balance_minor bigint := null;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_elem jsonb;
  v_amt bigint;
  v_free_drawings integer;
  v_am_thresh bigint;
  v_extra_trav integer;
begin
  perform public.pricing_currency_exponent(v_cur);

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    if v_comm.tk_approval_multiplier is not null then v_mult := v_comm.tk_approval_multiplier; end if;
  end if;

  -- Visit China branch
  if v_mode in ('visit_china', 'both') then
    select exists (
      select 1 from public.tk_service_versions ts
       where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
         and ts.service_code = 'visit_china' and ts.currency = v_cur
    ) into v_has_typed_trip;

    if not v_has_typed_trip then
      -- Legacy fallback: call tk_trip_estimate
      v_legacy_trip := public.tk_trip_estimate(v_start_on, v_end_on, v_travellers, v_visa_letters, v_car_days, v_pickups, v_hotel_help);
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: tk_trip_estimate');
      v_subtotal := v_subtotal + coalesce((v_legacy_trip ->> 'list_cents')::bigint, 0);
      v_lines := v_lines || coalesce(v_legacy_trip -> 'lines', '[]'::jsonb);
    else
      if v_start_on is null or v_end_on is null or v_end_on < v_start_on then
        v_blocked := array_append(v_blocked, 'INVALID_DATES');
      else
        v_days := v_end_on - v_start_on + 1;
        if v_comm.id is not null and v_comm.tk_trip_max_days is not null and v_days > v_comm.tk_trip_max_days then
          v_blocked := array_append(v_blocked, 'TRIP_TOO_LONG');
        end if;
        if v_comm.id is not null and v_comm.tk_trip_max_travellers is not null and v_travellers > v_comm.tk_trip_max_travellers then
          v_blocked := array_append(v_blocked, 'TOO_MANY_TRAVELLERS');
        end if;
        if v_comm.id is not null and v_comm.tk_trip_max_pickups is not null and v_pickups > v_comm.tk_trip_max_pickups then
          v_blocked := array_append(v_blocked, 'TOO_MANY_PICKUPS');
        end if;

        select ts.* into v_tv from public.tk_service_versions ts
         where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
           and ts.service_code = 'visit_china' and ts.currency = v_cur
         order by ts.effective_from desc nulls last, ts.version desc limit 1;
        v_rate_ids := array_append(v_rate_ids, v_tv.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'tk_service_versions', 'id', v_tv.id, 'service_code', 'visit_china', 'version', v_tv.version));
        if coalesce((p_request ->> 'standalone')::boolean, false) and not v_tv.standalone_allowed then
          v_blocked := array_append(v_blocked, 'STANDALONE_NOT_ALLOWED');
        end if;
        v_amt := v_days::bigint * coalesce(v_tv.amount_minor, 0);
        v_subtotal := v_subtotal + v_amt;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'visit_china', 'label', 'Visit China', 'rate_status', v_tv.rate_status,
          'display_state', public.pricing_classify(v_amt, v_tv.rate_status),
          'formula', format('%s days * %s (includes %s travellers)', v_days, v_tv.amount_minor, coalesce(v_tv.included_travellers, 0)),
          'qty', v_days, 'unit', 'per_trip', 'unit_rate_minor', v_tv.amount_minor, 'amount_minor', v_amt
        ));
        v_extra_trav := case when v_tv.included_travellers is not null then greatest(0, v_travellers - v_tv.included_travellers) else 0 end;
        if v_extra_trav > 0 then
          v_amt := (v_days * v_extra_trav)::bigint * coalesce(v_tv.extra_traveller_day_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'extra_traveller', 'label', 'Extra travellers', 'rate_status', 'USAGE',
            'display_state', public.pricing_classify(v_amt, 'USAGE'),
            'formula', format('%s days * %s extra * %s', v_days, v_extra_trav, coalesce(v_tv.extra_traveller_day_minor, 0)),
            'qty', v_days * v_extra_trav, 'unit', 'per_traveller_day', 'amount_minor', v_amt
          ));
        end if;
        if v_visa_letters > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'visa_letter' and ts.currency = v_cur order by ts.version desc limit 1;
          v_amt := v_visa_letters::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'visa_letter', 'label', 'Visa letters', 'rate_status', coalesce(v_tv_extra.rate_status, 'FIXED'), 'display_state', public.pricing_classify(v_amt, 'FIXED'), 'qty', v_visa_letters, 'amount_minor', v_amt));
        end if;
        if v_car_days > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'car_driver' and ts.currency = v_cur order by ts.version desc limit 1;
          v_amt := v_car_days::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'car_driver', 'label', 'Car & driver', 'rate_status', coalesce(v_tv_extra.rate_status, 'USAGE'), 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', v_car_days, 'amount_minor', v_amt));
        end if;
        if v_pickups > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'airport_pickup' and ts.currency = v_cur order by ts.version desc limit 1;
          v_amt := v_pickups::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'airport_pickup', 'label', 'Airport pickup', 'rate_status', coalesce(v_tv_extra.rate_status, 'USAGE'), 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', v_pickups, 'amount_minor', v_amt));
        end if;
        if v_hotel_help then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'hotel_help' and ts.currency = v_cur order by ts.version desc limit 1;
          v_amt := coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'hotel_help', 'label', 'Hotel help', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_amt, 'FIXED'), 'qty', 1, 'amount_minor', v_amt));
        end if;
      end if;
    end if;
  end if;

  -- Turnkey Project branch
  if v_mode in ('project', 'both') then
    -- Equipment lines
    for v_elem in select value from jsonb_array_elements(v_quote_lines) loop
      v_amt := greatest(0::bigint, coalesce((v_elem ->> 'qty')::bigint, 1) * coalesce((v_elem ->> 'unit_sell_minor')::bigint, 0));
      v_equip_total := v_equip_total + v_amt;
      if p_can_see_costs and (v_elem ->> 'cost_minor') is not null then
        v_equip_cost := v_equip_cost + greatest(0::bigint, coalesce((v_elem ->> 'qty')::bigint, 1) * (v_elem ->> 'cost_minor')::bigint);
      end if;
    end loop;
    if v_equip_total > 0 then
      v_subtotal := v_subtotal + v_equip_total;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'equipment', 'label', 'Turnkey equipment', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
        'formula', format('sum(quote_lines)=%s', v_equip_total), 'base_minor', v_equip_total, 'qty', 1, 'amount_minor', v_equip_total
      ));
    end if;

    -- Single service fee / drawing / AM waiver check
    if v_service is not null and v_service <> 'visit_china' then
      select ts.* into v_tv from public.tk_service_versions ts
       where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
         and ts.service_code = v_service and ts.currency = v_cur
       order by ts.effective_from desc nulls last, ts.version desc limit 1;

      if v_tv.id is not null then
        v_rate_ids := array_append(v_rate_ids, v_tv.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'tk_service_versions', 'id', v_tv.id, 'service_code', v_service, 'version', v_tv.version));
        v_mult := coalesce(v_tv.approval_multiplier, v_mult);
      end if;

      if v_service = 'layout_drawing' and v_drawing_ver is not null then
        v_free_drawings := coalesce(v_tv.free_drawings_allowance, v_comm.tk_free_drawing_allowance, 0);
        if v_drawing_ver <= v_free_drawings then
          v_amt := 0;
          v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'layout_drawing', 'reason', format('Drawing v%s within free allowance (%s)', v_drawing_ver, v_free_drawings)));
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'layout_drawing', 'label', 'Layout drawing', 'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
            'formula', format('v%s <= free_allowance(%s)', v_drawing_ver, v_free_drawings), 'base_minor', 0, 'qty', 1, 'amount_minor', 0
          ));
        else
          v_amt := coalesce(v_tv.extra_drawing_minor, public.pricing_apply_bp(v_equip_total, coalesce(v_tv.extra_drawing_bp, v_comm.tk_extra_drawing_bp), v_cur), v_tv.amount_minor);
          if v_amt is null then
            v_requires_quote := true; v_blocked := array_append(v_blocked, 'DRAWING_RATE_UNSET');
          else
            v_subtotal := v_subtotal + v_amt;
            v_lines := v_lines || jsonb_build_array(jsonb_build_object(
              'code', 'layout_drawing', 'label', 'Extra layout drawing', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_amt, 'FIXED'),
              'formula', format('v%s > free_allowance(%s) -> %s', v_drawing_ver, v_free_drawings, v_amt), 'base_minor', v_amt, 'qty', 1, 'amount_minor', v_amt
            ));
          end if;
        end if;
      elsif v_service = 'account_manager' then
        v_am_thresh := coalesce(v_tv.am_waiver_threshold_minor, v_comm.tk_am_waiver_threshold_minor);
        if v_am_thresh is not null and v_equip_total >= v_am_thresh then
          v_am_waived := true;
          v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'account_manager', 'reason', format('Waived: equipment %s >= threshold %s', v_equip_total, v_am_thresh)));
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'account_manager', 'label', 'Account manager fee (waived)', 'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
            'formula', 'AM_WAIVED', 'base_minor', 0, 'qty', 1, 'amount_minor', 0
          ));
        elsif v_tv.id is not null and v_tv.amount_minor is not null then
          v_subtotal := v_subtotal + v_tv.amount_minor;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'account_manager', 'label', 'Account manager fee', 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_tv.amount_minor, v_tv.rate_status),
            'formula', format('fixed(%s)', v_tv.amount_minor), 'base_minor', v_tv.amount_minor, 'qty', 1, 'amount_minor', v_tv.amount_minor
          ));
        else
          v_requires_quote := true; v_blocked := array_append(v_blocked, 'AM_RATE_UNSET');
        end if;
      elsif v_service = 'coordination' then
        v_coord_applied := true;
        v_coord_minor := coalesce(v_tv.amount_minor, public.pricing_apply_bp(v_equip_total, v_tv.coordination_bp, v_cur));
        if v_coord_minor is null then
          v_requires_quote := true; v_blocked := array_append(v_blocked, 'COORDINATION_UNSET');
        else
          v_subtotal := v_subtotal + v_coord_minor;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'coordination', 'label', 'Turnkey coordination', 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_coord_minor, v_tv.rate_status),
            'formula', format('coordination(%s)', v_coord_minor), 'base_minor', v_coord_minor, 'qty', 1, 'amount_minor', v_coord_minor
          ));
        end if;
      elsif v_tv.id is not null and v_tv.amount_minor is not null then
        v_amt := coalesce(v_proposed_fee, v_tv.amount_minor);
        if v_mult is not null and v_proposed_fee is not null and v_tv.amount_minor > 0 and v_proposed_fee > (v_tv.amount_minor * v_mult) then
          v_needs_approval := true;
        end if;
        v_subtotal := v_subtotal + v_amt;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', v_service, 'label', 'Turnkey service: ' || v_service, 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_amt, v_tv.rate_status),
          'formula', format('fee(%s)', v_amt), 'base_minor', v_amt, 'qty', 1, 'amount_minor', v_amt
        ));
      end if;
    end if;

    -- Coordination charge (no duplicate coordination: if already billed as service='coordination', do NOT charge coordination_bp again!)
    if v_include_coord and v_equip_total > 0 then
      if v_coord_applied then
        v_coord_duplicate_prevented := true;
        v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'coordination_bp', 'reason', 'Duplicate coordination charge prevented (already billed once)'));
      else
        select ts.* into v_tv from public.tk_service_versions ts
         where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
           and ts.service_code = 'coordination' and ts.currency = v_cur
         order by ts.effective_from desc nulls last, ts.version desc limit 1;
        if v_tv.id is not null and (v_tv.coordination_bp is not null or v_tv.rate_bp is not null) then
          v_coord_minor := public.pricing_apply_bp(v_equip_total, coalesce(v_tv.coordination_bp, v_tv.rate_bp), v_cur);
          v_coord_applied := true;
          v_subtotal := v_subtotal + v_coord_minor;
          v_rate_ids := array_append(v_rate_ids, v_tv.id);
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'coordination', 'label', 'Turnkey coordination', 'rate_status', 'PERCENTAGE', 'display_state', public.pricing_classify(v_coord_minor, 'PERCENTAGE'),
            'formula', format('equip(%s) * %s/10000', v_equip_total, coalesce(v_tv.coordination_bp, v_tv.rate_bp)),
            'base_minor', v_coord_minor, 'qty', 1, 'amount_minor', v_coord_minor
          ));
        end if;
      end if;
    end if;

    -- Person-day rates
    for v_elem in select value from jsonb_array_elements(v_person_days) loop
      select p.* into v_pdr from public.tk_person_day_rates p
       where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
         and p.role_code = (v_elem ->> 'role_code') and p.currency = v_cur
       order by p.effective_from desc nulls last, p.version desc limit 1;
      if v_pdr.id is not null and v_pdr.amount_minor is not null then
        v_amt := public.pricing_round_half_up(coalesce((v_elem ->> 'days')::numeric, 0) * v_pdr.amount_minor, v_cur)
               + public.pricing_round_half_up(coalesce((v_elem ->> 'overtime_hours')::numeric, 0) * coalesce(v_pdr.overtime_hourly_minor, 0), v_cur)
               + public.pricing_round_half_up(coalesce((v_elem ->> 'travel_days')::numeric, 0) * coalesce(v_pdr.travel_allowance_day_minor, 0), v_cur);
        v_subtotal := v_subtotal + v_amt;
        v_rate_ids := array_append(v_rate_ids, v_pdr.id);
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'person_day:' || v_pdr.role_code, 'label', 'Person-days: ' || v_pdr.role_code,
          'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
          'base_minor', v_amt, 'qty', coalesce((v_elem ->> 'days')::numeric, 1), 'unit', 'per_person_day', 'amount_minor', v_amt
        ));
      end if;
    end loop;

    -- Rebill expenses (cost stripped from customer)
    for v_elem in select value from jsonb_array_elements(v_expenses) loop
      v_amt := coalesce((v_elem ->> 'rebill_minor')::bigint, 0);
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'expense:' || coalesce(v_elem ->> 'expense_kind', 'other'), 'label', 'Project expense',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
        'base_minor', v_amt, 'qty', coalesce((v_elem ->> 'qty')::numeric, 1), 'amount_minor', v_amt
      ));
    end loop;
  end if;

  if v_comm.id is not null then
    v_dep_bp := case when v_custom_branded then v_comm.tk_deposit_custom_bp else v_comm.tk_deposit_bp end;
  end if;
  if v_dep_bp is null then
    v_dep_bp := case when v_custom_branded then public.tk_deposit_pct_custom() * 100 else public.tk_deposit_pct() * 100 end;
  end if;
  if not v_requires_quote and v_dep_bp is not null then
    v_deposit_minor := public.pricing_apply_bp(v_subtotal, v_dep_bp, v_cur);
    v_balance_minor := v_subtotal - v_deposit_minor;
  elsif not v_requires_quote and v_subtotal > 0 then
    v_assumptions := v_assumptions || jsonb_build_array('Deposit percentage unset; manual quote or full-balance confirmation required');
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'E', 'calculation_version', 1, 'currency', v_cur,
    'am_waived', v_am_waived, 'needs_approval', v_needs_approval,
    'no_duplicate_coordination', v_coord_duplicate_prevented,
    'deposit_bp', v_dep_bp,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions, 'assumptions', v_assumptions,
    'formula_summary', format('turnkey_subtotal=%s, deposit_bp=%s', v_subtotal, v_dep_bp),
    'subtotal_minor', case when v_requires_quote then null else v_subtotal end,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_deposit_minor, 'total_due_later_minor', v_balance_minor,
    'total_minor', case when v_requires_quote then null else v_subtotal end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'factory_cost_minor', v_equip_cost,
      'approval_multiplier', v_mult
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_e_turnkey(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_e_turnkey(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator F: MOQ Pool ─────────────────────────
create or replace function public._pricing_calc_f_moq_pool(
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
  v_pool_id uuid := nullif(btrim(coalesce(p_request ->> 'pool_id', '')), '')::uuid;
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_pledge_qty integer := greatest(1, coalesce((p_request ->> 'pledge_qty')::integer, 1));
  v_funded_qty integer := (p_request ->> 'funded_qty')::integer;
  v_reserved_qty integer := coalesce((p_request ->> 'reserved_qty')::integer, 0);
  v_target_qty integer := (p_request ->> 'target_qty')::integer;
  v_max_unit_price bigint := (p_request ->> 'max_unit_price_minor')::bigint;
  v_sup_unit_cost bigint := (p_request ->> 'supplier_unit_cost_minor')::bigint;
  v_paid_deposit bigint := coalesce((p_request ->> 'paid_deposit_minor')::bigint, 0);
  v_pool_status text := lower(btrim(coalesce(nullif(p_request ->> 'pool_status', ''), 'open')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_pool public.pools;
  v_prv public.pool_rate_versions;
  v_comm public.commercial_rule_versions;
  v_unit_price bigint := (p_request ->> 'unit_price_minor')::bigint;
  v_effective_qty integer;
  v_shortage_qty integer := 0;
  v_is_funded boolean := false;
  v_dep_bp integer := null;
  v_part_fee bigint := 0;
  v_subtotal bigint := null;
  v_deposit_minor bigint := null;
  v_balance_minor bigint := null;
  v_refund_minor bigint := 0;
  v_max_breached boolean := false;
  v_margin_bp integer := null;
  v_min_margin_bp integer := null;
  v_markup_bp integer := null;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_pool_id is not null then
    select * into v_pool from public.pools where id = v_pool_id;
    v_prod_id := coalesce(v_prod_id, v_pool.product_id);
    v_target_qty := coalesce(v_target_qty, v_pool.target_qty);
    v_pool_status := coalesce(nullif(p_request ->> 'pool_status', ''), v_pool.status::text, 'open');
    if v_funded_qty is null then
      select coalesce(sum(qty), 0)::integer into v_funded_qty from public.pool_pledges where pool_id = v_pool_id and status = 'paid';
    end if;
    if (p_request ->> 'reserved_qty') is null then
      select coalesce(sum(qty), 0)::integer into v_reserved_qty from public.pool_pledges where pool_id = v_pool_id and status = 'pending';
    end if;
  end if;

  v_funded_qty := coalesce(v_funded_qty, v_pledge_qty);
  v_target_qty := coalesce(v_target_qty, v_funded_qty);
  v_effective_qty := greatest(v_pledge_qty, v_funded_qty);
  v_shortage_qty := greatest(0, v_target_qty - v_funded_qty);
  v_is_funded := (v_funded_qty >= v_target_qty);

  select p.* into v_prv
    from public.pool_rate_versions p
   where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
     and p.currency = v_cur
     and (p.product_id is null or p.product_id = v_prod_id)
     and (p.country is null or p.country = v_country)
   order by ((p.product_id is not null)::int * 2 + (p.country is not null)::int) desc, p.effective_from desc nulls last, p.version desc
   limit 1;

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;

  if v_prv.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_prv.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'pool_rate_versions', 'id', v_prv.id, 'version', v_prv.version));
    v_dep_bp := v_prv.deposit_bp;
    v_part_fee := coalesce(v_prv.participation_fee_minor, 0);
    v_markup_bp := v_prv.rate_bp;
    v_min_margin_bp := v_prv.min_margin_bp;
  end if;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    v_dep_bp := coalesce(v_dep_bp, v_comm.pool_deposit_bp);
    v_markup_bp := coalesce(v_markup_bp, v_comm.pool_markup_bp);
    v_min_margin_bp := coalesce(v_min_margin_bp, v_comm.pool_min_margin_bp);
  end if;
  v_dep_bp := coalesce(v_dep_bp, case when v_pool.id is not null then v_pool.deposit_pct * 100 else null end);

  if v_unit_price is null then
    if v_sup_unit_cost is not null and v_markup_bp is not null then
      v_unit_price := v_sup_unit_cost + public.pricing_apply_bp(v_sup_unit_cost, v_markup_bp, v_cur);
    elsif v_prod_id is not null then
      -- Legacy fallback: pool_unit_price
      v_unit_price := public.pool_unit_price(v_prod_id, v_effective_qty, v_cur, v_pool.fx_rate_id);
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: pool_unit_price');
    end if;
  end if;

  if v_unit_price is null then
    v_requires_quote := true;
    v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
  else
    if v_max_unit_price is not null and coalesce(v_prv.enforce_max_unit_price, v_pool.enforce_max_unit_price, true) and v_unit_price > v_max_unit_price then
      v_max_breached := true;
      v_blocked := array_append(v_blocked, 'MAX_UNIT_PRICE_BREACHED');
    end if;

    v_subtotal := (v_unit_price * v_pledge_qty::bigint) + v_part_fee;
    v_deposit_minor := case when v_dep_bp is not null then public.pricing_apply_bp(v_unit_price * v_pledge_qty::bigint, v_dep_bp, v_cur) + v_part_fee else null end;
    if v_pool_status in ('failed', 'cancelled') or v_max_breached then
      v_refund_minor := v_paid_deposit;
      v_balance_minor := 0;
    elsif v_deposit_minor is not null then
      v_balance_minor := greatest(0::bigint, v_subtotal - greatest(v_paid_deposit, v_deposit_minor));
      if v_paid_deposit > v_subtotal then
        v_refund_minor := v_paid_deposit - v_subtotal;
      end if;
    else
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'DEPOSIT_UNSET');
    end if;

    if v_sup_unit_cost is not null and v_unit_price > 0 then
      v_margin_bp := floor(((v_unit_price - v_sup_unit_cost)::numeric * 10000.0) / v_unit_price::numeric)::integer;
    end if;

    v_lines := jsonb_build_array(jsonb_build_object(
      'code', 'pool_goods', 'label', 'MOQ pool allocation', 'rate_status', 'TIERED',
      'display_state', public.pricing_classify(v_unit_price * v_pledge_qty::bigint, 'TIERED'),
      'formula', format('%s units * %s (funded=%s, reserved=%s, shortage=%s)', v_pledge_qty, v_unit_price, v_funded_qty, v_reserved_qty, v_shortage_qty),
      'base_minor', v_unit_price * v_pledge_qty::bigint, 'qty', v_pledge_qty, 'unit', 'per_unit',
      'unit_rate_minor', v_unit_price, 'due_now_minor', v_deposit_minor, 'due_later_minor', v_balance_minor,
      'amount_minor', v_unit_price * v_pledge_qty::bigint
    ));
    if v_part_fee > 0 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pool_participation', 'label', 'Pool participation fee', 'rate_status', 'FIXED',
        'display_state', public.pricing_classify(v_part_fee, 'FIXED'), 'base_minor', v_part_fee, 'qty', 1,
        'due_now_minor', v_part_fee, 'due_later_minor', 0, 'amount_minor', v_part_fee
      ));
    end if;
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'F', 'calculation_version', 1, 'currency', v_cur,
    'unit_price_minor', v_unit_price,
    'funded_qty', v_funded_qty, 'reserved_qty', v_reserved_qty, 'target_qty', v_target_qty,
    'shortage_qty', v_shortage_qty, 'pool_funded', v_is_funded,
    'deposit_bp', v_dep_bp, 'deposit_minor', v_deposit_minor, 'balance_minor', v_balance_minor,
    'refund_minor', v_refund_minor, 'max_unit_price_breached', v_max_breached,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions || jsonb_build_array('Only funded (paid) pledges count toward MOQ target; pending/reserved lapses at settlement'),
    'formula_summary', format('unit=%s * qty=%s, dep=%s, bal=%s, refund=%s', v_unit_price, v_pledge_qty, v_deposit_minor, v_balance_minor, v_refund_minor),
    'subtotal_minor', v_subtotal, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_deposit_minor, 'total_due_later_minor', v_balance_minor, 'total_minor', v_subtotal,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'supplier_unit_cost_minor', v_sup_unit_cost, 'pool_markup_bp', v_markup_bp, 'pool_margin_bp', v_margin_bp, 'min_margin_bp', v_min_margin_bp
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_f_moq_pool(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_f_moq_pool(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator I: Shipping & Freight (used by G & standalone) ─────────────────────────
create or replace function public._pricing_calc_i_shipping(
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
  v_div text := upper(btrim(coalesce(nullif(p_request ->> 'division_code', ''), 'DS')));
  v_country text := upper(btrim(coalesce(p_request ->> 'country', '')));
  v_postcode text := upper(btrim(coalesce(p_request ->> 'postcode', '')));
  v_method text := lower(btrim(coalesce(nullif(p_request ->> 'method', ''), 'standard')));
  v_fmode text := lower(btrim(coalesce(nullif(p_request ->> 'freight_mode', ''), 'parcel')));
  v_carrier text := nullif(lower(btrim(coalesce(p_request ->> 'carrier_code', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_insured_val bigint := (p_request ->> 'insured_value_minor')::bigint;
  v_duty_dup boolean := coalesce((p_request ->> 'duty_already_included')::boolean, false);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_parcels jsonb := p_request -> 'parcels';

  v_srv public.shipping_rate_versions;
  v_rc public.shipping_rate_cards;
  v_rem public.shipping_remote_postcodes;
  v_peak public.shipping_peak_surcharges;
  v_ins public.insurance_rate_versions;
  v_comm public.commercial_rule_versions;
  v_contract public.customer_contract_rates;
  v_has_typed boolean := false;

  v_divisor numeric(10,2);
  v_step_g integer;
  v_max_weight_g integer;
  v_base_minor bigint;
  v_per_step_minor bigint;
  v_fuel_bp integer := 0;
  v_dg_minor bigint := 0;
  v_oversize_minor bigint := 0;
  v_sig_minor bigint := 0;
  v_markup_type text := 'percentage';
  v_markup_bp integer := 0;
  v_markup_fixed bigint := 0;

  v_p jsonb;
  v_p_w_g numeric(24,8);
  v_p_l_cm numeric(24,8);
  v_p_w_cm numeric(24,8);
  v_p_h_cm numeric(24,8);
  v_p_vol_g bigint;
  v_p_raw_g bigint;
  v_p_billed_g integer;
  v_p_count integer := 0;
  v_total_actual_g bigint := 0;
  v_total_vol_g bigint := 0;
  v_total_billed_g integer := 0;
  v_any_dg boolean := coalesce((p_request ->> 'has_battery')::boolean, false)
    or coalesce((p_request ->> 'has_liquid')::boolean, false)
    or coalesce((p_request ->> 'has_magnet')::boolean, false)
    or coalesce((p_request ->> 'has_powder')::boolean, false);
  v_any_oversize boolean := coalesce((p_request ->> 'oversize')::boolean, false);
  v_sig_req boolean := coalesce((p_request ->> 'signature_required')::boolean, false);

  v_carrier_freight bigint := 0;
  v_fuel_minor bigint := 0;
  v_remote_minor bigint := 0;
  v_peak_minor bigint := 0;
  v_extra_surcharges bigint := 0;
  v_carrier_cost_total bigint := 0;
  v_sell_shipping bigint := 0;
  v_ins_minor bigint := 0;
  v_total_minor bigint := 0;
  v_route_valid boolean := true;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array('Duty & import tax EXCLUDED (never duplicated)');
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_method = 'self_ship' then
    return jsonb_build_object(
      'ok', true, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur,
      'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA', 'route_valid', true,
      'actual_weight_g', 0, 'volumetric_weight_g', 0, 'billed_weight_g', 0, 'parcel_count', 0,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'self_ship', 'label', 'Customer own collection (self-ship)', 'rate_status', 'FIXED',
        'display_state', 'FREE', 'formula', 'self_ship -> FCA 0 freight, 0 duty', 'base_minor', 0, 'qty', 1, 'amount_minor', 0
      )),
      'inclusions', '[]'::jsonb, 'exclusions', jsonb_build_array(jsonb_build_object('code', 'duty', 'reason', 'EXCLUDED (FCA buyer collects)')),
      'assumptions', v_assumptions, 'formula_summary', 'SELF_SHIP_FCA_ZERO',
      'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_country !~ '^[A-Z]{2}$' then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', false,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', 'INVALID_COUNTRY', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', jsonb_build_array('INVALID_COUNTRY'), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Build parcels array if single parcel passed at top-level
  if v_parcels is null or jsonb_typeof(v_parcels) <> 'array' or jsonb_array_length(v_parcels) = 0 then
    v_parcels := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'actual_weight_g', coalesce((p_request ->> 'actual_weight_g')::numeric, (p_request ->> 'weight_g')::numeric),
      'weight', (p_request ->> 'weight')::numeric,
      'weight_unit', coalesce(p_request ->> 'weight_unit', 'g'),
      'length', coalesce((p_request ->> 'length_cm')::numeric, (p_request ->> 'length')::numeric),
      'width', coalesce((p_request ->> 'width_cm')::numeric, (p_request ->> 'width')::numeric),
      'height', coalesce((p_request ->> 'height_cm')::numeric, (p_request ->> 'height')::numeric),
      'dim_unit', coalesce(p_request ->> 'dim_unit', 'cm'),
      'has_battery', v_any_dg,
      'oversize', v_any_oversize,
      'signature_required', v_sig_req
    )));
    if coalesce((p_request ->> 'parcel_count')::integer, 1) > 1 then
      for i in 2..(p_request ->> 'parcel_count')::integer loop
        v_parcels := v_parcels || jsonb_build_array(v_parcels -> 0);
      end loop;
    end if;
  end if;

  -- Check typed shipping_rate_versions first
  select s.* into v_srv
    from public.shipping_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
     and s.currency = v_cur
     and (s.country is null or s.country = v_country)
     and (s.method is null or s.method = v_method)
     and (s.freight_mode is null or s.freight_mode = v_fmode)
     and (s.division_code is null or s.division_code in (v_div, 'ALL'))
     and (v_carrier is null or lower(btrim(coalesce(s.carrier_code, ''))) = v_carrier)
     and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
   order by ((s.division_code = v_div)::int * 8 + (s.country is not null)::int * 4 + (s.method is not null)::int * 2 + (s.carrier_code is not null)::int) desc,
            s.effective_from desc nulls last, s.version desc
   limit 1;

  if v_srv.id is not null then
    v_has_typed := true;
    v_rate_ids := array_append(v_rate_ids, v_srv.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'shipping_rate_versions', 'id', v_srv.id, 'version', v_srv.version));
    if v_srv.rate_status = 'DISABLED' then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_srv.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    else
      v_divisor := coalesce(v_srv.volumetric_divisor, 5000);
      v_step_g := coalesce(v_srv.step_g, 100);
      v_max_weight_g := v_srv.max_weight_g;
      v_base_minor := coalesce(v_srv.amount_minor, 0);
      v_per_step_minor := coalesce(v_srv.per_step_minor, 0);
      v_fuel_bp := coalesce(v_srv.fuel_surcharge_bp, 0);
      v_dg_minor := coalesce(v_srv.dg_surcharge_minor, 0);
      v_oversize_minor := coalesce(v_srv.oversize_surcharge_minor, 0);
      v_sig_minor := coalesce(v_srv.signature_fee_minor, 0);
      v_markup_type := coalesce(v_srv.freight_markup_type, 'percentage');
      v_markup_bp := coalesce(v_srv.freight_markup_bp, 0);
      v_markup_fixed := coalesce(v_srv.freight_markup_fixed_minor, 0);
    end if;
  else
    -- Legacy fallback: shipping_rate_cards
    select rc.* into v_rc
      from public.shipping_rate_cards rc
     where rc.active = true
       and rc.country = v_country
       and rc.method = v_method
       and (v_carrier is null or lower(btrim(rc.carrier_code)) = v_carrier)
     order by rc.base_cents asc, rc.created_at desc
     limit 1;

    if v_rc.id is null then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'NO_VALID_ROUTE');
    else
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: shipping_rate_cards');
      v_divisor := coalesce(v_rc.volumetric_divisor, 5000);
      v_step_g := greatest(1, coalesce(v_rc.step_g, 100));
      v_max_weight_g := v_rc.max_weight_g;
      v_base_minor := v_rc.base_cents;
      v_per_step_minor := v_rc.per_100g_cents;
      v_fuel_bp := coalesce(v_rc.fuel_surcharge_bp, 0);
      v_dg_minor := coalesce(v_rc.dg_surcharge_cents, 0);
      v_oversize_minor := coalesce(v_rc.oversize_surcharge_cents, 0);
      v_sig_minor := coalesce(v_rc.signature_fee_cents, 0);
      v_rate_ids := array_append(v_rate_ids, v_rc.id);
    end if;
  end if;

  if not v_route_valid or v_requires_quote then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', v_route_valid,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Multi-parcel weight, volumetric & per-service step rounding
  for v_p in select value from jsonb_array_elements(v_parcels) loop
    v_p_count := v_p_count + 1;
    v_p_w_g := public.pricing_convert_weight(
      coalesce((v_p ->> 'actual_weight_g')::numeric, (v_p ->> 'weight')::numeric, 0),
      case when (v_p ? 'actual_weight_g') then 'g' else coalesce(v_p ->> 'weight_unit', 'g') end,
      'g'
    );
    if v_p_w_g <= 0 then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'WEIGHT_SIZE_MISSING');
      continue;
    end if;

    v_p_l_cm := public.pricing_convert_length((v_p ->> 'length')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    v_p_w_cm := public.pricing_convert_length((v_p ->> 'width')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    v_p_h_cm := public.pricing_convert_length((v_p ->> 'height')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    if v_p_l_cm is not null and v_p_w_cm is not null and v_p_h_cm is not null and v_p_l_cm > 0 and v_p_w_cm > 0 and v_p_h_cm > 0 then
      v_p_vol_g := ceil((v_p_l_cm * v_p_w_cm * v_p_h_cm / v_divisor) * 1000.0)::bigint;
    else
      v_p_vol_g := 0;
    end if;

    v_p_raw_g := greatest(ceil(v_p_w_g)::bigint, v_p_vol_g);
    v_p_billed_g := (ceil(v_p_raw_g::numeric / v_step_g::numeric)::integer * v_step_g);

    if v_max_weight_g is not null and v_p_billed_g > v_max_weight_g then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'MAX_WEIGHT_EXCEEDED');
    end if;

    if v_rc.id is not null then
      if (coalesce((v_p ->> 'has_battery')::boolean, false) and not v_rc.allows_battery)
         or (coalesce((v_p ->> 'has_liquid')::boolean, false) and not v_rc.allows_liquid)
         or (coalesce((v_p ->> 'has_magnet')::boolean, false) and not v_rc.allows_magnet)
         or (coalesce((v_p ->> 'has_powder')::boolean, false) and not v_rc.allows_powder) then
        v_route_valid := false;
        v_blocked := array_append(v_blocked, 'RESTRICTED_ITEM');
      end if;
    end if;

    v_total_actual_g := v_total_actual_g + ceil(v_p_w_g)::bigint;
    v_total_vol_g := v_total_vol_g + v_p_vol_g;
    v_total_billed_g := v_total_billed_g + v_p_billed_g;

    v_carrier_freight := v_carrier_freight + v_base_minor + ((v_p_billed_g / v_step_g)::bigint * v_per_step_minor);
    if coalesce((v_p ->> 'has_battery')::boolean, false) or coalesce((v_p ->> 'has_liquid')::boolean, false)
       or coalesce((v_p ->> 'has_magnet')::boolean, false) or coalesce((v_p ->> 'has_powder')::boolean, false) then
      v_any_dg := true;
    end if;
    if coalesce((v_p ->> 'oversize')::boolean, false) then v_any_oversize := true; end if;
    if coalesce((v_p ->> 'signature_required')::boolean, false) then v_sig_req := true; end if;
  end loop;

  if not v_route_valid then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', false,
      'actual_weight_g', v_total_actual_g, 'volumetric_weight_g', v_total_vol_g, 'billed_weight_g', v_total_billed_g, 'parcel_count', v_p_count,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  v_fuel_minor := coalesce(public.pricing_apply_bp(v_carrier_freight, v_fuel_bp, v_cur), 0);

  -- Remote postcode surcharge
  if v_postcode <> '' then
    select rp.* into v_rem
      from public.shipping_remote_postcodes rp
     where public._pricing_is_row_effective(rp.status, rp.approved_by, rp.effective_from, rp.effective_to, v_as_of, v_sim_sched)
       and rp.currency = v_cur
       and (rp.country is null or rp.country = v_country)
       and (
         (rp.postcode_prefix is not null and v_postcode like rp.postcode_prefix || '%')
         or (rp.postcode_from is not null and rp.postcode_to is not null and v_postcode >= rp.postcode_from and v_postcode <= rp.postcode_to)
       )
     order by length(coalesce(rp.postcode_prefix, '')) desc, rp.version desc
     limit 1;
    if v_rem.id is not null then
      v_remote_minor := coalesce(v_rem.amount_minor, 0);
      v_rate_ids := array_append(v_rate_ids, v_rem.id);
    end if;
  end if;

  -- Peak surcharge
  select pk.* into v_peak
    from public.shipping_peak_surcharges pk
   where public._pricing_is_row_effective(pk.status, pk.approved_by, pk.effective_from, pk.effective_to, v_as_of, v_sim_sched)
     and pk.currency = v_cur
     and (pk.country is null or pk.country = v_country)
     and (pk.method is null or pk.method = v_method)
     and (pk.freight_mode is null or pk.freight_mode = v_fmode)
     and (pk.division_code is null or pk.division_code in (v_div, 'ALL'))
   order by ((pk.country is not null)::int + (pk.method is not null)::int) desc, pk.effective_from desc nulls last, pk.version desc
   limit 1;
  if v_peak.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_peak.id);
    if v_peak.rate_status = 'PERCENTAGE' then
      v_peak_minor := coalesce(public.pricing_apply_bp(v_carrier_freight, v_peak.rate_bp, v_cur), 0);
    elsif v_peak.unit = 'per_kg' then
      v_peak_minor := public.pricing_round_half_up(public.pricing_convert_weight(v_total_billed_g, 'g', 'kg') * coalesce(v_peak.amount_minor, 0), v_cur);
    else
      v_peak_minor := coalesce(v_peak.amount_minor, 0) * v_p_count::bigint;
    end if;
  end if;

  if v_any_dg then v_extra_surcharges := v_extra_surcharges + v_dg_minor; end if;
  if v_any_oversize then v_extra_surcharges := v_extra_surcharges + v_oversize_minor; end if;
  if v_sig_req then v_extra_surcharges := v_extra_surcharges + v_sig_minor; end if;

  v_carrier_cost_total := v_carrier_freight + v_fuel_minor + v_remote_minor + v_peak_minor + v_extra_surcharges;

  -- Division markup from commercial_rule_versions if not already on shipping_rate_versions
  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if not v_has_typed and v_comm.id is not null then
    v_markup_bp := coalesce(
      case v_div
        when 'DS' then v_comm.ds_shipping_markup_bp
        when 'TK' then v_comm.shipping_tk_markup_bp
        when '3PL' then v_comm.shipping_3pl_markup_bp
        else v_comm.shipping_b2b_markup_bp
      end,
      0
    );
    v_markup_fixed := coalesce(
      case v_div
        when 'DS' then v_comm.ds_shipping_markup_fixed_minor
        when 'TK' then v_comm.shipping_tk_markup_fixed_minor
        when '3PL' then v_comm.shipping_3pl_markup_fixed_minor
        else v_comm.shipping_b2b_markup_fixed_minor
      end,
      0
    );
  end if;

  v_sell_shipping := v_carrier_cost_total + coalesce(public.pricing_apply_bp(v_carrier_cost_total, v_markup_bp, v_cur), 0) + v_markup_fixed;

  -- Insurance
  if v_insured_val is not null and v_insured_val > 0 then
    select ir.* into v_ins
      from public.insurance_rate_versions ir
     where public._pricing_is_row_effective(ir.status, ir.approved_by, ir.effective_from, ir.effective_to, v_as_of, v_sim_sched)
       and ir.currency = v_cur
       and ir.insurance_scope in ('all', case when v_div = 'DS' then 'dropship' when v_div = 'TK' then 'turnkey' when v_div = '3PL' then '3pl' else 'freight' end)
       and (ir.country is null or ir.country = v_country)
     order by (ir.insurance_scope <> 'all')::int desc, (ir.country is not null)::int desc, ir.version desc limit 1;
    if v_ins.id is not null and v_ins.rate_status not in ('UNSET','DISABLED','QUOTE_REQUIRED') then
      v_ins_minor := greatest(
        coalesce(v_ins.min_premium_minor, 0),
        coalesce(public.pricing_apply_bp(least(v_insured_val, coalesce(v_ins.max_coverage_minor, v_insured_val)), v_ins.rate_bp, v_cur), 0)
      );
      v_rate_ids := array_append(v_rate_ids, v_ins.id);
    end if;
  end if;

  v_total_minor := v_sell_shipping + v_ins_minor;
  v_lines := jsonb_build_array(jsonb_build_object(
    'code', 'shipping_freight', 'label', 'Shipping & freight (' || v_method || ')',
    'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_sell_shipping, 'USAGE'),
    'formula', format('billed=%sg (%s parcels, step=%sg, div=%s)', v_total_billed_g, v_p_count, v_step_g, v_divisor),
    'base_minor', v_sell_shipping - (v_remote_minor + v_peak_minor + v_extra_surcharges),
    'qty', v_p_count, 'unit', 'per_step_g',
    'surcharge_minor', v_remote_minor + v_peak_minor + v_extra_surcharges,
    'discount_minor', 0, 'tax_minor', 0, 'due_now_minor', v_sell_shipping, 'due_later_minor', 0, 'amount_minor', v_sell_shipping
  ));
  if v_ins_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'shipping_insurance', 'label', 'Cargo insurance', 'rate_status', 'PERCENTAGE',
      'display_state', public.pricing_classify(v_ins_minor, 'PERCENTAGE'),
      'base_minor', v_ins_minor, 'qty', 1, 'amount_minor', v_ins_minor
    ));
  end if;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', true,
    'country', v_country, 'shipping_method', v_method, 'freight_mode', v_fmode,
    'actual_weight_g', v_total_actual_g, 'volumetric_weight_g', v_total_vol_g, 'billed_weight_g', v_total_billed_g,
    'step_g', v_step_g, 'volumetric_divisor', v_divisor, 'parcel_count', v_p_count,
    'fuel_surcharge_bp', v_fuel_bp, 'remote_surcharge_minor', v_remote_minor, 'peak_surcharge_minor', v_peak_minor,
    'dg_oversize_sig_minor', v_extra_surcharges, 'insurance_minor', v_ins_minor,
    'duty_status', 'EXCLUDED', 'duty_duplicated', false,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb,
    'exclusions', jsonb_build_array(jsonb_build_object('code', 'duty', 'reason', case when v_duty_dup then 'Duty already included externally; never duplicated' else 'Duty & import tax excluded (M308/309)' end)),
    'assumptions', v_assumptions,
    'formula_summary', format('billed=%sg, step=%sg, parcels=%s, total=%s', v_total_billed_g, v_step_g, v_p_count, v_total_minor),
    'subtotal_minor', v_total_minor - (v_remote_minor + v_peak_minor + v_extra_surcharges),
    'discount_minor', 0, 'surcharge_minor', v_remote_minor + v_peak_minor + v_extra_surcharges, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'carrier_cost_minor', v_carrier_cost_total,
      'carrier_code', coalesce(v_srv.carrier_code, v_rc.carrier_code),
      'carrier_service_code', coalesce(v_srv.carrier_service_code, v_rc.carrier_service_code),
      'markup_bp', v_markup_bp,
      'markup_fixed_minor', v_markup_fixed,
      'rate_card_id', v_rc.id
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_i_shipping(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_i_shipping(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator G: Dropship ─────────────────────────
create or replace function public._pricing_calc_g_dropship(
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
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'quote_mode', ''), 'order')));
  v_country text := upper(btrim(coalesce(nullif(p_request ->> 'country', ''), 'US')));
  v_method text := lower(btrim(coalesce(nullif(p_request ->> 'method', ''), 'standard')));
  v_incoterm text := upper(btrim(coalesce(nullif(p_request ->> 'incoterm', ''), 'DDP')));
  v_pkg_type text := lower(btrim(coalesce(nullif(p_request ->> 'packaging_type', ''), 'standard')));
  v_add_insert boolean := coalesce((p_request ->> 'add_insert')::boolean, false);
  v_add_sticker boolean := coalesce((p_request ->> 'add_sticker')::boolean, false);
  v_add_sig boolean := coalesce((p_request ->> 'add_signature')::boolean, false);
  v_add_prot boolean := coalesce((p_request ->> 'include_protection')::boolean, false);
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_lines_in jsonb := coalesce(p_request -> 'lines', '[]'::jsonb);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_df public.dropship_fee_versions;
  v_fv public.fee_versions;
  v_has_typed_df boolean := false;
  v_has_variants boolean := false;
  v_legacy_q jsonb;
  v_ship_res jsonb;

  v_total_qty integer := 0;
  v_prod_total bigint := 0;
  v_goods_cost_total bigint := 0;
  v_proc_minor bigint := 0;
  v_pkg_minor bigint := 0;
  v_addons_minor bigint := 0;
  v_prot_minor bigint := 0;
  v_ship_minor bigint := 0;
  v_carrier_cost bigint := 0;
  v_landed_minor bigint := 0;
  v_retail_minor bigint := (p_request ->> 'retail_price_minor')::bigint;
  v_retail_res jsonb;
  v_merch_profit bigint := null;
  v_merch_profit_bp integer := null;
  v_octopus_margin bigint := null;
  v_octopus_margin_bp integer := null;

  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_elem jsonb;
  v_var public.dropship_variants;
  v_dp public.dropship_products;
  v_tier_cents bigint;
  v_unit_sell bigint;
  v_q integer;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';

  -- Private stock mode
  v_cbm numeric(24,8);
  v_free_days integer := coalesce((p_request ->> 'free_days')::integer, 0);
  v_on_hand integer := coalesce((p_request ->> 'on_hand_qty')::integer, 1);
  v_days integer := greatest(0, coalesce((p_request ->> 'days')::integer, 30) - v_free_days);
begin
  perform public.pricing_currency_exponent(v_cur);

  -- Retail pricing / merchant profit shortcut (ds_price_compute / ds_profit_bp parity)
  if v_mode = 'retail' then
    v_landed_minor := coalesce((p_request ->> 'landed_minor')::bigint, (p_request ->> 'landed_usd_cents')::bigint);
    if v_landed_minor is null then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
        'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Landed cost required for merchant retail pricing'),
        'formula_summary', 'NO_LANDED', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('NO_LANDED'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    if p_request ? 'retail_rule' then
      v_retail_res := public.ds_price_compute(
        v_landed_minor,
        p_request -> 'retail_rule' -> 'bands',
        coalesce(p_request -> 'retail_rule' ->> 'rounding', 'none'),
        (p_request -> 'retail_rule' ->> 'compare_at_bp')::integer,
        coalesce((p_request -> 'retail_rule' ->> 'min_profit_bp')::integer, 0),
        coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1),
        v_cur
      );
      if not coalesce((v_retail_res ->> 'ok')::boolean, false) then
        return jsonb_build_object(
          'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
          'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
          'assumptions', v_assumptions, 'formula_summary', coalesce(v_retail_res ->> 'code', 'INVALID_RETAIL_RULE'),
          'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
          'requires_quote', false, 'blocked_reasons', jsonb_build_array(coalesce(v_retail_res ->> 'code', 'INVALID_RETAIL_RULE')), 'staff_only_details', '{}'::jsonb
        );
      end if;
      v_retail_minor := (v_retail_res ->> 'price_minor')::bigint;
      v_merch_profit_bp := (v_retail_res ->> 'profit_bp')::integer;
    else
      v_merch_profit_bp := public.ds_profit_bp(v_retail_minor, v_landed_minor, coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1), v_cur);
    end if;
    if v_retail_minor is not null then
      v_merch_profit := v_retail_minor - coalesce((v_retail_res ->> 'landed_minor')::bigint, v_landed_minor);
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
      'landed_minor', coalesce((v_retail_res ->> 'landed_minor')::bigint, v_landed_minor),
      'merchant_retail_minor', v_retail_minor, 'merchant_profit_minor', v_merch_profit, 'merchant_profit_bp', v_merch_profit_bp,
      'compare_at_minor', (v_retail_res ->> 'compare_at_minor')::bigint,
      'below_min_profit', coalesce((v_retail_res ->> 'below_min')::boolean, false),
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'merchant_retail', 'label', 'Merchant retail price', 'rate_status', 'TIERED',
        'display_state', public.pricing_classify(v_retail_minor, 'TIERED'),
        'base_minor', v_retail_minor, 'qty', 1, 'amount_minor', v_retail_minor
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', format('landed=%s -> retail=%s, profit_bp=%s', v_landed_minor, v_retail_minor, v_merch_profit_bp),
      'subtotal_minor', v_retail_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_retail_minor, 'total_due_later_minor', 0, 'total_minor', v_retail_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Private stock storage sub-calculator
  if v_mode = 'private_stock' then
    v_cbm := public.pricing_box_volume_cbm(
      (p_request ->> 'box_l_cm')::numeric,
      (p_request ->> 'box_w_cm')::numeric,
      (p_request ->> 'box_h_cm')::numeric,
      coalesce(p_request ->> 'dim_unit', 'cm')
    );
    if v_cbm is null then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
        'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Box dimensions required; NULL never coerced to 0'),
        'formula_summary', 'WEIGHT_SIZE_MISSING',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('WEIGHT_SIZE_MISSING'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    select df.* into v_df from public.dropship_fee_versions df
     where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, v_as_of, v_sim_sched)
       and df.currency = v_cur order by df.effective_from desc nulls last, df.version desc limit 1;
    if v_df.id is not null and v_df.storage_per_cbm_day_minor is not null then
      v_rate_ids := array_append(v_rate_ids, v_df.id);
      v_proc_minor := public.pricing_round_half_up((v_cbm * v_on_hand * v_days * v_df.storage_per_cbm_day_minor), v_cur);
    else
      select * into v_fv from public.fee_versions where status = 'active' order by created_at desc limit 1;
      if v_fv.id is null or v_fv.storage_per_cbm_day_cents is null then
        return jsonb_build_object(
          'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
          'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
          'formula_summary', 'QUOTE_REQUIRED',
          'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
          'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'), 'staff_only_details', '{}'::jsonb
        );
      end if;
      v_rate_ids := array_append(v_rate_ids, v_fv.id);
      v_proc_minor := public.pricing_round_half_up((v_cbm * v_on_hand * v_days * v_fv.storage_per_cbm_day_cents), v_cur);
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
      'unit_cbm', v_cbm, 'billable_days', v_days, 'rate_version_ids', v_rate_ids,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'private_storage', 'label', 'Private stock daily CBM storage', 'rate_status', 'USAGE',
        'display_state', public.pricing_classify(v_proc_minor, 'USAGE'),
        'formula', format('%s m3 * %s units * %s billable days', v_cbm, v_on_hand, v_days),
        'base_minor', v_proc_minor, 'qty', v_days, 'unit', 'per_cbm_day', 'amount_minor', v_proc_minor
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', format('cbm=%s * qty=%s * days=%s', v_cbm, v_on_hand, v_days),
      'subtotal_minor', v_proc_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_proc_minor, 'total_due_later_minor', 0, 'total_minor', v_proc_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  select df.* into v_df
    from public.dropship_fee_versions df
   where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, v_as_of, v_sim_sched)
     and df.currency = v_cur
     and (df.plan_code is null or df.plan_code = (p_request ->> 'plan_code'))
     and (df.country is null or df.country = v_country)
   order by ((df.plan_code is not null)::int + (df.country is not null)::int) desc, df.effective_from desc nulls last, df.version desc
   limit 1;
  v_has_typed_df := (v_df.id is not null);
  v_has_variants := jsonb_array_length(v_lines_in) > 0 and (v_lines_in -> 0 ? 'variant_id');

  -- Legacy fallback when variant lines passed and NO active typed dropship_fee_versions / shipping_rate_versions
  if v_has_variants and not v_has_typed_df and not exists (
    select 1 from public.shipping_rate_versions srv
     where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, v_as_of, v_sim_sched)
       and srv.division_code in ('DS', 'ALL')
  ) then
    if v_method = 'self_ship' then
      v_legacy_q := public.ds_self_ship_quote(v_lines_in, v_country, case when v_mode = 'catalogue' then 'catalogue' else 'order' end, p_can_see_costs, v_org_id);
    else
      v_legacy_q := public.get_dropship_order_quote(
        v_lines_in, v_country, v_method, v_incoterm,
        coalesce(p_request ->> 'buyer_currency', 'USD'),
        (p_request ->> 'fx_rate_to_usd')::numeric,
        case when v_mode = 'catalogue' then 'catalogue' else 'order' end
      );
    end if;
    if not coalesce((v_legacy_q ->> 'ok')::boolean, false) then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur,
        'legacy_quote', v_legacy_q, 'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Legacy fallback: get_dropship_order_quote / ds_self_ship_quote'),
        'formula_summary', coalesce(v_legacy_q ->> 'code', 'LEGACY_ERROR'),
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', false, 'blocked_reasons', jsonb_build_array(coalesce(v_legacy_q ->> 'code', 'LEGACY_ERROR')),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_landed_minor := (v_legacy_q ->> 'total_cents')::bigint;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur,
      'product_minor', (v_legacy_q ->> 'product_cents')::bigint,
      'processing_minor', (v_legacy_q ->> 'processing_cents')::bigint,
      'shipping_minor', (v_legacy_q ->> 'shipping_cents')::bigint,
      'billed_weight_g', (v_legacy_q ->> 'billed_weight_g')::integer,
      'lines', jsonb_build_array(
        jsonb_build_object('code', 'product', 'label', 'Product', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'product_cents')::bigint),
        jsonb_build_object('code', 'processing', 'label', 'Fulfilment processing', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'processing_cents')::bigint),
        jsonb_build_object('code', 'shipping', 'label', 'Shipping', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'shipping_cents')::bigint)
      ),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Legacy fallback: get_dropship_order_quote'),
      'formula_summary', format('product(%s)+processing(%s)+shipping(%s)', v_legacy_q ->> 'product_cents', v_legacy_q ->> 'processing_cents', v_legacy_q ->> 'shipping_cents'),
      'subtotal_minor', v_landed_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_landed_minor, 'total_due_later_minor', 0, 'total_minor', v_landed_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
      'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'shipping_cost_cents', (v_legacy_q ->> 'shipping_cost_cents')::bigint,
        'shipping_markup_pct', (v_legacy_q ->> 'shipping_markup_pct')::numeric
      )) else '{}'::jsonb end
    );
  end if;

  -- Typed PV2 Dropship engine
  for v_elem in select value from jsonb_array_elements(v_lines_in) loop
    v_q := greatest(1, coalesce((v_elem ->> 'qty')::integer, 1));
    v_total_qty := v_total_qty + v_q;
    if v_elem ? 'variant_id' then
      select * into v_var from public.dropship_variants where id = (v_elem ->> 'variant_id')::uuid;
      select * into v_dp from public.dropship_products where id = v_var.product_id;
      select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
       where t.product_id = v_dp.id and t.min_qty <= v_q order by t.min_qty desc limit 1;
      v_unit_sell := case when v_var.pool_kind = 'private' then 0 else greatest(0::bigint, coalesce(v_tier_cents, v_dp.product_price_cents, 0) + coalesce(v_var.price_adjust_cents, 0)) end;
      v_prod_total := v_prod_total + (v_unit_sell * v_q::bigint);
      if p_can_see_costs then
        v_goods_cost_total := v_goods_cost_total + (coalesce(v_var.cost_cents, v_dp.unit_cost_cents, 0) * v_q::bigint);
      end if;
    else
      v_unit_sell := coalesce((v_elem ->> 'unit_sell_minor')::bigint, (v_elem ->> 'unit_price_minor')::bigint, 0);
      v_prod_total := v_prod_total + (v_unit_sell * v_q::bigint);
      if (v_elem ->> 'unit_cost_minor') is not null then
        v_goods_cost_total := v_goods_cost_total + ((v_elem ->> 'unit_cost_minor')::bigint * v_q::bigint);
      end if;
    end if;
  end loop;
  v_total_qty := greatest(1, v_total_qty);

  -- Processing & Packaging Split
  if v_has_typed_df then
    v_rate_ids := array_append(v_rate_ids, v_df.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'dropship_fee_versions', 'id', v_df.id, 'version', v_df.version));
    if v_df.pick_pack_first_minor is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'PICK_PACK_UNSET');
    else
      v_proc_minor := v_df.pick_pack_first_minor + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0));
    end if;
    v_pkg_minor := case v_pkg_type
      when 'protective' then v_df.protective_packaging_minor
      when 'branded' then v_df.branded_packaging_minor
      else v_df.standard_packaging_minor
    end;
    if v_pkg_minor is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'PACKAGING_UNSET:' || v_pkg_type);
      v_pkg_minor := 0;
    end if;
    if v_add_insert then v_addons_minor := v_addons_minor + coalesce(v_df.insert_handling_minor, 0); end if;
    if v_add_sticker then v_addons_minor := v_addons_minor + coalesce(v_df.sticker_handling_minor, 0); end if;
    if v_add_sig then v_addons_minor := v_addons_minor + coalesce(v_df.signature_handling_minor, 0); end if;
  else
    select * into v_fv from public.fee_versions where status = 'active' order by created_at desc limit 1;
    if v_fv.id is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'NO_FEE_VERSION');
    else
      v_rate_ids := array_append(v_rate_ids, v_fv.id);
      v_proc_minor := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents);
      v_pkg_minor := case v_pkg_type
        when 'protective' then coalesce(v_fv.protective_packaging_cents, v_fv.packaging_cents)
        when 'branded' then coalesce(v_fv.branded_packaging_cents, v_fv.packaging_cents)
        else coalesce(v_fv.standard_packaging_cents, v_fv.packaging_cents)
      end;
      if v_add_insert then v_addons_minor := v_addons_minor + coalesce(v_fv.insert_handling_cents, 0); end if;
      if v_add_sticker then v_addons_minor := v_addons_minor + coalesce(v_fv.sticker_handling_cents, 0); end if;
      if v_add_sig then v_addons_minor := v_addons_minor + coalesce(v_fv.signature_handling_cents, 0); end if;
    end if;
  end if;

  -- Shipping leg via Calculator I
  v_ship_res := public._pricing_calc_i_shipping(
    p_request || jsonb_build_object('division_code', 'DS', 'country', v_country, 'method', v_method, 'currency', v_cur),
    true
  );
  if not coalesce((v_ship_res ->> 'ok')::boolean, false) then
    return v_ship_res || jsonb_build_object('calc_code', 'G', 'staff_only_details', case when p_can_see_costs then coalesce(v_ship_res -> 'staff_only_details', '{}'::jsonb) else '{}'::jsonb end);
  end if;
  v_ship_minor := coalesce((v_ship_res ->> 'total_minor')::bigint, 0);
  v_carrier_cost := coalesce((v_ship_res -> 'staff_only_details' ->> 'carrier_cost_minor')::bigint, 0);

  if v_add_prot and v_has_typed_df then
    v_prot_minor := coalesce(public.pricing_apply_bp(v_prod_total + v_proc_minor + v_pkg_minor + v_addons_minor + v_ship_minor, v_df.protection_fee_bp, v_cur), 0)
      + coalesce(v_df.protection_fee_fixed_minor, 0);
  end if;

  v_landed_minor := v_prod_total + v_proc_minor + v_pkg_minor + v_addons_minor + v_ship_minor + v_prot_minor;

  -- Merchant profit computation (parity with ds_profit_bp / ds_price_compute); Octopus margin stays private!
  if v_retail_minor is null and (p_request ? 'retail_rule') then
    v_retail_res := public.ds_price_compute(
      v_landed_minor,
      p_request -> 'retail_rule' -> 'bands',
      coalesce(p_request -> 'retail_rule' ->> 'rounding', 'none'),
      (p_request -> 'retail_rule' ->> 'compare_at_bp')::integer,
      coalesce((p_request -> 'retail_rule' ->> 'min_profit_bp')::integer, 0),
      coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1),
      v_cur
    );
    if coalesce((v_retail_res ->> 'ok')::boolean, false) then
      v_retail_minor := (v_retail_res ->> 'price_minor')::bigint;
      v_merch_profit_bp := (v_retail_res ->> 'profit_bp')::integer;
    end if;
  end if;

  if v_retail_minor is not null and v_retail_minor > 0 then
    v_merch_profit := v_retail_minor - v_landed_minor;
    if v_merch_profit_bp is null then
      v_merch_profit_bp := floor((v_merch_profit::numeric * 10000.0) / v_retail_minor::numeric)::integer;
    end if;
  end if;

  if p_can_see_costs and v_landed_minor > 0 then
    v_octopus_margin := v_landed_minor - (v_goods_cost_total + v_carrier_cost);
    v_octopus_margin_bp := floor((v_octopus_margin::numeric * 10000.0) / v_landed_minor::numeric)::integer;
  end if;

  v_lines := jsonb_build_array(
    jsonb_build_object('code', 'product', 'label', 'Product subtotal', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_prod_total, 'USAGE'), 'base_minor', v_prod_total, 'qty', v_total_qty, 'amount_minor', v_prod_total),
    jsonb_build_object('code', 'processing', 'label', 'Pick & pack processing', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_proc_minor, 'USAGE'), 'base_minor', v_proc_minor, 'qty', v_total_qty, 'amount_minor', v_proc_minor),
    jsonb_build_object('code', 'packaging_' || v_pkg_type, 'label', 'Packaging (' || v_pkg_type || ')', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_pkg_minor, 'FIXED'), 'base_minor', v_pkg_minor, 'qty', 1, 'amount_minor', v_pkg_minor),
    jsonb_build_object('code', 'shipping', 'label', 'Shipping', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_ship_minor, 'USAGE'), 'base_minor', v_ship_minor, 'qty', 1, 'amount_minor', v_ship_minor)
  );
  if v_addons_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'handling_addons', 'label', 'Insert/sticker/signature handling', 'rate_status', 'FIXED', 'base_minor', v_addons_minor, 'amount_minor', v_addons_minor));
  end if;
  if v_prot_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'payment_protection', 'label', 'Payment protection fee', 'rate_status', 'PERCENTAGE', 'base_minor', v_prot_minor, 'amount_minor', v_prot_minor));
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur, 'quote_mode', v_mode,
    'product_minor', v_prod_total, 'processing_minor', v_proc_minor, 'packaging_minor', v_pkg_minor,
    'addons_minor', v_addons_minor, 'shipping_minor', v_ship_minor, 'protection_minor', v_prot_minor,
    'landed_minor', v_landed_minor,
    'merchant_retail_minor', v_retail_minor, 'merchant_profit_minor', v_merch_profit, 'merchant_profit_bp', v_merch_profit_bp,
    'billed_weight_g', (v_ship_res ->> 'billed_weight_g')::integer,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', coalesce(v_ship_res -> 'exclusions', '[]'::jsonb),
    'assumptions', v_assumptions || jsonb_build_array('Merchant profit computed from retail - landed; Octopus margin stays staff-private'),
    'formula_summary', format('landed=%s (prod=%s+proc=%s+pkg=%s+addons=%s+ship=%s)', v_landed_minor, v_prod_total, v_proc_minor, v_pkg_minor, v_addons_minor, v_ship_minor),
    'subtotal_minor', case when v_requires_quote then null else v_landed_minor end,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', case when v_requires_quote then null else v_landed_minor end,
    'total_due_later_minor', 0,
    'total_minor', case when v_requires_quote then null else v_landed_minor end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'goods_cost_minor', v_goods_cost_total,
      'carrier_cost_minor', v_carrier_cost,
      'octopus_margin_minor', v_octopus_margin,
      'octopus_margin_bp', v_octopus_margin_bp
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_g_dropship(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_g_dropship(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator H: Warehouse / 3PL ─────────────────────────
create or replace function public._pricing_calc_h_warehouse(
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
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), case when p_request ? 'lots' or p_request ? 'inbound_cartons' then 'estimate' else 'invoice_preview' end)));
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_period date := coalesce((p_request ->> 'period')::date, date_trunc('month', now())::date);
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_days_in_month numeric(24,8) := coalesce(
    (p_request ->> 'days_in_month')::numeric,
    extract(day from ((date_trunc('month', v_period) + interval '1 month') - interval '1 day'))
  )::numeric(24,8);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_contract public.customer_contract_rates;
  v_wsr public.wh_service_rate_versions;
  v_wrv public.wh_rate_versions;
  v_wc public.wh_clients;
  v_has_typed boolean := false;
  v_legacy_inv jsonb;

  v_recv_carton bigint;
  v_recv_pallet bigint;
  v_pal_mo bigint;
  v_cbm_mo bigint;
  v_bin_day bigint;
  v_pick_first bigint;
  v_pick_extra bigint;
  v_ret_item bigint;
  v_kit_base bigint;
  v_kit_comp bigint;
  v_min_monthly bigint;
  v_age_replace_thresh integer;

  v_lines jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array(format('3PL explicit days_in_month conversion factor = %s', v_days_in_month));
  v_subtotal bigint := 0;
  v_topup bigint := 0;
  v_total bigint := 0;
  v_amt bigint;
  v_lot jsonb;
  v_lot_rec record;
  v_orig_ts timestamptz;
  v_age_days integer;
  v_stay_days integer;
  v_bill_days integer;
  v_free_days integer;
  v_lot_unit text;
  v_lot_qty numeric(24,8);
  v_lot_base_rate numeric(24,8);
  v_lot_base_minor bigint;
  v_lot_age_surcharge bigint;
  v_lot_class_surcharge bigint;
  v_age_tier public.wh_storage_age_tiers;
  v_cls_sur public.wh_storage_class_surcharges;
  v_mat public.wh_material_rate_versions;
  v_elem jsonb;
  v_bound_res jsonb;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_org_id is not null then
    select * into v_wc from public.wh_clients where org_id = v_org_id;
    if v_wc.org_id is not null then
      v_plan_code := coalesce(v_plan_code, v_wc.plan_code);
      v_wh_code := coalesce(v_wh_code, v_wc.preferred_warehouse);
    end if;
  end if;

  select exists (
    select 1 from public.wh_service_rate_versions w
     where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, v_as_of, v_sim_sched)
       and w.currency = v_cur
       and (w.org_id is null or w.org_id = v_org_id)
       and (w.plan_code is null or w.plan_code = v_plan_code)
       and (w.warehouse_code is null or w.warehouse_code = v_wh_code)
  ) into v_has_typed;

  -- Legacy fallback for invoice_preview when NO typed 3PL rates/tiers/contracts exist
  if v_mode = 'invoice_preview' and v_org_id is not null and not v_has_typed
     and not exists (select 1 from public.wh_storage_age_tiers t where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, v_as_of, v_sim_sched))
     and not exists (select 1 from public.wh_storage_class_surcharges s where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched))
     and (public._pricing_resolve_contract_rate(v_org_id, '3pl_storage', v_plan_code, v_wh_code, null, null, '3PL', v_as_of, v_sim_sched)).id is null then
    v_legacy_inv := public.wh_invoice_compute(v_org_id, v_period);
    return jsonb_build_object(
      'ok', true, 'calc_code', 'H', 'calculation_version', 1, 'mode', 'invoice_preview', 'currency', v_cur,
      'period', v_legacy_inv ->> 'period', 'plan', v_legacy_inv ->> 'plan',
      'lines', coalesce(v_legacy_inv -> 'lines', '[]'::jsonb),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Legacy fallback: wh_invoice_compute'),
      'formula_summary', format('subtotal(%s)+topup(%s)=%s', v_legacy_inv ->> 'subtotal_cents', v_legacy_inv ->> 'topup_cents', v_legacy_inv ->> 'total_cents'),
      'subtotal_minor', (v_legacy_inv ->> 'subtotal_cents')::bigint,
      'topup_minor', (v_legacy_inv ->> 'topup_cents')::bigint,
      'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', (v_legacy_inv ->> 'total_cents')::bigint, 'total_due_later_minor', 0,
      'total_minor', (v_legacy_inv ->> 'total_cents')::bigint,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Resolve 3PL rate schedule (contract -> wh_service_rate_versions -> legacy wh_rate_versions)
  v_contract := public._pricing_resolve_contract_rate(v_org_id, '3pl_storage', v_plan_code, v_wh_code, null, null, '3PL', v_as_of, v_sim_sched);
  if v_has_typed then
    select w.* into v_wsr from public.wh_service_rate_versions w
     where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, v_as_of, v_sim_sched)
       and w.currency = v_cur
       and (w.org_id is null or w.org_id = v_org_id)
       and (w.plan_code is null or w.plan_code = v_plan_code)
       and (w.warehouse_code is null or w.warehouse_code = v_wh_code)
     order by ((w.org_id is not null)::int * 8 + (w.plan_code is not null and w.warehouse_code is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc,
              w.effective_from desc nulls last, w.version desc limit 1;
    v_rate_ids := array_append(v_rate_ids, v_wsr.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'wh_service_rate_versions', 'id', v_wsr.id, 'version', v_wsr.version));
    v_recv_carton := v_wsr.receiving_per_carton_minor;
    v_recv_pallet := v_wsr.receiving_per_pallet_minor;
    v_pal_mo := v_wsr.storage_per_pallet_month_minor;
    v_cbm_mo := v_wsr.storage_per_cbm_month_minor;
    v_bin_day := v_wsr.storage_per_bin_day_minor;
    v_pick_first := v_wsr.pick_pack_first_minor;
    v_pick_extra := v_wsr.pick_pack_extra_minor;
    v_ret_item := v_wsr.returns_per_item_minor;
    v_kit_base := v_wsr.kitting_order_base_minor;
    v_kit_comp := v_wsr.kitting_per_component_minor;
    v_min_monthly := v_wsr.min_monthly_minor;
    v_age_replace_thresh := v_wsr.ageing_replace_day_threshold;
  else
    select * into v_wrv from public.wh_rate_at(coalesce(v_plan_code, 'standard'), coalesce(v_wh_code, public.default_warehouse_code()), v_as_of);
    if v_wrv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_wrv.id);
      v_recv_carton := v_wrv.receiving_per_carton_cents;
      v_recv_pallet := v_wrv.receiving_per_pallet_cents;
      v_pal_mo := v_wrv.storage_per_pallet_month_cents;
      v_cbm_mo := v_wrv.storage_per_cbm_month_cents;
      v_bin_day := v_wrv.storage_per_bin_day_cents;
      v_pick_first := v_wrv.pick_pack_first_cents;
      v_pick_extra := v_wrv.pick_pack_extra_cents;
      v_ret_item := v_wrv.returns_per_item_cents;
      v_kit_base := v_wrv.kitting_order_base_cents;
      v_kit_comp := v_wrv.kitting_per_component_cents;
      v_min_monthly := v_wrv.min_monthly_cents;
      v_age_replace_thresh := v_wrv.ageing_replace_day_threshold;
    end if;
  end if;

  if v_contract.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_contract.id);
    if v_contract.rate_status in ('UNSET','QUOTE_REQUIRED') then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    elsif v_contract.rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_contract.amount_minor is not null then
      if v_contract.unit = 'per_cbm_month' then v_cbm_mo := v_contract.amount_minor;
      elsif v_contract.unit = 'per_pallet_month' then v_pal_mo := v_contract.amount_minor;
      elsif v_contract.unit = 'per_bin_day' then v_bin_day := v_contract.amount_minor;
      end if;
    end if;
    v_min_monthly := coalesce(v_contract.min_monthly_minor, v_min_monthly);
  end if;

  if v_requires_quote or cardinality(v_blocked) > 0 then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'H', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- 1) Inbound receiving (cartons & pallets)
  if coalesce((p_request ->> 'inbound_cartons')::integer, 0) > 0 then
    if v_recv_carton is null then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_carton', 'label', 'Receiving per carton', 'status', 'not_set', 'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED', 'amount_minor', null));
    else
      v_amt := (p_request ->> 'inbound_cartons')::bigint * v_recv_carton;
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_carton', 'label', 'Receiving per carton', 'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', (p_request ->> 'inbound_cartons')::integer, 'unit_rate_minor', v_recv_carton, 'amount_minor', v_amt));
    end if;
  end if;
  if coalesce((p_request ->> 'inbound_pallets')::integer, 0) > 0 and v_recv_pallet is not null then
    v_amt := (p_request ->> 'inbound_pallets')::bigint * v_recv_pallet;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_pallet', 'label', 'Receiving per pallet', 'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', (p_request ->> 'inbound_pallets')::integer, 'unit_rate_minor', v_recv_pallet, 'amount_minor', v_amt));
  end if;

  -- 2) Daily occupancy by lot with ORIGINAL lot age + free period + age bands + special storage class
  for v_lot in select value from jsonb_array_elements(coalesce(p_request -> 'lots', '[]'::jsonb)) loop
    v_orig_ts := null;
    if (v_lot ->> 'lot_id') is not null then
      with recursive lineage as (
        select l.id, l.original_lot_id, l.original_received_at, l.created_at, 0 as depth
          from public.wh_lots l
         where l.id = (v_lot ->> 'lot_id')::uuid
        union all
        select p.id, p.original_lot_id, p.original_received_at, p.created_at, g.depth + 1
          from public.wh_lots p
          join lineage g on g.original_lot_id = p.id
         where g.depth < 10
      )
      select coalesce(original_received_at, created_at)
        into v_orig_ts
        from lineage
       order by depth desc
       limit 1;
    end if;
    v_orig_ts := coalesce(v_orig_ts, (v_lot ->> 'original_received_at')::timestamptz, (v_lot ->> 'received_at')::timestamptz, v_as_of);
    v_age_days := coalesce((v_lot ->> 'age_days')::integer, greatest(0, (v_as_of::date - v_orig_ts::date)));
    v_stay_days := greatest(0, coalesce((v_lot ->> 'stay_days')::integer, 1));
    v_free_days := greatest(0, coalesce((v_lot ->> 'free_days')::integer, 0));
    v_bill_days := greatest(0, v_stay_days - v_free_days);
    v_lot_unit := lower(btrim(coalesce(nullif(v_lot ->> 'storage_unit', ''), case when (v_lot ? 'cbm') then 'per_cbm_month' when (v_lot ? 'bins') then 'per_bin_day' else 'per_pallet_month' end)));
    v_lot_qty := coalesce((v_lot ->> 'cbm')::numeric, (v_lot ->> 'pallets')::numeric, (v_lot ->> 'bins')::numeric, 1)::numeric(24,8);

    v_lot_base_rate := case v_lot_unit
      when 'per_cbm_month' then coalesce(v_cbm_mo::numeric(24,8), null)
      when 'per_cbm_day' then case when v_cbm_mo is not null then public.pricing_convert_time_rate(v_cbm_mo, 'per_month', 'per_day', v_days_in_month) else null end
      when 'per_bin_day' then coalesce(v_bin_day::numeric(24,8), null)
      else coalesce(v_pal_mo::numeric(24,8), null)
    end;

    if v_lot_base_rate is null then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'storage_lot', 'label', 'Storage (' || v_lot_unit || ')', 'status', 'not_set', 'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED',
        'original_lot_age_days', v_age_days, 'amount_minor', null
      ));
      continue;
    end if;

    -- Convert monthly rate to daily if unit is monthly, keeping intermediate precision numeric(24,8)
    if v_lot_unit in ('per_pallet_month', 'per_cbm_month') then
      v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (v_lot_base_rate / v_days_in_month)), v_cur);
    else
      v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * v_lot_base_rate), v_cur);
    end if;

    -- Check age band on ORIGINAL lot age
    v_lot_age_surcharge := 0;
    select t.* into v_age_tier
      from public.wh_storage_age_tiers t
     where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, v_as_of, v_sim_sched)
       and t.currency = v_cur
       and t.storage_unit = v_lot_unit
       and (t.warehouse_code is null or t.warehouse_code = v_wh_code)
       and (t.plan_code is null or t.plan_code = v_plan_code)
       and (t.org_id is null or t.org_id = v_org_id)
       and t.min_age_days is not null
       and v_age_days >= t.min_age_days
       and (t.max_age_days is null or v_age_days <= t.max_age_days)
     order by ((t.org_id is not null)::int * 4 + (t.warehouse_code is not null)::int * 2 + (t.plan_code is not null)::int) desc,
              t.min_age_days desc, t.version desc
     limit 1;

    if v_age_tier.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_age_tier.id);
      if v_age_tier.rate_application_mode = 'replace_standard_rate'
         and v_age_days >= coalesce(v_age_tier.day_threshold_replaces_standard, v_age_replace_thresh, 0)
         and v_age_tier.replacement_rate_minor is not null then
        -- Replace standard storage rate cleanly (no double charge!)
        if v_lot_unit in ('per_pallet_month', 'per_cbm_month') then
          v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (v_age_tier.replacement_rate_minor::numeric(24,8) / v_days_in_month)), v_cur);
        else
          v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * v_age_tier.replacement_rate_minor::numeric(24,8)), v_cur);
        end if;
      elsif v_age_tier.rate_bp is not null then
        v_lot_age_surcharge := coalesce(public.pricing_apply_bp(v_lot_base_minor, v_age_tier.rate_bp, v_cur), 0);
      elsif v_age_tier.amount_minor is not null then
        v_lot_age_surcharge := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (case when v_lot_unit in ('per_pallet_month','per_cbm_month') then v_age_tier.amount_minor::numeric(24,8) / v_days_in_month else v_age_tier.amount_minor::numeric(24,8) end)), v_cur);
      end if;
    end if;

    -- Special storage class surcharge (DG/climate/etc.)
    v_lot_class_surcharge := 0;
    if coalesce(v_lot ->> 'storage_class', 'general') <> 'general' then
      select sc.* into v_cls_sur
        from public.wh_storage_class_surcharges sc
       where public._pricing_is_row_effective(sc.status, sc.approved_by, sc.effective_from, sc.effective_to, v_as_of, v_sim_sched)
         and sc.currency = v_cur
         and sc.storage_class = (v_lot ->> 'storage_class')
         and (sc.warehouse_code is null or sc.warehouse_code = v_wh_code)
         and (sc.plan_code is null or sc.plan_code = v_plan_code)
       order by ((sc.warehouse_code is not null)::int * 2 + (sc.plan_code is not null)::int) desc, sc.version desc limit 1;
      if v_cls_sur.id is not null then
        v_rate_ids := array_append(v_rate_ids, v_cls_sur.id);
        if v_cls_sur.rate_bp is not null then
          v_lot_class_surcharge := coalesce(public.pricing_apply_bp(v_lot_base_minor, v_cls_sur.rate_bp, v_cur), 0);
        else
          v_lot_class_surcharge := public.pricing_round_half_up(
            v_lot_qty * v_bill_days::numeric * (
              case
                when v_lot_unit = 'per_cbm_day' and v_cls_sur.surcharge_per_cbm_day_minor is not null then v_cls_sur.surcharge_per_cbm_day_minor::numeric(24,8)
                when v_lot_unit = 'per_cbm_month' and v_cls_sur.surcharge_per_cbm_month_minor is not null then v_cls_sur.surcharge_per_cbm_month_minor::numeric(24,8) / v_days_in_month
                when v_cls_sur.surcharge_per_pallet_month_minor is not null then v_cls_sur.surcharge_per_pallet_month_minor::numeric(24,8) / v_days_in_month
                else coalesce(v_cls_sur.amount_minor, 0)::numeric(24,8) / v_days_in_month
              end
            ),
            v_cur
          );
        end if;
      end if;
    end if;

    v_amt := v_lot_base_minor + v_lot_age_surcharge + v_lot_class_surcharge;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'storage_lot', 'label', format('Storage (%s, age %sd, billable %sd)', v_lot_unit, v_age_days, v_bill_days),
      'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
      'original_lot_age_days', v_age_days, 'billable_days', v_bill_days,
      'base_minor', v_lot_base_minor, 'surcharge_minor', v_lot_age_surcharge + v_lot_class_surcharge,
      'qty', v_lot_qty, 'unit', v_lot_unit, 'amount_minor', v_amt
    ));
  end loop;

  -- 3) Pick & pack (first + extra items)
  if coalesce((p_request ->> 'orders_count')::integer, 0) > 0 and v_pick_first is not null then
    v_amt := (p_request ->> 'orders_count')::bigint * v_pick_first;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'pick_first', 'label', 'Pick & pack first item', 'status', 'billable', 'rate_status', 'USAGE', 'qty', (p_request ->> 'orders_count')::integer, 'amount_minor', v_amt));
    if greatest(0, coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer) > 0 and v_pick_extra is not null then
      v_amt := (coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer)::bigint * v_pick_extra;
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'pick_extra', 'label', 'Pick & pack extra items', 'status', 'billable', 'rate_status', 'USAGE', 'qty', coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer, 'amount_minor', v_amt));
    end if;
  end if;

  -- 4) Returns, Materials, Kitting
  if coalesce((p_request ->> 'returns_count')::integer, 0) > 0 and v_ret_item is not null then
    v_amt := (p_request ->> 'returns_count')::bigint * v_ret_item;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'returns', 'label', 'Returns handling', 'status', 'billable', 'rate_status', 'USAGE', 'qty', (p_request ->> 'returns_count')::integer, 'amount_minor', v_amt));
  end if;

  for v_elem in select value from jsonb_array_elements(coalesce(p_request -> 'materials', '[]'::jsonb)) loop
    select m.* into v_mat from public.wh_material_rate_versions m
     where public._pricing_is_row_effective(m.status, m.approved_by, m.effective_from, m.effective_to, v_as_of, v_sim_sched)
       and m.currency = v_cur
       and ((v_elem ->> 'material_id') is null or m.material_id = (v_elem ->> 'material_id')::uuid)
       and ((v_elem ->> 'material_code') is null or m.material_code = (v_elem ->> 'material_code'))
     order by (m.warehouse_code = v_wh_code) desc, m.version desc limit 1;
    v_amt := coalesce((v_elem ->> 'qty')::bigint, 1) * coalesce(v_mat.amount_minor, (v_elem ->> 'unit_charge_minor')::bigint, 0);
    if v_mat.id is not null then v_rate_ids := array_append(v_rate_ids, v_mat.id); end if;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'material', 'label', 'Packaging material', 'status', 'billable', 'rate_status', 'USAGE', 'qty', coalesce((v_elem ->> 'qty')::integer, 1), 'amount_minor', v_amt));
  end loop;

  for v_elem in select value from jsonb_array_elements(coalesce(p_request -> 'kitting_orders', '[]'::jsonb)) loop
    if v_kit_base is not null or v_kit_comp is not null then
      v_amt := coalesce(v_kit_base, 0) + (coalesce((v_elem ->> 'qty_kits')::bigint, 1) * coalesce((v_elem ->> 'component_count')::bigint, 0) * coalesce(v_kit_comp, 0));
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'kitting', 'label', 'Kitting / bundling', 'status', 'billable', 'rate_status', 'USAGE', 'amount_minor', v_amt));
    end if;
  end loop;

  -- 5) Monthly minimum (charge_bound_rules monthly_account or wh_service_rate_versions.min_monthly_minor)
  v_bound_res := public._pricing_apply_bounds(
    v_subtotal, 'monthly_account', v_org_id, '3PL', '3pl_storage', v_wh_code, v_plan_code, null,
    v_cur, v_as_of, v_sim_sched, v_min_monthly, null
  );
  v_topup := coalesce((v_bound_res ->> 'topup_minor')::bigint, 0);
  if v_topup > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'monthly_minimum_topup', 'label', 'Monthly minimum top-up', 'status', 'billable',
      'rate_status', 'FIXED', 'display_state', 'CHARGEABLE', 'base_minor', v_topup, 'qty', 1, 'amount_minor', v_topup
    ));
  end if;
  v_total := v_subtotal + v_topup;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'H', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'days_in_month_factor', v_days_in_month,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
    'formula_summary', format('subtotal(%s)+minimum_topup(%s)=%s', v_subtotal, v_topup, v_total),
    'subtotal_minor', v_subtotal, 'topup_minor', v_topup, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total, 'total_due_later_minor', 0, 'total_minor', v_total,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
  );
end $$;

revoke all on function public._pricing_calc_h_warehouse(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_h_warehouse(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator J: Advertising & Shared Finance ─────────────────────────
create or replace function public._pricing_calc_j_ads_finance(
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
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'full')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_to_cur text := upper(btrim(coalesce(nullif(p_request ->> 'to_currency', ''), v_cur)));
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_apv public.ad_placement_versions;
  v_fx public.fx_rate_entries;
  v_pcv public.processor_cost_versions;
  v_prv public.partner_rule_versions;
  v_comm public.commercial_rule_versions;

  v_max_cpc bigint := (p_request ->> 'max_cpc_minor')::bigint;
  v_daily_budget bigint := (p_request ->> 'daily_budget_minor')::bigint;
  v_valid_clicks integer := greatest(0, coalesce((p_request ->> 'valid_clicks')::integer, 0));
  v_spent_today bigint := greatest(0::bigint, coalesce((p_request ->> 'spent_today_minor')::bigint, 0));
  v_ad_charge bigint := 0;

  v_base_amt bigint := (p_request ->> 'base_minor')::bigint;
  v_fx_rate numeric(24,8) := (p_request ->> 'exchange_rate')::numeric(24,8);
  v_fx_spread_bp integer := 0;
  v_fx_conv_minor bigint := null;
  v_fx_spread_minor bigint := 0;
  v_provider_cost bigint := 0;
  v_surcharge_minor bigint := 0;
  v_partner_payout bigint := null;
  v_refundable_minor bigint := greatest(0::bigint, coalesce((p_request ->> 'paid_minor')::bigint, 0) - coalesce((p_request ->> 'already_refunded_minor')::bigint, 0) - coalesce((p_request ->> 'pending_refund_minor')::bigint, 0));

  v_lines jsonb := '[]'::jsonb;
  v_internal_lines jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_blocked text[] := '{}';
  v_total bigint := 0;
  v_staff_only boolean := v_mode in ('partner_payout', 'provider_cost');
begin
  perform public.pricing_currency_exponent(v_cur);
  perform public.pricing_currency_exponent(v_to_cur);

  if v_staff_only and not p_can_see_costs then
    return jsonb_build_object('ok', false, 'calc_code', 'J', 'staff_only_calc', true, 'blocked_reasons', jsonb_build_array('FORBIDDEN'));
  end if;

  select cr.* into v_comm from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur order by (cr.scope_key = 'default') desc, cr.version desc limit 1;

  -- 1) Ads clicks & budget cap
  if v_mode in ('ad_budget', 'full') and (p_request ? 'placement_code' or p_request ? 'valid_clicks') then
    select ap.* into v_apv from public.ad_placement_versions ap
     where public._pricing_is_row_effective(ap.status, ap.approved_by, ap.effective_from, ap.effective_to, v_as_of, v_sim_sched)
       and ap.currency = v_cur
       and (ap.placement_code is null or ap.placement_code = (p_request ->> 'placement_code'))
     order by (ap.placement_code is not null) desc, ap.version desc limit 1;
    if v_apv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_apv.id);
      if v_max_cpc is not null and ((v_apv.min_cpc_minor is not null and v_max_cpc < v_apv.min_cpc_minor) or (v_apv.max_cpc_minor is not null and v_max_cpc > v_apv.max_cpc_minor)) then
        v_blocked := array_append(v_blocked, 'CPC_OUT_OF_BOUNDS');
      end if;
      if v_daily_budget is not null and ((v_apv.min_daily_budget_minor is not null and v_daily_budget < v_apv.min_daily_budget_minor) or (v_apv.max_daily_budget_minor is not null and v_daily_budget > v_apv.max_daily_budget_minor)) then
        v_blocked := array_append(v_blocked, 'DAILY_BUDGET_OUT_OF_BOUNDS');
      end if;
      v_max_cpc := coalesce(v_max_cpc, v_apv.min_cpc_minor, v_apv.amount_minor, 0);
    end if;
    v_ad_charge := least(v_valid_clicks::bigint * coalesce(v_max_cpc, 0), greatest(0::bigint, coalesce(v_daily_budget, v_valid_clicks::bigint * coalesce(v_max_cpc, 0)) - v_spent_today));
    v_total := v_total + v_ad_charge;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'ad_clicks', 'label', 'Valid ad clicks (budget capped)', 'rate_status', 'USAGE',
      'display_state', public.pricing_classify(v_ad_charge, 'USAGE'), 'base_minor', v_ad_charge, 'qty', v_valid_clicks, 'amount_minor', v_ad_charge
    ));
  end if;

  -- 2) FX Conversion + Spread (spread kept internal to staff)
  if v_mode in ('fx_conversion', 'full') and v_base_amt is not null and v_cur <> v_to_cur then
    select fx.* into v_fx from public.fx_rate_entries fx
     where public._pricing_is_row_effective(fx.status, fx.approved_by, fx.effective_from, fx.effective_to, v_as_of, v_sim_sched)
       and fx.base_currency = v_cur and fx.quote_currency = v_to_cur
     order by fx.effective_from desc nulls last, fx.version desc limit 1;
    if v_fx.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_fx.id);
      v_fx_rate := coalesce(v_fx_rate, v_fx.exchange_rate);
      v_fx_spread_bp := coalesce(v_fx.rate_bp, v_comm.fx_spread_bp, 0);
    else
      v_fx_spread_bp := coalesce(v_comm.fx_spread_bp, 0);
    end if;
    if v_fx_rate is not null and v_fx_rate > 0 then
      v_fx_conv_minor := public.pricing_round_half_up(public.pricing_convert_minor_intermediate(v_base_amt, v_cur, v_to_cur, v_fx_rate), v_to_cur);
      v_fx_spread_minor := coalesce(public.pricing_apply_bp(v_fx_conv_minor, v_fx_spread_bp, v_to_cur), 0);
    else
      v_fx_conv_minor := public.convert_amount(v_base_amt, v_cur, v_to_cur, null);
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'fx_conversion', 'label', format('FX %s -> %s', v_cur, v_to_cur), 'rate_status', 'FIXED',
      'amount_minor', v_fx_conv_minor + v_fx_spread_minor
    ));
  end if;

  -- 3) Processor Cost (INTERNAL_COST) vs Customer Surcharge
  if v_mode in ('provider_checkout', 'provider_cost', 'full') and v_base_amt is not null and (p_request ? 'provider_code') then
    select pc.* into v_pcv from public.processor_cost_versions pc
     where public._pricing_is_row_effective(pc.status, pc.approved_by, pc.effective_from, pc.effective_to, v_as_of, v_sim_sched)
       and pc.currency = v_cur and pc.provider_code = lower(p_request ->> 'provider_code')
     order by pc.effective_from desc nulls last, pc.version desc limit 1;
    if v_pcv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_pcv.id);
      if v_pcv.fee_direction = 'customer_surcharge' and v_pcv.rate_status <> 'INTERNAL_COST' then
        v_surcharge_minor := coalesce(public.pricing_apply_bp(v_base_amt, v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.amount_minor, 0);
        v_total := v_total + v_surcharge_minor;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'checkout_surcharge', 'label', 'Payment processing surcharge', 'rate_status', 'PERCENTAGE',
          'amount_minor', v_surcharge_minor
        ));
      else
        v_provider_cost := coalesce(public.pricing_apply_bp(v_base_amt, v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.fixed_cost_minor, v_pcv.amount_minor, 0);
        v_internal_lines := v_internal_lines || jsonb_build_array(jsonb_build_object(
          'code', 'processor_cost', 'rate_status', 'INTERNAL_COST', 'provider_cost_minor', v_provider_cost
        ));
      end if;
    end if;
  end if;

  -- 4) Partner Payout (staff-only)
  if p_can_see_costs and (p_request ? 'partner_id' or v_mode = 'partner_payout') then
    select pr.* into v_prv from public.partner_rule_versions pr
     where public._pricing_is_row_effective(pr.status, pr.approved_by, pr.effective_from, pr.effective_to, v_as_of, v_sim_sched)
       and pr.currency = v_cur
       and ((p_request ->> 'partner_id') is null or pr.partner_id = (p_request ->> 'partner_id')::uuid)
     order by (pr.partner_id is not null) desc, pr.version desc limit 1;
    if v_prv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_prv.id);
      if v_prv.duration_months is null or coalesce((p_request ->> 'months_active')::integer, 1) <= v_prv.duration_months then
        v_partner_payout := case v_prv.rule_kind
          when 'fixed_per_merchant' then coalesce(v_prv.amount_minor, 0)
          when 'percent_of_gmv' then coalesce(public.pricing_apply_bp(coalesce((p_request ->> 'gmv_minor')::bigint, 0), v_prv.rate_bp, v_cur), 0)
          else coalesce(public.pricing_apply_bp(coalesce((p_request ->> 'merchant_plan_fee_minor')::bigint, 0), v_prv.rate_bp, v_cur), 0)
        end;
        if v_prv.clawback_on_refund and coalesce((p_request ->> 'refunded_minor')::bigint, 0) > 0 then
          v_partner_payout := greatest(0::bigint, v_partner_payout - coalesce(public.pricing_apply_bp((p_request ->> 'refunded_minor')::bigint, v_prv.rate_bp, v_cur), 0));
        end if;
      else
        v_partner_payout := 0;
      end if;
      v_internal_lines := v_internal_lines || jsonb_build_array(jsonb_build_object(
        'code', 'partner_payout', 'rate_status', 'INTERNAL_COST', 'partner_payout_minor', v_partner_payout
      ));
    end if;
  end if;

  return jsonb_build_object(
    'ok', cardinality(v_blocked) = 0, 'calc_code', 'J', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'fx_converted_minor', v_fx_conv_minor, 'surcharge_minor', v_surcharge_minor,
    'refundable_balance_minor', v_refundable_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', '[]'::jsonb,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', jsonb_build_array('Processor costs, FX spreads, and partner payouts are strictly isolated to staff_only_details'),
    'formula_summary', format('mode=%s, total=%s, refundable=%s', v_mode, v_total, v_refundable_minor),
    'subtotal_minor', v_total, 'discount_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total, 'total_due_later_minor', 0, 'total_minor', v_total,
    'requires_quote', false, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_calc', v_staff_only,
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'internal_lines', v_internal_lines,
      'provider_cost_minor', v_provider_cost,
      'fx_spread_bp', v_fx_spread_bp,
      'fx_spread_minor', v_fx_spread_minor,
      'partner_payout_minor', v_partner_payout
    )) else '{}'::jsonb end
  );
end $$;

revoke all on function public._pricing_calc_j_ads_finance(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_j_ads_finance(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator K: Internal Profitability (Staff-Only, Unknown Cost Fail-Safe) ─────────────────────────
create or replace function public._pricing_calc_k_profitability(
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
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'estimated')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_rev bigint := (p_request ->> 'revenue_minor')::bigint;
  v_goods_basis text := lower(btrim(coalesce(nullif(p_request ->> 'goods_cost_basis', ''), 'stock_purchases')));
  v_goods_cost bigint := (p_request ->> 'goods_cost_minor')::bigint;
  v_ship_cost bigint := (p_request ->> 'carrier_cost_minor')::bigint;
  v_wh_cost bigint := coalesce((p_request ->> 'warehouse_cost_minor')::bigint, 0);
  v_proc_cost bigint := coalesce((p_request ->> 'processor_fee_minor')::bigint, 0);
  v_bank_cost bigint := coalesce((p_request ->> 'bank_fee_minor')::bigint, 0);
  v_partner_cost bigint := coalesce((p_request ->> 'partner_commission_minor')::bigint, 0);
  v_refunds bigint := coalesce((p_request ->> 'refund_minor')::bigint, 0);
  v_fixed_opex bigint := (p_request ->> 'fixed_opex_minor')::bigint;

  v_unknown_reasons text[] := '{}';
  v_unknown_count integer := 0;
  v_profit_status text := 'known';
  v_gross_profit bigint := null;
  v_var_costs bigint := null;
  v_contribution bigint := null;
  v_contrib_bp integer := null;
  v_op_profit bigint := null;
  v_break_even bigint := null;
  v_oe_nulls integer := 0;
  v_oe_sum bigint := 0;
  v_ds_gaps integer := 0;
  v_cc jsonb;
begin
  if not p_can_see_costs then
    return jsonb_build_object('ok', false, 'calc_code', 'K', 'staff_only_calc', true, 'blocked_reasons', jsonb_build_array('FORBIDDEN'));
  end if;
  perform public.pricing_currency_exponent(v_cur);

  if v_mode = 'department_report' then
    v_cc := public.cc_report((p_request ->> 'from_date')::date, (p_request ->> 'to_date')::date);
    v_ds_gaps := coalesce((v_cc ->> 'goods_cost_gaps')::integer, 0);
    if v_ds_gaps > 0 then
      v_unknown_count := v_unknown_count + v_ds_gaps;
      v_unknown_reasons := array_append(v_unknown_reasons, 'DS_ORDER_COSTS_MISSING_OR_MIXED');
    end if;
    if to_regclass('public.operating_expenses') is not null then
      execute 'select count(*) filter (where fixed_monthly_minor is null)::int, coalesce(sum(fixed_monthly_minor), 0)::bigint from public.operating_expenses'
        into v_oe_nulls, v_oe_sum;
      if v_oe_nulls > 0 then
        v_unknown_count := v_unknown_count + v_oe_nulls;
        v_unknown_reasons := array_append(v_unknown_reasons, 'OPERATING_EXPENSES_UNSET');
      else
        v_fixed_opex := coalesce(v_fixed_opex, v_oe_sum);
      end if;
    elsif v_fixed_opex is null then
      v_unknown_count := v_unknown_count + 1;
      v_unknown_reasons := array_append(v_unknown_reasons, 'OPERATING_EXPENSES_UNCONFIGURED');
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'K', 'calculation_version', 1, 'mode', 'department_report', 'currency', v_cur,
      'staff_only_calc', true,
      'profit_status', case when v_unknown_count > 0 then 'unknown' else 'known' end,
      'unknown_cost_count', v_unknown_count,
      'unknown_reasons', to_jsonb(v_unknown_reasons),
      'cc_report', v_cc,
      'fixed_opex_minor', case when v_unknown_count = 0 then v_fixed_opex else null end,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Unknown-cost fail-safe: missing/mixed COGS or NULL opex yields profit_status=unknown, never false profit'),
      'formula_summary', case when v_unknown_count > 0 then 'UNKNOWN_COST' else 'DEPARTMENT_REPORT_KNOWN' end,
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
      'staff_only_details', jsonb_build_object('cc_report', v_cc, 'profit_status', case when v_unknown_count > 0 then 'unknown' else 'known' end)
    );
  end if;

  if v_rev is null then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'REVENUE_UNKNOWN');
  end if;
  if v_goods_basis in ('none', 'mixed') or (v_goods_basis <> 'no_goods' and v_goods_cost is null) then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'GOODS_COST_UNKNOWN');
  end if;
  if coalesce((p_request ->> 'has_shipping')::boolean, false) and v_ship_cost is null then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'CARRIER_COST_UNKNOWN');
  end if;

  if v_unknown_count > 0 then
    v_profit_status := 'unknown';
  else
    v_profit_status := case when v_mode = 'estimated' or v_goods_basis = 'supplier_cost' then 'estimated' else 'known' end;
    v_gross_profit := v_rev - coalesce(v_goods_cost, 0);
    v_var_costs := coalesce(v_goods_cost, 0) + coalesce(v_ship_cost, 0) + v_wh_cost + v_proc_cost + v_bank_cost + v_partner_cost + v_refunds;
    v_contribution := v_rev - v_var_costs;
    if v_rev > 0 then
      v_contrib_bp := public.pricing_round_half_up((v_contribution::numeric(24,8) * 10000.0) / v_rev::numeric(24,8), v_cur)::integer;
    end if;
    if v_fixed_opex is not null then
      v_op_profit := v_contribution - v_fixed_opex;
      if coalesce(v_contrib_bp, 0) > 0 then
        v_break_even := public.pricing_round_half_up((v_fixed_opex::numeric(24,8) * 10000.0) / v_contrib_bp::numeric(24,8), v_cur);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'K', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'staff_only_calc', true,
    'profit_status', v_profit_status,
    'unknown_cost_count', v_unknown_count,
    'unknown_reasons', to_jsonb(v_unknown_reasons),
    'revenue_minor', v_rev,
    'gross_profit_minor', v_gross_profit,
    'direct_variable_costs_minor', v_var_costs,
    'contribution_minor', v_contribution,
    'contribution_margin_bp', v_contrib_bp,
    'operating_profit_minor', v_op_profit,
    'break_even_sales_minor', v_break_even,
    'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', jsonb_build_array('Unknown cost never defaults to 0; profit_status=unknown prevents false profit'),
    'formula_summary', format('profit_status=%s, rev=%s, var_cost=%s, contrib=%s', v_profit_status, v_rev, v_var_costs, v_contribution),
    'subtotal_minor', v_rev, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_rev, 'total_due_later_minor', 0, 'total_minor', v_rev,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
    'staff_only_details', jsonb_strip_nulls(jsonb_build_object(
      'profit_status', v_profit_status,
      'goods_cost_minor', v_goods_cost,
      'carrier_cost_minor', v_ship_cost,
      'direct_variable_costs_minor', v_var_costs,
      'gross_profit_minor', v_gross_profit,
      'contribution_minor', v_contribution,
      'operating_profit_minor', v_op_profit,
      'fixed_opex_minor', v_fixed_opex
    ))
  );
end $$;

revoke all on function public._pricing_calc_k_profitability(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_k_profitability(jsonb, boolean) to service_role;

-- ───────────────────────── Calculator L: Consolidated Quote Builder ─────────────────────────
create or replace function public._pricing_calc_l_consolidated_quote(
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
  v_quote_ref text := coalesce(nullif(btrim(coalesce(p_request ->> 'quote_ref', '')), ''), 'CONSOL');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_primary_div text := nullif(upper(btrim(coalesce(p_request ->> 'primary_division_code', ''))), '');
  v_items jsonb := coalesce(p_request -> 'items', '[]'::jsonb);

  v_elem jsonb;
  v_idx integer := 0;
  v_item_calc text;
  v_item_svc text;
  v_item_div text;
  v_item_ref text;
  v_overlap_key text;
  v_seen_keys text[] := '{}';
  v_overlap_flags jsonb := '[]'::jsonb;
  v_divs text[] := '{}';
  v_assigned_div text := v_primary_div;

  v_sub_res jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array('Calculator usage fee = 0 (no fee for using a calculator)');
  v_rate_ids uuid[] := '{}';
  v_subtotal bigint := 0;
  v_disc bigint := 0;
  v_sur bigint := 0;
  v_tax bigint := 0;
  v_deposits_paid bigint := 0;
  v_due_now bigint := 0;
  v_due_later bigint := 0;
  v_total bigint := 0;
  v_excess_refund bigint := 0;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
begin
  perform public.pricing_currency_exponent(v_cur);

  for v_elem in select value from jsonb_array_elements(v_items) loop
    v_idx := v_idx + 1;
    v_item_calc := lower(btrim(coalesce(v_elem ->> 'calc_type', 'event')));
    v_item_svc := lower(btrim(coalesce(v_elem ->> 'service_code', v_elem -> 'inputs' ->> 'service_code', '')));
    v_item_div := upper(btrim(coalesce(nullif(v_elem ->> 'division_code', ''), nullif(v_elem -> 'inputs' ->> 'division_code', ''), 'SRC')));
    v_item_ref := coalesce(nullif(btrim(coalesce(v_elem ->> 'ref_id', '')), ''), v_quote_ref);
    v_deposits_paid := v_deposits_paid + greatest(0::bigint, coalesce((v_elem ->> 'deposit_paid_minor')::bigint, 0));

    if not (v_item_div = any(v_divs)) then
      v_divs := array_append(v_divs, v_item_div);
    end if;

    -- Derive canonical design §8 overlap key
    v_overlap_key := case
      when v_item_svc in ('rfq', 'dropship_request') then 'rfq:' || v_item_ref
      when v_item_svc in ('qc', 'wh_count', 'counting') then 'count_or_qc:' || v_item_ref
      when v_item_svc in ('factory_audit') then 'audit:' || v_item_ref
      when v_item_svc in ('brand_pack', 'wh_materials', 'packaging') then 'pack:' || v_item_ref
      when v_item_svc in ('private_storage', '3pl_storage', 'storage') then 'storage:' || v_item_ref
      when v_item_svc in ('pick_pack', '3pl_pick_pack', 'ds_pick_pack') then 'pick_pack:' || v_item_ref
      when v_item_svc in ('subscription', 'saas', 'dropship_plan') then 'sub:' || v_item_ref
      when v_item_svc in ('coordination', 'tk_coordination') then 'tk_coordination:' || v_item_ref
      when v_item_svc in ('duty', 'import_duty') then 'duty:' || v_item_ref
      else null
    end;

    if v_overlap_key is not null and (v_overlap_key = any(v_seen_keys)) then
      v_overlap_flags := v_overlap_flags || jsonb_build_array(jsonb_build_object(
        'overlap_key', v_overlap_key,
        'item_index', v_idx,
        'service_code', v_item_svc,
        'resolution', 'suppressed_duplicate'
      ));
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
        'code', v_item_svc, 'overlap_key', v_overlap_key, 'reason', 'Suppressed duplicate charge per §8 overlap key'
      ));
      continue;
    end if;
    if v_overlap_key is not null then
      v_seen_keys := array_append(v_seen_keys, v_overlap_key);
    end if;

    -- Prevent charging any fee for using a calculator
    if v_item_svc in ('calculator', 'pricing_calculator', 'quote_builder') then
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', v_item_svc, 'reason', 'Calculator usage is always free'));
      continue;
    end if;

    v_sub_res := public._pricing_compute_core(
      coalesce(v_elem -> 'inputs', '{}'::jsonb)
        || jsonb_build_object('calc_type', v_item_calc, 'org_id', v_org_id, 'currency', v_cur)
        || case when v_item_svc <> '' then jsonb_build_object('service_code', v_item_svc) else '{}'::jsonb end,
      p_can_see_costs
    );

    if coalesce((v_sub_res ->> 'requires_quote')::boolean, false) then
      v_requires_quote := true;
    end if;
    v_lines := v_lines || coalesce(v_sub_res -> 'lines', '[]'::jsonb);
    v_subtotal := v_subtotal + coalesce((v_sub_res ->> 'subtotal_minor')::bigint, 0);
    v_disc := v_disc + coalesce((v_sub_res ->> 'discount_minor')::bigint, 0);
    v_sur := v_sur + coalesce((v_sub_res ->> 'surcharge_minor')::bigint, 0);
    v_tax := v_tax + coalesce((v_sub_res ->> 'tax_minor')::bigint, 0);
    v_total := v_total + coalesce((v_sub_res ->> 'total_minor')::bigint, 0);
  end loop;

  if v_assigned_div is null then
    v_assigned_div := case
      when 'TK' = any(v_divs) then 'TK'
      when 'MMB' = any(v_divs) then 'MMB'
      when 'SRC' = any(v_divs) then 'SRC'
      when 'POOL' = any(v_divs) then 'POOL'
      when '3PL' = any(v_divs) then '3PL'
      when 'DS' = any(v_divs) then 'DS'
      else coalesce(v_divs[1], 'SRC')
    end;
  end if;

  if cardinality(v_divs) > 1 then
    v_assumptions := v_assumptions || jsonb_build_array(format('Multiple source divisions [%s] consolidated under single division %s', array_to_string(v_divs, ','), v_assigned_div));
  end if;

  if v_deposits_paid > v_total then
    v_excess_refund := v_deposits_paid - v_total;
    v_due_now := 0;
    v_due_later := 0;
  else
    v_due_now := greatest(0::bigint, v_total - v_deposits_paid);
    v_due_later := 0;
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'L', 'calculation_version', 1, 'currency', v_cur,
    'quote_ref', v_quote_ref,
    'assigned_division_code', v_assigned_div,
    'source_divisions', to_jsonb(v_divs),
    'overlap_flags', v_overlap_flags,
    'has_overlaps', jsonb_array_length(v_overlap_flags) > 0,
    'deposits_paid_minor', v_deposits_paid,
    'excess_deposit_refund_minor', v_excess_refund,
    'calculator_fee_minor', 0,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', '[]'::jsonb,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions, 'assumptions', v_assumptions,
    'formula_summary', format('div=%s, items=%s, total=%s, deposits=%s, due=%s', v_assigned_div, v_idx, v_total, v_deposits_paid, v_due_now),
    'subtotal_minor', v_subtotal, 'discount_minor', v_disc, 'surcharge_minor', v_sur, 'tax_minor', v_tax,
    'total_due_now_minor', v_due_now, 'total_due_later_minor', v_due_later,
    'total_minor', case when v_requires_quote then null else v_total end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', '{}' ::jsonb
  );
end $$;

revoke all on function public._pricing_calc_l_consolidated_quote(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_l_consolidated_quote(jsonb, boolean) to service_role;

-- ───────────────────────── Upgrade _pricing_compute_core Dispatcher (Event + A–L) ─────────────────────────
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
  case
    when v_calc_type in ('event', 'rate_lookup', 'charge_event') then
      return public._pricing_evaluate_charge_event(p_request, p_can_see_costs) || jsonb_build_object('calc_code', 'event', 'calculation_version', 1);
    when v_calc_type in ('a', 'membership', 'membership_compare', 'plan_compare') then
      return public._pricing_calc_a_membership(p_request, p_can_see_costs);
    when v_calc_type in ('b', 'rfq_sample', 'rfq', 'sample') then
      return public._pricing_calc_b_rfq_sample(p_request, p_can_see_costs);
    when v_calc_type in ('c', 'sourcing', 'commission', 'resale') then
      return public._pricing_calc_c_sourcing(p_request, p_can_see_costs);
    when v_calc_type in ('d', 'branding', 'mmb', 'brand') then
      return public._pricing_calc_d_branding(p_request, p_can_see_costs);
    when v_calc_type in ('e', 'turnkey', 'visit_china', 'tk') then
      return public._pricing_calc_e_turnkey(p_request, p_can_see_costs);
    when v_calc_type in ('f', 'moq_pool', 'pool') then
      return public._pricing_calc_f_moq_pool(p_request, p_can_see_costs);
    when v_calc_type in ('g', 'dropship', 'ds', 'private_stock', 'dropship_retail') then
      return public._pricing_calc_g_dropship(p_request, p_can_see_costs);
    when v_calc_type in ('h', 'warehouse', '3pl') then
      return public._pricing_calc_h_warehouse(p_request, p_can_see_costs);
    when v_calc_type in ('i', 'shipping', 'freight') then
      return public._pricing_calc_i_shipping(p_request, p_can_see_costs);
    when v_calc_type in ('j', 'ads_finance', 'advertising', 'finance', 'checkout_fx') then
      return public._pricing_calc_j_ads_finance(p_request, p_can_see_costs);
    when v_calc_type in ('k', 'profitability', 'profit') then
      return public._pricing_calc_k_profitability(p_request, p_can_see_costs);
    when v_calc_type in ('l', 'consolidated_quote', 'consolidated') then
      return public._pricing_calc_l_consolidated_quote(p_request, p_can_see_costs);
    else
      raise exception 'UNKNOWN_CALCULATOR: unknown calculator %', v_calc_type;
  end case;
end $$;

revoke all on function public._pricing_compute_core(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_compute_core(jsonb, boolean) to service_role;

-- ───────────────────────── Public Named RPC Wrappers A–L ─────────────────────────
create or replace function public.pricing_calc_membership(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"A"}'::jsonb); $$;
revoke all on function public.pricing_calc_membership(jsonb) from public, anon;
grant execute on function public.pricing_calc_membership(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_rfq_sample(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"B"}'::jsonb); $$;
revoke all on function public.pricing_calc_rfq_sample(jsonb) from public, anon;
grant execute on function public.pricing_calc_rfq_sample(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_sourcing(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"C"}'::jsonb); $$;
revoke all on function public.pricing_calc_sourcing(jsonb) from public, anon;
grant execute on function public.pricing_calc_sourcing(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_branding(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"D"}'::jsonb); $$;
revoke all on function public.pricing_calc_branding(jsonb) from public, anon;
grant execute on function public.pricing_calc_branding(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_turnkey(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"E"}'::jsonb); $$;
revoke all on function public.pricing_calc_turnkey(jsonb) from public, anon;
grant execute on function public.pricing_calc_turnkey(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_moq_pool(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"F"}'::jsonb); $$;
revoke all on function public.pricing_calc_moq_pool(jsonb) from public, anon;
grant execute on function public.pricing_calc_moq_pool(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_dropship(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"G"}'::jsonb); $$;
revoke all on function public.pricing_calc_dropship(jsonb) from public, anon;
grant execute on function public.pricing_calc_dropship(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_warehouse(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"H"}'::jsonb); $$;
revoke all on function public.pricing_calc_warehouse(jsonb) from public, anon;
grant execute on function public.pricing_calc_warehouse(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_shipping(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"I"}'::jsonb); $$;
revoke all on function public.pricing_calc_shipping(jsonb) from public, anon;
grant execute on function public.pricing_calc_shipping(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_ads_finance(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"J"}'::jsonb); $$;
revoke all on function public.pricing_calc_ads_finance(jsonb) from public, anon;
grant execute on function public.pricing_calc_ads_finance(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_profitability(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"K"}'::jsonb); $$;
revoke all on function public.pricing_calc_profitability(jsonb) from public, anon;
grant execute on function public.pricing_calc_profitability(jsonb) to authenticated, service_role;

create or replace function public.pricing_calc_consolidated_quote(p_request jsonb) returns jsonb
language sql security definer set search_path = public as $$ select public.pricing_calculate(coalesce(p_request, '{}'::jsonb) || '{"calc_type":"L"}'::jsonb); $$;
revoke all on function public.pricing_calc_consolidated_quote(jsonb) from public, anon;
grant execute on function public.pricing_calc_consolidated_quote(jsonb) to authenticated, service_role;
