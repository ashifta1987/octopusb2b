-- down 348: stop the minute job, drop the recompute, restore set_fx_rate as it was on live (8 Dec 2026)
do $$ begin
  if to_regnamespace('cron') is not null and exists (select 1 from cron.job where jobname = 'octopus-fx-usd-cache') then perform cron.unschedule('octopus-fx-usd-cache'); end if;
end $$;
drop function if exists public.job_fx_usd_cache();
drop function if exists public.fx_rate_change_preview(numeric, int);
drop function if exists public.fx_recompute_usd_cache(text);
CREATE OR REPLACE FUNCTION public.set_fx_rate(p_rate numeric, p_note text DEFAULT NULL::text, p_effective_from timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v uuid;
begin
  perform require_step_up();
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_rate is null or p_rate <= 0 then raise exception 'INVALID_RATE'; end if;
  insert into fx_rates(rate, source, set_by, note, effective_from) values (p_rate, 'manual', auth.uid(), p_note, coalesce(p_effective_from, now())) returning id into v;
  perform write_audit('fx.set_rate', 'fx_rates', v::text, jsonb_build_object('rate', p_rate));
  return v;
end $function$;
