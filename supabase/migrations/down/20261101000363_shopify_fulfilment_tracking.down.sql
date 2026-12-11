-- Down for 20261101000363_shopify_fulfilment_tracking.sql: restores 357's c1_shopify_task_claim (send_tracking only, no line
-- items / fulfillment_id) and 358's ds_order_channel_task (no cancelled-order guard). Function-only; no data is changed.
-- Tasks closed as not_needed with ORDER_CANCELLED stay closed (their orders are cancelled).

CREATE OR REPLACE FUNCTION public.ds_order_channel_task(p_so uuid, p_org uuid, p_channel text, p_action text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- CONN S1: every channel with an ACTIVE store connection waits for the store (Shopify keeps waiting for its Step 5 app)
  -- 358: the order's own connection first (two stores of one org on the same platform), else the org's active connection
  insert into public.dropship_channel_tasks (store_order_id, org_id, channel, action, status, detail, store_connection_id)
  select p_so, p_org, p_channel, p_action,
         case when p_channel = 'shopify' or c.conn is not null then 'waiting_store' else 'not_needed' end,
         coalesce(p_detail, '{}'::jsonb), c.conn
    from (select coalesce((select so.store_connection_id from public.store_orders so where so.id = p_so),
                          public.c1_active_connection(p_org, p_channel)) as conn) c
  on conflict (store_order_id, action) do nothing
$function$;

drop function if exists public.c1_shopify_task_claim(text, text, integer);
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

revoke all on function public.c1_shopify_task_claim(text, text, integer) from public, anon, authenticated;
grant execute on function public.c1_shopify_task_claim(text, text, integer) to service_role;
