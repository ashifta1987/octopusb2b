-- AfterShip tracking for the DROPSHIP / B2B side (`shipments`), 3 Dec 2026. Not the Warehouse OS side (wh_shipments,
-- polled by lib/carriers/poll.ts) — the two tracking systems stay separate.
-- Numbering: assumes the fork resolution proposed on 3 Dec — integration batch 1 keeps 276–282 (applied on staging),
-- the Shopify Step 5 pair moves to 283/284, AfterShip is 285. Additive only.
--  a) shipments.aftership_tracking_id — AfterShip's own id. GET /trackings/{id} is the documented read, so without it a
--     tracking can never be read back. Nullable text + partial index.
--  b) aftership_poll_targets() — mirrors wh_tracking_poll_targets for the dropship side: shipments on the way with a
--     tracking number that either have no AfterShip id yet (need registering) or no event for p_stale_hours (need
--     reconciling). Oldest first.
--  c) PRIVATE BY DESIGN (migration 278 baseline): both functions are called only by the cron route with the service
--     role. Do NOT grant them to authenticated — that is not a missing grant.
--  d) the `integrations` row for AfterShip (mode sandbox, not configured) unless one exists.
--  e) job_aftership_sync() + pg_cron every 30 min, same pattern as job_carrier_tracking_poll: it no-ops silently while
--     AfterShip is not in live mode, when there is nothing to do, or when the Vault secrets octopus_app_url /
--     octopus_cron_secret are missing.
-- Down: supabase/migrations/down/20261101000285_aftership_dropship_tracking.down.sql

alter table public.shipments add column if not exists aftership_tracking_id text;
create index if not exists shipments_aftership_tracking_id_idx on public.shipments (aftership_tracking_id) where aftership_tracking_id is not null;

create or replace function public.aftership_poll_targets(p_limit integer default 100, p_stale_hours integer default 6)
returns table (shipment_id uuid, tracking_no text, carrier_code text, aftership_tracking_id text, last_event_at timestamptz, order_ref text, needs text)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, s.tracking_no, s.carrier_code, s.aftership_tracking_id, s.last_event_at,
         coalesce(so.external_order_name, so.order_number, o.code, s.code) as order_ref,
         case when s.aftership_tracking_id is null then 'register' else 'reconcile' end as needs
    from public.shipments s
    left join public.store_orders so on so.id = s.store_order_id
    left join public.orders o on o.id = s.order_id
   where s.tracking_no is not null
     and not coalesce(s.is_seed, false)
     and s.status in ('picked_up', 'in_transit', 'out_for_delivery', 'exception')
     and (s.aftership_tracking_id is null
          or s.last_event_at is null
          or s.last_event_at < now() - make_interval(hours => greatest(1, least(coalesce(p_stale_hours, 6), 168))))
   order by (s.aftership_tracking_id is not null), s.last_event_at nulls first, s.created_at
   limit greatest(1, least(coalesce(p_limit, 100), 500))
$$;

insert into public.integrations (code, name, kind, mode, status, config)
values ('aftership', 'AfterShip', 'tracking', 'sandbox', 'not_configured', '{"credential_env": "AFTERSHIP"}'::jsonb)
on conflict (code) do nothing;

create or replace function public.job_aftership_sync()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
  v_secret text;
  v_id bigint;
begin
  if to_regnamespace('net') is null or to_regnamespace('vault') is null then return null; end if;
  -- no AfterShip sandbox exists: nothing is ever called unless the integration is in live mode
  if not exists (select 1 from public.integrations where code = 'aftership' and mode = 'live') then return 0; end if;
  if not exists (select 1 from public.aftership_poll_targets(1)) then return 0; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url using 'octopus_app_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret using 'octopus_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then return null; end if;
  execute 'select net.http_get(url := $1, headers := $2, timeout_milliseconds := $3)'
    into v_id
    using rtrim(v_url, '/') || '/api/cron/aftership-sync',
          jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'x-trace-id', 'cron-aftership-sync-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS')),
          55000;
  return v_id;
end $$;

-- private: service role only (cron route + pg_cron). Do NOT grant to authenticated.
revoke all on function public.aftership_poll_targets(integer, integer) from public, anon, authenticated;
revoke all on function public.job_aftership_sync() from public, anon, authenticated;
grant execute on function public.aftership_poll_targets(integer, integer) to service_role;
grant execute on function public.job_aftership_sync() to service_role;

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-aftership-sync') then
      perform cron.unschedule('octopus-aftership-sync');
    end if;
    perform cron.schedule('octopus-aftership-sync', '*/30 * * * *', 'select public.job_aftership_sync()');
  end if;
end $$;
