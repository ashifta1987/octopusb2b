-- Down for 20261101000333_pv2_revenue_leakage.sql

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-revenue-leakage-scan') then
      perform cron.unschedule('octopus-revenue-leakage-scan');
    end if;
  end if;
end $$;

drop function if exists public.dismiss_revenue_leakage_finding(uuid, text);
drop function if exists public.revenue_leakage_summary(uuid);
drop function if exists public.list_revenue_leakage_findings(text, text, timestamptz, timestamptz, text, uuid, integer, integer, boolean);
drop function if exists public.list_revenue_leakage_runs(integer, integer);
drop function if exists public.run_revenue_leakage_scan(text, timestamptz, timestamptz, uuid);

drop function if exists public._leakage_dept_from_division(uuid, text);
drop function if exists public._leakage_has_contract_or_promo_discount(uuid, text, uuid, text, timestamptz);
drop function if exists public._leakage_has_contract_inclusion(uuid, text, uuid, text, timestamptz);
drop function if exists public._leakage_has_active_credit(uuid, text, uuid, uuid, timestamptz);

drop trigger if exists trg_guard_revenue_leakage_findings on public.revenue_leakage_findings;
drop function if exists public.guard_revenue_leakage_findings_immutable();

drop trigger if exists trg_guard_revenue_leakage_runs_del on public.revenue_leakage_runs;
drop function if exists public.guard_revenue_leakage_runs_immutable();

drop table if exists public.revenue_leakage_findings;
drop table if exists public.revenue_leakage_runs;
