-- 304 · Self ship — the customer's own courier collects from the Octopus warehouse.
-- Shipping is not a property of a product. A product is publishable on its own merits; at order time the customer picks one of
-- two options:
--   · Self ship        — their courier collects (FCA Octopus warehouse). No rate card, no duty, no carrier checks. Shipping is
--                         zero (the customer's own collection). The processing fee applies: we pick and pack either way.
--                         The order becomes warehouse work (pick → pack → collection) as soon as its stock is reserved.
--   · Octopus shipping — as today, via the carrier adapters; offered only when it can actually be priced (an active rate card for
--                         the destination and method, and for DDP a duty rate that resolves).
-- Reconciliation with what already exists (built by 296 + 303, all in this repository and recorded in _migrations):
--   · ds_collections (296) IS the Self ship collection record; store_orders.fulfilment_mode 'buyer_collects' IS Self ship. No
--     table is created or reshaped here.
--   · dropship_handoffs is the stock reservation / division hand-off made at payment (one row per item); a Self ship order needs
--     it too — wh_import_dropship_order requires every item reserved. ds_collections holds the collection lifecycle on top.
--   · 'self_ship' travels as a fourth value of the quote's p_method only. It is never stored as a route or rate-card method, so
--     dropship_routes_shipping_method_check and shipping_rate_cards_method_check are untouched; the stored order carries
--     fulfilment_mode = 'buyer_collects' with shipping_method NULL (296 shape CHECK).
--   · 303's per-product switches (offers_delivery / offers_collection) no longer decide anything: the "offers at least one"
--     CHECK and the "delivery needs routes" guard are dropped; the columns stay (additive) and are ignored.
-- dropship_rates, dropship_rate_mappings and dropship_duty_modes are not touched.

-- ───────── 1. a held order that arrived as Self ship because Octopus shipping could not be priced ─────────
alter table public.dropship_order_intake drop constraint if exists dropship_order_intake_hold_code_check;
alter table public.dropship_order_intake add constraint dropship_order_intake_hold_code_check
  check (hold_code is null or hold_code in ('high_risk', 'address', 'stock_shortage', 'duty_unknown', 'delivery_choice'));

-- ───────── 2. shipping is no longer a product property ─────────
alter table public.dropship_products drop constraint if exists dropship_products_offers_something;
drop trigger if exists trg_guard_dropship_offers_delivery on public.dropship_products;

-- ───────── 3. Self ship pricing ─────────
-- unit product price for Self ship: price tier → product price → a route's product part (landed − shipping − duty estimate),
-- preferring a route to the order's country. A private-pool variant is stock the merchant already owns (298): zero.
create or replace function public.ds_self_ship_unit_cents(p_prod public.dropship_products, p_var public.dropship_variants, p_qty integer, p_country text)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_var.pool_kind = 'private' then 0::bigint
    else (select greatest(0::bigint, b.base + coalesce(p_var.price_adjust_cents, 0))
            from (select coalesce(
                    (select t.unit_price_cents from public.dropship_price_tiers t
                      where t.product_id = p_prod.id and t.min_qty <= greatest(coalesce(p_qty, 1), 1) order by t.min_qty desc limit 1),
                    p_prod.product_price_cents,
                    (select r.landed_price_cents - r.est_shipping_cents - r.est_duties_cents from public.dropship_routes r
                      where r.product_id = p_prod.id and r.is_active
                      order by (r.destination_country = upper(btrim(coalesce(p_country, '')))) desc,
                               r.landed_price_cents - r.est_shipping_cents - r.est_duties_cents asc
                      limit 1))::bigint as base) b
           where b.base is not null)
  end
$$;
revoke all on function public.ds_self_ship_unit_cents(public.dropship_products, public.dropship_variants, integer, text) from public, anon, authenticated;
grant execute on function public.ds_self_ship_unit_cents(public.dropship_products, public.dropship_variants, integer, text) to service_role;

-- the Self ship quote (called by get_dropship_order_quote when p_method = 'self_ship')
create or replace function public.ds_self_ship_quote(p_lines jsonb, p_country text, p_mode text, p_is_staff boolean, p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_qty integer;
  v_total_qty integer := 0;
  v_unit bigint;
  v_product bigint := 0;
  v_processing bigint;
  v_bad text[] := '{}';
begin
  -- the processing fee applies to Self ship too (we pick and pack either way)
  select * into v_fv from public.fee_versions where status = 'active' limit 1;
  if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (not p_is_staff and (v_prod.status <> 'active' or not public.ds_product_visible(v_prod, p_org)
                               or not public.dropship_product_supplier_eligible(v_prod))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;
    -- collection is only ever at the Octopus warehouse: every item must be stocked there
    if v_prod.fulfilment_type is distinct from 'fast_ship' then
      v_bad := array_append(v_bad, v_prod.title);
      continue;
    end if;
    v_unit := public.ds_self_ship_unit_cents(v_prod, v_var, v_qty, p_country);
    if v_unit is null then
      return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', format('No product price set for %s', v_prod.title));
    end if;
    v_product := v_product + v_unit * v_qty;
    v_total_qty := v_total_qty + v_qty;
  end loop;
  if cardinality(v_bad) > 0 then
    return jsonb_build_object('ok', false, 'code', 'SELF_SHIP_UNAVAILABLE', 'items', to_jsonb(v_bad),
      'message', format('%s %s not stocked in our warehouse, so your courier can''t collect %s there; this order can only be shipped by Octopus.',
                        array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end,
                        case when cardinality(v_bad) = 1 then 'it' else 'them' end));
  end if;
  v_processing := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  return jsonb_build_object(
    'ok', true, 'option', 'self_ship', 'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA',
    'country', upper(btrim(coalesce(p_country, ''))), 'shipping_method', null, 'total_qty', v_total_qty, 'billed_weight_g', null,
    'product_cents', v_product, 'processing_cents', v_processing,
    'shipping_cents', 0, 'shipping_label', 'Customer''s own collection — your courier collects from the Octopus warehouse',
    'duties_cents', null, 'duties_status', 'not_applicable', 'duties_label', 'Not set by us — import duties and taxes are the buyer''s',
    'total_known_cents', v_product + v_processing, 'total_cents', v_product + v_processing,
    'collection_point', public.ds_collection_point(null),
    'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', v_fv.id, 'duty_rate_version_id', null));
end $$;
revoke all on function public.ds_self_ship_quote(jsonb, text, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.ds_self_ship_quote(jsonb, text, text, boolean, uuid) to service_role;

-- can this existing (unpaid) order be shipped by Octopus right now? Priced with its own lines, in USD on the declared values.
create or replace function public.ds_order_octopus_quote(p_so uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  so public.store_orders;
  v_lines jsonb;
  v_q jsonb;
begin
  select * into so from public.store_orders where id = p_so;
  if so.id is null then return jsonb_build_object('available', false, 'reason', 'order not found'); end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('variant_id', i.variant_id, 'qty', i.qty, 'buyer_paid_cents', i.declared_usd_cents))
                            order by i.created_at, i.id), '[]'::jsonb)
    into v_lines from public.store_order_items i where i.store_order_id = so.id;
  v_q := public.get_dropship_order_quote(v_lines, so.destination_country, public.ds_default_method(so.org_id),
                                         public.ds_duty_mode(so.org_id, so.destination_country), 'USD', null, 'order');
  if not coalesce((v_q ->> 'ok')::boolean, false) then
    return jsonb_build_object('available', false, 'code', v_q ->> 'code', 'reason', coalesce(v_q ->> 'message', 'it can''t be priced'));
  end if;
  if v_q ->> 'incoterm' = 'DDP' and v_q ->> 'duties_status' = 'not_known_yet' then
    return jsonb_build_object('available', false, 'code', 'DUTY_NOT_SET', 'reason', 'duties for this country are not set yet');
  end if;
  return jsonb_build_object('available', true, 'quote', v_q);
end $$;
revoke all on function public.ds_order_octopus_quote(uuid) from public, anon, authenticated;
grant execute on function public.ds_order_octopus_quote(uuid) to service_role;

-- the two options for a basket, each with whether it can be offered and why not. Octopus shipping carries its price only when
-- it can actually be priced — never a price built on a missing rate.
create or replace function public.ds_delivery_options(p_lines jsonb, p_country text, p_method text default null, p_incoterm text default null,
                                                      p_buyer_currency text default 'USD', p_fx_rate_to_usd numeric default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_country text := upper(btrim(coalesce(p_country, '')));
  v_method text := lower(nullif(btrim(coalesce(p_method, '')), ''));
  v_inc text := upper(nullif(btrim(coalesce(p_incoterm, '')), ''));
  v_self jsonb;
  v_oct jsonb;
  v_oct_ok boolean;
begin
  if not (public.is_staff() and not public.distributor_restricted()) then v_org := public.dropship_merchant_org(); end if;
  if v_method is null or v_method not in ('economy', 'standard', 'express') then
    v_method := case when v_org is not null then public.ds_default_method(v_org) else 'standard' end;
  end if;
  if v_inc is null or v_inc not in ('DDP', 'DAP') then
    v_inc := case when v_org is not null then public.ds_duty_mode(v_org, v_country) else 'DDP' end;
  end if;
  v_self := public.get_dropship_order_quote(p_lines, v_country, 'self_ship', v_inc, p_buyer_currency, p_fx_rate_to_usd, 'order');
  v_oct := public.get_dropship_order_quote(p_lines, v_country, v_method, v_inc, p_buyer_currency, p_fx_rate_to_usd, 'order');
  v_oct_ok := coalesce((v_oct ->> 'ok')::boolean, false) and not (v_oct ->> 'incoterm' = 'DDP' and v_oct ->> 'duties_status' = 'not_known_yet');
  return jsonb_build_object(
    'self_ship', case when coalesce((v_self ->> 'ok')::boolean, false)
                      then jsonb_build_object('available', true, 'quote', v_self)
                      else jsonb_build_object('available', false, 'code', v_self ->> 'code', 'reason', v_self ->> 'message') end,
    'octopus_shipping', case when v_oct_ok
                      then jsonb_build_object('available', true, 'quote', v_oct)
                      when coalesce((v_oct ->> 'ok')::boolean, false)
                      then jsonb_build_object('available', false, 'code', 'DUTY_NOT_SET', 'reason', 'Duties for this country are not set yet, so Octopus shipping (duties paid) can''t be priced')
                      else jsonb_build_object('available', false, 'code', v_oct ->> 'code', 'reason', v_oct ->> 'message') end);
end $$;
revoke all on function public.ds_delivery_options(jsonb, text, text, text, text, numeric) from public, anon;
grant execute on function public.ds_delivery_options(jsonb, text, text, text, text, numeric) to authenticated, service_role;

-- ───────── 4. a Self ship order becomes warehouse work as soon as its stock is reserved ─────────
-- The reservation (dropship_handoffs) is made at payment; the warehouse order is created through the existing
-- wh_import_dropship_order path so it shows on the warehouse board like any other dropship order. A failure here never blocks
-- the payment: it is written to the audit log and the order still appears under "Ready to bring in".
create or replace function public.ds_self_ship_auto_import()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res jsonb;
begin
  if new.handoff_type = 'warehouse_pick_pack'
     and exists (select 1 from public.store_orders so where so.id = new.store_order_id and so.fulfilment_mode = 'buyer_collects' and so.cancelled_at is null)
     and not exists (select 1 from public.wh_orders w where w.store_order_id = new.store_order_id)
     and public.wh_dropship_is_ready(new.store_order_id) then
    begin
      perform set_config('octopus.self_ship_auto_import', 'on', true);
      v_res := public.wh_import_dropship_order(new.store_order_id);
      perform set_config('octopus.self_ship_auto_import', '', true);
      perform write_audit('ds_self_ship.warehouse_order', 'store_orders', new.store_order_id::text, v_res);
    exception when others then
      perform set_config('octopus.self_ship_auto_import', '', true);
      perform write_audit('ds_self_ship.warehouse_order_failed', 'store_orders', new.store_order_id::text, jsonb_build_object('error', left(sqlerrm, 300)));
    end;
  end if;
  return null;
end $$;
revoke all on function public.ds_self_ship_auto_import() from public, anon, authenticated;
drop trigger if exists trg_ds_self_ship_auto_import on public.dropship_handoffs;
create trigger trg_ds_self_ship_auto_import after insert or update of status on public.dropship_handoffs
  for each row execute function public.ds_self_ship_auto_import();

-- ───────── 5. changed functions (full text; previous text in the down file) ─────────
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
     and (dp.id is null or dp.fulfilment_type is distinct from 'fast_ship')   -- 304: any product stocked in our warehouse; no per-product switch
$function$;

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

  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'key', 'fee_schedule', 'ok', v_has_fee_version,
    'label', case when v_has_fee_version then 'Processing fee schedule active' else 'No active processing fee schedule' end));

  -- 304: shipping is not a property of the product. Routes, rate cards, duty, carrier max weight and restricted-goods lanes no
  -- longer block publishing — at order time the customer picks Self ship (their courier collects from our warehouse) or Octopus
  -- shipping, which is only offered when it can actually be priced. What is missing here is reported as a warning.
  -- A product still needs a price from somewhere (a tier, a product price, or a route's landed price), or nothing can be sold.
  if v_prod.product_price_cents is null
     and not exists (select 1 from public.dropship_price_tiers t where t.product_id = p_product_id)
     and not exists (select 1 from public.dropship_routes r where r.product_id = p_product_id and r.is_active) then
    v_blockers := v_blockers || jsonb_build_array('Set a product price');
  end if;

  -- 4. Octopus shipping routes: rate card, carrier max weight, restricted goods and (DDP) duty — information only
  for v_rt in
    select id, destination_country, shipping_method, incoterm
      from public.dropship_routes
     where product_id = p_product_id
       and is_active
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
        format('%s (%s): no shipping rate set — Octopus shipping not offered there', v_rt.destination_country, v_rt.shipping_method)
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
          format('%s route (%s): duty not set — Octopus shipping (duties paid) not offered there', v_rt.destination_country, v_rt.shipping_method)
        );
      end if;
    end if;
  end loop;

  if v_active_route_count = 0 then
    v_warnings := v_warnings || jsonb_build_array(case
      when v_prod.fulfilment_type = 'fast_ship'
        then 'No Octopus shipping route yet — customers can only self ship (their courier collects from our warehouse)'
      else 'No Octopus shipping route yet, and this product is not stocked in our warehouse, so customers can''t order it until a route with a rate card exists'
    end);
  end if;
  if coalesce(array_length(v_route_issues, 1), 0) > 0 then
    select v_warnings || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_warnings from unnest(v_route_issues) as x;
  end if;
  if coalesce(array_length(v_duty_issues, 1), 0) > 0 then
    select v_warnings || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_warnings from unnest(v_duty_issues) as x;
  end if;

  -- never blocks: 'ok' is always true; 'warn' marks something worth fixing
  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'routes_ready',
      'ok', true,
      'warn', (v_active_route_count = 0 or coalesce(array_length(v_route_issues, 1), 0) > 0 or coalesce(array_length(v_duty_issues, 1), 0) > 0),
      'label', case
        when v_active_route_count = 0 and v_prod.fulfilment_type = 'fast_ship' then 'Octopus shipping: no routes yet — self ship only'
        when v_active_route_count = 0 then 'Octopus shipping: no routes yet'
        when coalesce(array_length(v_route_issues, 1), 0) > 0 then 'Octopus shipping: ' || v_route_issues[1]
        when coalesce(array_length(v_duty_issues, 1), 0) > 0 then 'Octopus shipping: ' || v_duty_issues[1]
        else format('Octopus shipping: %s active %s', v_active_route_count, case when v_active_route_count = 1 then 'route' else 'routes' end)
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
     or v_method not in ('economy', 'standard', 'express', 'self_ship')   -- 304: 'self_ship' is a quote option only, never a route or rate-card method
     or (v_method <> 'self_ship' and v_incoterm not in ('DDP', 'DAP'))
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

  -- 304: Self ship — the customer's own courier collects from the Octopus warehouse. No rate card, no duty, no carrier, no
  -- restricted-goods or max-weight check; shipping is zero (the customer's own collection, not free shipping). The processing
  -- fee still applies (we pick and pack either way), so NO_FEE_VERSION still refuses it.
  if v_method = 'self_ship' then
    return public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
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
    'option', 'octopus_shipping',
    'fulfilment_mode', 'octopus_ships',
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
  v_self boolean;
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
  -- 304: a self-ship quote becomes a collection order (FCA Octopus warehouse): no shipping, duty or rate-card values are stored
  v_self := (v_quote ->> 'fulfilment_mode') = 'buyer_collects';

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
    payment_state, merchant_status, staff_stage, is_test, created_by, fulfilment_mode
  ) values (
    p_org_id, v_channel, v_ext_id, nullif(btrim(coalesce(p_external_order_name, '')), ''), btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address, v_country, v_cur, v_fx, case when v_self then null else v_method end, case when v_self then 'FCA' else v_incoterm end,
    (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint,
    case when v_self then null else (v_quote ->> 'shipping_cents')::bigint end, case when v_self then null else (v_quote ->> 'duties_cents')::bigint end,
    v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_vat.total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'unpaid', 'awaiting_payment', 'unpaid', coalesce(p_is_test, false), v_uid, case when v_self then 'buyer_collects' else 'octopus_ships' end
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

    if v_self then
      v_unit_prod := public.ds_self_ship_unit_cents(v_prod, v_var, v_qty, v_country);   -- same price the self-ship quote used
    elsif v_prod.product_price_cents is not null then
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
  v_q jsonb;
  v_sq jsonb;
  v_fallback text;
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
  if v_method not in ('economy', 'standard', 'express', 'self_ship') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

  -- 304: Octopus shipping is used only when it can actually be priced — an active rate card for this destination and method, and
  -- for duties-paid (DDP) a duty rate that resolves. Otherwise, when every item is stocked in our warehouse, the order arrives as
  -- Self ship (the customer's courier collects) and is held until the merchant confirms it; it is never charged on its own.
  if v_method <> 'self_ship' then
    v_q := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
    if not coalesce((v_q ->> 'ok')::boolean, false)
       or (v_q ->> 'incoterm' = 'DDP' and v_q ->> 'duties_status' = 'not_known_yet') then
      v_sq := public.get_dropship_order_quote(v_lines, v_country, 'self_ship', v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
      if coalesce((v_sq ->> 'ok')::boolean, false) then
        v_method := 'self_ship';
        v_fallback := case when coalesce((v_q ->> 'ok')::boolean, false) then 'duties for this country are not set yet'
                           else coalesce(nullif(btrim(v_q ->> 'message'), ''), 'it can''t be priced') end;
      end if;
    end if;
  end if;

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
  elsif v_fallback is not null then
    v_hold := 'delivery_choice';
    v_hold_msg := format('Octopus shipping isn''t available for this order (%s). It is set to Self ship: your courier collects from the Octopus warehouse and you pay product and processing only. Pay the order to confirm, or cancel it.', v_fallback);
  elsif v_addr_problem is not null and v_so.fulfilment_mode <> 'buyer_collects' then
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
  v_q jsonb;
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
    -- 304: choosing Self ship on an order that arrived as Self ship (Octopus shipping could not be priced) confirms it
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    if p_mode = 'buyer_collects' and x.hold_code = 'delivery_choice' then
      perform public.ds_order_set_hold(so.id, null, 'You confirmed Self ship: your courier collects from the Octopus warehouse.');
      perform write_audit('ds_order.self_ship_confirmed', 'store_orders', so.id::text, jsonb_build_object('order_number', so.order_number));
      return jsonb_build_object('ok', true, 'unchanged', true, 'confirmed', true, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents);
    end if;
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
    if not (c.ship_snapshot ? 'total_cents') then
      -- 304: the order arrived as Self ship, so there is no earlier Octopus price — price it now, and only if it can be priced
      v_q := public.ds_order_octopus_quote(so.id);
      if not coalesce((v_q ->> 'available')::boolean, false) then
        return jsonb_build_object('ok', false, 'code', 'OCTOPUS_SHIPPING_UNAVAILABLE',
          'message', format('Octopus shipping isn''t available for this order: %s. It stays Self ship.', coalesce(v_q ->> 'reason', 'it can''t be priced')));
      end if;
      v_q := v_q -> 'quote';
      select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, (v_q ->> 'total_cents')::bigint);
      update public.store_orders
         set fulfilment_mode = 'octopus_ships', incoterm = v_q ->> 'incoterm', shipping_method = v_q ->> 'shipping_method',
             billed_weight_g = (v_q ->> 'billed_weight_g')::int, product_cents = (v_q ->> 'product_cents')::bigint,
             processing_cents = (v_q ->> 'processing_cents')::bigint, shipping_cents = (v_q ->> 'shipping_cents')::bigint,
             duties_cents = (v_q ->> 'duties_cents')::bigint, shipping_rate_card_id = (v_q -> 'version_ids' ->> 'shipping_rate_card_id')::uuid,
             duty_rate_version_id = (v_q -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
             subtotal_cents = (v_q ->> 'total_cents')::bigint, vat_rate_bp = coalesce(v_vat.vat_rate_bp, 0), vat_cents = coalesce(v_vat.vat_cents, 0),
             vat_label = v_vat.vat_label, total_cents = v_vat.total_cents, updated_at = now()
       where id = so.id;
      delete from public.ds_collections where id = c.id;
      select * into x from public.dropship_order_intake where store_order_id = so.id;
      if x.hold_code = 'delivery_choice' then perform public.ds_order_set_hold(so.id, null, 'You chose Octopus shipping.'); end if;
      perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Octopus shipping', format('Octopus ships this order to the buyer: %s.', public.ds_order_usd(v_vat.total_cents)),
        v_vat.total_cents);
      select * into so from public.store_orders where id = so.id;
      perform write_audit('ds_order.fulfilment_set', 'store_orders', so.id::text,
        jsonb_build_object('order_number', so.order_number, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents, 'repriced', true));
      return jsonb_build_object('ok', true, 'fulfilment_mode', so.fulfilment_mode, 'incoterm', so.incoterm, 'product_cents', so.product_cents,
        'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
        'subtotal_cents', so.subtotal_cents, 'vat_cents', so.vat_cents, 'total_cents', so.total_cents);
    end if;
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
               'eligible', coalesce(so.kind, 'store') <> 'sample' and cardinality(public.ds_order_collect_blockers(so.id)) = 0,
               -- 304: Octopus shipping is offered only when it can be priced (an order that arrived as Self ship is priced now)
               'octopus', case
                 when so.fulfilment_mode = 'octopus_ships' then jsonb_build_object('available', true)
                 when so.payment_state <> 'unpaid' or so.cancelled_at is not null then jsonb_build_object('available', false, 'reason', 'the delivery choice is fixed')
                 when exists (select 1 from public.ds_collections c where c.store_order_id = so.id and c.ship_snapshot ? 'total_cents')
                   then jsonb_build_object('available', true)
                 else public.ds_order_octopus_quote(so.id) - 'quote'
               end))
        from public.store_orders so where so.id = any(p_ids) and so.org_id = v_org), '[]'::jsonb));
end $function$;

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
  -- 304: a Self ship order is brought in by the system the moment its stock is reserved (ds_self_ship_auto_import sets the flag)
  if not ((auth.uid() is not null and public.wh_can_any('pick'))
          or coalesce(current_setting('octopus.self_ship_auto_import', true), '') = 'on') then
    raise exception 'FORBIDDEN: packers, supervisors and admins bring orders in';
  end if;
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
  -- 304: the courier's name, reference and date can be given when ordering (before payment / packing); the collection becomes
  -- 'booked' as soon as it is packed. No slot approval: the date is the customer's declaration (see the 304 report, question 1).
  if c.status not in ('awaiting_payment', 'ready', 'booked') then
    raise exception 'NOT_READY: This collection is % and can no longer be changed.', replace(c.status, '_', ' ');
  end if;
  if p_date is null or p_date < (now() at time zone 'Asia/Shanghai')::date then raise exception 'INVALID_DATE: Choose today or a later date.'; end if;
  if v_carrier is null or length(v_carrier) not between 2 and 80 then raise exception 'CARRIER_REQUIRED: Enter your carrier''s name.'; end if;
  if v_ref is not null and length(v_ref) not between 2 and 80 then raise exception 'INVALID_REF: The carrier reference is 2 to 80 characters.'; end if;
  update public.ds_collections set status = case when c.status = 'awaiting_payment' then 'awaiting_payment' else 'booked' end, collection_date = p_date, carrier_name = v_carrier, carrier_ref = v_ref,
         booked_at = now(), booked_by = auth.uid(), updated_at = now() where id = c.id;
  perform public.ds_order_event(p_so, v_org, 'collection_booked', case when c.status = 'awaiting_payment' then 'Collection details saved' else 'Collection booked' end,
    format('%s collects on %s%s. Liability passes to your carrier at hand-over.', v_carrier, to_char(p_date, 'DD Mon YYYY'),
           coalesce(' · ref ' || v_ref, '')), null);
  perform write_audit('ds_collection.booked', 'ds_collections', c.id::text, jsonb_build_object('date', p_date, 'carrier', v_carrier, 'ref', v_ref));
  return jsonb_build_object('ok', true, 'status', case when c.status = 'awaiting_payment' then 'awaiting_payment' else 'booked' end, 'point', public.ds_collection_point(c.warehouse_code));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_collection_on_wh_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  v_booked timestamptz;
  v_carrier text;
  v_date date;
begin
  if new.store_order_id is not null and new.status is distinct from old.status then
    if new.status = 'packed' then
      -- 304: courier details given at order time make it 'booked' straight away
      update public.ds_collections set status = case when booked_at is not null then 'booked' else 'ready' end,
             ready_at = coalesce(ready_at, now()), warehouse_code = new.warehouse_code, updated_at = now()
       where store_order_id = new.store_order_id and status = 'awaiting_payment'
      returning org_id, booked_at, carrier_name, collection_date into v_org, v_booked, v_carrier, v_date;
      if v_org is not null then
        perform public.ds_order_event(new.store_order_id, v_org, 'collection_ready', 'Ready for collection',
          case when v_booked is not null
               then format('Packed and waiting at the Octopus warehouse. %s collects on %s.', v_carrier, to_char(v_date, 'DD Mon YYYY'))
               else 'Packed and waiting at the Octopus warehouse. Book the collection with your carrier''s name and reference.' end, null);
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
  -- 304: hand-over to the customer's courier is the end of a Self ship order (FCA: delivered at our warehouse). The order is
  -- completed (Delivered) and the payment-protection clock starts, exactly as a carrier 'delivered' scan does for Octopus shipping.
  update public.store_orders set staff_stage = 'delivered', delivered_at = coalesce(delivered_at, now()), updated_at = now()
   where id = so.id and staff_stage in ('paid_to_assign', 'packing', 'sourcing', 'handed_over');
  update public.escrow_holds
     set delivered_at = coalesce(delivered_at, now()), auto_release_at = coalesce(auto_release_at, now() + make_interval(days => auto_release_days))
   where (id = so.escrow_hold_id or (target_type = 'dropship_order' and target_id = so.id)) and status = 'held';
  update public.dropship_handoffs set status = 'shipped', updated_at = now()
   where store_order_id = so.id and handoff_type = 'warehouse_pick_pack' and status is distinct from 'shipped';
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
    -- 304: Self ship (the customer's courier collects) vs Octopus shipping, and where the collection stands
    'delivery', case when exists (select 1 from public.ds_collections c where c.store_order_id = o.store_order_id) then 'self_ship'
                     when o.store_order_id is not null then 'octopus_shipping' end,
    'collection', (select jsonb_build_object('status', c.status, 'collection_date', c.collection_date, 'carrier_name', c.carrier_name,
                                             'carrier_ref', c.carrier_ref, 'collected_by_name', c.collected_by_name, 'released_at', c.released_at)
                     from public.ds_collections c where c.store_order_id = o.store_order_id),
    'created_at', o.created_at, 'allocated_at', o.allocated_at, 'picked_at', o.picked_at, 'packed_at', o.packed_at)
$function$;

