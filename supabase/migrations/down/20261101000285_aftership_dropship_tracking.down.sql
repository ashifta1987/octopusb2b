-- Undo 285. The integrations row is removed only if it is still the untouched one this migration inserted.
do $$
begin
  if to_regnamespace('cron') is not null and exists (select 1 from cron.job where jobname = 'octopus-aftership-sync') then
    perform cron.unschedule('octopus-aftership-sync');
  end if;
end $$;
drop function if exists public.job_aftership_sync();
drop function if exists public.aftership_poll_targets(integer, integer);
delete from public.integrations where code = 'aftership' and mode = 'sandbox' and status = 'not_configured' and last_tested_at is null;
drop index if exists public.shipments_aftership_tracking_id_idx;
alter table public.shipments drop column if exists aftership_tracking_id;
