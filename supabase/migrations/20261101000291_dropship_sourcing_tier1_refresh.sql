-- Dropship ← Sourcing auto-fill, Tier 1 refresh (5 Dec 2026). Additive: 2 helper functions + 1 trigger on products.
-- Physical facts live in the shared item_master row (used by quotes, customs, billed weight, the publish checklist). It
-- was filled ONCE, when the Sourcing item was created; later corrections to the Sourcing free text never reached it.
-- Now, when a Sourcing item's net_weight / colour_box_mm / product_size_mm / origin_country / category_id changes:
--  a) item_master (the item's own row, and the rows of dropship variants linked to it) is refreshed with the STRICT
--     readers below. Shipping box = the retail (colour) box; the bare product size only when there is no colour box.
--  b) A value that can't be read (or is blank) never blanks what is there — the current value stays (plan decision E).
--  c) The legacy mirror columns on dropship_products (weight_g, dimensions_cm, origin_country) follow item_master.
--  d) dropship_products.category follows the Sourcing category, resolved by category_id (never by name, never a default).
-- Existing safety nets still apply: an item_master change unticks "HS checked" if the HS code changes
-- (guard_item_master) and flags ACTIVE dropship listings "needs review" (flag_dropship_review_on_item_master_change).
-- HS code, title, description, images, price, fee schedule and status are never touched here.
-- Down: supabase/migrations/down/20261101000291_dropship_sourcing_tier1_refresh.down.sql

-- Strict = the existing readers (parse_unambiguous_*) PLUS no silent rounding: a weight that is not a whole gram, or a
-- size that needs more than 2 decimals in cm, is unreadable (null).
create or replace function public.sourcing_strict_weight_g(p_raw text)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
  v_g integer := public.parse_unambiguous_weight_g(p_raw);
  v_m text[];
  v_exact numeric;
begin
  if v_g is null then return null; end if;
  v_m := regexp_match(btrim(p_raw), '^([0-9]+(?:\.[0-9]+)?)\s*(kg|g|千克|克)$', 'i');
  v_exact := v_m[1]::numeric * case when lower(v_m[2]) in ('kg', '千克') then 1000 else 1 end;
  if v_exact <> v_g then return null; end if;
  return v_g;
end $$;

create or replace function public.sourcing_strict_box_cm(p_raw text)
returns table (l_cm numeric, w_cm numeric, h_cm numeric)
language plpgsql
immutable
set search_path = public
as $$
declare
  v record;
  v_m text[];
  v_div numeric;
begin
  select * into v from public.parse_unambiguous_box_cm(p_raw);
  if v.l_cm is null then return; end if;
  v_m := regexp_match(btrim(p_raw),
    '^([0-9]+(?:\.[0-9]+)?)\s*[*xX×]\s*([0-9]+(?:\.[0-9]+)?)\s*[*xX×]\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|毫米|厘米)$', 'i');
  v_div := case when lower(v_m[4]) in ('mm', '毫米') then 10.0 else 1.0 end;
  if v_m[1]::numeric / v_div <> v.l_cm or v_m[2]::numeric / v_div <> v.w_cm or v_m[3]::numeric / v_div <> v.h_cm then
    return;  -- would need rounding
  end if;
  l_cm := v.l_cm; w_cm := v.w_cm; h_cm := v.h_cm;
  return next;
end $$;

create or replace function public.products_refresh_tier1()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_w integer;
  v_box record;
  v_oc char(2);
  v_items uuid[];
  v_saved_claims text;
begin
  -- the item's own row + every dropship variant linked to this Sourcing item
  select array_agg(distinct x) into v_items from (
    select new.item_id as x where new.item_id is not null
    union
    select dv.item_id from public.dropship_variants dv join public.supplier_products sp on sp.id = dv.supplier_product_id
     where sp.product_id = new.id and dv.item_id is not null) q;

  -- dropship rows belong to another division: clear the caller's claims strictly around these system updates (same
  -- pattern as flag_dropship_review_on_item_master_change), then restore them
  v_saved_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    if (new.net_weight, new.colour_box_mm, new.product_size_mm, new.origin_country)
         is distinct from (old.net_weight, old.colour_box_mm, old.product_size_mm, old.origin_country)
       and v_items is not null then
      v_w := public.sourcing_strict_weight_g(new.net_weight);
      if nullif(btrim(coalesce(new.colour_box_mm, '')), '') is not null then
        select * into v_box from public.sourcing_strict_box_cm(new.colour_box_mm);   -- unreadable colour box: no fallback
      else
        select * into v_box from public.sourcing_strict_box_cm(new.product_size_mm);
      end if;
      v_oc := case when upper(btrim(coalesce(new.origin_country, ''))) ~ '^[A-Z]{2}$' then upper(btrim(new.origin_country))::char(2) end;

      update public.item_master im
         set weight_g = coalesce(v_w, im.weight_g),
             box_l_cm = case when v_box.l_cm is not null then v_box.l_cm else im.box_l_cm end,
             box_w_cm = case when v_box.l_cm is not null then v_box.w_cm else im.box_w_cm end,
             box_h_cm = case when v_box.l_cm is not null then v_box.h_cm else im.box_h_cm end,
             origin_country = coalesce(v_oc, im.origin_country)
       where im.id = any(v_items)
         and (im.weight_g is distinct from coalesce(v_w, im.weight_g)
              or (v_box.l_cm is not null and (im.box_l_cm, im.box_w_cm, im.box_h_cm) is distinct from (v_box.l_cm, v_box.w_cm, v_box.h_cm))
              or im.origin_country is distinct from coalesce(v_oc, im.origin_country));

      -- legacy mirror columns of the linked dropship products follow their first variant's item_master
      update public.dropship_products dp
         set weight_g = coalesce(im.weight_g, dp.weight_g),
             dimensions_cm = case when im.box_l_cm is not null and im.box_w_cm is not null and im.box_h_cm is not null
                                  then jsonb_build_object('l', im.box_l_cm, 'w', im.box_w_cm, 'h', im.box_h_cm)
                                  else dp.dimensions_cm end,
             origin_country = coalesce(im.origin_country, dp.origin_country),
             updated_at = now()
        from public.dropship_variants dv
        join public.supplier_products sp on sp.id = dv.supplier_product_id
        join public.item_master im on im.id = dv.item_id
       where dv.product_id = dp.id and sp.product_id = new.id
         and dv.id = (select d2.id from public.dropship_variants d2 where d2.product_id = dp.id order by d2.sort, d2.id limit 1);
    end if;

    if new.category_id is distinct from old.category_id then
      update public.dropship_products dp
         set category = (select c.name from public.categories c where c.id = new.category_id),
             updated_at = now()
       where exists (select 1 from public.dropship_variants dv join public.supplier_products sp on sp.id = dv.supplier_product_id
                      where dv.product_id = dp.id and sp.product_id = new.id);
    end if;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_saved_claims, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_saved_claims, ''), true);
  return new;
end $$;

-- internal: trigger + helpers only. Do NOT grant to authenticated (migration 278 baseline).
revoke all on function public.products_refresh_tier1() from public, anon, authenticated;
revoke all on function public.sourcing_strict_weight_g(text) from public, anon, authenticated;
revoke all on function public.sourcing_strict_box_cm(text) from public, anon, authenticated;
grant execute on function public.sourcing_strict_weight_g(text) to service_role;
grant execute on function public.sourcing_strict_box_cm(text) to service_role;

create trigger trg_products_refresh_tier1
  after update of net_weight, colour_box_mm, product_size_mm, origin_country, category_id on public.products
  for each row execute function public.products_refresh_tier1();
