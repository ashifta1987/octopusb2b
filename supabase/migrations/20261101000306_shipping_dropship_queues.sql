-- 306 · Shipping › Dropshipping: one read-only control tower over both shipping options. No new table, no copy of order
-- state, no action — every row links to the warehouse screen that performs the next step.
--   · Self ship        — read from ds_collections (296/304) + store_orders + the warehouse order (wh_orders).
--   · Octopus shipping — read from wh_orders (source 'dropship', the store order is octopus_ships) + wh_shipments
--                        (label, carrier service) + wh_dispatches (hand-over batch, manifest).
-- An order is in exactly one queue: it is Self ship when it has a collection record, Octopus shipping otherwise.
-- Same audience as the two screens it aggregates (Warehouse › Collections and Shipping › Dispatch): staff who are not
-- distributor-restricted, and only rows of warehouses they can see (wh_sees) — nobody new.
create or replace function public.ship_dropship_queues(p_warehouse text default null, p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  if not (auth.uid() is not null and public.is_staff() and not public.distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'self_ship', coalesce((
      select jsonb_agg(r order by r ->> 'sort') from (
        select jsonb_build_object(
          'store_order_id', so.id, 'order_number', so.order_number, 'warehouse_code', c.warehouse_code,
          'wh_order_code', o.code, 'wh_status', o.status,
          'stage', case
            when c.status = 'cancelled' or so.cancelled_at is not null then 'cancelled'
            when c.status = 'collected' then 'collected'
            when c.status = 'booked' then 'booked'
            when c.status = 'ready' then 'ready'
            when so.payment_state = 'unpaid' then 'awaiting_payment'
            else 'awaiting_ready' end,
          'collection_date', c.collection_date, 'carrier_name', c.carrier_name, 'carrier_ref', c.carrier_ref,
          'ready_at', c.ready_at, 'booked_at', c.booked_at, 'collected_by_name', c.collected_by_name, 'released_at', c.released_at,
          'has_proof', c.proof_path is not null,
          -- where the next physical step happens
          'next_href', case
            when c.status in ('ready', 'booked', 'collected') then '/office/warehouse/collections'
            when o.code is not null then '/office/warehouse/orders/' || o.code
            else '/office/warehouse/orders?source=dropship' end,
          'sort', case c.status when 'ready' then '1' when 'booked' then '1' when 'awaiting_payment' then '2' else '3' end
                  || coalesce(to_char(c.collection_date, 'YYYYMMDD'), '99999999') || to_char(c.created_at, 'YYYYMMDDHH24MISS')) r
          from public.ds_collections c
          join public.store_orders so on so.id = c.store_order_id
          left join lateral (select w.code, w.status from public.wh_orders w
                              where w.store_order_id = so.id and w.status <> 'cancelled' order by w.created_at desc limit 1) o on true
         where public.wh_sees(c.warehouse_code)
           and (p_warehouse is null or c.warehouse_code = p_warehouse)
           and (c.status not in ('collected', 'cancelled') or c.updated_at >= v_since)
           and not (c.status = 'awaiting_payment' and so.payment_state = 'unpaid' and so.cancelled_at is not null)
      ) x), '[]'::jsonb),
    'octopus_shipping', coalesce((
      select jsonb_agg(r order by r ->> 'sort') from (
        select jsonb_build_object(
          'store_order_id', so.id, 'order_number', so.order_number, 'warehouse_code', o.warehouse_code,
          'wh_order_code', o.code, 'wh_status', o.status,
          'stage', case
            when o.status = 'cancelled' or so.cancelled_at is not null then 'cancelled'
            when o.status = 'exception' then 'exception'
            when d.status = 'closed' or o.status = 'shipped' then 'dispatched'
            when o.status = 'packed' and s.id is not null then 'labelled'
            when o.status = 'packed' then 'packed'
            else 'awaiting_pick_pack' end,
          'carrier_service', s.service_name, 'tracking_no', s.tracking_no,
          'dispatch_code', d.code, 'manifest_no', d.manifest_no, 'dispatched_at', coalesce(d.closed_at, o.shipped_at),
          'packed_at', o.packed_at,
          'next_href', case
            when o.status in ('packed', 'shipped') then '/office/shipping/dispatch'
            else '/office/warehouse/orders/' || o.code end,
          'sort', case when o.status in ('new', 'allocated', 'picking', 'picked', 'packing', 'exception') then '2'
                       when o.status = 'packed' then '1' else '3' end || to_char(o.created_at, 'YYYYMMDDHH24MISS')) r
          from public.wh_orders o
          join public.store_orders so on so.id = o.store_order_id
          left join lateral (select x.id, x.service_name, x.tracking_no, x.dispatch_id from public.wh_shipments x
                              where x.order_id = o.id and x.status <> 'voided' order by x.created_at desc limit 1) s on true
          left join public.wh_dispatches d on d.id = s.dispatch_id
         where o.source = 'dropship'
           and not exists (select 1 from public.ds_collections c where c.store_order_id = so.id)
           and public.wh_sees(o.warehouse_code)
           and (p_warehouse is null or o.warehouse_code = p_warehouse)
           and (o.status not in ('shipped', 'cancelled') or o.updated_at >= v_since)
      ) x), '[]'::jsonb));
end $$;
revoke all on function public.ship_dropship_queues(text, integer) from public, anon;
grant execute on function public.ship_dropship_queues(text, integer) to authenticated, service_role;
