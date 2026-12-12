-- 348 · RMB entry → USD cache (2/4): a rate change recomputes the cached USD columns (owner spec §0c, 8 Dec 2026).
--
-- 1. fx_recompute_usd_cache(reason) — recomputes min_price_usd_cents / unit_price_usd_cents for every CNY row whose cached value
--    differs from the rate now in force (the 347 trigger does the arithmetic through convert_amount), moves the marker
--    site_settings 'fx.usd_cache_rate_id', and writes audit 'fx.usd_cache_recomputed' {old_rate, new_rate, products,
--    price_tiers, reason}. USD rows are never touched. Issued documents (orders, quotes, proforma invoices, pools, service
--    requests, ad campaigns) are never touched: they carry their own fx_rate_id.
-- 2. set_fx_rate — same guards and insert as before (require_step_up, is_admin, rate > 0); its audit now carries the old rate,
--    and when the new rate is effective immediately the recompute runs in the SAME transaction.
-- 3. job_fx_usd_cache — a future-dated rate becomes current when the clock passes effective_from, with no transaction to hang
--    the recompute on. pg_cron runs this every minute: when current_fx_rate_id() differs from the marker it recomputes.
--    Costs one indexed lookup per minute when nothing changed.
-- 4. fx_rate_change_preview(rate) — read-only impact for Admin › Currency before a rate is confirmed: CNY product and tier
--    counts, and old vs new USD for the highest-value CNY listings, with the same arithmetic as convert_amount (round_minor of
--    amount / rate), so the preview matches what the recompute will store. Admin only.

create or replace function public.fx_recompute_usd_cache(p_reason text default 'manual')
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_new uuid := current_fx_rate_id();
  v_old uuid := nullif(nullif((select value #>> '{}' from site_settings where key = 'fx.usd_cache_rate_id'), ''), 'null')::uuid;
  v_p int := 0;
  v_t int := 0;
begin
  if v_new is not null then
    -- touching the row re-runs trg_*_usd_cache, which recomputes through convert_amount at the rate now in force
    update products set min_price_usd_cents = null
     where currency = 'CNY' and min_price_usd_cents is distinct from fx_usd_cache_value(min_price_cents::bigint, 'CNY');
    get diagnostics v_p = row_count;
    update price_tiers set unit_price_usd_cents = null
     where currency = 'CNY' and unit_price_usd_cents is distinct from fx_usd_cache_value(unit_price_cents::bigint, 'CNY');
    get diagnostics v_t = row_count;
  end if;
  insert into site_settings (key, value, description, is_public)
  values ('fx.usd_cache_rate_id', coalesce(to_jsonb(v_new::text), 'null'::jsonb),
          'Internal (migration 347/348): the fx_rates id the cached USD price columns were last computed at.', false)
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform write_audit('fx.usd_cache_recomputed', 'fx_rates', coalesce(v_new::text, 'none'), jsonb_build_object(
    'reason', p_reason,
    'old_rate_id', v_old, 'old_rate', (select rate from fx_rates where id = v_old),
    'new_rate_id', v_new, 'new_rate', (select rate from fx_rates where id = v_new),
    'products', v_p, 'price_tiers', v_t));
  return jsonb_build_object('products', v_p, 'price_tiers', v_t, 'old_rate_id', v_old, 'new_rate_id', v_new);
end $function$;

revoke all on function public.fx_recompute_usd_cache(text) from public, anon, authenticated;
grant execute on function public.fx_recompute_usd_cache(text) to service_role;

create or replace function public.set_fx_rate(p_rate numeric, p_note text default null::text, p_effective_from timestamp with time zone default null::timestamp with time zone)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v uuid;
  v_old numeric := (select rate from fx_rates where id = current_fx_rate_id());
  v_from timestamptz := coalesce(p_effective_from, now());
begin
  perform require_step_up();
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_rate is null or p_rate <= 0 then raise exception 'INVALID_RATE'; end if;
  insert into fx_rates(rate, source, set_by, note, effective_from) values (p_rate, 'manual', auth.uid(), p_note, v_from) returning id into v;
  perform write_audit('fx.set_rate', 'fx_rates', v::text, jsonb_build_object('rate', p_rate, 'old_rate', v_old, 'effective_from', v_from));
  -- 348: an immediate rate refreshes the cached USD prices in this same transaction; a scheduled one is picked up by job_fx_usd_cache
  if v_from <= now() then perform fx_recompute_usd_cache('set_fx_rate'); end if;
  return v;
end $function$;

create or replace function public.job_fx_usd_cache()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if current_fx_rate_id()::text is distinct from nullif(nullif((select value #>> '{}' from site_settings where key = 'fx.usd_cache_rate_id'), ''), 'null') then
    perform fx_recompute_usd_cache('scheduled_rate');
  end if;
end $function$;

revoke all on function public.job_fx_usd_cache() from public, anon, authenticated;
grant execute on function public.job_fx_usd_cache() to service_role;

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-fx-usd-cache') then perform cron.unschedule('octopus-fx-usd-cache'); end if;
    perform cron.schedule('octopus-fx-usd-cache', '* * * * *', 'select public.job_fx_usd_cache()');
  end if;
end $$;

create or replace function public.fx_rate_change_preview(p_rate numeric, p_limit int default 10)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare v_limit int := least(greatest(coalesce(p_limit, 10), 1), 50);
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_rate is null or p_rate <= 0 then raise exception 'INVALID_RATE'; end if;
  return jsonb_build_object(
    'rate', p_rate,
    'products', (select count(*) from products where currency = 'CNY'),
    'price_tiers', (select count(*) from price_tiers where currency = 'CNY'),
    'top', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'min_price_cents', p.min_price_cents,
        'old_usd_cents', p.min_price_usd_cents,
        'new_usd_cents', round_minor(p.min_price_cents::numeric / p_rate, 'USD'))   -- = convert_amount CNY→USD arithmetic
        order by p.min_price_cents desc, p.id)
      from (select id, title, min_price_cents, min_price_usd_cents from products
             where currency = 'CNY' and min_price_cents is not null
             order by min_price_cents desc, id limit v_limit) p), '[]'::jsonb));
end $function$;

revoke all on function public.fx_rate_change_preview(numeric, int) from public, anon;
grant execute on function public.fx_rate_change_preview(numeric, int) to authenticated, service_role;
