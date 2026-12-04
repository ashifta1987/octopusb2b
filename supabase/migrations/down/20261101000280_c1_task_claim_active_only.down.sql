-- Undo 280: restore c1_task_claim exactly as before.

CREATE OR REPLACE FUNCTION public.c1_task_claim(p_limit integer)
 RETURNS TABLE(id uuid, action text, detail jsonb, attempts integer, store_order_id uuid, org_id uuid, channel text, store_connection_id uuid, external_order_id text, external_order_name text, order_number text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  return query
  with picked as (
    select t.id, coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel)) as conn
      from public.dropship_channel_tasks t
     where t.status = 'waiting_store' and t.channel <> 'shopify' and (t.next_attempt_at is null or t.next_attempt_at <= now())
     order by t.created_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update of t skip locked)
  update public.dropship_channel_tasks t set attempts = t.attempts + 1, store_connection_id = picked.conn,
         next_attempt_at = now() + make_interval(mins => 10)
    from picked, public.store_orders so, public.store_connections c
   where t.id = picked.id and so.id = t.store_order_id and c.id = picked.conn and c.status = 'active'
  returning t.id, t.action, t.detail, t.attempts, t.store_order_id, t.org_id, t.channel, t.store_connection_id, so.external_order_id, so.external_order_name, so.order_number;
end $function$;
