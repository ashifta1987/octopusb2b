-- A single scan namespace per client covers both barcode and SKU.
lock table public.wh_client_skus in share row exclusive mode;
create table ops_workflow.client_scan_codes (
 org_id uuid not null, code text not null, sku_id uuid not null references public.wh_client_skus(id) on delete cascade,
 primary key(org_id,code)
);
create index client_scan_codes_sku on ops_workflow.client_scan_codes(sku_id);
alter table ops_workflow.client_scan_codes enable row level security;
revoke all on ops_workflow.client_scan_codes from public,anon,authenticated;
insert into ops_workflow.client_scan_codes
select distinct org_id,upper(c),id from public.wh_client_skus cross join lateral unnest(array[sku,barcode]) c where c is not null;
create function public.wh_sync_client_scan_codes() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from ops_workflow.client_scan_codes where sku_id=new.id;
 insert into ops_workflow.client_scan_codes
 select distinct new.org_id,upper(c),new.id from unnest(array[new.sku,new.barcode]) c where c is not null;
 return new;
exception when unique_violation then raise exception 'DUPLICATE_SCAN_CODE: This SKU or barcode belongs to another product for this client.';
end $$;
revoke all on function public.wh_sync_client_scan_codes() from public,anon,authenticated;
create trigger wh_sync_client_scan_codes after insert or update of org_id,sku,barcode on public.wh_client_skus
 for each row execute function public.wh_sync_client_scan_codes();
CREATE OR REPLACE FUNCTION public.wh_putaway(p_lot uuid, p_bin uuid, p_qty integer, p_pallet uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lot public.wh_lots;
  v_bin public.wh_bins;
  v_pal public.wh_pallets;
  v_cur text;
  v_free integer;
  v_on_hand integer;
  v_placed bigint;
begin
  select * into v_lot from public.wh_lots where id = p_lot for update;
  if v_lot.id is null then raise exception 'NOT_FOUND: lot not found'; end if;
  if not public.wh_can('putaway', v_lot.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=v_lot.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if v_lot.status <> 'released' then raise exception 'LOT_BLOCKED: % is blocked until a supervisor approves it', v_lot.lot_code; end if;
  select * into v_bin from public.wh_bins where id = p_bin for update;
  if v_bin.id is null then raise exception 'NOT_FOUND: bin not found'; end if;
  if v_bin.warehouse_code <> v_lot.warehouse_code then raise exception 'WRONG_WAREHOUSE: bin % is at %, lot % is at %', v_bin.code, v_bin.warehouse_code, v_lot.lot_code, v_lot.warehouse_code; end if;
  if v_bin.status = 'blocked' then raise exception 'BIN_BLOCKED: % is blocked (%); choose another bin', v_bin.code, v_bin.block_reason; end if;
  if v_bin.status <> 'active' then raise exception 'BIN_ARCHIVED: % is archived; choose another bin', v_bin.code; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY: enter how many units go into the bin'; end if;
  v_free := public.wh_lot_free(p_lot);
  if p_qty > v_free then raise exception 'NOT_ENOUGH_UNPLACED: % has % unit(s) left to put away', v_lot.lot_code, v_free; end if;
  -- lock the on-hand row so placement and stock changes are serialised
  select on_hand_qty into v_on_hand from public.warehouse_stock where warehouse_id = v_lot.warehouse_code and item_id = v_lot.item_id for update;
  select coalesce(sum(qty), 0) into v_placed from public.wh_bin_stock where warehouse_code = v_lot.warehouse_code and item_id = v_lot.item_id;
  if v_placed + p_qty > coalesce(v_on_hand, 0) then
    raise exception 'PLACEMENT_EXCEEDS_ON_HAND: only % unit(s) are on hand and % already in bins', coalesce(v_on_hand, 0), v_placed;
  end if;
  if p_pallet is not null then
    select * into v_pal from public.wh_pallets where id = p_pallet for update;
    if v_pal.id is null then raise exception 'NOT_FOUND: pallet not found'; end if;
    if v_pal.warehouse_code <> v_lot.warehouse_code then raise exception 'WRONG_WAREHOUSE: % is at %', v_pal.code, v_pal.warehouse_code; end if;
    if v_pal.status not in ('open', 'stored') then raise exception 'PALLET_CLOSED: % is %', v_pal.code, v_pal.status; end if;
    if v_pal.org_id is distinct from v_lot.org_id then raise exception 'PALLET_OWNER_MISMATCH: % holds another owner''s stock', v_pal.code; end if;
    if v_pal.status = 'stored' and v_pal.bin_id <> p_bin then
      select code into v_cur from public.wh_bins where id = v_pal.bin_id;
      raise exception 'PALLET_IN_OTHER_BIN: % is in %; put away to that bin or move the pallet first', v_pal.code, v_cur;
    end if;
    update public.wh_pallets set status = 'stored', bin_id = p_bin, updated_at = now() where id = p_pallet;
  end if;
  perform public.wh_add_to_bin(v_lot.warehouse_code, p_bin, v_lot.item_id, p_lot, p_pallet, p_qty);
  insert into public.wh_location_moves (warehouse_code, kind, item_id, lot_id, pallet_id, to_bin, qty, actor_id)
  values (v_lot.warehouse_code, 'putaway', v_lot.item_id, p_lot, p_pallet, p_bin, p_qty, auth.uid());
  perform write_audit('wh_putaway.recorded', 'wh_lots', p_lot::text,
    jsonb_build_object('lot', v_lot.lot_code, 'bin', v_bin.code, 'pallet', v_pal.code, 'qty', p_qty, 'left', v_free - p_qty));
  return jsonb_build_object('lot', v_lot.lot_code, 'bin', v_bin.code, 'pallet', v_pal.code, 'qty', p_qty, 'left', v_free - p_qty);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_move_bin_stock(p_from_bin uuid, p_to_bin uuid, p_item uuid, p_lot uuid, p_qty integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from public.wh_bins;
  v_to public.wh_bins;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_taken jsonb;
  t jsonb;
begin
  if p_from_bin = p_to_bin then raise exception 'SAME_BIN: choose a different bin to move to'; end if;
  -- lock both bins in a fixed order (no deadlock between opposite moves)
  perform 1 from public.wh_bins where id in (p_from_bin, p_to_bin) order by id for update;
  select * into v_from from public.wh_bins where id = p_from_bin;
  select * into v_to from public.wh_bins where id = p_to_bin;
  if v_from.id is null or v_to.id is null then raise exception 'NOT_FOUND: bin not found'; end if;
  if not public.wh_can('putaway', v_from.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=v_from.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if v_from.warehouse_code <> v_to.warehouse_code then raise exception 'WRONG_WAREHOUSE: use a transfer to move stock between warehouses'; end if;
  if v_to.status = 'blocked' then raise exception 'BIN_BLOCKED: % is blocked (%); choose another bin', v_to.code, v_to.block_reason; end if;
  if v_to.status <> 'active' then raise exception 'BIN_ARCHIVED: % is archived; choose another bin', v_to.code; end if;
  if p_item is null or p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY: enter how many units to move'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why the stock moves'; end if;
  begin
    v_taken := public.wh_take_from_bin(p_from_bin, p_item, p_lot, p_qty);
  exception when others then
    if sqlerrm like 'NOT_ENOUGH_IN_BIN%' then raise exception 'NOT_ENOUGH_IN_BIN: % holds fewer than % unit(s) of this product%', v_from.code, p_qty,
      case when p_lot is null then '' else ' from this lot' end; end if;
    raise;
  end;
  for t in select * from jsonb_array_elements(v_taken) loop
    perform public.wh_add_to_bin(v_to.warehouse_code, p_to_bin, p_item, (t ->> 'lot_id')::uuid, null, (t ->> 'qty')::integer);
    insert into public.wh_location_moves (warehouse_code, kind, item_id, lot_id, pallet_id, from_bin, to_bin, qty, reason, actor_id)
    values (v_from.warehouse_code, 'move', p_item, (t ->> 'lot_id')::uuid, (t ->> 'pallet_id')::uuid, p_from_bin, p_to_bin, (t ->> 'qty')::integer, v_reason, auth.uid());
  end loop;
  perform write_audit('wh_bin_stock.moved', 'wh_bins', p_from_bin::text,
    jsonb_build_object('from', v_from.code, 'to', v_to.code, 'item_id', p_item, 'lot_id', p_lot, 'qty', p_qty, 'reason', v_reason, 'taken', v_taken));
  return jsonb_build_object('from', v_from.code, 'to', v_to.code, 'qty', p_qty);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_move_pallet(p_pallet uuid, p_to_bin uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pal public.wh_pallets;
  v_to public.wh_bins;
  v_from_code text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_pal from public.wh_pallets where id = p_pallet for update;
  if v_pal.id is null then raise exception 'NOT_FOUND: pallet not found'; end if;
  if not public.wh_can('putaway', v_pal.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=v_pal.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if v_pal.status <> 'stored' then raise exception 'PALLET_NOT_STORED: % is not in a bin', v_pal.code; end if;
  select * into v_to from public.wh_bins where id = p_to_bin for update;
  if v_to.id is null then raise exception 'NOT_FOUND: bin not found'; end if;
  if v_to.warehouse_code <> v_pal.warehouse_code then raise exception 'WRONG_WAREHOUSE: use a transfer to move stock between warehouses'; end if;
  if v_to.id = v_pal.bin_id then raise exception 'SAME_BIN: the pallet is already there'; end if;
  if v_to.status = 'blocked' then raise exception 'BIN_BLOCKED: % is blocked (%); choose another bin', v_to.code, v_to.block_reason; end if;
  if v_to.status <> 'active' then raise exception 'BIN_ARCHIVED: % is archived; choose another bin', v_to.code; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why the pallet moves'; end if;
  select code into v_from_code from public.wh_bins where id = v_pal.bin_id;
  insert into public.wh_location_moves (warehouse_code, kind, item_id, lot_id, pallet_id, from_bin, to_bin, qty, reason, actor_id)
  select v_pal.warehouse_code, 'pallet_move', b.item_id, b.lot_id, p_pallet, v_pal.bin_id, p_to_bin, b.qty, v_reason, auth.uid()
    from public.wh_bin_stock b where b.pallet_id = p_pallet;
  update public.wh_bin_stock set bin_id = p_to_bin, updated_at = now() where pallet_id = p_pallet;
  update public.wh_pallets set bin_id = p_to_bin, updated_at = now() where id = p_pallet;
  perform write_audit('wh_pallet.moved', 'wh_pallets', p_pallet::text, jsonb_build_object('code', v_pal.code, 'from', v_from_code, 'to', v_to.code, 'reason', v_reason));
  return jsonb_build_object('pallet', v_pal.code, 'from', v_from_code, 'to', v_to.code);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_pick_scan(p_order uuid, p_bin text, p_code text, p_qty integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  l public.wh_order_lines;
  b public.wh_bins;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_bin text := upper(btrim(coalesce(p_bin, '')));
  v_qty integer := coalesce(p_qty, 1);
  v_old_lot_id uuid;
  v_old_lot text;
  v_old_bin text;
  v_in_bin integer;
  v_mov uuid;
  r record;
  v_left integer;
  v_take integer;
  v_taken jsonb := '[]'::jsonb;
  v_done boolean;
begin
  select * into o from public.wh_orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('pick', o.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=o.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if o.status not in ('allocated', 'picking') then raise exception 'INVALID_STEP: % is %, not ready to pick', o.code, o.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  if v_qty < 1 or v_qty > 10000 then raise exception 'INVALID_QTY: pick 1 to 10,000 units at a time'; end if;
  if v_code = '' then raise exception 'SCAN_ITEM: scan or type the product'; end if;
  if v_bin = '' then raise exception 'SCAN_BIN: scan or type the bin'; end if;

  if (select count(distinct item_id) from public.wh_order_lines where order_id=o.id
      and (upper(sku)=v_code or upper(barcode)=v_code))>1 then
    raise exception 'AMBIGUOUS_SCAN: Multiple products match. Use a unique product code.';
  end if;
  select * into l from public.wh_order_lines
   where order_id = o.id and (upper(sku) = v_code or upper(coalesce(barcode, '')) = v_code)
   order by (picked_qty + short_qty < qty) desc, id limit 1;
  if l.id is null then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_code, 'wrong_item', null, v_qty, format('%s is not on order %s', v_code, o.code));
  end if;
  if l.picked_qty + l.short_qty + v_qty > l.qty then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_code, 'too_many', l.id, v_qty,
      format('Only %s more of %s needed', l.qty - l.picked_qty - l.short_qty, l.sku));
  end if;
  if v_bin like o.warehouse_code||'-%-%-%' then v_bin:=substr(v_bin,length(o.warehouse_code)+2); end if;
  select * into b from public.wh_bins where warehouse_code = o.warehouse_code and code = v_bin for update;
  if b.id is not null and b.status <> 'active' then raise exception 'BIN_BLOCKED: Scan an active bin.'; end if;
  if b.id is null then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_bin, 'unknown_bin', l.id, v_qty, format('There is no bin %s at %s', v_bin, o.warehouse_code));
  end if;

  -- the oldest lot of this owner's units in any bin here (FIFO)
  select t.id, t.lot_code, n.code into v_old_lot_id, v_old_lot, v_old_bin
    from public.wh_bin_stock s join public.wh_lots t on t.id = s.lot_id join public.wh_bins n on n.id = s.bin_id
   where n.status='active' and s.warehouse_code = o.warehouse_code and s.item_id = l.item_id and t.org_id is not distinct from o.org_id and t.status = 'released'
   order by coalesce(t.original_received_at,t.created_at), t.lot_code, (s.pallet_id is not null), n.code
   limit 1;
  if v_old_lot is null then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_bin, 'not_in_bin', l.id, v_qty,
      format('No %s is in a bin at %s; it must be put away first', l.sku, o.warehouse_code));
  end if;
  select coalesce(sum(s.qty), 0)::integer into v_in_bin
    from public.wh_bin_stock s join public.wh_lots t on t.id = s.lot_id
   where s.bin_id = b.id and s.item_id = l.item_id and t.org_id is not distinct from o.org_id and t.status = 'released';
  if v_in_bin = 0 then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_bin, 'not_in_bin', l.id, v_qty,
      format('%s holds no %s; take it from %s', v_bin, l.sku, v_old_bin));
  end if;
  -- FIFO: the scanned bin must hold the oldest lot (by receipt time, then lot number)
  if not exists (select 1 from public.wh_bin_stock s where s.bin_id = b.id and s.lot_id = v_old_lot_id) then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_bin, 'not_fifo', l.id, v_qty,
      format('Take %s from %s first (%s is older)', l.sku, v_old_bin, v_old_lot));
  end if;
  if v_in_bin < v_qty then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pick', v_bin, 'not_in_bin', l.id, v_qty,
      format('%s holds only %s of %s; pick %s here, then scan the next bin', v_bin, v_in_bin, l.sku, v_in_bin));
  end if;

  select coalesce(sum(qty),0) into v_in_bin from public.wh_bin_stock where bin_id=b.id and lot_id=v_old_lot_id;
  if v_qty>v_in_bin then
    return public.wh_scan_reject(o.id,o.warehouse_code,'pick',v_bin,'not_fifo',l.id,v_qty,
      format('Pick %s from lot %s first, then scan the next lot.',v_in_bin,v_old_lot));
  end if;
  -- ledger first (reserved → out; never more than reserved), then the units leave the bin (deferred on-hand check passes)
  v_mov := public.wh_post_order_movement(o.id, l.item_id, 'pick', v_qty, format('Order %s picked from %s', o.code, v_bin), o.warehouse_code);
  v_left := v_qty;
  for r in
    select s.id, s.lot_id, s.pallet_id, s.qty
      from public.wh_bin_stock s join public.wh_lots t on t.id = s.lot_id
     where s.bin_id = b.id and s.lot_id=v_old_lot_id and s.item_id = l.item_id and t.org_id is not distinct from o.org_id and t.status = 'released'
     order by coalesce(t.original_received_at,t.created_at), t.lot_code, (s.pallet_id is not null), s.id
     for update of s
  loop
    exit when v_left = 0;
    v_take := least(v_left, r.qty);
    if v_take = r.qty then delete from public.wh_bin_stock where id = r.id;
    else update public.wh_bin_stock set qty = qty - v_take, updated_at = now() where id = r.id; end if;
    if r.pallet_id is not null and not exists (select 1 from public.wh_bin_stock where pallet_id = r.pallet_id) then
      update public.wh_pallets set status = 'broken', bin_id = null, updated_at = now() where id = r.pallet_id;
    end if;
    insert into public.wh_pick_records (order_id, line_id, warehouse_code, item_id, lot_id, bin_id, pallet_id, qty, movement_id, picked_by)
    values (o.id, l.id, o.warehouse_code, l.item_id, r.lot_id, b.id, r.pallet_id, v_take, v_mov, auth.uid());
    v_taken := v_taken || jsonb_build_object('lot_id', r.lot_id, 'pallet_id', r.pallet_id, 'qty', v_take);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then raise exception 'NOT_ENOUGH_IN_BIN: % changed while picking; scan again', v_bin; end if;

  update public.wh_order_lines set picked_qty = picked_qty + v_qty where id = l.id;
  insert into public.wh_scan_log (order_id, warehouse_code, station, code, result, line_id, qty, actor_id)
  values (o.id, o.warehouse_code, 'pick', v_code, 'ok', l.id, v_qty, auth.uid());
  v_done := not exists (select 1 from public.wh_order_lines where order_id = o.id and picked_qty + short_qty < qty);
  update public.wh_orders
     set status = case when v_done then 'picked' else 'picking' end,
         picked_at = case when v_done then now() else picked_at end, updated_at = now()
   where id = o.id;
  perform write_audit('wh_order.pick_recorded', 'wh_orders', o.id::text,
    jsonb_build_object('code', o.code, 'bin', v_bin, 'sku', l.sku, 'qty', v_qty, 'movement_id', v_mov, 'taken', v_taken));
  if v_done then perform write_audit('wh_order.picked', 'wh_orders', o.id::text, jsonb_build_object('code', o.code)); end if;
  return jsonb_build_object('ok', true, 'result', 'ok', 'sku', l.sku, 'line_left', l.qty - l.picked_qty - l.short_qty - v_qty,
                            'status', case when v_done then 'picked' else 'picking' end,
                            'message', format('%s × %s picked from %s', v_qty, l.sku, v_bin));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_pack_scan(p_order uuid, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  l public.wh_order_lines;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_all boolean;
begin
  select * into o from public.wh_orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('pack', o.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=o.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if o.status not in ('picked', 'packing') then raise exception 'INVALID_STEP: % is %, not ready to pack', o.code, o.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  if v_code = '' then raise exception 'SCAN_ITEM: scan or type the product'; end if;
  if (select count(distinct item_id) from public.wh_order_lines where order_id=o.id
      and (upper(sku)=v_code or upper(barcode)=v_code))>1 then
    raise exception 'AMBIGUOUS_SCAN: Multiple products match. Use a unique product code.';
  end if;
  select * into l from public.wh_order_lines
   where order_id = o.id and (upper(sku) = v_code or upper(coalesce(barcode, '')) = v_code)
   order by (packed_qty < picked_qty) desc, id limit 1;
  if l.id is null then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pack', v_code, 'wrong_item', null, 1, format('%s is not in order %s — keep it out of the box', v_code, o.code));
  end if;
  if l.packed_qty >= l.picked_qty then
    return public.wh_scan_reject(o.id, o.warehouse_code, 'pack', v_code, 'too_many', l.id, 1, format('All %s of %s are already scanned', l.picked_qty, l.sku));
  end if;
  update public.wh_order_lines set packed_qty = packed_qty + 1 where id = l.id;
  insert into public.wh_scan_log (order_id, warehouse_code, station, code, result, line_id, qty, actor_id)
  values (o.id, o.warehouse_code, 'pack', v_code, 'ok', l.id, 1, auth.uid());
  if o.status = 'picked' then
    update public.wh_orders set status = 'packing', updated_at = now() where id = o.id;
    perform write_audit('wh_order.packing', 'wh_orders', o.id::text, jsonb_build_object('code', o.code));
  end if;
  v_all := not exists (select 1 from public.wh_order_lines where order_id = o.id and packed_qty < picked_qty);
  return jsonb_build_object('ok', true, 'result', 'ok', 'sku', l.sku, 'packed', l.packed_qty + 1, 'of', l.picked_qty, 'all_scanned', v_all,
                            'message', format('%s scanned (%s of %s)', l.sku, l.packed_qty + 1, l.picked_qty));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_item_label(p_item uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'sku', coalesce(k.sku,pl.code,dv.model_no),
    'name', coalesce(k.name, p.title, pp.title,dp.title),
    'barcode', k.barcode,
    'owner', case when k.id is null then 'octopus' else 'client' end)
    from public.item_master i
    left join public.wh_client_skus k on k.item_id = i.id
    left join public.products p on p.id = i.sourcing_product_id
    left join ops_workflow.pool_receiving r on r.item_id=i.id
    left join public.pools pl on pl.id=r.pool_id
    left join public.products pp on pp.id=pl.product_id
    left join public.dropship_variants dv on dv.item_id=i.id
    left join public.dropship_products dp on dp.id=dv.product_id
   where i.id = p_item
$function$
;
