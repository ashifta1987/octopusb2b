-- Private Calculator I for a nominated SRC parcel. Use the locked rate ID, not a carrier-name fallback.
CREATE OR REPLACE FUNCTION ops_workflow.quote_parcel(p_request jsonb, p_rate uuid, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
   where s.id=p_rate and s.published and s.rate_status in ('FIXED','USAGE') and s.amount_minor is not null
     and public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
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
    -- No legacy card fallback. A task requires the specific published version.
    v_route_valid := false;
    v_blocked := array_append(v_blocked, 'NO_VALID_ROUTE');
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
    if v_p_raw_g>coalesce(v_max_weight_g,2147483647) or (ceil(v_p_raw_g::numeric/v_step_g)*v_step_g)>2147483647 then
      raise exception 'DOMAIN_OUTCOME_REQUIRED';
    end if;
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
     where rp.published and public._pricing_is_row_effective(rp.status, rp.approved_by, rp.effective_from, rp.effective_to, v_as_of, v_sim_sched)
       and rp.currency = v_cur
       and (rp.country is null or rp.country = v_country)
       and (rp.carrier_code is null or coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')) is null or lower(btrim(rp.carrier_code)) = coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')))
       and (
         (rp.postcode_prefix is not null and v_postcode like rp.postcode_prefix || '%')
         or (rp.postcode_from is not null and rp.postcode_to is not null and v_postcode >= rp.postcode_from and v_postcode <= rp.postcode_to)
       )
     order by length(coalesce(rp.postcode_prefix, '')) desc, rp.version desc
     limit 1;
    if v_rem.id is not null then
      if v_rem.rate_status not in ('FIXED','USAGE') or v_rem.amount_minor is null then
        raise exception 'DOMAIN_OUTCOME_REQUIRED';
      end if;
      v_remote_minor := v_rem.amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_rem.id);
    end if;
  end if;

  -- Peak surcharge
  select pk.* into v_peak
    from public.shipping_peak_surcharges pk
   where pk.published and public._pricing_is_row_effective(pk.status, pk.approved_by, pk.effective_from, pk.effective_to, v_as_of, v_sim_sched)
     and pk.currency = v_cur
     and (pk.country is null or pk.country = v_country)
     and (pk.method is null or pk.method = v_method)
     and (pk.freight_mode is null or pk.freight_mode = v_fmode)
     and (pk.division_code is null or pk.division_code in (v_div, 'ALL'))
     and (pk.carrier_code is null or coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')) is null or lower(btrim(pk.carrier_code)) = coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')))
   order by ((pk.country is not null)::int + (pk.method is not null)::int) desc, pk.effective_from desc nulls last, pk.version desc
   limit 1;
  if v_peak.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_peak.id);
    if v_peak.rate_status not in ('FIXED','USAGE','PERCENTAGE')
       or (v_peak.rate_status='PERCENTAGE' and v_peak.rate_bp is null)
       or (v_peak.rate_status<>'PERCENTAGE' and v_peak.amount_minor is null)
       then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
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
       and (ir.freight_mode is null or ir.freight_mode = v_fmode)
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
end $function$;
revoke all on function ops_workflow.quote_parcel(jsonb,uuid,boolean) from public,anon,authenticated,service_role;

create or replace function ops_workflow.record_parcel(p_request jsonb,p_rate uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  calc uuid;
  price bigint;
  ids uuid[];
  valid_to timestamptz;
begin
  result := ops_workflow.quote_parcel(p_request,p_rate,true);
  if (result @> '{"ok":true,"route_valid":true,"requires_quote":false,"blocked_reasons":[]}'::jsonb) is not true
    or result->>'total_minor' is null or (result->>'total_minor')::bigint<0
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  price := (result->>'total_minor')::bigint;
  select array_agg(id::uuid) into ids from jsonb_array_elements_text(result->'rate_version_ids') t(id);
  if (p_rate=any(ids)) is not true then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  select least(now()+interval '7 days',min(effective_to)) into valid_to from (
    select effective_to from public.shipping_rate_versions where id=p_rate
    union all select effective_to from public.shipping_remote_postcodes where id=any(ids)
    union all select effective_to from public.shipping_peak_surcharges where id=any(ids)
  ) versions;
  insert into public.pricing_calculations(
    org_id,calc_code,inputs,inputs_hash,scope_hash,output_hash,currency,rate_version_ids,rate_version_refs,
    lines,assumptions,exclusions,formula_summary,subtotal_minor,surcharge_minor,total_due_now_minor,total_due_later_minor,
    total_minor,requires_quote,valid_until,staff_only_details,caller_audience,staff_only_calc,created_by
  ) values (
    (p_request->>'org_id')::uuid,'I',p_request,public._pricing_json_hash(p_request),
    public._pricing_json_hash(jsonb_build_object('org',p_request->>'org_id','rate',p_rate,'task',p_request->>'task_id')),
    public._pricing_json_hash(result),result->>'currency',ids,result->'rate_version_refs',result->'lines',
    result->'assumptions',result->'exclusions',result->>'formula_summary',(result->>'subtotal_minor')::bigint,
    (result->>'surcharge_minor')::bigint,price,0,price,false,valid_to,result->'staff_only_details','staff',true,auth.uid()
  ) returning id into calc;
  return result||jsonb_build_object('calculation_id',calc);
end;
$$;
revoke all on function ops_workflow.record_parcel(jsonb,uuid) from public,anon,authenticated,service_role;
