CREATE OR REPLACE FUNCTION public.wh_allocate(p_order uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  v_pref text;
  v_wh text;
  r record;
  l public.wh_order_lines;
begin
  select * into o from public.wh_orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.status <> 'new' then return o.warehouse_code; end if;
  -- Validate the order against its source before releasing any prior reservation.
  if not exists(select 1 from public.wh_order_lines where order_id=o.id) then return null; end if;
  for l in select * from public.wh_order_lines where order_id=o.id order by item_id for share loop
    if exists(select 1 from ops_workflow.pool_receiving where item_id=l.item_id) then
      raise exception 'OWNER_MISMATCH: MOQ Pool stock is reserved for its pool.';
    end if;
    if o.org_id is not null then
      perform 1 from public.wh_client_skus k where k.org_id=o.org_id and k.item_id=l.item_id for share;
      if not found then raise exception 'OWNER_MISMATCH: Check the client SKU on this order.'; end if;
    else
      if exists(select 1 from public.wh_client_skus k where k.item_id=l.item_id)
        or (select sum(si.qty) from public.store_order_items si where si.store_order_id=o.store_order_id and si.item_id=l.item_id) is distinct from l.qty::bigint
        or exists (
          select 1 from public.store_order_items si
          where si.store_order_id=o.store_order_id and si.item_id=l.item_id and not exists (
            select 1 from public.store_orders so join public.dropship_variants dv on dv.id=si.variant_id
            where so.id=si.store_order_id and dv.item_id=si.item_id and dv.product_id=si.product_id
              and (dv.pool_kind='public' or exists (
                select 1 from public.stock_owners own where own.id=dv.private_owner_id
                 and own.kind='merchant' and own.org_id=so.org_id))
          )
        ) then raise exception 'OWNER_MISMATCH: Check the store order, product and stock owner.'; end if;
    end if;
  end loop;
  v_pref := case when o.org_id is not null then (select c.preferred_warehouse from public.wh_clients c where c.org_id = o.org_id) else o.warehouse_code end;
  select w.code into v_wh
    from public.warehouses w
   where w.status = 'active'
     and not exists (
       select 1
         from public.wh_order_lines x
         left join public.warehouse_stock s on s.warehouse_id = w.code and s.item_id = x.item_id
        where x.order_id = o.id
          and coalesce(s.on_hand_qty - s.reserved_qty, 0)
              + case when o.store_order_id is null then 0 else coalesce((
                  select sum(m.qty)::integer from public.warehouse_stock_movements m
                   where m.store_order_id = o.store_order_id and m.warehouse_id = w.code and m.item_id = x.item_id and m.kind = 'reserve'
                     and not exists (select 1 from public.warehouse_stock_movements m2
                                      where m2.store_order_id = o.store_order_id and m2.warehouse_id = m.warehouse_id
                                        and m2.item_id = m.item_id and m2.kind in ('release', 'pick'))), 0) end
              < x.qty)
   order by (w.code = coalesce(v_pref, '')) desc, w.is_default desc, w.code
   limit 1 for share of w;
  if v_wh is null then return null; end if;
  begin
    if o.store_order_id is not null then
      for r in
        select m.warehouse_id, m.item_id, m.qty
          from public.warehouse_stock_movements m
         where m.store_order_id = o.store_order_id and m.kind = 'reserve'
           and not exists (select 1 from public.warehouse_stock_movements m2
                            where m2.store_order_id = o.store_order_id and m2.warehouse_id = m.warehouse_id
                              and m2.item_id = m.item_id and m2.kind in ('release', 'pick'))
         order by m.warehouse_id, m.item_id
      loop
        perform public.wh_release_store_order_reserve(o.store_order_id, r.item_id, r.qty, r.warehouse_id, 'Moved to warehouse order ' || o.code);
      end loop;
    end if;
    for l in select * from public.wh_order_lines where order_id = o.id order by item_id loop
      perform public.wh_post_order_movement(o.id, l.item_id, 'reserve', l.qty, 'Warehouse order ' || o.code || ' allocated', v_wh);
    end loop;
  exception when others then
    -- someone took the stock between the check and the reservation: the order waits (everything above is undone)
    if sqlerrm like 'INSUFFICIENT_AVAILABLE_STOCK%' then return null; end if;
    raise;
  end;
  update public.wh_orders set warehouse_code = v_wh, status = 'allocated', allocated_at = now(), updated_at = now() where id = o.id;
  perform write_audit('wh_order.allocated', 'wh_orders', o.id::text, jsonb_build_object('code', o.code, 'warehouse', v_wh));
  return v_wh;
end $function$
;
