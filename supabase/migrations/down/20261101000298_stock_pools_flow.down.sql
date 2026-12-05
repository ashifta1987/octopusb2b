-- down 298 · stock pools pass 2. Refuses (FK) while stock purchases have invoices / accruals exist — clear them first.
do $$
begin
  if to_regnamespace('cron') is not null and exists (select 1 from cron.job where jobname = 'octopus-private-storage') then
    perform cron.unschedule('octopus-private-storage');
  end if;
end $$;
drop function if exists public.job_pp_storage();
drop function if exists public.pp_storage_bill(date);
drop function if exists public.pp_storage_accrue(date);
drop table if exists public.pp_storage_accruals;
drop trigger if exists trg_ds_invoice_skip_zero_products on public.invoice_lines;
drop function if exists public.ds_invoice_skip_zero_products();
drop trigger if exists trg_pp_on_private_stock_in on public.warehouse_stock_movements;
drop function if exists public.pp_on_private_stock_in();
drop function if exists public.wh_staff_create_owner_asn(text, uuid, text, date, jsonb);
drop function if exists public.wh_stock_item_search_owner(uuid, text);
drop trigger if exists trg_wh_asn_line_owner on public.wh_asn_lines;
drop function if exists public.wh_asn_line_owner_guard();
drop trigger if exists trg_wh_asn_owner on public.wh_asns;
drop function if exists public.wh_asn_owner_from_context();
revoke select (stock_owner_id) on public.wh_asns from authenticated;
drop index if exists public.wh_asns_stock_owner_idx;
alter table public.wh_asns drop column if exists stock_owner_id;
drop function if exists public.pp_set_status(uuid, text);
drop function if exists public.pp_attach_variant(uuid, uuid);
drop trigger if exists trg_pp_on_purchase_paid on public.documents;
drop function if exists public.pp_on_purchase_paid();
drop function if exists public.pp_accept_quote(uuid);
drop trigger if exists trg_pp_on_approval_decided on public.approvals;
drop function if exists public.pp_on_approval_decided();
drop function if exists public.pp_mark_quoted(uuid);
drop function if exists public.pp_quote(uuid, bigint, integer, integer, text, text, text);
drop function if exists public.pp_staff_guard();
drop function if exists public.pp_request(uuid, integer, boolean, text, text);
drop index if exists public.private_pools_assigned_idx;
drop index if exists public.private_pools_quoted_by_idx;
drop index if exists public.private_pools_approval_idx;
drop index if exists public.private_pools_fee_version_idx;
drop index if exists public.private_pools_due_idx;
alter table public.private_pools drop column if exists approval_id, drop column if exists quoted_by, drop column if exists quoted_at,
  drop column if exists quote_note, drop column if exists fee_version_id, drop column if exists abandonment_clause,
  drop column if exists storage_terms, drop column if exists storage_free_days, drop column if exists due_at, drop column if exists assigned_to;

CREATE OR REPLACE FUNCTION public.get_dropship_order_quote(p_lines jsonb, p_country text, p_method text, p_incoterm text DEFAULT 'DDP'::text, p_buyer_currency text DEFAULT 'USD'::text, p_fx_rate_to_usd numeric DEFAULT NULL::numeric, p_quote_mode text DEFAULT 'order'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted());
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_buyer_currency text := upper(btrim(coalesce(p_buyer_currency, 'USD')));
  v_quote_mode text := lower(btrim(coalesce(p_quote_mode, 'order')));
  v_fx numeric;
  v_rc public.shipping_rate_cards;
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_im public.item_master;
  v_route public.dropship_routes;
  v_qty integer;
  v_total_qty integer := 0;
  v_sum_actual_weight_g bigint := 0;
  v_sum_box_volume_cm3 numeric := 0;
  v_combined_vol_g bigint := 0;
  v_raw_parcel_weight_g bigint := 0;
  v_billed_weight_g integer;
  v_tier_cents bigint;
  v_unit_prod_cents bigint;
  v_line_prod_cents bigint;
  v_product_cents bigint := 0;
  v_line_buyer_minor bigint;
  v_line_declared_usd_cents bigint;
  v_declared_value_usd_cents bigint := 0;
  v_all_buyer_prices_supplied boolean := true;
  v_duty_lines jsonb := '[]'::jsonb;
  v_dl_elem jsonb;
  v_elem_decl bigint;
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_duty_lookup jsonb;
  v_duty_ver_id uuid := null;
  v_duties_known boolean := true;
  v_duties_cents bigint := 0;
  v_duties_status text;
  v_duty_bp integer;
  v_tax_bp integer;
  v_de_min integer;
  v_de_min_applies text;
  -- DS16
  v_rule jsonb;
  v_ddp_forced boolean := false;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  -- C0: the declared value is only ever what the buyer paid; estimates use a separate duty basis
  v_basis_cents bigint;
  v_basis_total bigint := 0;
  v_buyer_price_missing boolean := false;
begin
  if not v_is_staff then
    v_org := dropship_merchant_org();
    if v_uid is null or v_org is null then
      raise exception 'DROPSHIP_NOT_ENABLED';
    end if;
    if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
      return jsonb_build_object('ok', false, 'code', 'MARKET_NOT_ENABLED', 'message', 'Destination country is not in your selling countries');
    end if;
  end if;

  if v_country !~ '^[A-Z]{2}$'
     or v_method not in ('economy', 'standard', 'express')
     or v_incoterm not in ('DDP', 'DAP')
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
  end if;

  -- DS16 (owner 26 Nov): countries sold duties-paid only (US) are always quoted DDP
  v_rule := public.ds16_country_rule(v_country);
  if v_rule ->> 'incoterm' = 'DDP' and v_incoterm = 'DAP' then
    v_incoterm := 'DDP';
    v_ddp_forced := true;
  end if;

  if v_buyer_currency <> 'USD' and (p_fx_rate_to_usd is null or p_fx_rate_to_usd <= 0) then
    return jsonb_build_object('ok', false, 'code', 'FX_RATE_REQUIRED', 'message', 'Locked FX rate to USD is required when buyer currency is not USD');
  end if;
  if p_fx_rate_to_usd is not null and p_fx_rate_to_usd <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_FX_RATE', 'message', 'FX rate to USD must be > 0');
  end if;
  v_fx := case
    when v_buyer_currency = 'USD' then coalesce(p_fx_rate_to_usd, 1.0)
    else p_fx_rate_to_usd
  end;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_LINES', 'message', 'At least one order line is required');
  end if;

  select *
    into v_rc
    from public.shipping_rate_cards rc
   where rc.active
     and rc.country = v_country
     and rc.method = v_method
   order by rc.base_cents asc, rc.created_at desc
   limit 1;

  if v_rc.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set');
  end if;

  select *
    into v_fv
    from public.fee_versions
   where status = 'active'
   limit 1;

  if v_fv.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1');
    end if;

    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then
      return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found');
    end if;

    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (
         not v_is_staff
         and (
           v_prod.status <> 'active'
           or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
           or not public.dropship_product_supplier_eligible(v_prod)
         )
       ) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;

    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'WEIGHT_SIZE_MISSING',
        'needs_data', true,
        'message', 'Weight/size missing'
      );
    end if;

    if (v_im.has_battery and not v_rc.allows_battery)
       or (v_im.has_liquid and not v_rc.allows_liquid)
       or (v_im.has_magnet and not v_rc.allows_magnet)
       or (v_im.has_powder and not v_rc.allows_powder) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;

    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    v_tier_cents := null;
    select t.unit_price_cents
      into v_tier_cents
      from public.dropship_price_tiers t
     where t.product_id = v_prod.id
       and t.min_qty <= v_qty
     order by t.min_qty desc
     limit 1;

    if v_tier_cents is not null then
      v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then
      v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id
         and r.destination_country = v_country
         and r.shipping_method = v_method
         and r.is_active
       limit 1;
      if v_route.id is null then
        return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination');
      end if;
      v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      -- C0: a catalogue quote is an ESTIMATE with no declared value (the product price is the merchant's cost, never a customs value)
      v_all_buyer_prices_supplied := false;
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    else
      -- C0: no buyer price → no declared value (never the cost price); create_dropship_store_order refuses such a line
      v_all_buyer_prices_supplied := false;
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;

    -- the duty ESTIMATE basis: what the buyer paid when known, otherwise the product price (estimate only, never declared)
    v_basis_cents := coalesce(v_line_declared_usd_cents, v_line_prod_cents);
    v_basis_total := v_basis_total + v_basis_cents;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    v_duty_lines := v_duty_lines || jsonb_build_array(
      jsonb_build_object('hs_code', v_im.hs_code, 'declared_usd_cents', v_basis_cents)
    );
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
  if v_billed_weight_g > v_rc.max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  v_processing_cents := v_fv.pick_pack_first_cents
    + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents)
    + v_fv.packaging_cents;

  v_shipping_cents := v_rc.base_cents
    + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
  -- EA-1: carrier fuel surcharge on the shipping line (0 unless the rate card sets one)
  v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
  -- DS16: rate cards are carrier cost; the merchant's shipping line = cost × (1 + dropship.shipping_markup_pct), integer cents, half-up
  v_ship_cost_cents := v_shipping_cents;
  v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

  if v_incoterm = 'DAP' then
    v_duties_known := true;
    v_duties_cents := 0;
    v_duties_status := 'known';
  else
    for v_dl_elem in select * from jsonb_array_elements(v_duty_lines) loop
      v_duty_lookup := public.lookup_duty_rate(v_country, v_dl_elem ->> 'hs_code');
      if v_duty_lookup is null then
        v_duties_known := false;
        v_duties_cents := null;
        exit;
      end if;
      v_duty_ver_id := (v_duty_lookup ->> 'duty_rate_version_id')::uuid;
      v_duty_bp := (v_duty_lookup ->> 'duty_bp')::int;
      v_tax_bp := (v_duty_lookup ->> 'tax_bp')::int;
      v_de_min := (v_duty_lookup ->> 'de_minimis_cents')::int;
      v_de_min_applies := coalesce(v_duty_lookup ->> 'de_minimis_applies_to', 'duty');
      -- DS16: a country rule with de_minimis_cents (US: 0) caps the duty table's de minimis
      if v_rule ? 'de_minimis_cents' and jsonb_typeof(v_rule -> 'de_minimis_cents') = 'number' then
        v_de_min := least(coalesce(v_de_min, 0), (v_rule ->> 'de_minimis_cents')::int);
      end if;
      v_elem_decl := (v_dl_elem ->> 'declared_usd_cents')::bigint;
      if v_basis_total <= v_de_min then
        if v_de_min_applies = 'duty_and_tax' then
          v_duties_cents := v_duties_cents + 0;
        else
          v_duties_cents := v_duties_cents + round(v_elem_decl::numeric * v_tax_bp::numeric / 10000.0)::bigint;
        end if;
      else
        v_duties_cents := v_duties_cents + round(v_elem_decl::numeric * (v_duty_bp + v_tax_bp)::numeric / 10000.0)::bigint;
      end if;
    end loop;

    if not v_duties_known then
      v_duties_status := 'not_known_yet';
    elsif v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then
      v_duties_status := 'estimate';
    else
      v_duties_status := 'known';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'country', v_country,
    'shipping_method', v_method,
    'incoterm', v_incoterm,
    'ddp_only', v_ddp_forced or coalesce(v_rule ->> 'incoterm' = 'DDP', false),
    'total_qty', v_total_qty,
    'actual_weight_g', v_sum_actual_weight_g,
    'volumetric_weight_g', v_combined_vol_g,
    'billed_weight_g', v_billed_weight_g,
    'days_min', v_rc.days_min,
    'days_max', v_rc.days_max,
    'product_cents', v_product_cents,
    'processing_cents', v_processing_cents,
    'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
    -- remote-area fee depends on the buyer postcode (Release 3): only say it may apply, never guess an amount
    'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'duty_estimate_basis_usd_cents', v_basis_total,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duty_basis', case
      when v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then 'product_price'
      else 'buyer_paid_price_usd'
    end,
    'duties_cents', v_duties_cents,
    'duties_status', v_duties_status,
    'duties_label', case
      when v_incoterm = 'DAP' then 'Duties paid by buyer'
      when v_duties_known then null
      else 'not known yet'
    end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents + coalesce(v_duties_cents, 0),
    'total_cents', case
      when v_duties_known then v_product_cents + v_processing_cents + v_shipping_cents + v_duties_cents
      else null
    end,
    'version_ids', jsonb_build_object(
      'shipping_rate_card_id', v_rc.id,
      'fee_version_id', v_fv.id,
      'duty_rate_version_id', v_duty_ver_id
    )
  ) || case when v_is_staff
            -- staff only: the carrier cost behind the merchant's shipping line (merchants never see cost or markup)
            then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct)
            else '{}'::jsonb end;
end $function$;

create or replace function public.wh_count_sheet(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.wh_asns;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('receive', v.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  -- BLIND: no expected quantity and no earlier count's figure leave the database — only who counted and when
  return jsonb_build_object(
    'me', auth.uid(),
    'asn', jsonb_build_object('id', v.id, 'code', v.code, 'warehouse_code', v.warehouse_code, 'status', v.status,
             'supplier_ref', v.supplier_ref, 'expected_date', v.expected_date, 'cartons', v.cartons, 'pallets', v.pallets,
             'owner', case when v.org_id is null then 'Octopus stock' else (select name from public.organizations where id = v.org_id) end),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item', public.wh_item_label(l.item_id), 'cartons', l.cartons, 'status', l.status,
               'product', (select jsonb_build_object('model_no', dv.model_no, 'title', dp.title, 'options', dv.options)
                             from public.dropship_variants dv join public.dropship_products dp on dp.id = dv.product_id
                            where dv.item_id = l.item_id limit 1),
               'needs', case l.status when 'pending' then 'count' when 'counted' then 'recount' end,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('code', t.lot_code, 'status', t.status) from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $$;

create or replace function public.wh_stock_item_search(p_org uuid, p_q text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_like text;
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  if length(v_q) < 2 then return '[]'::jsonb; end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  if p_org is null then
    -- Octopus stock: our own warehouse stock = Fast ship dropship variants
    return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
      select jsonb_build_object('item_id', v.item_id, 'sku_id', null, 'model_no', v.model_no, 'title', p.title, 'options', v.options,
                                'product_status', p.status) x
        from public.dropship_variants v join public.dropship_products p on p.id = v.product_id
       where p.fulfilment_type = 'fast_ship'
         and (p.title ilike v_like or v.model_no ilike v_like or p.model_no ilike v_like)
       order by v.model_no limit 20) q), '[]'::jsonb);
  end if;
  if not exists (select 1 from public.wh_clients c where c.org_id = p_org and c.status = 'active') then raise exception 'NOT_A_CLIENT: this company is not an active 3PL client'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
    select jsonb_build_object('item_id', k.item_id, 'sku_id', k.id, 'model_no', k.sku, 'title', k.name, 'options', null, 'barcode', k.barcode) x
      from public.wh_client_skus k
     where k.org_id = p_org and k.status = 'active' and (k.sku ilike v_like or k.name ilike v_like or k.barcode = v_q)
     order by k.sku limit 20) q), '[]'::jsonb);
end $$;

create or replace function public.wh_stock_notice_owners()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('org_id', c.org_id, 'name', o.name, 'preferred_warehouse', c.preferred_warehouse) order by o.name)
                     from public.wh_clients c join public.organizations o on o.id = c.org_id where c.status = 'active'), '[]'::jsonb);
end $$;
