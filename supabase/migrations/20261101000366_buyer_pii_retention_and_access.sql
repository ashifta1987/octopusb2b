-- Buyer personal data (PCD): retention + least-privilege access (11 Dec 2026), on top of 212 / 215 / 284 / 365.
--
-- Buyer PCD on dropship orders = store_orders.buyer_name, buyer_phone, shipping_address (212: no buyer email). The
-- warehouse keeps a copy for packing/labels in wh_orders.ship_name, ship_phone, ship_address (wh_import_dropship_order).
--
-- A. RETENTION. site_settings 'buyer_pii_retention' (owner-editable jsonb; defaults inserted only when the key is absent):
--      {"enabled": true, "store_order_days_after_close": 180, "compliance_request_days": 730, "batch_size": 5000}
--    job_buyer_pii_retention() (service role / pg_cron only), daily via pg_cron 'octopus-buyer-pii-retention' when installed:
--      · store_orders in a TERMINAL stage (staff_stage delivered | cancelled | refunded — merchant_status is derived from it)
--        whose last activity greatest(created_at, updated_at, delivered_at, cancelled_at) is older than
--        store_order_days_after_close, with no open dropship case (status not reshipped/refunded/rejected/closed) and no
--        case decided inside the window → buyer_name '[redacted]', buyer_phone null, shipping_address '{}' (exactly 365's
--        redaction). The warehouse copy of the same orders is redacted too, when the wh order is shipped or cancelled.
--        At most batch_size orders per run; already-redacted rows are never counted again.
--      · dropship_compliance_requests completed (completed_at not null) more than compliance_request_days ago → payload '{}'
--        (the row — topic, shop, dates, orders_affected — stays as evidence of compliance).
--      · ONE audit_log row per run that changed something ('buyer_pii_retention_run'), counts and settings only — no PCD.
--      enabled=false → nothing is touched, returns {"enabled": false}.
-- B. ACCESS. Inventory before this migration: authenticated users could read the three PCD columns straight from the
--    table (212 column grant) under store_orders_read (215): merchant org members AND every staff member with
--    in_division(DS) or can('finance','view') — in_division() is true for every company-wide 'finance' / 'support' role,
--    so finance-only staff could read buyer names, phones and addresses. No app code reads those columns from the table
--    (app reads go through SECURITY DEFINER RPCs: ds_orders_page / ds10_order_detail / ds_dashboard for the merchant's own
--    orders, ds_sup_* for the assigned supplier partner, wh_* for warehouse staff on the wh_orders copy).
--    Change:
--      · REVOKE SELECT (buyer_name, buyer_phone, shipping_address) ON store_orders FROM authenticated. The row policy and
--        every other column grant are unchanged (finance keeps amounts / statuses; the merchant RPCs are unchanged).
--      · ds_order_buyer_contact(p_store_order uuid, p_purpose text default 'order_view') — the one direct way to read
--        the PCD of one order: allowed for staff with an OPERATIONAL dropship / warehouse role (admin; DS division member
--        with role manager | staff | warehouse; warehouse staff who can pick or pack) and for members of the order's own
--        merchant organisation (same rule as store_orders_read); denied (NOT_FOUND, same as a missing order) for
--        finance / support / other staff and other organisations. Every allowed read writes ONE buyer_pii_access_log row
--        (order id, actor, actor_kind staff | merchant | service, purpose) — never the data.
--      · buyer_pii_access_log: RLS on; readable by admins only; written only by the function (service role full access).
-- Down: supabase/migrations/down/20261101000366_buyer_pii_retention_and_access.down.sql

-- ───────── 1. setting (defaults only when absent; the owner edits it in site_settings) ─────────
insert into public.site_settings (key, value, description, is_public)
values ('buyer_pii_retention',
        '{"enabled": true, "store_order_days_after_close": 180, "compliance_request_days": 730, "batch_size": 5000}'::jsonb,
        'Buyer personal data retention (366): enabled; days after an order is delivered/cancelled/refunded before buyer name, phone and address are redacted; days after a Shopify compliance request is completed before its payload is cleared; max orders per daily run.',
        false)
on conflict (key) do nothing;

-- ───────── 2. retention job ─────────
create or replace function public.job_buyer_pii_retention()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_cfg jsonb;
  v_enabled boolean;
  v_days integer;
  v_req_days integer;
  v_batch integer;
  v_ids uuid[];
  v_orders integer := 0;
  v_wh integer := 0;
  v_requests integer := 0;
  v_result jsonb;
begin
  if not v_service then
    raise exception 'FORBIDDEN: the retention job runs from the scheduler only';
  end if;

  select s.value into v_cfg from public.site_settings s where s.key = 'buyer_pii_retention';
  v_cfg := case when jsonb_typeof(v_cfg) = 'object' then v_cfg else '{}'::jsonb end;
  -- anything missing or not a sensible number falls back to the default
  v_enabled := case when jsonb_typeof(v_cfg -> 'enabled') = 'boolean' then (v_cfg ->> 'enabled')::boolean else true end;
  v_days := case when jsonb_typeof(v_cfg -> 'store_order_days_after_close') = 'number'
                  and (v_cfg ->> 'store_order_days_after_close')::numeric between 1 and 36500
                 then floor((v_cfg ->> 'store_order_days_after_close')::numeric)::integer else 180 end;
  v_req_days := case when jsonb_typeof(v_cfg -> 'compliance_request_days') = 'number'
                      and (v_cfg ->> 'compliance_request_days')::numeric between 1 and 36500
                     then floor((v_cfg ->> 'compliance_request_days')::numeric)::integer else 730 end;
  v_batch := case when jsonb_typeof(v_cfg -> 'batch_size') = 'number'
                   and (v_cfg ->> 'batch_size')::numeric between 1 and 50000
                  then floor((v_cfg ->> 'batch_size')::numeric)::integer else 5000 end;

  if not v_enabled then
    return jsonb_build_object('enabled', false);
  end if;

  select coalesce(array_agg(x.id), '{}') into v_ids
    from (
      select o.id
        from public.store_orders o
       where o.staff_stage in ('delivered', 'cancelled', 'refunded')
         and o.buyer_name <> '[redacted]'
         and greatest(o.created_at, o.updated_at, coalesce(o.delivered_at, '-infinity'::timestamptz),
                      coalesce(o.cancelled_at, '-infinity'::timestamptz)) < now() - make_interval(days => v_days)
         and not exists (
               select 1 from public.dropship_cases c
                where c.store_order_id = o.id
                  and (c.status not in ('reshipped', 'refunded', 'rejected', 'closed')
                       or c.decided_at >= now() - make_interval(days => v_days)))
       order by greatest(o.created_at, o.updated_at, coalesce(o.delivered_at, '-infinity'::timestamptz),
                         coalesce(o.cancelled_at, '-infinity'::timestamptz)), o.id
       limit v_batch
       for update of o skip locked
    ) x;

  if cardinality(v_ids) > 0 then
    update public.store_orders o set
      buyer_name       = '[redacted]',
      buyer_phone      = null,
      shipping_address = '{}'::jsonb,
      updated_at       = now()
     where o.id = any (v_ids);
    get diagnostics v_orders = row_count;

    update public.wh_orders w set
      ship_name    = '[redacted]',
      ship_phone   = null,
      ship_address = '{}'::jsonb,
      updated_at   = now()
     where w.source = 'dropship'
       and w.store_order_id = any (v_ids)
       and w.status in ('shipped', 'cancelled')
       and w.ship_name <> '[redacted]';
    get diagnostics v_wh = row_count;
  end if;

  with r as (
    select q.id
      from public.dropship_compliance_requests q
     where q.completed_at is not null
       and q.completed_at < now() - make_interval(days => v_req_days)
       and q.payload is distinct from '{}'::jsonb
     order by q.completed_at, q.id
     limit v_batch
     for update skip locked
  )
  update public.dropship_compliance_requests q set payload = '{}'::jsonb
    from r where q.id = r.id;
  get diagnostics v_requests = row_count;

  v_result := jsonb_build_object(
    'enabled', true,
    'store_orders_redacted', v_orders,
    'warehouse_orders_redacted', v_wh,
    'compliance_payloads_cleared', v_requests,
    'batch_full', v_orders >= v_batch,
    'store_order_days_after_close', v_days,
    'compliance_request_days', v_req_days,
    'batch_size', v_batch);

  if v_orders + v_wh + v_requests > 0 then
    perform public.write_audit('buyer_pii_retention_run', 'store_orders', null, v_result);
  end if;
  return v_result;
end
$$;
comment on function public.job_buyer_pii_retention() is
  '366: daily (pg_cron octopus-buyer-pii-retention). Redacts buyer name/phone/address on delivered/cancelled/refunded store orders (and their shipped/cancelled warehouse copy) idle for site_settings buyer_pii_retention.store_order_days_after_close days with no open case; clears completed compliance payloads after compliance_request_days. Bounded by batch_size. One counts-only audit row.';

revoke all on function public.job_buyer_pii_retention() from public, anon, authenticated;
grant execute on function public.job_buyer_pii_retention() to service_role;

-- ───────── 3. access log ─────────
create table if not exists public.buyer_pii_access_log (
  id uuid primary key default gen_random_uuid(),
  store_order_id uuid not null references public.store_orders(id) on delete cascade,
  actor uuid references auth.users(id) on delete set null,
  actor_kind text not null check (actor_kind in ('staff', 'merchant', 'service')),
  purpose text not null check (purpose ~ '^[a-z][a-z0-9_]{0,39}$'),
  at timestamptz not null default now()
);
create index if not exists buyer_pii_access_log_order_idx on public.buyer_pii_access_log (store_order_id, at desc);
create index if not exists buyer_pii_access_log_actor_idx on public.buyer_pii_access_log (actor, at desc);
comment on table public.buyer_pii_access_log is
  '366: one row per read of a dropship order''s buyer name/phone/address through ds_order_buyer_contact(). Identifiers only — never the personal data.';

alter table public.buyer_pii_access_log enable row level security;
revoke all on public.buyer_pii_access_log from public, anon, authenticated;
grant select on public.buyer_pii_access_log to authenticated;
grant all on public.buyer_pii_access_log to service_role;
drop policy if exists buyer_pii_access_log_admin_read on public.buyer_pii_access_log;
create policy buyer_pii_access_log_admin_read on public.buyer_pii_access_log
  for select to authenticated
  using (is_admin());

-- ───────── 4. column access: PCD no longer readable straight from the table ─────────
revoke select (buyer_name, buyer_phone, shipping_address) on public.store_orders from authenticated;

-- ───────── 5. the authorised, logged read ─────────
create or replace function public.ds_order_buyer_contact(p_store_order uuid, p_purpose text default 'order_view')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_uid uuid := auth.uid();
  v_purpose text := lower(btrim(coalesce(p_purpose, 'order_view')));
  so public.store_orders;
  v_kind text;
begin
  if v_purpose !~ '^[a-z][a-z0-9_]{0,39}$' then
    raise exception 'INVALID_INPUT: purpose';
  end if;

  select * into so from public.store_orders where id = p_store_order;

  if so.id is not null then
    if v_role = 'service_role' then
      v_kind := 'service';
    elsif v_uid is not null
          and is_staff() and staff_aal_ok() and not distributor_restricted()
          and (
            is_admin()
            or exists (select 1 from public.division_members m
                        where m.user_id = v_uid and m.division_id = division_id_of('DS')
                          and m.role in ('manager', 'staff', 'warehouse'))
            or wh_can_any('pick')
            or wh_can_any('pack')
          ) then
      v_kind := 'staff';
    elsif v_uid is not null
          and so.org_id in (select my_org_ids())
          and exists (select 1 from public.company_services cs
                       where cs.org_id = so.org_id and cs.service = 'dropship'
                         and (cs.status in ('on', 'paused') or cs.started_at is not null)) then
      v_kind := 'merchant';
    end if;
  end if;

  if v_kind is null then
    raise exception 'NOT_FOUND: This order was not found.';
  end if;

  insert into public.buyer_pii_access_log (store_order_id, actor, actor_kind, purpose)
  values (so.id, v_uid, v_kind, v_purpose);

  return jsonb_build_object(
    'store_order_id', so.id,
    'order_number', so.order_number,
    'buyer_name', so.buyer_name,
    'buyer_phone', so.buyer_phone,
    'shipping_address', so.shipping_address,
    'redacted', so.buyer_name = '[redacted]');
end
$$;
comment on function public.ds_order_buyer_contact(uuid, text) is
  '366: buyer name/phone/address of one dropship order for operational staff (admin, DS division manager/staff/warehouse, warehouse pick/pack) or the order''s own merchant organisation. Finance/support-only staff and other organisations get NOT_FOUND. Every read is logged in buyer_pii_access_log (no personal data).';

revoke all on function public.ds_order_buyer_contact(uuid, text) from public, anon, authenticated;
grant execute on function public.ds_order_buyer_contact(uuid, text) to authenticated, service_role;

-- ───────── 6. schedule (pg_cron, where installed) ─────────
do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-buyer-pii-retention') then
      perform cron.unschedule('octopus-buyer-pii-retention');
    end if;
    perform cron.schedule('octopus-buyer-pii-retention', '17 3 * * *', 'select public.job_buyer_pii_retention()');
  end if;
end $$;
