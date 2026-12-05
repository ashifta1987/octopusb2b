-- 303 · The publish checklist (and order pricing) respect what a product offers.
-- Finding (before this change): the checklist BLOCKED a collection-enabled product on routes — "Add at least 1 active shipping
-- route", "<country> (<method>): no shipping rate set" and "<country> route: duty not set" are blockers, and self_collect_enabled
-- was ignored entirely. Order pricing also refused without a rate card (NO_RATE_SET), so a collection-only product could not be
-- sold either.
--   · dropship_products.offers_delivery / offers_collection (explicit; offers_collection is the same switch as "Buyer may collect",
--     kept in step with self_collect_enabled); an ACTIVE product must offer at least one (CHECK), and the checklist says why
--   · collection-only: routes, rate cards and duty entries are not required ("Not required — buyer collects"); a product price is
--   · delivery offered (with or without collection): unchanged — routes, rate and duty are still required
--   · order quote: an all-collection-only order is priced product + processing (FCA), and arrives as a collection order; mixing
--     collection-only with delivery-only products in one order is refused with the reason

alter table public.dropship_products add column if not exists offers_delivery boolean not null default true;
alter table public.dropship_products add column if not exists offers_collection boolean not null default false;
grant select (offers_delivery, offers_collection) on public.dropship_products to authenticated;
update public.dropship_products set offers_collection = self_collect_enabled where offers_collection is distinct from self_collect_enabled;
alter table public.dropship_products drop constraint if exists dropship_products_offers_something;
alter table public.dropship_products add constraint dropship_products_offers_something check (status <> 'active' or offers_delivery or offers_collection);
comment on column public.dropship_products.offers_delivery is 'Octopus ships orders of this product (needs routes, rate cards and duty entries).';
comment on column public.dropship_products.offers_collection is 'The buyer''s carrier may collect from the Octopus warehouse (FCA) — same switch as self_collect_enabled. At least one of the two must be on to publish.';

-- one switch, two names: offers_collection and self_collect_enabled always agree (the self-collect guards of 296 keep working)
create or replace function public.ds_sync_offers_collection()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.offers_collection := coalesce(new.offers_collection, false) or coalesce(new.self_collect_enabled, false);
    new.self_collect_enabled := new.offers_collection;
  elsif new.offers_collection is distinct from old.offers_collection then
    new.self_collect_enabled := new.offers_collection;
  elsif new.self_collect_enabled is distinct from old.self_collect_enabled then
    new.offers_collection := new.self_collect_enabled;
  end if;
  -- the 296 rule, checked here too (its trigger only fires when self_collect_enabled is in the UPDATE's column list):
  -- collection only for products stocked in an Octopus warehouse; a move to the supplier catalogue switches it off
  if new.fulfilment_type is distinct from 'fast_ship' and new.offers_collection then
    if tg_op = 'UPDATE' and old.fulfilment_type = 'fast_ship' and old.offers_collection then
      new.offers_collection := false;
      new.self_collect_enabled := false;
    else
      raise exception 'SELF_COLLECT_OWN_STOCK_ONLY: Buyer collection is only possible for products stocked in an Octopus warehouse.';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ds_sync_offers_collection() from public, anon, authenticated;
-- runs before trg_guard_dropship_self_collect (alphabetical), so the 296 guard sees the synced value
drop trigger if exists trg_guard_dropship_offers_sync on public.dropship_products;
create trigger trg_guard_dropship_offers_sync before insert or update of offers_collection, self_collect_enabled, fulfilment_type on public.dropship_products
  for each row execute function public.ds_sync_offers_collection();

-- switching delivery ON for a product that is already live needs a delivery route first (otherwise every new order would fail);
-- on a draft it simply re-blocks publishing until routes, rates and duty exist
create or replace function public.ds_guard_offers_delivery()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.offers_delivery and not coalesce(old.offers_delivery, false) and new.status = 'active'
     and not exists (select 1 from public.dropship_routes r where r.product_id = new.id and r.is_active) then
    raise exception 'DELIVERY_NEEDS_ROUTES: add an active delivery route (with its rate card and duty) before offering delivery on a live product';
  end if;
  return new;
end $$;
revoke all on function public.ds_guard_offers_delivery() from public, anon, authenticated;
drop trigger if exists trg_guard_dropship_offers_delivery on public.dropship_products;
create trigger trg_guard_dropship_offers_delivery before update of offers_delivery on public.dropship_products
  for each row execute function public.ds_guard_offers_delivery();

-- collection-only orders: product + processing, no route / rate / duty (FCA Octopus warehouse)
create or replace function public.ds_collect_only_quote(p_lines jsonb, p_currency text, p_fx numeric, p_mode text, p_is_staff boolean, p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_qty integer;
  v_total_qty integer := 0;
  v_tier bigint;
  v_unit bigint;
  v_product bigint := 0;
  v_processing bigint;
begin
  select * into v_fv from public.fee_versions where status = 'active' limit 1;
  if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null or (not p_is_staff and (v_prod.status <> 'active' or not public.ds_product_visible(v_prod, p_org))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
    end if;
    select t.unit_price_cents into v_tier from public.dropship_price_tiers t where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
    if v_tier is not null then v_unit := greatest(0, v_tier + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then v_unit := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this collection-only product');
    end if;
    if v_var.pool_kind = 'private' then v_unit := 0; end if;   -- 298: the merchant already owns private stock
    v_product := v_product + v_unit * v_qty;
    v_total_qty := v_total_qty + v_qty;
  end loop;
  v_processing := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  return jsonb_build_object(
    'ok', true, 'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA', 'shipping_method', null, 'total_qty', v_total_qty,
    'billed_weight_g', null, 'product_cents', v_product, 'processing_cents', v_processing, 'shipping_cents', null, 'duties_cents', null,
    'duties_status', 'not_applicable', 'duties_label', 'Import duties and taxes at destination are the buyer''s',
    'total_known_cents', v_product + v_processing, 'total_cents', v_product + v_processing,
    'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', v_fv.id, 'duty_rate_version_id', null));
end $$;
revoke all on function public.ds_collect_only_quote(jsonb, text, numeric, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.ds_collect_only_quote(jsonb, text, numeric, text, boolean, uuid) to service_role;

-- an order that arrives priced as collection (shipping NULL) is stored as a collection order, with its collection row
create or replace function public.ds_store_order_collect_on_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.shipping_cents is null and new.fulfilment_mode = 'octopus_ships' and coalesce(new.kind, 'store') <> 'sample' then
    new.fulfilment_mode := 'buyer_collects';
    new.incoterm := 'FCA';
    new.shipping_method := null;
    new.duties_cents := null;
    new.shipping_rate_card_id := null;
    new.duty_rate_version_id := null;
  end if;
  return new;
end $$;
revoke all on function public.ds_store_order_collect_on_insert() from public, anon, authenticated;
drop trigger if exists trg_store_orders_collect_on_insert on public.store_orders;
create trigger trg_store_orders_collect_on_insert before insert on public.store_orders for each row execute function public.ds_store_order_collect_on_insert();

create or replace function public.ds_store_order_collect_row()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.fulfilment_mode = 'buyer_collects' then
    insert into public.ds_collections (store_order_id, org_id, warehouse_code, status, ship_snapshot)
    values (new.id, new.org_id, coalesce(public.ds_collection_point(null) ->> 'warehouse_code', public.default_warehouse_code()), 'awaiting_payment',
            jsonb_build_object('collection_only', true))
    on conflict (store_order_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.ds_store_order_collect_row() from public, anon, authenticated;
drop trigger if exists trg_store_orders_collect_row on public.store_orders;
create trigger trg_store_orders_collect_row after insert on public.store_orders for each row execute function public.ds_store_order_collect_row();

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
end $function$
;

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
