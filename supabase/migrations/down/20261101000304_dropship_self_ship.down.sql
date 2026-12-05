-- down 304 · self ship. Restores the 296 / 303 behaviour (per-product delivery switches, collection only by the product switch,
-- staff-imported warehouse orders). Refuses (CHECK) while orders on the 'delivery_choice' hold or live products offering neither exist.
drop trigger if exists trg_ds_self_ship_auto_import on public.dropship_handoffs;
drop function if exists public.ds_self_ship_auto_import();
drop function if exists public.ds_delivery_options(jsonb, text, text, text, text, numeric);
drop function if exists public.ds_order_octopus_quote(uuid);
drop function if exists public.ds_self_ship_quote(jsonb, text, text, boolean, uuid);
drop function if exists public.ds_self_ship_unit_cents(public.dropship_products, public.dropship_variants, integer, text);

alter table public.dropship_order_intake drop constraint if exists dropship_order_intake_hold_code_check;
alter table public.dropship_order_intake add constraint dropship_order_intake_hold_code_check
  check (hold_code is null or hold_code in ('high_risk', 'address', 'stock_shortage', 'duty_unknown'));

alter table public.dropship_products drop constraint if exists dropship_products_offers_something;
alter table public.dropship_products add constraint dropship_products_offers_something check (status <> 'active' or offers_delivery or offers_collection);
drop trigger if exists trg_guard_dropship_offers_delivery on public.dropship_products;
create trigger trg_guard_dropship_offers_delivery before update of offers_delivery on public.dropship_products
  for each row execute function public.ds_guard_offers_delivery();

CREATE OR REPLACE FUNCTION public.get_dropship_publish_checklist(p_product_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_prod public.dropship_products;
  v_img_count integer;
  v_var_count integer := 0;
  v_missing_data_count integer := 0;
  v_unverified_hs_count integer := 0;
  v_missing_supplier_count integer := 0;
  v_unverified_supplier_count integer := 0;
  v_has_fee_version boolean := false;
  v_active_route_count integer := 0;
  v_route_issues text[] := '{}'::text[];
  v_duty_issues text[] := '{}'::text[];
  v_blockers jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_checks jsonb := '[]'::jsonb;
  v_rec record;
  v_rt record;
  v_rc public.shipping_rate_cards;
  v_billed integer;
begin
  if auth.uid() is not null and not (is_staff() and in_division(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_prod from public.dropship_products where id = p_product_id;
  if v_prod.id is null then
    return jsonb_build_object('ok', false, 'ready', false, 'blockers', jsonb_build_array('Product not found'));
  end if;

  -- 1. Content & images
  v_img_count := coalesce(array_length(v_prod.images, 1), 0);
  if btrim(coalesce(v_prod.title, '')) = '' then
    v_blockers := v_blockers || jsonb_build_array('Title is empty');
  end if;
  if btrim(coalesce(v_prod.description, '')) = '' then
    v_blockers := v_blockers || jsonb_build_array('Description is empty');
  end if;
  if v_img_count < 1 then
    v_blockers := v_blockers || jsonb_build_array('Add at least 1 product image');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'content_images',
      'ok', (btrim(coalesce(v_prod.title, '')) <> '' and btrim(coalesce(v_prod.description, '')) <> '' and v_img_count >= 1),
      'label', case
        when btrim(coalesce(v_prod.title, '')) <> '' and btrim(coalesce(v_prod.description, '')) <> '' and v_img_count >= 1
          then format('Title, description, %s %s', v_img_count, case when v_img_count = 1 then 'image' else 'images' end)
        when v_img_count < 1 then 'Title, description, at least 1 image required'
        else 'Title and description required'
      end
    )
  );

  -- 2. Variants, supplier verification, item_master physical data, and HS verification
  for v_rec in
    select dv.id as variant_id,
           dv.supplier_product_id,
           sp.id as sp_exists,
           s.id as sup_id,
           coalesce(s.verified and s.archived_at is null, false) as sup_verified,
           im.id as item_id,
           im.needs_data,
           im.hs_code,
           im.hs_verified,
           (public.ds_hs_attestation(dv.id) ->> 'state') as hs_state,
           im.has_battery,
           im.has_liquid,
           im.has_magnet,
           im.has_powder
      from public.dropship_variants dv
      join public.item_master im on im.id = dv.item_id
      left join public.supplier_products sp on sp.id = dv.supplier_product_id
      left join public.suppliers s on s.id = sp.supplier_id
     where dv.product_id = p_product_id
  loop
    v_var_count := v_var_count + 1;
    if v_rec.needs_data then
      v_missing_data_count := v_missing_data_count + 1;
    end if;
    -- 302: checked against the tariff for THIS code — on this item, or inherited from the Sourcing item when the code is the
    -- same (a locally different code always needs its own check; a changed code is a new declaration)
    if v_rec.hs_code is null or coalesce(v_rec.hs_state, 'needed') not in ('confirmed', 'inherited') then
      v_unverified_hs_count := v_unverified_hs_count + 1;
    end if;

    if v_prod.source_type = 'partner_supplier' and v_rec.supplier_product_id is null then
      v_missing_supplier_count := v_missing_supplier_count + 1;
    elsif v_rec.supplier_product_id is not null and (v_rec.sp_exists is null or not v_rec.sup_verified) then
      v_unverified_supplier_count := v_unverified_supplier_count + 1;
    end if;
  end loop;

  if v_var_count = 0 then
    v_blockers := v_blockers || jsonb_build_array('Add at least 1 product variant');
  end if;

  if v_missing_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier missing in Sourcing');
  elsif v_unverified_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier is not verified in Sourcing');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'supplier_verified',
      'ok', (v_var_count > 0 and v_missing_supplier_count = 0 and v_unverified_supplier_count = 0),
      'label', case
        when v_missing_supplier_count > 0 then 'Supplier not linked in Sourcing'
        when v_unverified_supplier_count > 0 then 'Supplier not verified in Sourcing'
        else 'Supplier verified in Sourcing'
      end
    )
  );

  if v_missing_data_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Weight, box size, or country of origin missing');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'physical_data',
      'ok', (v_var_count > 0 and v_missing_data_count = 0),
      'label', case
        when v_var_count > 0 and v_missing_data_count = 0 then 'Weight, box size, origin'
        else 'Weight, box size, or origin missing'
      end
    )
  );

  if v_unverified_hs_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('HS code not checked');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'hs_verified',
      'ok', (v_var_count > 0 and v_unverified_hs_count = 0),
      'label', case
        when v_var_count > 0 and v_unverified_hs_count = 0 then 'HS code checked against the tariff'
        else 'HS code not checked'
      end
    )
  );

  -- 3. Active processing fee schedule
  select exists(select 1 from public.fee_versions where status = 'active') into v_has_fee_version;
  if not v_has_fee_version then
    v_blockers := v_blockers || jsonb_build_array('No active processing fee schedule');
  end if;

  -- 303: what the product offers decides what it needs. Collect-only (buyer's carrier collects, FCA): no route, rate card or
  -- duty entry is needed. Neither delivery nor collection: it can't be published at all.
  if not coalesce(v_prod.offers_delivery, true) and not coalesce(v_prod.offers_collection, false) then
    v_blockers := v_blockers || jsonb_build_array('This product offers neither delivery nor buyer collection — choose at least one before publishing');
  end if;
  if not coalesce(v_prod.offers_delivery, true) and coalesce(v_prod.offers_collection, false)
     and v_prod.product_price_cents is null and not exists (select 1 from public.dropship_price_tiers t where t.product_id = p_product_id) then
    v_blockers := v_blockers || jsonb_build_array('Set a product price — a collection-only product is priced without a delivery route');
  end if;

  -- 4. Active routes: shipping_rate_cards + DDP vs DAP duty check (Correction 7) — only when delivery is offered
  for v_rt in
    select id, destination_country, shipping_method, incoterm
      from public.dropship_routes
     where product_id = p_product_id
       and is_active
       and coalesce(v_prod.offers_delivery, true)
     order by destination_country, shipping_method
  loop
    v_active_route_count := v_active_route_count + 1;

    select * into v_rc
      from public.shipping_rate_cards rc
     where rc.active
       and rc.country = v_rt.destination_country
       and rc.method = v_rt.shipping_method
     order by rc.base_cents asc, rc.created_at desc
     limit 1;

    if v_rc.id is null then
      v_route_issues := array_append(
        v_route_issues,
        format('%s (%s): no shipping rate set', v_rt.destination_country, v_rt.shipping_method)
      );
    else
      for v_rec in
        select im.id as item_id,
               im.hs_code,
               im.has_battery,
               im.has_liquid,
               im.has_magnet,
               im.has_powder
          from public.dropship_variants dv
          join public.item_master im on im.id = dv.item_id
         where dv.product_id = p_product_id
      loop
        v_billed := public.calc_billed_weight_g(v_rec.item_id, v_rc.volumetric_divisor, v_rc.step_g);
        if v_billed is not null and v_billed > v_rc.max_weight_g then
          v_route_issues := array_append(
            v_route_issues,
            format('%s (%s): exceeds carrier max weight', v_rt.destination_country, v_rt.shipping_method)
          );
          exit;
        end if;
        if (v_rec.has_battery and not v_rc.allows_battery)
           or (v_rec.has_liquid and not v_rc.allows_liquid)
           or (v_rec.has_magnet and not v_rc.allows_magnet)
           or (v_rec.has_powder and not v_rc.allows_powder) then
          v_route_issues := array_append(
            v_route_issues,
            format('%s (%s): shipping lane does not allow restricted goods', v_rt.destination_country, v_rt.shipping_method)
          );
          exit;
        end if;
      end loop;
    end if;

    -- Duty check: ONLY DDP routes require duty_rate_entries; DAP routes show "Duties paid by buyer" and do NOT block!
    if v_rt.incoterm = 'DDP' then
      if exists (
        select 1
          from public.dropship_variants dv
          join public.item_master im on im.id = dv.item_id
         where dv.product_id = p_product_id
           and public.lookup_duty_rate(v_rt.destination_country, im.hs_code) is null
      ) then
        v_duty_issues := array_append(
          v_duty_issues,
          format('%s route (%s): duty not set', v_rt.destination_country, v_rt.shipping_method)
        );
      end if;
    end if;
  end loop;

  if v_active_route_count = 0 and coalesce(v_prod.offers_delivery, true) then
    v_blockers := v_blockers || jsonb_build_array('Add at least 1 active shipping route');
  end if;

  if coalesce(array_length(v_route_issues, 1), 0) > 0 then
    select v_blockers || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      into v_blockers
      from unnest(v_route_issues) as x;
  end if;

  if coalesce(array_length(v_duty_issues, 1), 0) > 0 then
    select v_blockers || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      into v_blockers
      from unnest(v_duty_issues) as x;
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'routes_ready',
      'ok', (
        (v_active_route_count >= 1 or not coalesce(v_prod.offers_delivery, true))
        and v_has_fee_version
        and coalesce(array_length(v_route_issues, 1), 0) = 0
        and coalesce(array_length(v_duty_issues, 1), 0) = 0
      ),
      'label', case
        when not coalesce(v_prod.offers_delivery, true) and coalesce(v_prod.offers_collection, false) and v_has_fee_version
          then 'Shipping rate and duty: Not required — buyer collects'
        when not coalesce(v_prod.offers_delivery, true) and not coalesce(v_prod.offers_collection, false) then 'Offers neither delivery nor collection'
        when v_active_route_count = 0 then '0 active routes'
        when not v_has_fee_version then 'No active processing fee schedule'
        when coalesce(array_length(v_route_issues, 1), 0) > 0 then v_route_issues[1]
        when coalesce(array_length(v_duty_issues, 1), 0) > 0 then v_duty_issues[1]
        else format('%s active %s', v_active_route_count, case when v_active_route_count = 1 then 'route' else 'routes' end)
      end
    )
  );

  -- 5. Non-blocking image review flag warning
  if coalesce(array_length(v_prod.flagged_images, 1), 0) > 0 then
    v_warnings := v_warnings || jsonb_build_array(
      format(
        '%s %s flagged',
        array_length(v_prod.flagged_images, 1),
        case when array_length(v_prod.flagged_images, 1) = 1 then 'image' else 'images' end
      )
    );
  end if;

  -- 6. (292) Images copied from Sourcing must be reviewed for supplier branding by a person before publishing
  if exists (
    select 1 from public.dropship_image_copies ic
     where ic.product_id = p_product_id
       and ic.needs_brand_review
       and ic.removed_at is null
       and ic.public_url = any(coalesce(v_prod.images, '{}'::text[]))
  ) then
    v_blockers := v_blockers || jsonb_build_array('Auto-copied image not yet reviewed for supplier branding');
  end if;

  return jsonb_build_object(
    'ok', true,
    'ready', (jsonb_array_length(v_blockers) = 0),
    'blockers', v_blockers,
    'warnings', v_warnings,
    'checks', v_checks
  );
end $function$;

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

  -- 303: an order whose every product is collection-only (buyer's carrier collects at the Octopus warehouse) needs no rate card,
  -- route or duty — product + processing only. Mixing collection-only and delivery-only products in one order is refused.
  if exists (select 1 from jsonb_array_elements(p_lines) l join public.dropship_variants dv on dv.id = (l ->> 'variant_id')::uuid
              join public.dropship_products dp on dp.id = dv.product_id where dp.offers_collection and not dp.offers_delivery) then
    if exists (select 1 from jsonb_array_elements(p_lines) l join public.dropship_variants dv on dv.id = (l ->> 'variant_id')::uuid
                join public.dropship_products dp on dp.id = dv.product_id where dp.offers_delivery and not dp.offers_collection) then
      return jsonb_build_object('ok', false, 'code', 'MIXED_FULFILMENT',
        'message', 'This order mixes products that are collection-only with products that are delivery-only, so it can''t be one shipment. Split it into two orders.');
    end if;
    return public.ds_collect_only_quote(p_lines, v_buyer_currency, v_fx, v_quote_mode, v_is_staff, v_org);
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

    -- 298: a private-pool variant sells stock the merchant already owns — no product charge
    if v_var.pool_kind = 'private' then
      v_unit_prod_cents := 0;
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

CREATE OR REPLACE FUNCTION public.create_dropship_store_order(p_org_id uuid, p_channel text, p_external_order_id text, p_external_order_name text, p_buyer_name text, p_buyer_phone text, p_shipping_address jsonb, p_destination_country text, p_buyer_currency text, p_fx_rate_to_usd numeric, p_shipping_method text, p_incoterm text, p_lines jsonb, p_is_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS')));
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext_id text := nullif(btrim(coalesce(p_external_order_id, '')), '');
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_cur char(3) := upper(btrim(coalesce(p_buyer_currency, '')))::char(3);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_fx numeric := p_fx_rate_to_usd;
  v_existing public.store_orders;
  v_quote jsonb;
  v_order_id uuid;
  v_order_no text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_qty integer;
  v_unit_prod bigint;
  v_buyer_unit bigint;
  v_decl_usd bigint;
  v_fx_mult numeric;
  v_entity uuid := current_legal_entity_id(now());
  v_sub bigint;
  v_vat record;
begin
  if not v_is_staff then
    if v_uid is null or p_org_id is null or p_org_id not in (select my_org_ids()) then
      raise exception 'FORBIDDEN';
    end if;
    perform public.assert_dropship_new_activity(p_org_id);
  else
    if exists (
      select 1 from public.company_services cs
       where cs.org_id = p_org_id and cs.service = 'dropship'
         and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))
    ) then
      raise exception 'DROPSHIP_PAUSED: Dropshipping is paused or closed for this company; existing paid orders continue shipping.';
    end if;
  end if;

  if not v_is_staff or not coalesce(p_is_test, false) then
    perform public.assert_org_kyc_verified(p_org_id, 'create real Dropship orders');
  end if;

  if v_cur !~ '^[A-Z]{3}$' then raise exception 'INVALID_CURRENCY: buyer_currency must be a 3-letter ISO code'; end if;
  if v_cur <> 'USD' and (v_fx is null or v_fx <= 0) then raise exception 'FX_RATE_REQUIRED: fx_rate_to_usd is required and must be > 0 when buyer_currency <> USD'; end if;
  if v_cur = 'USD' and v_fx is not null and v_fx <= 0 then raise exception 'INVALID_FX_RATE: fx_rate_to_usd must be > 0'; end if;

  if v_ext_id is not null then
    select * into v_existing from public.store_orders where org_id = p_org_id and channel = v_channel and external_order_id = v_ext_id limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
        'merchant_status', v_existing.merchant_status, 'total_cents', v_existing.total_cents
      );
    end if;
  end if;

  v_quote := public.get_dropship_order_quote(p_lines, v_country, v_method, v_incoterm, v_cur, v_fx, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not ((v_line ? 'buyer_paid_cents' and v_line -> 'buyer_paid_cents' <> 'null'::jsonb)
            or (v_line ? 'buyer_unit_price_cents' and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb)) then
      return jsonb_build_object('ok', false, 'code', 'BUYER_PRICE_MISSING',
        'message', format('The price the buyer paid is missing for %s. The customs value must be what the buyer paid, so this order was not taken. Send it again with the buyer''s price.',
                          coalesce((select dv.model_no from public.dropship_variants dv where dv.id = (v_line ->> 'variant_id')::uuid), 'a line')));
    end if;
  end loop;

  v_sub := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, p_org_id, v_sub);

  insert into public.store_orders (
    org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone,
    shipping_address, destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    p_org_id, v_channel, v_ext_id, nullif(btrim(coalesce(p_external_order_name, '')), ''), btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address, v_country, v_cur, v_fx, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint, (v_quote ->> 'duties_cents')::bigint,
    v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_vat.total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'unpaid', 'awaiting_payment', 'unpaid', coalesce(p_is_test, false), v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_fx_mult := case when v_cur = 'USD' then coalesce(v_fx, 1.0) else v_fx end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    select * into v_prod from public.dropship_products where id = v_var.product_id;

    if v_prod.product_price_cents is not null then
      v_unit_prod := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active
       limit 1;
      v_unit_prod := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    v_buyer_unit := (v_line ->> 'buyer_unit_price_cents')::bigint;
    if (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_decl_usd := round(((v_line ->> 'buyer_paid_cents')::bigint)::numeric * v_fx_mult)::bigint;
    elsif v_buyer_unit is not null then
      v_decl_usd := round((v_buyer_unit * v_qty::bigint)::numeric * v_fx_mult)::bigint;
    else
      raise exception 'BUYER_PRICE_MISSING: no buyer price for %', v_var.model_no;
    end if;

    insert into public.store_order_items (
      store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
      fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
    ) values (
      v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title,
      nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''),
      v_prod.fulfilment_type, v_qty, v_unit_prod, v_unit_prod * v_qty::bigint, v_buyer_unit, v_decl_usd
    );
  end loop;

  perform write_audit('dropship.store_order_created', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'channel', v_channel, 'subtotal_cents', v_sub, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_vat.total_cents));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no,
    'merchant_status', 'awaiting_payment', 'staff_stage', 'unpaid',
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_vat.total_cents)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_intake_core(p_org uuid, p_channel text, p_order jsonb, p_test boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext text := nullif(btrim(coalesce(p_order ->> 'external_order_id', '')), '');
  v_addr jsonb := p_order -> 'address';
  v_country text;
  v_cur text := upper(coalesce(nullif(btrim(p_order ->> 'currency'), ''), 'USD'));
  v_method text;
  v_incoterm text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_lines jsonb := '[]'::jsonb;
  v_other int := greatest(0, coalesce((p_order ->> 'other_items')::int, 0));
  v_qty int;
  v_res jsonb;
  v_so public.store_orders;
  v_risk text := lower(coalesce(nullif(btrim(p_order ->> 'risk'), ''), 'unknown'));
  v_addr_problem text;
  v_hold text;
  v_hold_msg text;
  v_pay jsonb;
  v_existing public.store_orders;
begin
  if p_org is null or not exists (select 1 from public.organizations where id = p_org) then raise exception 'NOT_FOUND: Organisation not found.'; end if;
  if v_channel not in ('shopify', 'woocommerce', 'csv', 'manual', 'api', 'wix', 'bigcommerce', 'magento', 'prestashop', 'opencart', 'ebay', 'tiktok_shop', 'amazon', 'walmart', 'etsy') then raise exception 'INVALID_INPUT: Unknown sales channel.'; end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' or jsonb_typeof(p_order -> 'lines') is distinct from 'array' then
    raise exception 'INVALID_INPUT: The order needs a list of lines.';
  end if;
  if v_ext is null then
    if v_channel = 'manual' then v_ext := 'TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    else raise exception 'INVALID_INPUT: external_order_id is required.'; end if;
  end if;
  if v_risk not in ('low', 'medium', 'high', 'unknown') then v_risk := 'unknown'; end if;
  if not dropship_feature_on('orders') then
    return jsonb_build_object('ok', false, 'code', 'FEATURE_OFF', 'message', 'Orders are not switched on yet.');
  end if;

  -- dedupe on (org, channel, external order id): the second delivery of the same order (webhook retry, hourly catch-up) is ignored
  perform pg_advisory_xact_lock(hashtext('ds-intake:' || p_org::text || ':' || v_channel || ':' || v_ext));
  select * into v_existing from public.store_orders where org_id = p_org and channel = v_channel and external_order_id = v_ext limit 1;
  if v_existing.id is not null then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number);
  end if;

  if exists (select 1 from public.company_services cs where cs.org_id = p_org and cs.service = 'dropship'
                and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'DROPSHIP_PAUSED'));
    return jsonb_build_object('ok', false, 'code', 'DROPSHIP_PAUSED', 'message', 'Dropshipping is paused or closed for this company, so new orders are not taken. Fulfil this order in your store.');
  end if;

  if not coalesce(p_test, false)
     and not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'KYC_NOT_VERIFIED'));
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to accept real Dropship orders.');
  end if;

  -- only Octopus lines are stored; everything else is counted
  for v_line in select * from jsonb_array_elements(p_order -> 'lines') loop
    v_qty := greatest(0, coalesce((v_line ->> 'qty')::int, 0));
    if v_qty = 0 then continue; end if;
    v_var := null;
    if nullif(v_line ->> 'variant_id', '') is not null and (v_line ->> 'variant_id') ~ '^[0-9a-fA-F-]{36}$' then
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    elsif upper(btrim(coalesce(v_line ->> 'model_no', ''))) ~ '^DS-\d{6}-\d{2}$' then
      select * into v_var from public.dropship_variants where model_no = upper(btrim(v_line ->> 'model_no'));
    end if;
    if v_var.id is not null then
      select * into v_prod from public.dropship_products where id = v_var.product_id;
    end if;
    if v_var.id is null or v_prod.id is null or not public.ds_product_visible(v_prod, p_org) then
      v_other := v_other + v_qty;
      continue;
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant_id', v_var.id, 'qty', v_qty,
      'buyer_unit_price_cents', nullif(v_line ->> 'buyer_unit_price_cents', '')::bigint,
      -- C0: the line total the buyer paid (after discounts) is the customs value when the store sends it
      'buyer_paid_cents', nullif(v_line ->> 'buyer_paid_cents', '')::bigint,
      'variant_label', nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''))));
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    return jsonb_build_object('ok', true, 'ignored', true, 'code', 'NO_OCTOPUS_ITEMS', 'message', 'No Octopus items in this order; nothing to do.', 'other_items', v_other);
  end if;

  v_country := upper(btrim(coalesce(nullif(v_addr ->> 'country', ''), p_order ->> 'country', '')));
  if v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_INPUT: The delivery country is missing.'; end if;
  v_method := lower(coalesce(nullif(btrim(p_order ->> 'shipping_method'), ''), public.ds_default_method(p_org)));
  if v_method not in ('economy', 'standard', 'express') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

  v_res := public.create_dropship_store_order(
    p_org, v_channel, v_ext, nullif(btrim(coalesce(p_order ->> 'external_order_name', '')), ''),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_name', '')), ''), nullif(btrim(coalesce(v_addr ->> 'name', '')), ''), 'Buyer'),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_phone', '')), ''), nullif(btrim(coalesce(v_addr ->> 'phone', '')), '')),
    coalesce(v_addr, '{}'::jsonb), v_country, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, v_method, v_incoterm, v_lines, coalesce(p_test, false));
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text,
      jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', v_res ->> 'code'));
    return jsonb_build_object('ok', false, 'code', coalesce(v_res ->> 'code', 'QUOTE_FAILED'), 'message', coalesce(v_res ->> 'message', 'This order could not be priced.'));
  end if;
  if coalesce((v_res ->> 'idempotent')::boolean, false) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_res ->> 'store_order_id', 'order_number', v_res ->> 'order_number');
  end if;
  select * into v_so from public.store_orders where id = (v_res ->> 'store_order_id')::uuid;

  v_addr_problem := case when lower(coalesce(p_order ->> 'address_check', '')) = 'failed'
                         then coalesce(nullif(btrim(p_order ->> 'address_issue'), ''), 'The store''s address check failed. Check the address with the buyer.')
                         else public.ds_order_address_problem(v_addr, v_country) end;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, other_items_count, risk_level, address_ok, address_issue, payment_due_at, test_order)
  values (v_so.id, p_org, v_channel, v_other, v_risk, v_addr_problem is null, left(v_addr_problem, 300),
          now() + make_interval(days => public.ds_order_expiry_days()), coalesce(p_test, false));
  perform public.ds_order_event(v_so.id, p_org, 'received', 'Order received',
    case when v_other > 0 then format('%s from %s. +%s item%s not from Octopus stay with you.', coalesce(v_so.external_order_name, v_so.order_number), v_channel, v_other, case when v_other = 1 then '' else 's' end)
         else format('%s from %s.', coalesce(v_so.external_order_name, v_so.order_number), v_channel) end,
    v_so.total_cents);

  -- holds with exact reasons (before the wallet is charged, so cancelling needs no refund)
  if v_risk = 'high' then
    v_hold := 'high_risk'; v_hold_msg := 'Your store rated this order high risk. It is not charged and not shipped. Check it in your store, then choose.';
  elsif v_addr_problem is not null then
    v_hold := 'address'; v_hold_msg := v_addr_problem;
  elsif v_so.total_cents is null then
    v_hold := 'duty_unknown'; v_hold_msg := 'Duties for this country are not known yet, so the order can''t be charged.';
  elsif public.ds_order_stock_short(v_so.id) then
    v_hold := 'stock_shortage'; v_hold_msg := 'Not enough stock for this order right now. It is not charged.';
  end if;
  if v_hold is not null then
    perform public.ds_order_set_hold(v_so.id, v_hold, v_hold_msg);
  else
    v_pay := public.ds_order_try_auto(v_so.id);
  end if;
  select * into v_so from public.store_orders where id = v_so.id;
  perform write_audit('ds_order.received', 'store_orders', v_so.id::text,
    jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'order_number', v_so.order_number,
                       'other_items', v_other, 'hold', v_hold, 'charged', coalesce((v_pay ->> 'ok')::boolean, false), 'test', coalesce(p_test, false)));
  return jsonb_build_object('ok', true, 'duplicate', false, 'store_order_id', v_so.id, 'order_number', v_so.order_number,
    'other_items', v_other, 'hold_code', v_hold, 'total_cents', v_so.total_cents, 'payment_state', v_so.payment_state,
    'merchant_status', v_so.merchant_status, 'payment', v_pay);
end
$function$;

CREATE OR REPLACE FUNCTION public.ds_order_set_fulfilment(p_so uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  so public.store_orders;
  c public.ds_collections;
  v_bad text[];
  v_sub bigint;
  v_vat record;
  v_entity uuid := public.current_legal_entity_id(now());
  v_wh text;
  x public.dropship_order_intake;
begin
  if p_mode is null or p_mode not in ('octopus_ships', 'buyer_collects') then raise exception 'INVALID_INPUT: Choose how the order is delivered.'; end if;
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if not (public.is_staff() and not public.distributor_restricted() and public.in_division(division_id_of('DS'))) then
    v_org := public.ds_org_read();
    if so.org_id is distinct from v_org then raise exception 'NOT_FOUND: This order was not found.'; end if;
    perform public.ds_feature_guard('orders');
  end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SELF_COLLECT_NOT_FOR_SAMPLES: Samples are shipped by Octopus.'; end if;
  if so.payment_state <> 'unpaid' then raise exception 'DELIVERY_LOCKED: The delivery choice is fixed once the order is paid.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  if so.fulfilment_mode = p_mode then
    return jsonb_build_object('ok', true, 'unchanged', true, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents);
  end if;

  if p_mode = 'buyer_collects' then
    v_bad := public.ds_order_collect_blockers(so.id);
    if cardinality(v_bad) > 0 then
      return jsonb_build_object('ok', false, 'code', 'SELF_COLLECT_INELIGIBLE', 'items', to_jsonb(v_bad),
        'message', format('%s %s not stocked in our warehouse for collection, so this order can only be shipped by Octopus.',
                          array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end));
    end if;
    v_sub := so.product_cents + so.processing_cents;
    select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
    v_wh := (public.ds_collection_point(null) ->> 'warehouse_code');
    insert into public.ds_collections (store_order_id, org_id, warehouse_code, status, ship_snapshot)
    values (so.id, so.org_id, v_wh, 'awaiting_payment', jsonb_build_object(
      'shipping_method', so.shipping_method, 'incoterm', so.incoterm, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
      'subtotal_cents', so.subtotal_cents, 'vat_rate_bp', so.vat_rate_bp, 'vat_cents', so.vat_cents, 'vat_label', so.vat_label,
      'total_cents', so.total_cents, 'shipping_rate_card_id', so.shipping_rate_card_id, 'duty_rate_version_id', so.duty_rate_version_id))
    on conflict (store_order_id) do update set status = 'awaiting_payment', ship_snapshot = excluded.ship_snapshot, warehouse_code = excluded.warehouse_code,
      ready_at = null, collection_date = null, carrier_name = null, carrier_ref = null, booked_at = null, booked_by = null, updated_at = now();
    update public.store_orders
       set fulfilment_mode = 'buyer_collects', incoterm = 'FCA', shipping_method = null, shipping_cents = null, duties_cents = null,
           shipping_rate_card_id = null, duty_rate_version_id = null,
           subtotal_cents = v_sub, vat_rate_bp = coalesce(v_vat.vat_rate_bp, 0), vat_cents = coalesce(v_vat.vat_cents, 0), vat_label = v_vat.vat_label,
           total_cents = v_vat.total_cents, updated_at = now()
     where id = so.id;
    -- duties do not apply to a collection order: an "unknown duty" hold no longer stands in the way
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    if x.hold_code = 'duty_unknown' then perform public.ds_order_set_hold(so.id, null, 'Buyer collects: duties are the buyer''s at destination.'); end if;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Buyer collects',
      format('Your carrier collects from the Octopus warehouse (FCA). You pay product and processing only: %s. Liability passes to your carrier at hand-over.',
             public.ds_order_usd(v_vat.total_cents)), v_vat.total_cents);
  else
    select * into c from public.ds_collections where store_order_id = so.id for update;
    if c.id is null then raise exception 'NO_SNAPSHOT: This order has no earlier shipping price to restore.'; end if;
    update public.store_orders
       set fulfilment_mode = 'octopus_ships', incoterm = c.ship_snapshot ->> 'incoterm', shipping_method = c.ship_snapshot ->> 'shipping_method',
           shipping_cents = (c.ship_snapshot ->> 'shipping_cents')::bigint, duties_cents = (c.ship_snapshot ->> 'duties_cents')::bigint,
           shipping_rate_card_id = (c.ship_snapshot ->> 'shipping_rate_card_id')::uuid, duty_rate_version_id = (c.ship_snapshot ->> 'duty_rate_version_id')::uuid,
           subtotal_cents = (c.ship_snapshot ->> 'subtotal_cents')::bigint, vat_rate_bp = coalesce((c.ship_snapshot ->> 'vat_rate_bp')::int, 0),
           vat_cents = coalesce((c.ship_snapshot ->> 'vat_cents')::bigint, 0), vat_label = c.ship_snapshot ->> 'vat_label',
           total_cents = (c.ship_snapshot ->> 'total_cents')::bigint, updated_at = now()
     where id = so.id;
    delete from public.ds_collections where id = c.id;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Octopus ships', 'Octopus ships this order to the buyer again.',
      (c.ship_snapshot ->> 'total_cents')::bigint);
  end if;
  select * into so from public.store_orders where id = so.id;
  perform write_audit('ds_order.fulfilment_set', 'store_orders', so.id::text,
    jsonb_build_object('order_number', so.order_number, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents));
  return jsonb_build_object('ok', true, 'fulfilment_mode', so.fulfilment_mode, 'incoterm', so.incoterm, 'product_cents', so.product_cents,
    'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
    'subtotal_cents', so.subtotal_cents, 'vat_cents', so.vat_cents, 'total_cents', so.total_cents);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_collect_options(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.ds_org_read();
begin
  if p_ids is null or cardinality(p_ids) > 200 then raise exception 'INVALID_INPUT: Choose up to 200 orders.'; end if;
  return jsonb_build_object(
    'point', public.ds_collection_point(null),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('store_order_id', so.id, 'fulfilment_mode', so.fulfilment_mode,
               'blockers', to_jsonb(public.ds_order_collect_blockers(so.id)),
               'eligible', coalesce(so.kind, 'store') <> 'sample' and cardinality(public.ds_order_collect_blockers(so.id)) = 0))
        from public.store_orders so where so.id = any(p_ids) and so.org_id = v_org), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_collect_blockers(p_so uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(array_agg(distinct coalesce(dp.title, i.title_snapshot) order by coalesce(dp.title, i.title_snapshot)), '{}')
    from public.store_order_items i
    left join public.dropship_products dp on dp.id = i.product_id
   where i.store_order_id = p_so
     and (dp.id is null or dp.fulfilment_type is distinct from 'fast_ship' or not dp.self_collect_enabled)
$function$;

CREATE OR REPLACE FUNCTION public.wh_import_dropship_order(p_store_order uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  v_row public.wh_orders;
  v_wh text;
  v_alloc text;
begin
  if not (auth.uid() is not null and public.wh_can_any('pick')) then raise exception 'FORBIDDEN: packers, supervisors and admins bring orders in'; end if;
  select * into so from public.store_orders where id = p_store_order for update;
  if so.id is null then raise exception 'NOT_FOUND'; end if;
  select * into v_row from public.wh_orders where store_order_id = so.id;
  if v_row.id is not null then
    return jsonb_build_object('id', v_row.id, 'code', v_row.code, 'status', v_row.status, 'warehouse', v_row.warehouse_code, 'existing', true);
  end if;
  if so.cancelled_at is not null then raise exception 'STORE_ORDER_CANCELLED: % was cancelled', so.order_number; end if;
  if not public.wh_dropship_is_ready(so.id) then
    raise exception 'NOT_READY: % is not with the warehouse yet (every item must be reserved or received from sourcing)', so.order_number;
  end if;
  v_wh := coalesce((select h.warehouse_id from public.dropship_handoffs h join public.warehouses w on w.code = h.warehouse_id and w.status = 'active'
                     where h.store_order_id = so.id and h.handoff_type = 'warehouse_pick_pack' order by h.created_at limit 1),
                   public.default_warehouse_code());
  insert into public.wh_orders (warehouse_code, source, store_order_id, ship_name, ship_phone, ship_address, ship_country, created_by)
  values (v_wh, 'dropship', so.id, left(btrim(so.buyer_name), 120), left(nullif(btrim(coalesce(so.buyer_phone, '')), ''), 40), so.shipping_address, so.destination_country, auth.uid())
  returning * into v_row;
  insert into public.wh_order_lines (order_id, item_id, sku, name, qty, unit_weight_g)
  select v_row.id, i.item_id, left(min(i.model_no), 64),
         left(min(i.title_snapshot || coalesce(' · ' || nullif(btrim(i.variant_label), ''), '')), 300), sum(i.qty)::integer,
         (select m.weight_g from public.item_master m where m.id = i.item_id)
    from public.store_order_items i
   where i.store_order_id = so.id
   group by i.item_id;
  perform public.wh_refresh_dg(v_row.id);
  perform write_audit('wh_order.created', 'wh_orders', v_row.id::text,
    jsonb_build_object('code', v_row.code, 'source', 'dropship', 'store_order', so.order_number, 'store_order_id', so.id));
  v_alloc := public.wh_allocate(v_row.id);
  return jsonb_build_object('id', v_row.id, 'code', v_row.code, 'status', case when v_alloc is null then 'new' else 'allocated' end,
                            'warehouse', coalesce(v_alloc, v_wh), 'existing', false, 'store_order', so.order_number);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_collection_book(p_so uuid, p_date date, p_carrier text, p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.ds_org_read();
  c public.ds_collections;
  v_carrier text := nullif(btrim(coalesce(p_carrier, '')), '');
  v_ref text := nullif(btrim(coalesce(p_ref, '')), '');
begin
  perform public.ds_feature_guard('orders');
  select * into c from public.ds_collections where store_order_id = p_so and org_id = v_org for update;
  if c.id is null then raise exception 'NOT_FOUND: This order is not a collection order.'; end if;
  if c.status not in ('ready', 'booked') then
    raise exception 'NOT_READY: You can book once the order is packed and ready for collection (it is %).', replace(c.status, '_', ' ');
  end if;
  if p_date is null or p_date < (now() at time zone 'Asia/Shanghai')::date then raise exception 'INVALID_DATE: Choose today or a later date.'; end if;
  if v_carrier is null or length(v_carrier) not between 2 and 80 then raise exception 'CARRIER_REQUIRED: Enter your carrier''s name.'; end if;
  if v_ref is not null and length(v_ref) not between 2 and 80 then raise exception 'INVALID_REF: The carrier reference is 2 to 80 characters.'; end if;
  update public.ds_collections set status = 'booked', collection_date = p_date, carrier_name = v_carrier, carrier_ref = v_ref,
         booked_at = now(), booked_by = auth.uid(), updated_at = now() where id = c.id;
  perform public.ds_order_event(p_so, v_org, 'collection_booked', 'Collection booked',
    format('%s collects on %s%s. Liability passes to your carrier at hand-over.', v_carrier, to_char(p_date, 'DD Mon YYYY'),
           coalesce(' · ref ' || v_ref, '')), null);
  perform write_audit('ds_collection.booked', 'ds_collections', c.id::text, jsonb_build_object('date', p_date, 'carrier', v_carrier, 'ref', v_ref));
  return jsonb_build_object('ok', true, 'status', 'booked', 'point', public.ds_collection_point(c.warehouse_code));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_collection_on_wh_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
begin
  if new.store_order_id is not null and new.status is distinct from old.status then
    if new.status = 'packed' then
      update public.ds_collections set status = 'ready', ready_at = coalesce(ready_at, now()), warehouse_code = new.warehouse_code, updated_at = now()
       where store_order_id = new.store_order_id and status = 'awaiting_payment'
      returning org_id into v_org;
      if v_org is not null then
        perform public.ds_order_event(new.store_order_id, v_org, 'collection_ready', 'Ready for collection',
          'Packed and waiting at the Octopus warehouse. Book the collection with your carrier''s name and reference.', null);
      end if;
    elsif new.status = 'cancelled' then
      update public.ds_collections set status = 'cancelled', updated_at = now()
       where store_order_id = new.store_order_id and status in ('awaiting_payment', 'ready', 'booked');
    end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.wh_collection_release(p_order_code text, p_collected_by text, p_proof_path text, p_carrier text DEFAULT NULL::text, p_carrier_ref text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  c public.ds_collections;
  so public.store_orders;
  v_name text := nullif(btrim(coalesce(p_collected_by, '')), '');
  v_path text := btrim(coalesce(p_proof_path, ''));
  v_carrier text;
  v_ref text;
begin
  select * into o from public.wh_orders where code = upper(btrim(coalesce(p_order_code, ''))) for update;
  if o.id is null or not public.wh_sees(o.warehouse_code) then raise exception 'ORDER_NOT_FOUND: no order % here', upper(btrim(coalesce(p_order_code, ''))); end if;
  if not public.wh_can('dispatch', o.warehouse_code) then raise exception 'FORBIDDEN: packers, supervisors and admins hand over collections'; end if;
  select * into c from public.ds_collections where store_order_id = o.store_order_id for update;
  if c.id is null then raise exception 'NOT_A_COLLECTION: % is shipped by Octopus; use labels and dispatch', o.code; end if;
  if o.status <> 'packed' then raise exception 'ORDER_NOT_PACKED: % is %; a collection is handed over once packed', o.code, o.status; end if;
  if c.status not in ('ready', 'booked') then raise exception 'COLLECTION_NOT_READY: the collection is %', c.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  select * into so from public.store_orders where id = o.store_order_id;
  if so.payment_state not in ('paid', 'held') then raise exception 'NOT_PAID: this order is not paid; do not hand it over'; end if;
  if v_name is null or length(v_name) not between 2 and 120 then raise exception 'COLLECTOR_REQUIRED: enter the name of the person collecting'; end if;
  v_carrier := coalesce(nullif(btrim(coalesce(p_carrier, '')), ''), c.carrier_name);
  v_ref := coalesce(nullif(btrim(coalesce(p_carrier_ref, '')), ''), c.carrier_ref);
  if v_carrier is null or length(v_carrier) not between 2 and 80 then raise exception 'CARRIER_REQUIRED: enter the collecting carrier'; end if;
  if v_path !~ ('^' || o.warehouse_code || '/' || o.code || '/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$') then
    raise exception 'PROOF_REQUIRED: attach a photo or signed note of the hand-over';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'wh-collection-proofs' and name = v_path) then
    raise exception 'PROOF_NOT_UPLOADED: upload the proof first';
  end if;
  update public.ds_collections
     set status = 'collected', collected_by_name = v_name, proof_path = v_path, carrier_name = v_carrier, carrier_ref = v_ref,
         released_at = now(), released_by = auth.uid(), release_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500), updated_at = now()
   where id = c.id;
  update public.wh_orders set status = 'shipped', shipped_at = now(), updated_at = now() where id = o.id;
  update public.store_orders set staff_stage = 'handed_over', updated_at = now()
   where id = so.id and staff_stage in ('paid_to_assign', 'packing', 'sourcing');
  perform public.ds_order_event(so.id, so.org_id, 'collected', 'Collected by buyer''s carrier',
    format('%s collected it from the Octopus warehouse%s. Liability passed to your carrier at hand-over.', v_carrier, coalesce(' · ref ' || v_ref, '')), null);
  perform write_audit('wh_collection.released', 'wh_orders', o.id::text,
    jsonb_build_object('code', o.code, 'carrier', v_carrier, 'ref', v_ref, 'collected_by', v_name, 'proof', v_path));
  return jsonb_build_object('ok', true, 'order_code', o.code, 'status', 'collected', 'carrier', v_carrier, 'carrier_ref', v_ref);
end $function$;

CREATE OR REPLACE FUNCTION public.wh_order_row(o wh_orders)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', o.id, 'code', o.code, 'warehouse_code', o.warehouse_code, 'source', o.source, 'status', o.status,
    'org_id', o.org_id, 'owner', case when o.org_id is null then 'Octopus Dropship' else (select name from public.organizations where id = o.org_id) end,
    'store_order', (select order_number from public.store_orders where id = o.store_order_id),
    'store_order_cancelled', (select cancelled_at is not null from public.store_orders where id = o.store_order_id),
    'external_ref', o.external_ref, 'ship_name', o.ship_name, 'ship_country', o.ship_country,
    'has_dangerous_goods', o.has_dangerous_goods, 'dg_kinds', to_jsonb(o.dg_kinds), 'exception_reason', o.exception_reason,
    'lines', (select count(*) from public.wh_order_lines l where l.order_id = o.id),
    'units', (select coalesce(sum(l.qty), 0) from public.wh_order_lines l where l.order_id = o.id),
    'picked', (select coalesce(sum(l.picked_qty), 0) from public.wh_order_lines l where l.order_id = o.id),
    'packed', (select coalesce(sum(l.packed_qty), 0) from public.wh_order_lines l where l.order_id = o.id),
    'override_locked', o.override_locked_at is not null,
    'created_at', o.created_at, 'allocated_at', o.allocated_at, 'picked_at', o.picked_at, 'packed_at', o.packed_at)
$function$;

