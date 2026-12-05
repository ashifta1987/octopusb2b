-- 302 · The HS tariff check is inherited from the item master.
-- Findings (see the report): a dropship variant usually SHARES the Sourcing item's item_master row, so the dropship tick and
-- the item-master check are the same field (hs_verified); "confirmed · manual" in Sourcing only means a person typed the code
-- (set automatically, nobody named) — it is NOT a tariff check. On CN-GD-BWJ-F8 / DS-000003 nobody has checked 841451.
--   · item_master.hs_verified_code: the exact code that was checked; a check counts only while the code is unchanged
--   · ds_hs_attestation(variant): confirmed (this item, checked for this code) / inherited (own item row, same code as the
--     Sourcing item, which is checked for it) / needed — with who and when, and whether the variant overrides the code locally
--   · the publish checklist uses it; a locally different code never inherits; a changed code clears the check everywhere
--     (the existing item-master guard unticks it; inheritance is live, so linked products re-block at once)

alter table public.item_master add column if not exists hs_verified_code text;
grant select (hs_verified_code) on public.item_master to authenticated;
update public.item_master set hs_verified_code = hs_code where hs_verified and hs_verified_code is null;

create or replace function public.item_master_hs_verified_code()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(new.hs_verified, false) then
    if tg_op = 'INSERT' or not coalesce(old.hs_verified, false) or new.hs_verified_at is distinct from old.hs_verified_at then
      new.hs_verified_code := new.hs_code;
    end if;
  else
    new.hs_verified_code := null;
  end if;
  return new;
end $$;
revoke all on function public.item_master_hs_verified_code() from public, anon, authenticated;
drop trigger if exists trg_item_master_zz_hs_verified_code on public.item_master;
create trigger trg_item_master_zz_hs_verified_code before insert or update of hs_verified, hs_verified_at, hs_code on public.item_master
  for each row execute function public.item_master_hs_verified_code();

-- the tariff check that applies to a dropship variant, and where it comes from
create or replace function public.ds_hs_attestation(p_variant uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v public.dropship_variants;
  im public.item_master;
  src public.item_master;
  v_src_sku text;
  v_digits text;
begin
  select * into v from public.dropship_variants where id = p_variant;
  if v.id is null then return null; end if;
  select * into im from public.item_master where id = v.item_id;
  select sim.* into src
    from public.supplier_products sp join public.products p on p.id = sp.product_id join public.item_master sim on sim.id = p.item_id
   where sp.id = v.supplier_product_id;
  select p.sku into v_src_sku from public.supplier_products sp join public.products p on p.id = sp.product_id where sp.id = v.supplier_product_id;
  v_digits := regexp_replace(coalesce(im.hs_code, ''), '\D', '', 'g');
  if im.hs_code is null then
    return jsonb_build_object('state', 'needed', 'code', null, 'source_sku', v_src_sku, 'shared_item', src.id is not distinct from im.id, 'local_override', false);
  end if;
  if im.hs_verified and im.hs_verified_code is not distinct from im.hs_code then
    return jsonb_build_object('state', 'confirmed', 'code', im.hs_code, 'by', im.hs_verified_by,
      'by_name', (select full_name from public.profiles where id = im.hs_verified_by), 'at', im.hs_verified_at,
      'on', case when src.id = im.id then 'item_master' else 'this_product' end, 'source_sku', v_src_sku, 'shared_item', src.id is not distinct from im.id,
      'local_override', src.id is not null and src.id <> im.id and im.hs_code is distinct from src.hs_code);
  end if;
  if src.id is not null and src.id <> im.id and im.hs_code = src.hs_code and src.hs_verified and src.hs_verified_code is not distinct from src.hs_code then
    return jsonb_build_object('state', 'inherited', 'code', im.hs_code, 'by', src.hs_verified_by,
      'by_name', (select full_name from public.profiles where id = src.hs_verified_by), 'at', src.hs_verified_at,
      'on', 'item_master', 'source_sku', v_src_sku, 'shared_item', false, 'local_override', false);
  end if;
  return jsonb_build_object('state', 'needed', 'code', im.hs_code, 'source_sku', v_src_sku, 'shared_item', src.id is not distinct from im.id,
    'local_override', src.id is not null and src.id <> im.id and im.hs_code is distinct from src.hs_code,
    'code_source', im.hs_code_source, 'declarable', length(v_digits) >= 6);
end $$;
revoke all on function public.ds_hs_attestation(uuid) from public, anon, authenticated;
grant execute on function public.ds_hs_attestation(uuid) to service_role;

-- the product editor's read (first variant)
create or replace function public.ds_hs_attestation_for_product(p_product uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_staff() and not public.distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return (select public.ds_hs_attestation(dv.id) from public.dropship_variants dv where dv.product_id = p_product order by dv.sort, dv.id limit 1);
end $$;
revoke all on function public.ds_hs_attestation_for_product(uuid) from public, anon;
grant execute on function public.ds_hs_attestation_for_product(uuid) to authenticated, service_role;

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

  -- 4. Active routes: shipping_rate_cards + DDP vs DAP duty check (Correction 7)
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

  if v_active_route_count = 0 then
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
        v_active_route_count >= 1
        and v_has_fee_version
        and coalesce(array_length(v_route_issues, 1), 0) = 0
        and coalesce(array_length(v_duty_issues, 1), 0) = 0
      ),
      'label', case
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
