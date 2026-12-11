-- Shopify tracking: 15-minute recovery wake + merchant "email the buyer" setting (11 Dec 2026), on top of 357 / 363.
--
-- 1. RECOVERY. The immediate wake (363 branch: warehouse ship step → after() → app /api/internal/tracking/run) stays the
--    normal path. A lost wake (app down, deploy, timeout) used to wait for the DAILY Vercel cron (this project's Vercel
--    crons are all daily). Frequent jobs here run on pg_cron + pg_net (job_connector_sync, job_aftership_sync,
--    job_carrier_tracking_poll): so does this one.
--      pg_cron 'octopus-shopify-tracking-recovery' (*/15) → job_shopify_tracking_recovery()
--        · no HTTP call unless at least one tracking task is CLAIMABLE right now (c1_shopify_tracking_claimable — the very
--          predicate the claim uses, so "claimable" can never drift from what the claim hands out);
--        · rate limit (one row per kind in dropship_app_wakes, locked FOR UPDATE so concurrent runs serialise):
--            - skip if ANY wake (event path, recovery, daily cron) was recorded in the last 10 minutes;
--            - skip if the last RECOVERY wake was less than 14 minutes ago (at most one recovery wake per 15-minute window
--              per environment — the DB is per environment);
--        · otherwise pg_net GET {octopus_app_url}/api/cron/dropship-tracking-wake?source=recovery with Bearer
--          {octopus_cron_secret} — the SAME two vault secrets every other pg_net job uses; the app then wakes the Shopify
--          app with its own env (SHOPIFY_APP_URL / OCTOPUS_INTERNAL_CONNECT_SECRET). No Shopify-app secret is put in vault.
--      The event path records its successful wakes through c1_shopify_tracking_wake_note('event'), so recovery stays quiet
--      right after a shipment wake.
-- 2. BACK-OFF / CAP (claim honours next_attempt_at — verified in 357/363; this adds the two missing pieces):
--      · a claim's lease now grows exponentially with the attempt number: 10, 20, 40, 80, 160, 320, then 360 minutes. A failure
--        reported by the app still goes through c1_task_done (2, 4, 8 … min, max 6 h; failed after 8) — unchanged;
--      · max 8 attempts: a task that already had 8 claims is never handed out again; when its last lease has run out without a
--        result it is closed as 'failed' (MAX_ATTEMPTS, audited) — the same "after 8 tries staff decide" rule as c1_task_done.
-- 3. NOTIFY. store_connections.notify_customer_on_fulfilment (boolean NOT NULL DEFAULT false — additive, metadata-only add).
--    The merchant reads / sets it through ds_store_notify_settings() / ds_store_notify_set() (own organisation only, setup
--    role, 'stores' feature — exactly like c1_connection_disconnect). The claim returns notify_customer = the column, forced
--    to false when site_settings 'shopify_notify_customer' is false or the database is staging (app_environment). The claim
--    ROUTE also forces false unless env SHOPIFY_NOTIFY_CUSTOMER_ENABLED = 'true'.
-- Unchanged: c1_shopify_task_result (357), c1_task_done, ds_order_channel_task (363), the cancelled-order rule (363), every
-- existing policy and grant. New: 1 column, 1 table (RLS on, service_role only), 7 functions, 1 cron job.
-- Down: supabase/migrations/down/20261101000364_shopify_tracking_recovery_notify.down.sql

-- ───────── 1. merchant setting ─────────
alter table public.store_connections add column if not exists notify_customer_on_fulfilment boolean not null default false;
comment on column public.store_connections.notify_customer_on_fulfilment is
  'Merchant choice: ask the store to email the buyer when we send tracking (Shopify notifyCustomer). Default off. Forced off by site_settings shopify_notify_customer=false, staging, or env SHOPIFY_NOTIFY_CUSTOMER_ENABLED<>true.';

-- ───────── 2. wake state (rate limit) ─────────
create table if not exists public.dropship_app_wakes (
  kind text primary key check (kind in ('shopify_tracking')),
  last_wake_at timestamptz,
  last_source text check (last_source is null or last_source in ('event', 'recovery', 'cron')),
  last_recovery_at timestamptz,
  wakes bigint not null default 0,
  updated_at timestamptz not null default now()
);
comment on table public.dropship_app_wakes is 'When the Octopus Dropship Shopify app was last woken, per kind. Rate limit of job_shopify_tracking_recovery. No personal data.';
alter table public.dropship_app_wakes enable row level security;
revoke all on table public.dropship_app_wakes from public, anon, authenticated;
grant select, insert, update on table public.dropship_app_wakes to service_role;

-- ───────── 3. kill switch ─────────
create or replace function public.c1_shopify_notify_allowed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select value #>> '{}' from public.site_settings where key = 'shopify_notify_customer'), 'true') not in ('false', '0', 'off')
     and coalesce((select value #>> '{}' from public.site_settings where key = 'app_environment'), '') <> 'staging'
$$;
comment on function public.c1_shopify_notify_allowed() is '364: false when site_settings shopify_notify_customer is false or this database is staging. The claim ANDs it with the merchant setting.';

-- ───────── 4. what the claim may hand out (single source of truth) ─────────
create or replace function public.c1_shopify_tracking_claimable(p_shop text default null)
returns table(id uuid, conn uuid, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select t.id, c.id, t.created_at
    from public.dropship_channel_tasks t
    join public.store_connections c
      on c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
     and c.platform = 'shopify' and c.status = 'active' and (p_shop is null or lower(c.shop_domain) = p_shop)
    join public.store_orders so0 on so0.id = t.store_order_id and so0.cancelled_at is null
   where t.status = 'waiting_store' and t.channel = 'shopify'
     and (t.next_attempt_at is null or t.next_attempt_at <= now())
     and t.attempts < 8
     and (t.action = 'send_tracking'
          or (t.action = 'update_tracking'
              and coalesce(t.detail ->> 'reship_store_order_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              and exists (select 1 from public.dropship_channel_tasks f
                           where f.store_order_id = t.store_order_id and f.action = 'send_tracking' and f.status = 'done'
                             and f.external_ref is not null)
              and exists (select 1 from public.wh_orders w
                           where w.store_order_id = (t.detail ->> 'reship_store_order_id')::uuid and w.status = 'shipped')))
$$;
comment on function public.c1_shopify_tracking_claimable(text) is '364: Shopify tracking tasks the claim may hand out now (due, < 8 attempts, active connection, order not cancelled; update_tracking only once the reship shipped and the original fulfilment exists). p_shop null = every shop.';

-- ───────── 5. max attempts ─────────
create or replace function public.c1_shopify_tracking_close_exhausted(p_shop text default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    update public.dropship_channel_tasks t
       set status = 'failed', lease_id = null, next_attempt_at = null,
           last_error = 'MAX_ATTEMPTS: claimed 8 times without a result; staff decide (Retry on the connector health card).'
      from public.store_connections c
     where t.status = 'waiting_store' and t.channel = 'shopify' and t.action in ('send_tracking', 'update_tracking')
       and t.attempts >= 8 and (t.next_attempt_at is null or t.next_attempt_at <= now())
       and c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
       and c.platform = 'shopify' and (p_shop is null or lower(c.shop_domain) = p_shop)
    returning t.id, t.org_id, t.channel, t.action, t.store_order_id
  loop
    n := n + 1;
    perform write_audit('channel_task.failed', 'dropship_channel_tasks', r.id::text,
      jsonb_build_object('org_id', r.org_id, 'channel', r.channel, 'action', r.action, 'store_order_id', r.store_order_id, 'error', 'MAX_ATTEMPTS'));
  end loop;
  return n;
end $$;

-- ───────── 6. the claim: 363 + attempt cap, exponential lease, notify_customer ─────────
drop function if exists public.c1_shopify_task_claim(text, text, integer);
create function public.c1_shopify_task_claim(p_worker text, p_shop_domain text, p_limit integer default 10)
returns table(id uuid, action text, detail jsonb, attempts integer, store_order_id uuid, org_id uuid, channel text,
              store_connection_id uuid, external_order_id text, external_order_name text, order_number text,
              lease_id uuid, octopus_location_id text, fulfillment_service_id text,
              fulfillment_id text, lines jsonb, notify_customer boolean)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
  v_notify boolean := public.c1_shopify_notify_allowed();
begin
  if v_shop !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then
    raise exception 'INVALID_INPUT: shop_domain';
  end if;

  -- 363: cancelled orders never produce tracking: close what is still waiting for this shop
  update public.dropship_channel_tasks t
     set status = 'not_needed', done_at = now(), lease_id = null, next_attempt_at = null,
         last_error = 'ORDER_CANCELLED: the order was cancelled; no tracking is sent.'
    from public.store_orders so, public.store_connections c
   where so.id = t.store_order_id and so.cancelled_at is not null
     and t.status = 'waiting_store' and t.channel = 'shopify' and t.action in ('send_tracking', 'update_tracking')
     and c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
     and c.platform = 'shopify' and lower(c.shop_domain) = v_shop;

  -- 364: 8 claims without a result → failed (staff decide)
  perform public.c1_shopify_tracking_close_exhausted(v_shop);

  return query
  with picked as (
    select t.id, k.conn
      from public.c1_shopify_tracking_claimable(v_shop) k
      join public.dropship_channel_tasks t on t.id = k.id
     -- re-checked on the locked row (a concurrent claim may have just taken it)
     where t.status = 'waiting_store' and (t.next_attempt_at is null or t.next_attempt_at <= now()) and t.attempts < 8
     order by t.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update of t skip locked),
  upd as (
    update public.dropship_channel_tasks t
       set attempts = t.attempts + 1, store_connection_id = picked.conn, lease_id = gen_random_uuid(),
           -- 364: the lease doubles per attempt (10, 20, 40 … max 360 min): a worker that never reports backs off too
           next_attempt_at = now() + make_interval(mins => least(360, 10 * power(2, least(t.attempts, 6))::int))
      from picked
     where t.id = picked.id
    returning t.id, t.action, t.detail, t.attempts, t.store_order_id, t.org_id, t.channel, t.store_connection_id, t.lease_id)
  select u.id, u.action,
         case when u.action = 'update_tracking' then
           -- the reship's shipment, resolved like trg_c1_wh_order_shipped: our references and our /t/ token only
           u.detail || jsonb_build_object(
             'wh_order_code', rw.code,
             'tracking_token', rw.tracking_token,
             'tracking_numbers', coalesce((select jsonb_agg(s.code order by s.created_at)
                                             from public.wh_shipments s where s.order_id = rw.id and s.status <> 'voided'), '[]'::jsonb),
             'carrier', (select s.carrier from public.wh_shipments s where s.order_id = rw.id and s.status <> 'voided' order by s.created_at limit 1),
             'shipped_at', coalesce(rw.shipped_at, now()))
         else u.detail end,
         u.attempts, u.store_order_id, u.org_id, u.channel, u.store_connection_id,
         so.external_order_id, so.external_order_name, so.order_number, u.lease_id,
         c.octopus_location_id::text, c.fulfillment_service_id::text,
         case when u.action = 'update_tracking' then
           (select f.external_ref from public.dropship_channel_tasks f
             where f.store_order_id = u.store_order_id and f.action = 'send_tracking' and f.status = 'done')
         end,
         case when u.action = 'send_tracking' then
           (select case when count(*) = 0 or count(*) filter (where li.variant_gid is null) > 0 then null
                        else jsonb_agg(jsonb_build_object('variant_gid', li.variant_gid, 'quantity', li.qty) order by li.variant_gid) end
              from (select i.variant_id, sum(i.qty)::int as qty,
                           (select vl.variant_gid
                              from public.dropship_variant_links vl
                              join public.dropship_product_links pl on pl.id = vl.product_link_id
                             where pl.store_connection_id = u.store_connection_id and vl.variant_id = i.variant_id
                               and vl.variant_gid is not null
                             order by vl.updated_at desc
                             limit 1) as variant_gid
                      from public.store_order_items i
                     where i.store_order_id = u.store_order_id
                     group by i.variant_id) li)
         end,
         -- 364: the merchant's choice, never on staging or when switched off site-wide
         (coalesce(c.notify_customer_on_fulfilment, false) and v_notify)
    from upd u
    join public.store_orders so on so.id = u.store_order_id
    join public.store_connections c on c.id = u.store_connection_id
    left join public.wh_orders rw
      on u.action = 'update_tracking' and rw.store_order_id = (u.detail ->> 'reship_store_order_id')::uuid;
end $$;

-- ───────── 7. wake bookkeeping + the recovery job ─────────
create or replace function public.c1_shopify_tracking_wake_note(p_source text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_source is null or p_source not in ('event', 'recovery', 'cron') then raise exception 'INVALID_INPUT: source'; end if;
  insert into public.dropship_app_wakes as w (kind, last_wake_at, last_source, last_recovery_at, wakes, updated_at)
  values ('shopify_tracking', now(), p_source, case when p_source = 'recovery' then now() end, 1, now())
  on conflict (kind) do update
     set last_wake_at = now(), last_source = p_source,
         last_recovery_at = case when p_source = 'recovery' then now() else w.last_recovery_at end,
         wakes = w.wakes + 1, updated_at = now();
end $$;
comment on function public.c1_shopify_tracking_wake_note(text) is '364: records a successful wake of the Shopify app tracking runner (event | recovery | cron). Feeds the recovery rate limit.';

-- the app's cron route reads this to gate the daily safety-net wake (same "claimable" + recent-wake rules)
create or replace function public.c1_shopify_tracking_wake_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'claimable', (select count(*)::int from public.c1_shopify_tracking_claimable(null)),
    'last_wake_at', w.last_wake_at, 'last_source', w.last_source, 'last_recovery_at', w.last_recovery_at)
    from (select 1) one
    left join public.dropship_app_wakes w on w.kind = 'shopify_tracking'
$$;

create or replace function public.job_shopify_tracking_recovery()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  w public.dropship_app_wakes;
  v_url text;
  v_secret text;
  v_id bigint;
begin
  if to_regnamespace('net') is null or to_regnamespace('vault') is null then return null; end if;
  -- max attempts first: exhausted tasks are closed, never woken for
  perform public.c1_shopify_tracking_close_exhausted(null);
  if not exists (select 1 from public.c1_shopify_tracking_claimable(null)) then return 0; end if;
  -- rate limit: one row, locked, so two overlapping runs cannot both wake
  insert into public.dropship_app_wakes (kind) values ('shopify_tracking') on conflict (kind) do nothing;
  select * into w from public.dropship_app_wakes where kind = 'shopify_tracking' for update;
  if w.last_wake_at is not null and w.last_wake_at > now() - interval '10 minutes' then return 0; end if;
  if w.last_recovery_at is not null and w.last_recovery_at > now() - interval '14 minutes' then return 0; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url using 'octopus_app_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret using 'octopus_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then return null; end if;
  execute 'select net.http_get(url := $1, headers := $2, timeout_milliseconds := $3)'
    into v_id
    using rtrim(v_url, '/') || '/api/cron/dropship-tracking-wake?source=recovery',
          jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'x-trace-id', 'cron-shopify-tracking-recovery-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS')),
          55000;
  perform public.c1_shopify_tracking_wake_note('recovery');
  return v_id;
end $$;
comment on function public.job_shopify_tracking_recovery() is '364: pg_cron (*/15) → pg_net GET /api/cron/dropship-tracking-wake?source=recovery, only when a Shopify tracking task is claimable and no wake in the last 10 min (14 min since the last recovery wake). 0 = nothing to do / rate limited, null = not configured.';

-- ───────── 8. merchant read / update ─────────
create or replace function public.ds_store_notify_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_role text;
begin
  perform ds_feature_guard('stores');
  v_org := ds_org_read();
  v_role := ds_team_role(v_org, auth.uid());
  return jsonb_build_object(
    'can_edit', user_is_staff(auth.uid()) or (v_role is not null and ds_role_allows(v_role, 'setup')),
    'available', public.c1_shopify_notify_allowed(),
    'stores', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'shop', c.shop_domain, 'status', c.status,
                                                            'notify_customer_on_fulfilment', c.notify_customer_on_fulfilment)
                                         order by c.connected_at nulls last, c.created_at)
                          from public.store_connections c
                         where c.org_id = v_org and c.platform = 'shopify' and c.status <> 'disconnected'), '[]'::jsonb));
end $$;

create or replace function public.ds_store_notify_set(p_id uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.store_connections;
begin
  if p_id is null or p_on is null then raise exception 'INVALID_INPUT: store and setting are required.'; end if;
  perform ds_feature_guard('stores');
  select * into c from public.store_connections where id = p_id for update;
  -- one answer for "no such store" and "another organisation's store"
  if c.id is null or c.org_id <> ds_org_read() then raise exception 'NOT_FOUND: Store connection not found.'; end if;
  perform ds_assert_role(c.org_id, 'setup');
  if c.platform <> 'shopify' then raise exception 'NOT_SUPPORTED: Buyer shipping emails can only be switched for Shopify stores.'; end if;
  if c.status = 'disconnected' then raise exception 'NOT_SUPPORTED: This store is disconnected.'; end if;
  if c.notify_customer_on_fulfilment = p_on then
    return jsonb_build_object('id', p_id, 'notify_customer_on_fulfilment', p_on, 'changed', false);
  end if;
  update public.store_connections set notify_customer_on_fulfilment = p_on, updated_at = now() where id = p_id;
  perform write_audit('store_connection.notify_customer', 'store_connections', p_id::text,
    jsonb_build_object('org_id', c.org_id, 'platform', c.platform, 'on', p_on));
  return jsonb_build_object('id', p_id, 'notify_customer_on_fulfilment', p_on, 'changed', true);
end $$;

-- ───────── 9. grants ─────────
do $$
declare f text;
begin
  foreach f in array array['c1_shopify_notify_allowed()', 'c1_shopify_tracking_claimable(text)', 'c1_shopify_tracking_close_exhausted(text)',
    'c1_shopify_task_claim(text, text, integer)', 'c1_shopify_tracking_wake_note(text)', 'c1_shopify_tracking_wake_status()',
    'job_shopify_tracking_recovery()', 'ds_store_notify_settings()', 'ds_store_notify_set(uuid, boolean)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['ds_store_notify_settings()', 'ds_store_notify_set(uuid, boolean)'] loop
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ───────── 10. schedule (pg_cron, where installed) ─────────
do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-shopify-tracking-recovery') then
      perform cron.unschedule('octopus-shopify-tracking-recovery');
    end if;
    perform cron.schedule('octopus-shopify-tracking-recovery', '*/15 * * * *', 'select public.job_shopify_tracking_recovery()');
  end if;
end $$;
