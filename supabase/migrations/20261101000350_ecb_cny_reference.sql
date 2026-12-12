-- 350 · RMB entry → USD cache (4/4): the ECB feed records the CNY reference rate (owner spec §5–§6, 8 Dec 2026).
--
-- Diagnosis: job_fx_ecb fetches all 29 ECB currencies (CNY included) every weekday, but c6_fx_record only keeps DROPSHIP STORE
-- currencies (pricing rules / connected stores / existing dropship_fx_rates). The only store currency on live is AED, which the
-- ECB does not publish, so every run logged inserted 0 / skipped 29 — by design, not a fetch failure. And Admin › Currency reads
-- its reference card from fx_rates source = 'reference', which nothing ever wrote.
-- Fix: c6_fx_record also records CNY into fx_rates as source 'reference' when it changes. Reference only: current_fx_rate_id()
-- reads manual rows, so the feed can never overwrite or move the owner's fixed rate. The dropship store-currency behaviour is
-- unchanged. Body otherwise identical to live (8 Dec). Plus the warning threshold setting for Admin › Currency (default 2 %).

CREATE OR REPLACE FUNCTION public.c6_fx_record(p_rates jsonb, p_source text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r jsonb;
  v_cur text;
  v_rate numeric;
  v_prev numeric;
  v_ins int := 0;
  v_same int := 0;
  v_skip int := 0;
  v_cny numeric;
  v_cny_prev numeric;
  v_cny_ins boolean := false;
  v_src text := left(format('%s (%s)', coalesce(nullif(btrim(p_source), ''), 'European Central Bank reference rate'), coalesce(p_date, current_date)), 120);
begin
  if jsonb_typeof(p_rates) is distinct from 'array' or jsonb_array_length(p_rates) > 100 then raise exception 'INVALID_INPUT: rates'; end if;
  for r in select value from jsonb_array_elements(p_rates) loop
    v_cur := upper(btrim(coalesce(r ->> 'currency', '')));
    v_rate := nullif(r ->> 'rate_per_usd', '')::numeric;
    if v_cur !~ '^[A-Z]{3}$' or v_cur = 'USD' or v_rate is null or v_rate <= 0 or v_rate > 1000000 then v_skip := v_skip + 1; continue; end if;
    -- only currencies Octopus prices in (a store currency, or one staff already keep a rate for)
    if not (exists (select 1 from public.dropship_pricing_rules p where p.store_currency = v_cur)
            or exists (select 1 from public.store_connections c where c.shop_currency = v_cur and c.status <> 'disconnected')
            or exists (select 1 from public.dropship_fx_rates f where f.currency = v_cur)) then v_skip := v_skip + 1; continue; end if;
    select f.rate_per_usd into v_prev from public.dropship_fx_rates f where f.currency = v_cur and f.effective_from <= now() order by f.effective_from desc, f.created_at desc limit 1;
    if v_prev is not null and round(v_prev, 6) = round(v_rate, 6) then v_same := v_same + 1; continue; end if;
    insert into public.dropship_fx_rates (currency, rate_per_usd, source_name, effective_from) values (v_cur, round(v_rate, 6), v_src, now());
    insert into public.dropship_sync_log (org_id, kind, change_text, result_text)
    select distinct p.org_id, 'fx', 'Exchange rate updated', left(format('1 USD = %s %s (%s)', trim_scale(round(v_rate, 6)), v_cur, v_src), 500)
      from public.dropship_pricing_rules p where p.store_currency = v_cur;
    v_ins := v_ins + 1;
  end loop;
  -- 350: the CNY reference rate for Admin › Currency's comparison card and warning. fx_rates source 'reference' only —
  -- current_fx_rate_id() reads manual rows, so this can never become the pricing rate or move a catalogue price.
  select nullif(x ->> 'rate_per_usd', '')::numeric into v_cny from jsonb_array_elements(p_rates) x where upper(btrim(coalesce(x ->> 'currency', ''))) = 'CNY' limit 1;
  if v_cny > 0 and v_cny < 1000 then
    select f.rate into v_cny_prev from public.fx_rates f where f.source = 'reference' order by f.effective_from desc, f.created_at desc limit 1;
    if v_cny_prev is null or round(v_cny_prev, 6) <> round(v_cny, 6) then
      insert into public.fx_rates (base, quote, rate, source, note, effective_from) values ('USD', 'CNY', round(v_cny, 6), 'reference', v_src, now());
      v_cny_ins := true;
    end if;
  end if;
  insert into public.integration_logs (integration_code, direction, status, summary)
  values ('fx-ecb', 'in', 200, left(format('fx-ecb %s: %s new rate(s), %s unchanged, %s not used; CNY reference %s', coalesce(p_date, current_date), v_ins, v_same, v_skip, case when v_cny_ins then 'recorded ' || trim_scale(round(v_cny, 6)) when v_cny is null then 'not in feed' else 'unchanged' end), 300));
  perform write_audit('ds_fx.feed_recorded', 'dropship_fx_rates', coalesce(p_date, current_date)::text, jsonb_build_object('inserted', v_ins, 'unchanged', v_same, 'skipped', v_skip, 'source', v_src, 'cny_reference', v_cny, 'cny_reference_recorded', v_cny_ins));
  return jsonb_build_object('inserted', v_ins, 'unchanged', v_same, 'skipped', v_skip, 'cny_reference', v_cny, 'cny_reference_recorded', v_cny_ins);
end $function$;

insert into public.site_settings (key, value, description, is_public)
values ('fx.reference_warn_pct', '2'::jsonb, 'Admin › Currency: warn when the manual CNY rate differs from the ECB reference by more than this many percent.', false)
on conflict (key) do nothing;
