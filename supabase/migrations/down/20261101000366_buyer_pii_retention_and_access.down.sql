-- Down for 20261101000366_buyer_pii_retention_and_access.sql: unschedules the job, drops the retention job, the logged
-- read function and the access log, and gives authenticated back the 212 column grant on buyer_name / buyer_phone /
-- shipping_address (store_orders_read decides the rows, as before). Removes the 'buyer_pii_retention' setting.
-- Redactions already made (store_orders, wh_orders, compliance payloads) are NOT reversible and stay redacted.

do $$
begin
  if to_regnamespace('cron') is not null and exists (select 1 from cron.job where jobname = 'octopus-buyer-pii-retention') then
    perform cron.unschedule('octopus-buyer-pii-retention');
  end if;
end $$;

drop function if exists public.ds_order_buyer_contact(uuid, text);
drop function if exists public.job_buyer_pii_retention();
drop table if exists public.buyer_pii_access_log;

grant select (buyer_name, buyer_phone, shipping_address) on public.store_orders to authenticated;

delete from public.site_settings where key = 'buyer_pii_retention';
