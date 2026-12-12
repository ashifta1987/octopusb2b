-- down 350: restore c6_fx_record as it was on live (8 Dec 2026). Reference rows already written to fx_rates are kept (history).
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
  insert into public.integration_logs (integration_code, direction, status, summary)
  values ('fx-ecb', 'in', 200, left(format('fx-ecb %s: %s new rate(s), %s unchanged, %s not used', coalesce(p_date, current_date), v_ins, v_same, v_skip), 300));
  perform write_audit('ds_fx.feed_recorded', 'dropship_fx_rates', coalesce(p_date, current_date)::text, jsonb_build_object('inserted', v_ins, 'unchanged', v_same, 'skipped', v_skip, 'source', v_src));
  return jsonb_build_object('inserted', v_ins, 'unchanged', v_same, 'skipped', v_skip);
end $function$;
delete from public.site_settings where key = 'fx.reference_warn_pct';
