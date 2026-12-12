-- Shopify fulfilment tracking (11 Dec 2026), on top of 357 (app claim / result) and 358/359 (order intake).
-- The tracking number of a Shopify order reaches Shopify through the EXISTING flow, nothing is duplicated:
--   warehouse hands every parcel over → wh_order_maybe_ship → wh_orders.status = 'shipped' → trg_c1_wh_order_shipped (296)
--   → ds_order_channel_task(..., 'send_tracking') → the task lands on the order's OWN store connection (358 §4)
--   → the Octopus Dropship Shopify app claims it (c1_shopify_task_claim) → fulfillmentCreate → c1_shopify_task_result.
-- This migration only changes what the claim hands out and closes two gaps:
--   1. The claim also returns, per task:
--        lines           [{variant_gid, quantity}] of the store order, mapped back through THIS store's dropship_variant_links
--                        (never by SKU). null when any line has no link (the app then fulfils the whole fulfilment order,
--                        which holds only Octopus lines — intake refuses unmapped lines).
--        fulfillment_id  for 'update_tracking': the Shopify Fulfillment GID stored by the done send_tracking task.
--   2. 'update_tracking' (a reship of a lost / damaged order, 246/308: detail.reship_store_order_id) is claimable for Shopify
--      once the reship's warehouse order has SHIPPED and the original fulfilment exists; its tracking is resolved exactly like
--      trg_c1_wh_order_shipped resolves it (our WS- references, our /t/ token, never the carrier's number — 281). The app calls
--      fulfillmentTrackingInfoUpdate on that fulfilment. update_tracking tasks of other shapes (partner-shipped, 248) are not
--      handed out (unchanged: they were never executed for Shopify).
--   3. Cancelled orders never produce tracking:
--        * ds_order_channel_task does not queue send_tracking / update_tracking for a cancelled Shopify order;
--        * the claim closes any still-waiting tracking task of a cancelled order of that shop as not_needed (ORDER_CANCELLED)
--          and never hands one out.
-- Unchanged: c1_shopify_task_result (357), the lease / back-off rules, grants (service_role only), every table and policy.
-- Function-only migration: no table DDL. The claim's return type grows, so it is dropped and re-created (same signature).
-- Down: supabase/migrations/down/20261101000363_shopify_fulfilment_tracking.down.sql

-- ───────── 1. no tracking task for a cancelled Shopify order ─────────
CREATE OR REPLACE FUNCTION public.ds_order_channel_task(p_so uuid, p_org uuid, p_channel text, p_action text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- CONN S1: every channel with an ACTIVE store connection waits for the store (Shopify keeps waiting for its Step 5 app)
  -- 358: the order's own connection first (two stores of one org on the same platform), else the org's active connection
  -- 363: a cancelled Shopify order never gets a tracking task
  insert into public.dropship_channel_tasks (store_order_id, org_id, channel, action, status, detail, store_connection_id)
  select p_so, p_org, p_channel, p_action,
         case when p_channel = 'shopify' or c.conn is not null then 'waiting_store' else 'not_needed' end,
         coalesce(p_detail, '{}'::jsonb), c.conn
    from (select coalesce((select so.store_connection_id from public.store_orders so where so.id = p_so),
                          public.c1_active_connection(p_org, p_channel)) as conn) c
   where not (p_channel = 'shopify' and p_action in ('send_tracking', 'update_tracking')
              and exists (select 1 from public.store_orders so where so.id = p_so and so.cancelled_at is not null))
  on conflict (store_order_id, action) do nothing
$function$;

-- ───────── 2. the claim: line items, update_tracking, cancelled orders ─────────
drop function if exists public.c1_shopify_task_claim(text, text, integer);
create function public.c1_shopify_task_claim(p_worker text, p_shop_domain text, p_limit integer default 10)
returns table(id uuid, action text, detail jsonb, attempts integer, store_order_id uuid, org_id uuid, channel text,
              store_connection_id uuid, external_order_id text, external_order_name text, order_number text,
              lease_id uuid, octopus_location_id text, fulfillment_service_id text,
              fulfillment_id text, lines jsonb)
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

  -- cancelled orders never produce tracking: close what is still waiting for this shop
  update public.dropship_channel_tasks t
     set status = 'not_needed', done_at = now(), lease_id = null, next_attempt_at = null,
         last_error = 'ORDER_CANCELLED: the order was cancelled; no tracking is sent.'
    from public.store_orders so, public.store_connections c
   where so.id = t.store_order_id and so.cancelled_at is not null
     and t.status = 'waiting_store' and t.channel = 'shopify' and t.action in ('send_tracking', 'update_tracking')
     and c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
     and c.platform = 'shopify' and lower(c.shop_domain) = v_shop;

  return query
  with picked as (
    select t.id, c.id as conn
      from public.dropship_channel_tasks t
      join public.store_connections c
        on c.id = coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel))
       and c.platform = 'shopify' and c.status = 'active' and lower(c.shop_domain) = v_shop
      join public.store_orders so0 on so0.id = t.store_order_id and so0.cancelled_at is null
     where t.status = 'waiting_store' and t.channel = 'shopify'
       and (t.next_attempt_at is null or t.next_attempt_at <= now())
       and (t.action = 'send_tracking'
            or (t.action = 'update_tracking'
                and coalesce(t.detail ->> 'reship_store_order_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                and exists (select 1 from public.dropship_channel_tasks f
                             where f.store_order_id = t.store_order_id and f.action = 'send_tracking' and f.status = 'done'
                               and f.external_ref is not null)
                and exists (select 1 from public.wh_orders w
                             where w.store_order_id = (t.detail ->> 'reship_store_order_id')::uuid and w.status = 'shipped')))
     order by t.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update of t skip locked),
  upd as (
    update public.dropship_channel_tasks t
       set attempts = t.attempts + 1, store_connection_id = picked.conn, lease_id = gen_random_uuid(),
           next_attempt_at = now() + make_interval(mins => 10)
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
         end
    from upd u
    join public.store_orders so on so.id = u.store_order_id
    join public.store_connections c on c.id = u.store_connection_id
    left join public.wh_orders rw
      on u.action = 'update_tracking' and rw.store_order_id = (u.detail ->> 'reship_store_order_id')::uuid;
end $$;

revoke all on function public.c1_shopify_task_claim(text, text, integer) from public, anon, authenticated;
grant execute on function public.c1_shopify_task_claim(text, text, integer) to service_role;
