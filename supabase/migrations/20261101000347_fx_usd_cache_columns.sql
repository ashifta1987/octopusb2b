-- 347 · RMB entry → USD cache (1/4): derived USD columns on products and price_tiers (owner spec, 8 Dec 2026).
-- PRICING-V2 NOTE: 341 and 342 are taken on main; 343–346 are left for the pricing-v2 stream; this stream uses 347–350.
--
-- China sourcing staff may store a listing in CNY (products.currency / price_tiers.currency already allow USD or CNY).
-- The CNY amount stays the source of truth. These two columns are a DERIVED copy in USD, kept current by a trigger:
--   products.min_price_usd_cents    = convert_amount(min_price_cents,   currency, 'USD', current_fx_rate_id())
--   price_tiers.unit_price_usd_cents = convert_amount(unit_price_cents, currency, 'USD', current_fx_rate_id())
-- A USD row copies the amount through unchanged. Rounding is convert_amount → round_minor (no rounding anywhere else).
-- The trigger overwrites whatever a caller sends, on every insert and update, so the columns cannot be set by any client
-- (a column-level revoke would not hold against the existing table-level write grants; the trigger is the guarantee).
-- A CNY write with no manual rate fails with a readable FX_RATE_MISSING instead of a bare error.
-- Rate changes recompute these columns in 348. Additive: two nullable columns, one trigger function, a settings marker.

alter table public.products    add column if not exists min_price_usd_cents   bigint;
alter table public.price_tiers add column if not exists unit_price_usd_cents  bigint;

comment on column public.products.min_price_usd_cents is
  'DERIVED (migration 347): min_price_cents in USD at the rate in force. Written only by trg_products_usd_cache; recomputed on every rate change (348). Never edit.';
comment on column public.price_tiers.unit_price_usd_cents is
  'DERIVED (migration 347): unit_price_cents in USD at the rate in force. Written only by trg_price_tiers_usd_cache; recomputed on every rate change (348). Never edit.';

-- the USD value of one stored amount, with the readable error the entry screens show
create or replace function public.fx_usd_cache_value(p_amount bigint, p_currency text)
returns bigint
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare v_rate uuid;
begin
  if p_amount is null then return null; end if;
  if upper(coalesce(p_currency, 'USD')) = 'USD' then return p_amount; end if;
  v_rate := current_fx_rate_id();
  if v_rate is null then
    raise exception 'FX_RATE_MISSING: No CNY rate is set. An admin must set the rate in Admin › Currency before prices can be saved in RMB.';
  end if;
  return convert_amount(p_amount, upper(p_currency), 'USD', v_rate);
end $function$;

create or replace function public.fx_fill_usd_cache()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_table_name = 'products' then
    new.min_price_usd_cents := fx_usd_cache_value(new.min_price_cents::bigint, new.currency::text);
  else
    new.unit_price_usd_cents := fx_usd_cache_value(new.unit_price_cents::bigint, new.currency::text);
  end if;
  return new;
end $function$;

drop trigger if exists trg_products_usd_cache on public.products;
create trigger trg_products_usd_cache before insert or update on public.products
  for each row execute function public.fx_fill_usd_cache();
drop trigger if exists trg_price_tiers_usd_cache on public.price_tiers;
create trigger trg_price_tiers_usd_cache before insert or update on public.price_tiers
  for each row execute function public.fx_fill_usd_cache();

-- products is read through column-level SELECT grants (migration 195 hides some columns), so the new derived column must be
-- granted explicitly: it is what every buyer-facing catalogue read now selects. Read only; writes are overwritten by the trigger.
grant select (min_price_usd_cents) on public.products to anon, authenticated;

revoke all on function public.fx_fill_usd_cache() from public, anon, authenticated;
revoke all on function public.fx_usd_cache_value(bigint, text) from public, anon;
grant execute on function public.fx_usd_cache_value(bigint, text) to authenticated, service_role;

-- backfill: every row once, through the trigger above. trg_products_updated is paused for the backfill only, so filling a
-- derived column does not stamp a new updated_at on every product (it is re-enabled in the same transaction).
alter table public.products disable trigger trg_products_updated;
update public.products set min_price_usd_cents = null;
alter table public.products enable trigger trg_products_updated;
update public.price_tiers set unit_price_usd_cents = null;

-- which rate the cached columns were last computed at (348 compares it with current_fx_rate_id())
insert into public.site_settings (key, value, description, is_public)
values ('fx.usd_cache_rate_id', coalesce(to_jsonb(public.current_fx_rate_id()::text), 'null'::jsonb),
        'Internal (migration 347/348): the fx_rates id the cached USD price columns were last computed at.', false)
on conflict (key) do update set value = excluded.value, description = excluded.description, is_public = false, updated_at = now();
