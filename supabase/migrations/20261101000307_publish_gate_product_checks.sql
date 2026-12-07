-- 307 · The dropship publish gate is product facts only.
-- A product publishes on these checks and nothing else (owner, 5 Dec 2026; HS kept as the fifth by the owner's choice):
--   1. content_images     — title, description, at least 1 image (and at least 1 variant: there is nothing to sell without one)
--   2. brand_review       — images copied from Sourcing reviewed for supplier branding
--   3. supplier_verified  — supplier verified in Sourcing
--   4. physical_data      — weight, box size, origin (and a price from somewhere: a product price, a tier or a route)
--   5. hs_verified        — HS code checked against the tariff (on this product, or inherited from the Sourcing item — 302)
-- Removed from the gate, blockers AND warnings:
--   · fee_schedule  → Warehousing. Orders still refuse with NO_FEE_VERSION in get_dropship_order_quote (unchanged); staff see
--                     "orders cannot be quoted" on the dropship catalogue (ds_quote_readiness, below).
--   · routes_ready  → Shipping. Routes, rate cards and duty are shown in Shipping › Shipping rates by destination and method
--                     (ship_route_coverage, below), not per product. This also removes the duplicate: the same route issue was
--                     emitted inside `checks` (warn) and again in `warnings`.
-- The publish-gate trigger (213 §4) and publish_dropship_product call this function, so they cannot disagree with it.
-- Shape unchanged: { ok, ready, blockers[], warnings[], checks[{key, ok, label}] } — callers (gate trigger, publish,
-- unarchive (295), private-pool auto-publish (298), staff pages) read only these keys.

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
  v_unreviewed integer := 0;
  v_copied integer := 0;
  v_has_price boolean;
  v_content_ok boolean;
  v_phys_ok boolean;
  v_blockers jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_rec record;
begin
  if auth.uid() is not null and not (is_staff() and in_division(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_prod from public.dropship_products where id = p_product_id;
  if v_prod.id is null then
    return jsonb_build_object('ok', false, 'ready', false, 'blockers', jsonb_build_array('Product not found'));
  end if;

  for v_rec in
    select dv.supplier_product_id,
           sp.id as sp_exists,
           coalesce(s.verified and s.archived_at is null, false) as sup_verified,
           im.needs_data,
           im.hs_code,
           (public.ds_hs_attestation(dv.id) ->> 'state') as hs_state
      from public.dropship_variants dv
      join public.item_master im on im.id = dv.item_id
      left join public.supplier_products sp on sp.id = dv.supplier_product_id
      left join public.suppliers s on s.id = sp.supplier_id
     where dv.product_id = p_product_id
  loop
    v_var_count := v_var_count + 1;
    if v_rec.needs_data then v_missing_data_count := v_missing_data_count + 1; end if;
    if v_rec.hs_code is null or coalesce(v_rec.hs_state, 'needed') not in ('confirmed', 'inherited') then
      v_unverified_hs_count := v_unverified_hs_count + 1;
    end if;
    if v_prod.source_type = 'partner_supplier' and v_rec.supplier_product_id is null then
      v_missing_supplier_count := v_missing_supplier_count + 1;
    elsif v_rec.supplier_product_id is not null and (v_rec.sp_exists is null or not v_rec.sup_verified) then
      v_unverified_supplier_count := v_unverified_supplier_count + 1;
    end if;
  end loop;

  -- 1. content and images (and a variant)
  v_img_count := coalesce(array_length(v_prod.images, 1), 0);
  if btrim(coalesce(v_prod.title, '')) = '' then v_blockers := v_blockers || jsonb_build_array('Title is empty'); end if;
  if btrim(coalesce(v_prod.description, '')) = '' then v_blockers := v_blockers || jsonb_build_array('Description is empty'); end if;
  if v_img_count < 1 then v_blockers := v_blockers || jsonb_build_array('Add at least 1 product image'); end if;
  if v_var_count = 0 then v_blockers := v_blockers || jsonb_build_array('Add at least 1 product variant'); end if;
  v_content_ok := btrim(coalesce(v_prod.title, '')) <> '' and btrim(coalesce(v_prod.description, '')) <> '' and v_img_count >= 1 and v_var_count > 0;

  -- 2. images copied from Sourcing reviewed for supplier branding (292)
  select count(*) filter (where ic.needs_brand_review), count(*) into v_unreviewed, v_copied
    from public.dropship_image_copies ic
   where ic.product_id = p_product_id and ic.removed_at is null and ic.public_url = any(coalesce(v_prod.images, '{}'::text[]));
  if v_unreviewed > 0 then v_blockers := v_blockers || jsonb_build_array('Auto-copied image not yet reviewed for supplier branding'); end if;

  -- 3. supplier verified in Sourcing
  if v_missing_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier missing in Sourcing');
  elsif v_unverified_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier is not verified in Sourcing');
  end if;

  -- 4. weight, box size, origin (and a price from somewhere)
  if v_missing_data_count > 0 then v_blockers := v_blockers || jsonb_build_array('Weight, box size, or country of origin missing'); end if;
  v_has_price := v_prod.product_price_cents is not null
              or exists (select 1 from public.dropship_price_tiers t where t.product_id = p_product_id)
              or exists (select 1 from public.dropship_routes r where r.product_id = p_product_id and r.is_active);
  if not v_has_price then v_blockers := v_blockers || jsonb_build_array('Set a product price'); end if;
  v_phys_ok := v_var_count > 0 and v_missing_data_count = 0 and v_has_price;

  -- 5. HS code checked against the tariff
  if v_unverified_hs_count > 0 then v_blockers := v_blockers || jsonb_build_array('HS code not checked'); end if;

  -- not a check: flagged images are a note for the reviewer
  if coalesce(array_length(v_prod.flagged_images, 1), 0) > 0 then
    v_warnings := v_warnings || jsonb_build_array(format('%s %s flagged', array_length(v_prod.flagged_images, 1),
      case when array_length(v_prod.flagged_images, 1) = 1 then 'image' else 'images' end));
  end if;

  return jsonb_build_object(
    'ok', true,
    'ready', (jsonb_array_length(v_blockers) = 0),
    'blockers', v_blockers,
    'warnings', v_warnings,
    'checks', jsonb_build_array(
      jsonb_build_object('key', 'content_images', 'ok', v_content_ok, 'label', case
        when v_content_ok then format('Title, description, %s %s', v_img_count, case when v_img_count = 1 then 'image' else 'images' end)
        when v_var_count = 0 and v_img_count >= 1 then 'Add at least 1 product variant'
        when v_img_count < 1 then 'Title, description, at least 1 image required'
        else 'Title and description required' end),
      jsonb_build_object('key', 'brand_review', 'ok', v_unreviewed = 0, 'label', case
        when v_unreviewed > 0 then 'Auto-copied image not yet reviewed for supplier branding'
        when v_copied > 0 then 'Copied images reviewed for supplier branding'
        else 'No copied images to review' end),
      jsonb_build_object('key', 'supplier_verified', 'ok', v_var_count > 0 and v_missing_supplier_count = 0 and v_unverified_supplier_count = 0, 'label', case
        when v_missing_supplier_count > 0 then 'Supplier not linked in Sourcing'
        when v_unverified_supplier_count > 0 then 'Supplier not verified in Sourcing'
        else 'Supplier verified in Sourcing' end),
      jsonb_build_object('key', 'physical_data', 'ok', v_phys_ok, 'label', case
        when v_phys_ok then 'Weight, box size, origin'
        when v_var_count > 0 and v_missing_data_count = 0 and not v_has_price then 'Set a product price'
        else 'Weight, box size, or origin missing' end),
      jsonb_build_object('key', 'hs_verified', 'ok', v_var_count > 0 and v_unverified_hs_count = 0, 'label', case
        when v_var_count > 0 and v_unverified_hs_count = 0 then 'HS code checked against the tariff'
        else 'HS code not checked' end)));
end $function$;

-- staff: can orders be quoted right now? (a published product with no active fee version can't be ordered —
-- get_dropship_order_quote refuses with NO_FEE_VERSION; this says so on the dropship catalogue instead of at checkout)
create or replace function public.ds_quote_readiness()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fee boolean;
begin
  if not (auth.role() = 'service_role' or (auth.uid() is not null and public.is_staff() and not public.distributor_restricted())) then
    raise exception 'FORBIDDEN';
  end if;
  v_fee := exists (select 1 from public.fee_versions where status = 'active');
  return jsonb_build_object(
    'fee_version_active', v_fee,
    'can_quote', v_fee,
    'active_products', (select count(*) from public.dropship_products where status = 'active'),
    'pending_fee_versions', (select count(*) from public.fee_versions where status = 'pending_approval'));
end $$;
revoke all on function public.ds_quote_readiness() from public, anon;
grant execute on function public.ds_quote_readiness() to authenticated, service_role;

-- Shipping › Shipping rates: route coverage by destination and method (not per product) — how many products have an
-- active route there, whether an active rate card prices it, and whether a duty entry exists for duties-paid routes.
create or replace function public.ship_route_coverage()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not (auth.role() = 'service_role' or (auth.uid() is not null and public.is_staff() and not public.distributor_restricted())) then
    raise exception 'FORBIDDEN';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'country', x.destination_country, 'method', x.shipping_method,
             'products', x.products, 'live_products', x.live_products, 'ddp_routes', x.ddp_routes,
             'rate_card', exists (select 1 from public.shipping_rate_cards rc where rc.active and rc.country = x.destination_country and rc.method = x.shipping_method),
             'duty_entry', exists (select 1 from public.duty_rate_entries e join public.duty_rate_versions v on v.id = e.version_id
                                    where v.status = 'active' and e.country = x.destination_country))
           order by x.destination_country, x.shipping_method)
      from (select r.destination_country, r.shipping_method, count(distinct r.product_id) products,
                   count(distinct r.product_id) filter (where p.status = 'active') live_products,
                   count(*) filter (where r.incoterm = 'DDP') ddp_routes
              from public.dropship_routes r join public.dropship_products p on p.id = r.product_id
             where r.is_active and p.status <> 'archived'
             group by r.destination_country, r.shipping_method) x), '[]'::jsonb);
end $$;
revoke all on function public.ship_route_coverage() from public, anon;
grant execute on function public.ship_route_coverage() to authenticated, service_role;
