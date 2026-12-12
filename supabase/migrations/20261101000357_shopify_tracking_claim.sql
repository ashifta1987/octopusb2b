-- Shopify tracking (Task 1, 10 Dec 2026): let the Octopus Dropship Shopify app claim the "send tracking" store tasks for
-- its own shop and report the fulfilment it created. octopusb2b holds no Shopify token (8 Dec 2026: the app keeps the
-- offline token and is the only Shopify executor), so — exactly like the push jobs (342) — the app claims, calls Shopify
-- fulfillmentCreate itself, and reports back. octopusb2b builds trackingInfo (lib/connectors/shopify-tracking.ts) and sends
-- it in the claim, so the white-label invariant test covers what the buyer sees.
--
-- Unchanged: the tasks themselves. trg_c1_wh_order_shipped (296) still queues one send_tracking per store order when the
-- order is SHIPPED — i.e. after every parcel's label was handed over (wh_order_maybe_ship), never at label time; a voided
-- label can no longer ship and its WS- code is excluded. c1_task_claim keeps skipping Shopify (only this claim takes them).
--
-- Claim: atomic (FOR UPDATE SKIP LOCKED), only send_tracking tasks of an ACTIVE Shopify connection for that exact shop,
-- due now; attempts + 1; a fresh lease_id and a 10-minute lease (next_attempt_at). A lease that runs out makes the task
-- claimable again.
-- Result: idempotent.
--   * success stores the Shopify fulfilment GID and marks the task done. It is accepted even from an expired lease (the
--     fulfilment exists in Shopify; refusing it would only invite a second one). A repeated success is a no-op.
--   * failure counts only from the CURRENT lease holder (a stale worker cannot undo or delay a newer attempt), then uses the
--     same back-off / failed-after-8 rules as every other store task (c1_task_done).
-- Both functions: service_role only (the internal routes, Bearer OCTOPUS_INTERNAL_CONNECT_SECRET). Additive: two nullable
-- columns, two new functions; no existing function, policy or grant is changed.
-- Down: supabase/migrations/down/20261101000357_shopify_tracking_claim.down.sql

alter table public.dropship_channel_tasks add column if not exists lease_id uuid;
alter table public.dropship_channel_tasks add column if not exists external_ref text;
comment on column public.dropship_channel_tasks.lease_id is 'Current claim of an app-executed task (Shopify); a result must quote it to report a failure.';
comment on column public.dropship_channel_tasks.external_ref is 'What the store created for this task, e.g. the Shopify fulfilment GID. Set once.';

create or replace function public.c1_shopify_task_claim(p_worker text, p_shop_domain text, p_limit integer default 10)
returns table(id uuid, action text, detail jsonb, attempts integer, store_order_id uuid, org_id uuid, channel text,
              store_connection_id uuid, external_order_id text, external_order_name text, order_number text,
              lease_id uuid, octopus_location_id text, fulfillment_service_id text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
begin
  if v_shop !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then
    raise exception 'INVALID_INPUT: shop_domain';
  end if;
  return query
  with picked as (
    select t.id, c.id as conn
      from public.dropship_channel_tasks t
      join public.store_connections c
        on c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
       and c.platform = 'shopify' and c.status = 'active' and lower(c.shop_domain) = v_shop
     where t.status = 'waiting_store' and t.channel = 'shopify' and t.action = 'send_tracking'
       and (t.next_attempt_at is null or t.next_attempt_at <= now())
     order by t.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update of t skip locked)
  update public.dropship_channel_tasks t
     set attempts = t.attempts + 1, store_connection_id = picked.conn, lease_id = gen_random_uuid(),
         next_attempt_at = now() + make_interval(mins => 10)
    from picked, public.store_orders so, public.store_connections c
   where t.id = picked.id and so.id = t.store_order_id and c.id = picked.conn
  returning t.id, t.action, t.detail, t.attempts, t.store_order_id, t.org_id, t.channel, t.store_connection_id,
            so.external_order_id, so.external_order_name, so.order_number, t.lease_id,
            c.octopus_location_id::text, c.fulfillment_service_id::text;
end $$;

create or replace function public.c1_shopify_task_result(p_task uuid, p_shop_domain text, p_lease uuid, p_ok boolean,
                                                         p_external_ref text default null, p_error text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.dropship_channel_tasks;
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
  v_ref text := nullif(btrim(coalesce(p_external_ref, '')), '');
  v_ok boolean;
begin
  select tt.* into t
    from public.dropship_channel_tasks tt
    join public.store_connections c on c.id = tt.store_connection_id
   where tt.id = p_task and tt.channel = 'shopify' and c.platform = 'shopify' and lower(c.shop_domain) = v_shop
     for update of tt;
  -- one answer for "no such task" and "not this shop's task"
  if t.id is null then raise exception 'NOT_FOUND: No such task for this shop.'; end if;

  if t.status = 'done' then
    return jsonb_build_object('id', t.id, 'status', 'done', 'duplicate', true, 'external_ref', t.external_ref);
  end if;

  if coalesce(p_ok, false) then
    if v_ref is null or v_ref !~ '^gid://shopify/Fulfillment/[0-9]+$' then
      raise exception 'INVALID_INPUT: fulfillment_id must be a Shopify Fulfillment GID.';
    end if;
    update public.dropship_channel_tasks
       set status = 'done', done_at = now(), external_ref = v_ref, lease_id = null, last_error = null, next_attempt_at = null
     where id = t.id;
    return jsonb_build_object('id', t.id, 'status', 'done', 'duplicate', false, 'external_ref', v_ref);
  end if;

  if t.lease_id is null or p_lease is null or t.lease_id <> p_lease then
    raise exception 'LEASE_EXPIRED: This task was claimed again; the newer attempt decides.';
  end if;
  update public.dropship_channel_tasks set lease_id = null where id = t.id;
  return public.c1_task_done(t.id, false, coalesce(nullif(btrim(p_error), ''), 'Shopify did not accept the fulfilment.'));
end $$;

revoke all on function public.c1_shopify_task_claim(text, text, integer) from public, anon, authenticated;
revoke all on function public.c1_shopify_task_result(uuid, text, uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.c1_shopify_task_claim(text, text, integer) to service_role;
grant execute on function public.c1_shopify_task_result(uuid, text, uuid, boolean, text, text) to service_role;
