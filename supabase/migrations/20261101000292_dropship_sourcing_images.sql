-- Sourcing → Dropship images (5 Dec 2026). Additive: 2 tables, 1 guard trigger, 1 function, and the publish checklist
-- gains ONE condition (the brief allows exactly this publish-rule change).
--  a) dropship_image_objects — one stored object per Sourcing photo (deduplicated across products by the SHA-256 of the
--     source bytes). The object itself went through the manual-upload pipeline: re-encoded, metadata/EXIF/location
--     stripped, random UUID file name in the dropship-media bucket. Merchant URLs never contain the Sourcing path.
--  b) dropship_image_copies — one row per (product, Sourcing photo): source bucket + path, content hash, entry point
--     (on_link | on_demand | bulk), copied_by (user, or NULL = system), copied_at, the brand-review flag, who cleared it
--     and when, and removed_at/removed_by when staff delete it (so automatic runs never resurrect it).
--  c) needs_brand_review starts TRUE and can be cleared ONLY by ds_clear_image_brand_review() — a named person's tick —
--     enforced by trigger (same pattern as hs_verified / octopus.allow_hs_verify). Manually uploaded images have no row.
--  d) get_dropship_publish_checklist: blocker "Auto-copied image not yet reviewed for supplier branding" while any image
--     on the product has an uncleared flag. The publish gate trigger already calls the checklist, so every path is held.
-- Down: supabase/migrations/down/20261101000292_dropship_sourcing_images.down.sql

create table public.dropship_image_objects (
  storage_key text primary key,
  public_url text not null unique,
  content_hash text not null unique check (content_hash ~ '^[0-9a-f]{64}$'),
  output_hash text check (output_hash is null or output_hash ~ '^[0-9a-f]{64}$'),
  bytes integer not null check (bytes > 0 and bytes <= 5242880),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  source_bucket text not null,
  source_path text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
comment on table public.dropship_image_objects is
  'Sourcing photos copied into dropship-media (re-encoded, EXIF stripped, random UUID name). One object per source SHA-256; many products may reference it. Staff only.';

create table public.dropship_image_copies (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.dropship_products(id) on delete cascade,
  storage_key text not null references public.dropship_image_objects(storage_key) on delete restrict,
  public_url text not null,
  source_bucket text not null,
  source_path text not null,
  content_hash text not null,
  entry_point text not null check (entry_point in ('on_link', 'on_demand', 'bulk')),
  copied_by uuid references auth.users(id) on delete set null,
  copied_at timestamptz not null default now(),
  needs_brand_review boolean not null default true,
  review_cleared_by uuid references auth.users(id) on delete set null,
  review_cleared_at timestamptz,
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  constraint dropship_image_copies_one_per_photo unique (product_id, content_hash),
  constraint dropship_image_copies_cleared check (needs_brand_review or (review_cleared_by is not null and review_cleared_at is not null))
);
comment on table public.dropship_image_copies is
  'Audit + brand-review state of every Sourcing photo copied onto a dropship product. copied_by NULL = system (on-link path).';
create index dropship_image_copies_storage_key_idx on public.dropship_image_copies (storage_key);

alter table public.dropship_image_objects enable row level security;
alter table public.dropship_image_copies enable row level security;
create policy dropship_image_objects_staff_read on public.dropship_image_objects for select to authenticated
  using (is_staff() and in_division(division_id_of('DS')));
create policy dropship_image_copies_staff_read on public.dropship_image_copies for select to authenticated
  using (is_staff() and in_division(division_id_of('DS')));
revoke all on public.dropship_image_objects from anon, authenticated, service_role;
revoke all on public.dropship_image_copies from anon, authenticated, service_role;
grant select on public.dropship_image_objects to authenticated;
grant select on public.dropship_image_copies to authenticated;
-- written by the server (service role) only
grant select, insert on public.dropship_image_objects to service_role;
grant select, insert, update on public.dropship_image_copies to service_role;

-- the brand-review flag is a human attestation: only ds_clear_image_brand_review() may clear it
create or replace function public.guard_dropship_image_brand_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if not new.needs_brand_review then
      raise exception 'BRAND_REVIEW_FORBIDDEN: a copied image always starts unreviewed';
    end if;
    return new;
  end if;
  if old.needs_brand_review and not new.needs_brand_review
     and coalesce(current_setting('octopus.allow_brand_review_clear', true), '') <> 'true' then
    raise exception 'BRAND_REVIEW_FORBIDDEN: only a person ticking the brand review can clear it';
  end if;
  if new.needs_brand_review then
    new.review_cleared_by := null;
    new.review_cleared_at := null;
  end if;
  return new;
end $$;
revoke all on function public.guard_dropship_image_brand_review() from public, anon, authenticated, service_role;
create trigger trg_guard_dropship_image_brand_review before insert or update on public.dropship_image_copies
  for each row execute function public.guard_dropship_image_brand_review();

create or replace function public.ds_clear_image_brand_review(p_product_id uuid, p_public_url text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.dropship_image_copies;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into v from public.dropship_image_copies where product_id = p_product_id and public_url = p_public_url for update;
  if v.id is null then raise exception 'NOT_FOUND: that image was not copied from Sourcing'; end if;
  if not v.needs_brand_review then return jsonb_build_object('ok', true, 'already', true); end if;
  perform set_config('octopus.allow_brand_review_clear', 'true', true);
  begin
    update public.dropship_image_copies
       set needs_brand_review = false, review_cleared_by = auth.uid(), review_cleared_at = now()
     where id = v.id;
  exception when others then
    perform set_config('octopus.allow_brand_review_clear', '', true);
    raise;
  end;
  perform set_config('octopus.allow_brand_review_clear', '', true);
  perform write_audit('dropship.image_brand_review_cleared', 'dropship_products', p_product_id::text,
    jsonb_build_object('image', p_public_url, 'source_path', v.source_path, 'content_hash', v.content_hash, 'entry_point', v.entry_point));
  return jsonb_build_object('ok', true, 'already', false);
end $$;
revoke all on function public.ds_clear_image_brand_review(uuid, text) from public, anon;
grant execute on function public.ds_clear_image_brand_review(uuid, text) to authenticated, service_role;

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
    if v_rec.hs_code is null or not v_rec.hs_verified then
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
        when v_var_count > 0 and v_unverified_hs_count = 0 then 'HS code checked'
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
