-- Site and quantity checks on the existing receiving path.
CREATE OR REPLACE FUNCTION public.wh_check_in(p_slot uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.wh_dock_slots;
  v_asn public.wh_asns;
begin
  select * into v from public.wh_dock_slots where id = p_slot for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('receive', v.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  if v.status <> 'booked' then raise exception 'INVALID_STEP: only a booked slot can be checked in'; end if;
  if v.asn_id is null then raise exception 'NO_ASN: no stock notice is linked to this slot; link an ASN before check-in'; end if;
  select * into v_asn from public.wh_asns where id = v.asn_id for update;
  if v_asn.warehouse_code is distinct from v.warehouse_code then raise exception 'WRONG_WAREHOUSE'; end if;
  perform 1 from public.warehouses where code=v.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE'; end if;
  if v_asn.status <> 'booked' then raise exception 'ASN_NOT_OPEN: % is %', v_asn.code, v_asn.status; end if;
  update public.wh_dock_slots set status = 'arrived', arrived_at = now(), updated_at = now() where id = p_slot;
  update public.wh_asns set status = 'arrived', updated_at = now() where id = v.asn_id;
  perform write_audit('wh_dock.arrived', 'wh_dock_slots', p_slot::text, jsonb_build_object('asn', v_asn.code, 'dock', v.dock));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_count_line(p_line uuid, p_good integer, p_damaged integer, p_note text DEFAULT NULL::text, p_photos text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_line public.wh_asn_lines;
  v_asn public.wh_asns;
  v_pass smallint;
  v_first public.wh_counts;
  v_lot public.wh_lots;
  v_result text;
  v_counter uuid;
  v_recounter uuid;
begin
  select * into v_line from public.wh_asn_lines where id = p_line for update;
  if v_line.id is null then raise exception 'NOT_FOUND'; end if;
  select * into v_asn from public.wh_asns where id = v_line.asn_id for update;
  if not public.wh_can('receive', v_asn.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=v_asn.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE'; end if;
  if v_asn.status not in ('arrived', 'receiving') then raise exception 'NOT_ARRIVED: check the delivery in at the dock first'; end if;
  if p_good is null or p_damaged is null or p_good < 0 or p_damaged < 0 or p_good > 1000000 or p_damaged > 1000000 then
    raise exception 'INVALID_COUNT: enter the good and damaged quantities (0 or more)';
  end if;
  if v_line.status = 'pending' then
    v_pass := 1;
  elsif v_line.status = 'counted' then
    v_pass := 2;
    select * into v_first from public.wh_counts where line_id = p_line and pass = 1;
    if v_first.counted_by = auth.uid() then raise exception 'SECOND_COUNTER_REQUIRED: a different person must do the recount'; end if;
  else
    raise exception 'ALREADY_COUNTED: this line is %', v_line.status;
  end if;
  insert into public.wh_counts (line_id, pass, qty_good, qty_damaged, counted_by, photo_paths, note)
  values (p_line, v_pass, p_good, p_damaged, auth.uid(), p_photos, nullif(btrim(coalesce(p_note, '')), ''));
  if v_asn.status = 'arrived' then
    update public.wh_asns set status = 'receiving', updated_at = now() where id = v_asn.id;
  end if;
  if v_pass = 1 then
    v_counter := auth.uid();
  else
    v_counter := v_first.counted_by;
    v_recounter := auth.uid();
  end if;

  if p_good = v_line.expected_qty and p_damaged = 0 then
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by, counted_by, recounted_by, counted_at)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'released', auth.uid(), v_counter, v_recounter, now())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'accepted', received_good = p_good, received_damaged = 0, updated_at = now() where id = p_line;
    perform public.wh_post_inbound(v_line.item_id, p_good, v_asn.code || ' received · ' || v_lot.lot_code, v_asn.warehouse_code);
    v_result := 'accepted';
  elsif v_pass = 1 then
    update public.wh_asn_lines set status = 'counted', updated_at = now() where id = p_line;
    v_result := 'recount';
  else
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by, counted_by, recounted_by, counted_at)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'blocked', auth.uid(), v_counter, v_recounter, now())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'blocked', updated_at = now() where id = p_line;
    v_result := 'blocked';
  end if;
  perform write_audit('wh_count.recorded', 'wh_asn_lines', p_line::text,
    jsonb_build_object('asn', v_asn.code, 'pass', v_pass, 'good', p_good, 'damaged', p_damaged, 'expected', v_line.expected_qty,
                       'result', v_result, 'lot', v_lot.lot_code));
  perform public.wh_asn_check_received(v_asn.id);
  return jsonb_build_object('result', v_result, 'pass', v_pass, 'lot', v_lot.lot_code);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_approve_lot(p_lot uuid, p_qty integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lot public.wh_lots;
  v_line public.wh_asn_lines;
  v_asn public.wh_asns;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_first uuid;
  v_second uuid;
  v_damaged integer;
  v_max integer;
begin
  select * into v_lot from public.wh_lots where id = p_lot for update;
  if v_lot.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('approve_count', v_lot.warehouse_code) then raise exception 'FORBIDDEN: only a supervisor approves counts'; end if;
  if v_lot.status <> 'blocked' then raise exception 'NOT_BLOCKED: this lot is already released'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why this quantity is approved'; end if;
  select * into v_line from public.wh_asn_lines where id = v_lot.asn_line_id for update;
  select * into v_asn from public.wh_asns where id = v_line.asn_id for update;
  select counted_by into v_first from public.wh_counts where line_id = v_line.id and pass = 1;
  select counted_by, qty_damaged into v_second, v_damaged from public.wh_counts where line_id = v_line.id and pass = 2;
  if v_second = auth.uid() or v_first = auth.uid() or v_lot.counted_by = auth.uid() or v_lot.recounted_by = auth.uid() then
    raise exception 'TWO_PERSON_REQUIRED: you counted this lot; another supervisor approves it';
  end if;
  if v_asn.status is distinct from 'receiving' or v_line.status is distinct from 'blocked'
     or v_lot.warehouse_code is distinct from v_asn.warehouse_code or v_lot.item_id is distinct from v_line.item_id then
    raise exception 'NOT_READY: Check blocked line and receiving site.';
  end if;
  perform 1 from public.warehouses where code=v_asn.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE'; end if;
  select qty_good into strict v_max from public.wh_counts where line_id=v_line.id and pass=2;
  if p_qty is null or p_qty < 0 or p_qty > v_max then raise exception 'INVALID_QTY: approve between 0 and %', v_max; end if;
  update public.wh_lots set status = 'released', qty = p_qty, approved_by = auth.uid(), approved_at = now(), approve_reason = v_reason, updated_at = now()
   where id = p_lot;
  update public.wh_asn_lines set status = 'accepted', received_good = p_qty, received_damaged = coalesce(v_damaged, 0), updated_at = now()
   where id = v_line.id;
  if p_qty > 0 then
    perform public.wh_post_inbound(v_lot.item_id, p_qty, v_asn.code || ' approved · ' || v_lot.lot_code || ' · ' || v_reason, v_lot.warehouse_code);
  end if;
  perform write_audit('wh_lot.approved', 'wh_lots', p_lot::text,
    jsonb_build_object('lot', v_lot.lot_code, 'asn', v_asn.code, 'counted', v_lot.qty, 'approved', p_qty, 'expected', v_line.expected_qty, 'reason', v_reason));
  perform public.wh_asn_check_received(v_asn.id);
  return jsonb_build_object('lot', v_lot.lot_code, 'qty', p_qty);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_asn_check_received(p_asn uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_code text;
begin
  if not exists (select 1 from public.wh_asn_lines where asn_id=p_asn) then return false; end if;
  if exists (select 1 from public.wh_asn_lines where asn_id = p_asn and status <> 'accepted') then return false; end if;
  update public.wh_asns set status = 'received', received_at = now(), updated_at = now()
   where id = p_asn and status in ('arrived', 'receiving') returning code into v_code;
  if v_code is not null then
    perform write_audit('wh_asn.received', 'wh_asns', p_asn::text, jsonb_build_object('code', v_code));
  end if;
  return v_code is not null or exists(select 1 from public.wh_asns where id=p_asn and status='received');
end $function$
;

-- A pool-specific item prevents a group purchase from adding to a retail SKU.
create table ops_workflow.pool_receiving (
 pool_id uuid primary key references public.pools(id),
 route text not null check(route in ('warehouse','direct')),
 asn_id uuid unique references public.wh_asns(id),
 item_id uuid unique references public.item_master(id),
 chosen_by uuid not null references auth.users(id),
 chosen_at timestamptz not null default now(),
 check ((route='direct' and asn_id is null and item_id is null) or
        (route='warehouse' and asn_id is not null and item_id is not null))
);
alter table ops_workflow.pool_receiving enable row level security;
revoke all on ops_workflow.pool_receiving from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.wh_item_label(p_item uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'sku', coalesce(k.sku,pl.code),
    'name', coalesce(k.name, p.title, pp.title),
    'barcode', k.barcode,
    'owner', case when k.id is null then 'octopus' else 'client' end)
    from public.item_master i
    left join public.wh_client_skus k on k.item_id = i.id
    left join public.products p on p.id = i.sourcing_product_id
    left join ops_workflow.pool_receiving r on r.item_id=i.id
    left join public.pools pl on pl.id=r.pool_id
    left join public.products pp on pp.id=pl.product_id
   where i.id = p_item
$function$
;

create function public.wh_pool_receiving(p_code text,p_route text default null,p_site text default null,p_date date default null,p_cartons integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.pools; r ops_workflow.pool_receiving; a public.wh_asns; i uuid; v uuid;
begin
 if auth.uid() is null or not coalesce(public.is_admin() and public.is_staff(),false) then raise exception 'FORBIDDEN'; end if;
 select * into p from public.pools where code=upper(btrim(p_code)) for update;
 if p.id is null then raise exception 'POOL_NOT_FOUND'; end if;
 select * into r from ops_workflow.pool_receiving where pool_id=p.id;
 if r.asn_id is not null then select * into a from public.wh_asns where id=r.asn_id for update; end if;
 if p_route is not null then
   if p.status not in ('locked','confirmed') or p.filled_qty<=0 then raise exception 'POOL_NOT_READY'; end if;
   if r.pool_id is not null and a.status is distinct from 'cancelled' then raise exception 'ROUTE_ALREADY_SET'; end if;
   if p_route='warehouse' then
     if p_cartons is null or p_cartons not between 1 and 999999 or p.filled_qty>1000000 then raise exception 'INVALID_LOAD'; end if;
     perform 1 from public.warehouses where code=p_site and country='CN' and status='active' for share;
     if not found then raise exception 'WAREHOUSE_NOT_ACTIVE'; end if;
     if r.item_id is null then insert into public.item_master default values returning id into i; else i:=r.item_id; end if;
     v:=(public.wh_staff_create_asn(p_site,null,p.code,p_date,jsonb_build_array(jsonb_build_object('item_id',i,'qty',p.filled_qty,'cartons',p_cartons)))->>'id')::uuid;
   elsif p_route<>'direct' or p_site is not null or p_date is not null or p_cartons is not null then raise exception 'INVALID_ROUTE'; end if;
   insert into ops_workflow.pool_receiving(pool_id,route,asn_id,item_id,chosen_by)
   values(p.id,p_route,v,i,auth.uid()) on conflict(pool_id) do update set route=excluded.route,asn_id=v,item_id=i,chosen_by=auth.uid(),chosen_at=now() returning * into r;
   select * into a from public.wh_asns where id=v;
   perform public.write_audit('pool.route_selected','pools',p.id::text,jsonb_build_object('route',p_route,'asn',a.code,'site',a.warehouse_code,'qty',p.filled_qty));
 end if;
 return jsonb_build_object('code',p.code,'units',p.filled_qty,'status',p.status,'route',r.route,'asn',a.code,'site',a.warehouse_code,'receipt',a.status,
 'sites',(select jsonb_agg(code order by is_default desc,code) from public.warehouses where country='CN' and status='active'));
end $$;

create function public.wh_goods_receipt(p_code text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.wh_asns;
begin
 select * into a from public.wh_asns where code=upper(btrim(p_code));
 if a.id is null or not coalesce(public.wh_can('view',a.warehouse_code),false) then raise exception 'NOT_FOUND'; end if;
 if a.status<>'received' or a.received_at is null or not exists(select 1 from public.wh_asn_lines where asn_id=a.id)
 or exists(select 1 from public.wh_asn_lines where asn_id=a.id and status<>'accepted') then raise exception 'NOT_RECEIVED'; end if;
 return jsonb_build_object('number','GRN-'||a.code,'asn',a.code,'site',a.warehouse_code,'received',a.received_at,'reference',a.supplier_ref,
 'lines',(select jsonb_agg(jsonb_build_object('item',coalesce(public.wh_item_label(l.item_id)->>'name',l.item_id::text),
 'sku',public.wh_item_label(l.item_id)->>'sku','expected',l.expected_qty,'good',l.received_good,'damaged',l.received_damaged,
 'lot',t.lot_code,'reviewed',t.approved_at is not null) order by l.id)
 from public.wh_asn_lines l left join public.wh_lots t on t.asn_line_id=l.id and t.original_lot_id is null where l.asn_id=a.id));
end $$;
revoke all on function public.wh_pool_receiving(text,text,text,date,integer),public.wh_goods_receipt(text) from public,anon;
grant execute on function public.wh_pool_receiving(text,text,text,date,integer),public.wh_goods_receipt(text) to authenticated;
