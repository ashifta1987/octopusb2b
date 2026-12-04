-- Integration fix 2 (owner, 1 Dec 2026): store tasks for a paused/disconnected store must not block everyone else.
-- c1_task_claim picked the oldest N waiting tasks first and only then dropped the ones whose store connection was not
-- active. Those tasks were never updated, so they stayed the oldest and were picked again on every run: once N of them
-- piled up (N = batch size, default 50), no task for any healthy store was ever claimed.
-- Fix: filter to tasks with an active connection inside the "picked" step. Tasks for inactive stores simply wait
-- (untouched, attempts not spent) until the store is reconnected. Body otherwise identical; grants are kept.
-- Down: supabase/migrations/down/20261101000280_c1_task_claim_active_only.down.sql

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
    select t.id, x.conn
      from public.dropship_channel_tasks t
      cross join lateral (select coalesce(t.store_connection_id, public.c1_active_connection(t.org_id, t.channel)) as conn) x
      join public.store_connections c on c.id = x.conn and c.status = 'active'  -- 280: only tasks that can actually run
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
