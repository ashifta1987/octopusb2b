-- down 349: remove the listing currency lock, the one-currency rule and listing_change_currency; restore recompute_sell_prices
-- and import_product_row as they were on live (8 Dec 2026)
drop trigger if exists trg_products_currency_lock on public.products;
drop trigger if exists trg_price_tiers_currency_lock on public.price_tiers;
drop trigger if exists trg_price_tiers_one_currency on public.price_tiers;
drop function if exists public.guard_listing_currency();
drop function if exists public.guard_tier_currency();
drop function if exists public.listing_change_currency(uuid, text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.recompute_sell_prices(p_product uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_mode text; v_markup numeric; v_default numeric; v_sup uuid; n int := 0; v_cur text;
begin
  select sell_price_mode, markup_pct into v_mode, v_markup from products where id = p_product;
  if v_mode is null or v_mode = 'manual' then return 0; end if;
  select coalesce((value #>> '{}')::numeric, 25) into v_default from site_settings where key = 'pricing.default_markup_pct';
  v_markup := coalesce(v_markup, v_default, 25);
  select supplier_id into v_sup from supplier_products where product_id = p_product order by is_preferred desc, created_at limit 1;
  if v_sup is null then return 0; end if;
  delete from price_tiers where product_id = p_product;
  for v_cur in select distinct currency from supplier_product_prices where product_id = p_product and supplier_id = v_sup and not is_superseded loop
    insert into price_tiers(product_id, min_qty, unit_price_cents, currency)
    select p_product, moq_tier_min, ceil(min(price_minor) * (1 + v_markup / 100.0) / 100.0)::bigint, v_cur
      from supplier_product_prices
     where product_id = p_product and supplier_id = v_sup and not is_superseded and currency = v_cur
       and (valid_to is null or valid_to >= current_date - 365)
     group by moq_tier_min;
    get diagnostics n = row_count;
  end loop;
  update products p set
    min_price_cents = (select min(unit_price_cents) from price_tiers t where t.product_id = p_product),
    moq = coalesce((select min(min_qty) from price_tiers t where t.product_id = p_product), p.moq),
    currency = coalesce((select currency from price_tiers t where t.product_id = p_product limit 1), p.currency)
   where id = p_product;
  insert into product_costs(product_id, supplier_cost_cents)
    select p_product, ceil(min(price_minor) / 100.0)::bigint from supplier_product_prices
     where product_id = p_product and supplier_id = v_sup and not is_superseded
    having count(*) > 0
  on conflict (product_id) do update set supplier_cost_cents = excluded.supplier_cost_cents;
  return n;
end $function$;
CREATE OR REPLACE FUNCTION public.import_product_row(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_item_id uuid;
  v_img jsonb;
  v_cur text := coalesce(p->>'currency', 'USD');
  v_min bigint;
  v_sup uuid := (p->>'supplier_id')::uuid;
  v_hs text := nullif(btrim(coalesce(p->>'hs_code', '')), '');
  v_oc text := nullif(upper(btrim(coalesce(p->>'origin_country', ''))), '');
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif auth.uid() is null then
    raise exception 'FORBIDDEN';
  elsif (p->>'mode') = 'update' then
    if not product_editable((p->>'product_id')::uuid) then
      raise exception 'NOT_EDITABLE: You cannot edit this product.';
    end if;
  elsif not (
    can('products', 'create')
    and (is_admin() or not has_role('distributor') or is_my_supplier(v_sup))
    and coalesce((select product_upload from supplier_switches where supplier_id = v_sup), true)
  ) then
    raise exception 'new row violates row-level security policy for table "products"' using errcode = '42501';
  end if;

  select min((t->>'unit_price_cents')::bigint) into v_min
    from jsonb_array_elements(coalesce(p->'tiers', '[]')) t;

  if (p->>'mode') = 'update' then
    update public.products
       set title = p->>'title',
           category_id = nullif(p->>'category_id', '')::uuid,
           unit = coalesce(p->>'unit', 'pcs'),
           moq = coalesce((p->>'moq')::int, 1),
           lead_time_days = (p->>'lead_time_days')::int,
           incoterm = p->>'incoterm',
           origin_country = v_oc,
           currency = v_cur,
           octopus_dropship = coalesce((p->>'octopus_dropship')::boolean, false),
           ready_to_ship = coalesce((p->>'ready_to_ship')::boolean, false),
           description = p->>'description',
           min_price_cents = v_min
     where id = (p->>'product_id')::uuid
       and supplier_id = v_sup
     returning id, item_id into v_id, v_item_id;

    if v_id is null then
      raise exception 'NOT_EDITABLE: You cannot edit this product.';
    end if;

    -- Write HS code (sheet source, hs_verified NOT auto-set) and origin_country to item_master
    if v_hs is not null or v_oc is not null then
      update public.item_master
         set hs_code = coalesce(v_hs, hs_code),
             hs_code_source = case
               when v_hs is not null and v_hs is distinct from hs_code then 'sheet'
               else hs_code_source
             end,
             origin_country = case
               when v_oc ~ '^[A-Z]{2}$' then v_oc::char(2)
               else origin_country
             end
       where id = v_item_id;
    end if;
  else
    insert into public.products (
      external_id, slug, title, description, supplier_id, category_id, status, unit, moq, lead_time_days, incoterm,
      origin_country, hs_code, hs_code_source, octopus_dropship, ready_to_ship, currency, min_price_cents, created_by, seo_title
    ) values (
      p->>'sku',
      p->>'slug',
      p->>'title',
      p->>'description',
      v_sup,
      nullif(p->>'category_id', '')::uuid,
      'draft',
      coalesce(p->>'unit', 'pcs'),
      coalesce((p->>'moq')::int, 1),
      (p->>'lead_time_days')::int,
      p->>'incoterm',
      v_oc,
      v_hs,
      case when v_hs is not null then 'sheet' end,
      coalesce((p->>'octopus_dropship')::boolean, false),
      coalesce((p->>'ready_to_ship')::boolean, false),
      v_cur,
      v_min,
      auth.uid(),
      left((p->>'title') || ' | Wholesale', 60)
    )
    returning id into v_id;
  end if;

  delete from public.price_tiers where product_id = v_id;
  insert into public.price_tiers (product_id, min_qty, unit_price_cents, currency)
  select v_id, (t->>'min_qty')::int, (t->>'unit_price_cents')::bigint, v_cur
    from jsonb_array_elements(coalesce(p->'tiers', '[]')) t;

  for v_img in select * from jsonb_array_elements(coalesce(p->'images', '[]')) loop
    delete from public.product_media
     where product_id = v_id
       and (sort = (v_img->>'position')::int or sha256 = v_img->>'sha256');
    insert into public.product_media (product_id, url, kind, sort, storage_path, source_file_name, sha256)
    values (
      v_id,
      v_img->>'url',
      'image',
      (v_img->>'position')::int,
      v_img->>'storage_path',
      v_img->>'source_file_name',
      v_img->>'sha256'
    );
  end loop;

  update public.products
     set image_url = (select url from public.product_media where product_id = v_id order by sort limit 1)
   where id = v_id;

  return v_id;
end $function$;
