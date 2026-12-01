-- Support lookup (owner, 1 Dec 2026): after 281 a dropship buyer only has OUR reference (WS-000123). Staff must find the
-- shipment from that alone. Today the warehouse Orders search (wh_orders_board, p_q) matches only WO-…, the client
-- reference or DSO-…, and only within the chosen status (default "All open"), so a shipped order quoted by WS-… is not found.
-- Change: p_q also matches a label code (WS-…) or the carrier's tracking number, and a looked-up reference is found in
-- every status (the search is exact-match only — see the comment in the function). Nothing else changes; grants are kept.
-- STAFF ONLY: wh_orders_board refuses anyone who is not staff (is_staff(): a staff role + 2FA session) and every caller is
-- a staff page (/office/warehouse/orders, /ods/office/warehouse/orders, the staff Dropship pack redirect). It is not a
-- merchant-facing path, so accepting a carrier number here is not a confirmation oracle.
-- Index: tracking_no had no usable index (the unique one is partial and leads with carrier). A plain btree on tracking_no
-- keeps the new lookup an index scan as wh_shipments grows with every parcel.
-- Down: supabase/migrations/down/20261101000282_wh_orders_search_by_label_reference.down.sql

create index if not exists wh_shipments_tracking_no_idx on public.wh_shipments (tracking_no);

CREATE OR REPLACE FUNCTION public.wh_orders_board(p_warehouse text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_source text DEFAULT NULL::text, p_q text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_q text := nullif(upper(btrim(coalesce(p_q, ''))), '');
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'orders', coalesce((
      select jsonb_agg(public.wh_order_row(o) order by o.created_at desc)
        from (select x.id from public.wh_orders x
               where (p_warehouse is null or x.warehouse_code = p_warehouse) and public.wh_sees(x.warehouse_code)
                 -- 282: the search box is EXACT-MATCH ONLY (references, never free text), so a looked-up reference is found
                 -- in any status and returns only the order(s) carrying that exact reference. If free-text search is ever
                 -- added, it must keep this status filter, or everyday searching returns years of closed orders.
                 and (v_q is not null or p_status is null or x.status = p_status or (p_status = 'open' and x.status in ('new', 'allocated', 'picking', 'picked', 'packing', 'exception')))
                 and (p_source is null or x.source = p_source or (p_source = 'client' and x.source like 'client\_%'))
                 and (v_q is null or x.code = v_q or upper(coalesce(x.external_ref, '')) = v_q
                      or exists (select 1 from public.store_orders so where so.id = x.store_order_id and so.order_number = v_q)
                      -- 282: our label reference (WS-…, the only number a dropship buyer has after 281) or the carrier's
                      -- number (stored upper-case by a check constraint). Both are index lookups (code: unique index;
                      -- tracking_no: wh_shipments_tracking_no_idx below), then the order by id.
                      or x.id in (select s.order_id from public.wh_shipments s where s.code = v_q or s.tracking_no = v_q))
               order by x.created_at desc limit 300) q
        join public.wh_orders o on o.id = q.id), '[]'::jsonb),
    'counts', coalesce((
      select jsonb_object_agg(status, n) from (
        select o.status, count(*) n from public.wh_orders o
         where (p_warehouse is null or o.warehouse_code = p_warehouse) and public.wh_sees(o.warehouse_code)
           and o.status not in ('cancelled', 'shipped')
         group by o.status) c), '{}'::jsonb),
    'can_import', public.wh_can_any('pick'),
    'dropship_ready', case when public.wh_can_any('pick') then coalesce((
      select jsonb_agg(jsonb_build_object('id', so.id, 'order_number', so.order_number, 'created_at', so.created_at,
               'items', (select count(*) from public.store_order_items i where i.store_order_id = so.id),
               'units', (select coalesce(sum(i.qty), 0) from public.store_order_items i where i.store_order_id = so.id)) order by so.created_at)
        from public.store_orders so
       where so.cancelled_at is null and not exists (select 1 from public.wh_orders w where w.store_order_id = so.id)
         and exists (select 1 from public.dropship_handoffs h where h.store_order_id = so.id and h.handoff_type = 'warehouse_pick_pack')
         and public.wh_dropship_is_ready(so.id)), '[]'::jsonb) else '[]'::jsonb end);
end $function$;
