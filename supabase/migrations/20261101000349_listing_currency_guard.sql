-- 349 · RMB entry → USD cache (3/4): a listing's currency is locked; changing it is an explicit, audited staff action
-- (owner spec §1 and §3, 8 Dec 2026).
--
-- Why: products and price_tiers had no currency lock. Flipping currency after creation leaves the stored number unchanged,
-- so a $5.77 item silently becomes ¥5.77 (~$0.81).
-- 1. guard_listing_currency — BEFORE UPDATE OF currency on products and price_tiers: CURRENCY_LOCKED, unless the transaction-local
--    flag octopus.listing_currency_change = 'on' is set, which only listing_change_currency() does. A product with no stored
--    price yet (min_price_cents null, e.g. a fresh autosaved draft) may still choose its currency. A separate function on
--    purpose: guard_currency_immutable and the 11 financial tables it protects are untouched.
-- 2. guard_tier_currency — a price tier must use its listing's currency (MIXED_CURRENCY). One currency per product.
-- 3. listing_change_currency(product, to, mode, tiers, note) — the only way to change a listing's currency. Staff with
--    products edit + (admin or approve), plus 2FA step-up. Audited ('listing.currency_changed', before and after amounts).
--      mode 'reconvert': CNY → USD only, every stored amount through convert_amount at the rate in force. USD → CNY is refused:
--                        a USD listing is never converted into CNY for storage.
--      mode 'replace'  : the amounts are replaced by source figures in the target currency (tiers [{min_qty, unit_price_cents}]),
--                        e.g. restoring a factory's RMB quote. Nothing is converted. Refused while supplier costs drive the
--                        listing's prices (markup mode with live supplier prices).
-- 4. recompute_sell_prices (markup mode) no longer writes tiers in several currencies or flips the product currency: supplier
--    prices in more than one currency → MIXED_CURRENCY; in a different currency from the listing → CURRENCY_MISMATCH.
--    The price formula is unchanged.
-- 5. import_product_row (update mode) refuses a sheet row whose currency differs from the listing (CURRENCY_LOCKED) instead of
--    rewriting products.currency. Body otherwise identical to live (8 Dec).

create or replace function public.guard_listing_currency()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  -- the risk is reinterpreting a STORED price; a listing with no price yet (a fresh draft) may still choose its currency
  if new.currency is distinct from old.currency
     and (tg_table_name = 'price_tiers' or (to_jsonb(old) ->> 'min_price_cents') is not null)
     and coalesce(current_setting('octopus.listing_currency_change', true), '') <> 'on' then
    raise exception 'CURRENCY_LOCKED: A listing''s currency cannot be changed directly. Use the change-currency action, which converts or replaces the stored prices.';
  end if;
  return new;
end $function$;

drop trigger if exists trg_products_currency_lock on public.products;
create trigger trg_products_currency_lock before update of currency on public.products
  for each row execute function public.guard_listing_currency();
drop trigger if exists trg_price_tiers_currency_lock on public.price_tiers;
create trigger trg_price_tiers_currency_lock before update of currency on public.price_tiers
  for each row execute function public.guard_listing_currency();

create or replace function public.guard_tier_currency()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_cur text := (select currency::text from products where id = new.product_id);
begin
  if v_cur is not null and new.currency::text is distinct from v_cur then
    raise exception 'MIXED_CURRENCY: All price tiers must use the listing currency (%). This tier is in %.', v_cur, new.currency;
  end if;
  return new;
end $function$;

drop trigger if exists trg_price_tiers_one_currency on public.price_tiers;
create trigger trg_price_tiers_one_currency before insert or update on public.price_tiers
  for each row execute function public.guard_tier_currency();

revoke all on function public.guard_listing_currency() from public, anon, authenticated;
revoke all on function public.guard_tier_currency() from public, anon, authenticated;

create or replace function public.listing_change_currency(p_product uuid, p_to text, p_mode text, p_tiers jsonb default null, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_to text := upper(btrim(coalesce(p_to, '')));
  pr products;
  v_before jsonb;
  v_after jsonb;
  v_rate uuid := current_fx_rate_id();
  t jsonb;
  v_prev int := 0;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role' then
    perform require_step_up();
    if not (can('products', 'edit') and (is_admin() or can('products', 'approve'))) then raise exception 'FORBIDDEN'; end if;
  end if;
  if v_to not in ('USD', 'CNY') then raise exception 'INVALID_CURRENCY: Choose USD or CNY.'; end if;
  if p_mode not in ('reconvert', 'replace') then raise exception 'INVALID_MODE: Use reconvert or replace.'; end if;
  select * into pr from products where id = p_product for update;
  if pr.id is null then raise exception 'NOT_FOUND: Listing not found.'; end if;
  -- replacing prices only makes sense when supplier costs are not driving them (markup mode with live supplier prices would
  -- rewrite the tiers on the next recompute)
  if p_mode = 'replace' and coalesce(pr.sell_price_mode, 'manual') = 'markup' and exists (
       select 1 from supplier_product_prices s where s.product_id = p_product and not s.is_superseded
          and (s.valid_to is null or s.valid_to >= current_date - 365)) then
    raise exception 'MARKUP_MODE: This listing''s prices are calculated from supplier costs. Switch it to manual pricing first.';
  end if;

  v_before := jsonb_build_object('currency', pr.currency, 'min_price_cents', pr.min_price_cents,
    'tiers', coalesce((select jsonb_agg(jsonb_build_object('min_qty', x.min_qty, 'unit_price_cents', x.unit_price_cents, 'currency', x.currency) order by x.min_qty)
                         from price_tiers x where x.product_id = p_product), '[]'::jsonb));

  perform set_config('octopus.listing_currency_change', 'on', true);
  if p_mode = 'reconvert' then
    if pr.currency::text = v_to then raise exception 'NO_CHANGE: The listing is already in %.', v_to; end if;
    if not (pr.currency::text = 'CNY' and v_to = 'USD') then
      raise exception 'CONVERSION_NOT_ALLOWED: Only CNY → USD can be converted. To store a listing in CNY, enter the RMB prices (replace).';
    end if;
    if v_rate is null then raise exception 'FX_RATE_MISSING: No CNY rate is set. An admin must set the rate in Admin › Currency.'; end if;
    update products set currency = 'USD', min_price_cents = convert_amount(min_price_cents::bigint, 'CNY', 'USD', v_rate) where id = p_product;
    update price_tiers set currency = 'USD', unit_price_cents = convert_amount(unit_price_cents::bigint, 'CNY', 'USD', v_rate) where product_id = p_product;
  else
    if jsonb_typeof(p_tiers) is distinct from 'array' or jsonb_array_length(p_tiers) = 0 or jsonb_array_length(p_tiers) > 20 then
      raise exception 'INVALID_INPUT: Give 1 to 20 price tiers.';
    end if;
    for t in select value from jsonb_array_elements(p_tiers) order by (value ->> 'min_qty')::int loop
      if coalesce((t ->> 'min_qty')::int, 0) < 1 or coalesce((t ->> 'unit_price_cents')::bigint, 0) < 1 then
        raise exception 'INVALID_INPUT: Each tier needs a quantity of at least 1 and a price above 0.';
      end if;
      if (t ->> 'min_qty')::int <= v_prev then raise exception 'INVALID_INPUT: Tier quantities must go up from tier to tier.'; end if;
      v_prev := (t ->> 'min_qty')::int;
    end loop;
    update products set currency = v_to,
           min_price_cents = (select min((x ->> 'unit_price_cents')::bigint) from jsonb_array_elements(p_tiers) x)
     where id = p_product;
    delete from price_tiers where product_id = p_product;
    insert into price_tiers (product_id, min_qty, unit_price_cents, currency)
    select p_product, (x ->> 'min_qty')::int, (x ->> 'unit_price_cents')::bigint, v_to from jsonb_array_elements(p_tiers) x;
  end if;
  perform set_config('octopus.listing_currency_change', 'off', true);

  select * into pr from products where id = p_product;
  v_after := jsonb_build_object('currency', pr.currency, 'min_price_cents', pr.min_price_cents, 'min_price_usd_cents', pr.min_price_usd_cents,
    'tiers', coalesce((select jsonb_agg(jsonb_build_object('min_qty', x.min_qty, 'unit_price_cents', x.unit_price_cents, 'currency', x.currency, 'unit_price_usd_cents', x.unit_price_usd_cents) order by x.min_qty)
                         from price_tiers x where x.product_id = p_product), '[]'::jsonb));
  perform write_audit('listing.currency_changed', 'products', p_product::text,
    jsonb_build_object('mode', p_mode, 'to', v_to, 'fx_rate_id', v_rate, 'note', p_note, 'before', v_before, 'after', v_after));
  return v_after;
end $function$;

revoke all on function public.listing_change_currency(uuid, text, text, jsonb, text) from public, anon;
grant execute on function public.listing_change_currency(uuid, text, text, jsonb, text) to authenticated, service_role;

create or replace function public.recompute_sell_prices(p_product uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_mode text; v_markup numeric; v_default numeric; v_sup uuid; n int := 0; v_pcur text; v_curs text[];
begin
  select sell_price_mode, markup_pct, currency into v_mode, v_markup, v_pcur from products where id = p_product;
  if v_mode is null or v_mode = 'manual' then return 0; end if;
  select coalesce((value #>> '{}')::numeric, 25) into v_default from site_settings where key = 'pricing.default_markup_pct';
  v_markup := coalesce(v_markup, v_default, 25);
  select supplier_id into v_sup from supplier_products where product_id = p_product order by is_preferred desc, created_at limit 1;
  if v_sup is null then return 0; end if;
  -- 349: one currency per listing — no tiers in several currencies, no silent currency flip
  select array_agg(distinct currency::text) into v_curs from supplier_product_prices
   where product_id = p_product and supplier_id = v_sup and not is_superseded and (valid_to is null or valid_to >= current_date - 365);
  if coalesce(array_length(v_curs, 1), 0) > 1 then
    raise exception 'MIXED_CURRENCY: The preferred supplier has prices in more than one currency (%). Keep one currency per listing.', array_to_string(v_curs, ', ');
  end if;
  if coalesce(array_length(v_curs, 1), 0) = 1 and v_curs[1] <> v_pcur then
    raise exception 'CURRENCY_MISMATCH: Supplier prices are in % but this listing is stored in %. Change the listing currency first, or enter the supplier prices in %.', v_curs[1], v_pcur, v_pcur;
  end if;
  delete from price_tiers where product_id = p_product;
  insert into price_tiers(product_id, min_qty, unit_price_cents, currency)
  select p_product, moq_tier_min, ceil(min(price_minor) * (1 + v_markup / 100.0) / 100.0)::bigint, v_pcur
    from supplier_product_prices
   where product_id = p_product and supplier_id = v_sup and not is_superseded and currency = v_pcur
     and (valid_to is null or valid_to >= current_date - 365)
   group by moq_tier_min;
  get diagnostics n = row_count;
  update products p set
    min_price_cents = (select min(unit_price_cents) from price_tiers t where t.product_id = p_product),
    moq = coalesce((select min(min_qty) from price_tiers t where t.product_id = p_product), p.moq)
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
    -- 349: a listing's currency is locked (guard_listing_currency); a sheet in another currency must go through the
    -- explicit currency-change action, never a silent flip that reinterprets the stored numbers
    if exists (select 1 from public.products x where x.id = (p->>'product_id')::uuid and x.currency::text <> v_cur) then
      raise exception 'CURRENCY_LOCKED: This listing is stored in %, but the sheet row is in %. Use the RMB price restore import (or change the listing currency) instead.',
        (select x.currency from public.products x where x.id = (p->>'product_id')::uuid), v_cur;
    end if;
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
