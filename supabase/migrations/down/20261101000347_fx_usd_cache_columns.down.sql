-- down 347: remove the derived USD columns and their trigger (run 348/349 downs first)
drop trigger if exists trg_products_usd_cache on public.products;
drop trigger if exists trg_price_tiers_usd_cache on public.price_tiers;
drop function if exists public.fx_fill_usd_cache();
drop function if exists public.fx_usd_cache_value(bigint, text);
alter table public.products drop column if exists min_price_usd_cents;
alter table public.price_tiers drop column if exists unit_price_usd_cents;
delete from public.site_settings where key = 'fx.usd_cache_rate_id';
