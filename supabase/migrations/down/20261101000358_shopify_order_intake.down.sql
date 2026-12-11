-- down 358 · Shopify order intake. Drops the two Shopify RPCs + outcome helper, restores ds_order_channel_task exactly as
-- installed by 20261101000260_conn_s1_runtime.sql, drops the per-store unique index and the two store_orders columns
-- (store_connection_id / external_parent_order_id values are lost; no other data is touched).
drop function if exists public.ds_shopify_cancellation_request(text, text, text);
drop function if exists public.ds_shopify_fulfillment_request(text, jsonb, text);
drop function if exists public.ds_shopify_order_outcome(uuid);

CREATE OR REPLACE FUNCTION public.ds_order_channel_task(p_so uuid, p_org uuid, p_channel text, p_action text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- CONN S1: every channel with an ACTIVE store connection waits for the store (Shopify keeps waiting for its Step 5 app)
  insert into public.dropship_channel_tasks (store_order_id, org_id, channel, action, status, detail, store_connection_id)
  values (p_so, p_org, p_channel, p_action,
          case when p_channel = 'shopify' or public.c1_active_connection(p_org, p_channel) is not null then 'waiting_store' else 'not_needed' end,
          coalesce(p_detail, '{}'::jsonb), public.c1_active_connection(p_org, p_channel))
  on conflict (store_order_id, action) do nothing
$function$;

drop index if exists public.store_orders_connection_ext_uidx;
alter table public.store_orders drop column if exists external_parent_order_id;
alter table public.store_orders drop column if exists store_connection_id;
