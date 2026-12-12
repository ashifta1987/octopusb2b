CREATE OR REPLACE FUNCTION public.wh_parcel_scan(p_parcel uuid, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  p public.wh_parcels;
  o public.wh_orders;
  l public.wh_order_lines;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_in integer;
  v_all boolean;
begin
  p := public.wh_parcel_open_check(p_parcel);
  select * into o from public.wh_orders where id = p.order_id;
  if v_code = '' then raise exception 'SCAN_ITEM: scan or type the product'; end if;
  if (select count(distinct item_id) from public.wh_order_lines where order_id=o.id
      and (upper(sku)=v_code or upper(barcode)=v_code))>1 then
    raise exception 'AMBIGUOUS_SCAN: Multiple products match. Use a unique product code.';
  end if;
  select * into l from public.wh_order_lines
   where order_id = o.id and (upper(sku) = v_code or upper(coalesce(barcode, '')) = v_code)
   order by (packed_qty < picked_qty) desc, id limit 1;
  if l.id is null then
    insert into public.wh_scan_log (order_id, warehouse_code, station, code, result, line_id, qty, actor_id, parcel_id)
    values (o.id, o.warehouse_code, 'pack', left(v_code, 128), 'wrong_item', null, 1, auth.uid(), p.id);
    return jsonb_build_object('ok', false, 'result', 'wrong_item', 'message', format('%s is not in order %s — keep it out of the box', v_code, o.code));
  end if;
  if l.packed_qty >= l.picked_qty then
    insert into public.wh_scan_log (order_id, warehouse_code, station, code, result, line_id, qty, actor_id, parcel_id)
    values (o.id, o.warehouse_code, 'pack', left(v_code, 128), 'too_many', l.id, 1, auth.uid(), p.id);
    return jsonb_build_object('ok', false, 'result', 'too_many', 'message', format('All %s of %s are already in parcels', l.picked_qty, l.sku));
  end if;
  perform set_config('octopus.wh_parcel_op', 'true', true);
  update public.wh_order_lines set packed_qty = packed_qty + 1 where id = l.id;
  insert into public.wh_parcel_items (parcel_id, order_id, line_id, qty) values (p.id, o.id, l.id, 1)
  on conflict (parcel_id, line_id) do update set qty = public.wh_parcel_items.qty + 1;
  if o.status = 'picked' then update public.wh_orders set status = 'packing', updated_at = now() where id = o.id; end if;
  perform set_config('octopus.wh_parcel_op', '', true);
  insert into public.wh_scan_log (order_id, warehouse_code, station, code, result, line_id, qty, actor_id, parcel_id)
  values (o.id, o.warehouse_code, 'pack', left(v_code, 128), 'ok', l.id, 1, auth.uid(), p.id);
  perform public.wh_parcel_recalc(p.id);
  select qty into v_in from public.wh_parcel_items where parcel_id = p.id and line_id = l.id;
  v_all := not exists (select 1 from public.wh_order_lines where order_id = o.id and packed_qty < picked_qty);
  return jsonb_build_object('ok', true, 'result', 'ok', 'sku', l.sku, 'seq', p.seq, 'in_parcel', v_in, 'all_in_parcels', v_all,
                            'message', format('%s into parcel %s (%s of %s in parcels)', l.sku, p.seq, l.packed_qty + 1, l.picked_qty));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_parcel_order_check(p_order uuid)
 RETURNS wh_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
begin
  select * into o from public.wh_orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('pack', o.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=o.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if o.status not in ('picked', 'packing') then raise exception 'INVALID_STEP: % is %, not being packed', o.code, o.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  return o;
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_pack_close(p_order uuid, p_battery_mark boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  v_missing text[];
begin
  select * into o from public.wh_orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('pack', o.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=o.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if o.status not in ('picked', 'packing') then raise exception 'INVALID_STEP: % is %, not being packed', o.code, o.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  if not exists (select 1 from public.wh_order_lines where order_id = o.id and picked_qty > 0) then raise exception 'NOTHING_PICKED'; end if;
  if exists (select 1 from public.wh_order_lines where order_id = o.id and packed_qty < picked_qty) then
    raise exception 'NOT_ALL_SCANNED: scan every item into the box first';
  end if;
  if o.box_id is null then raise exception 'BOX_REQUIRED: choose the box first'; end if;
  if o.measured_weight_g is null then raise exception 'WEIGH_FIRST: weigh the parcel first'; end if;
  if o.has_dangerous_goods and not coalesce(p_battery_mark, false) then
    raise exception 'BATTERY_MARK_REQUIRED: this parcel has dangerous goods (%); apply the battery mark and tick it', array_to_string(o.dg_kinds, ', ');
  end if;
  select array_agg(k) into v_missing from unnest(array['contents', 'sealed', 'scale']) k
   where not exists (select 1 from public.wh_pack_evidence e where e.order_id = o.id and e.kind = k);
  if v_missing is not null then raise exception 'EVIDENCE_REQUIRED: add the % photo(s)', array_to_string(v_missing, ', '); end if;
  if not ((o.expected_weight_g is not null and abs(o.measured_weight_g - o.expected_weight_g) <= o.tolerance_g)
          or (o.override_at is not null and o.override_weight_g = o.measured_weight_g)) then
    if o.expected_weight_g is null then
      raise exception 'WEIGHT_UNKNOWN: the expected weight is unknown (a product has no weight); a supervisor approves with a PIN';
    end if;
    raise exception 'WEIGHT_OUT_OF_TOLERANCE: % g measured, % g expected (± % g); a supervisor approves with a PIN',
      o.measured_weight_g, o.expected_weight_g, o.tolerance_g;
  end if;
  if o.override_by = auth.uid() then
    raise exception 'TWO_PERSON_REQUIRED: you approved this weight; another person closes the parcel';
  end if;
  update public.wh_orders
     set status = 'packed', packed_at = now(), packed_by = auth.uid(), battery_mark = coalesce(p_battery_mark, false), updated_at = now()
   where id = o.id;
  perform write_audit('wh_order.packed', 'wh_orders', o.id::text,
    jsonb_build_object('code', o.code, 'measured_g', o.measured_weight_g, 'expected_g', o.expected_weight_g, 'tolerance_g', o.tolerance_g,
                       'override', o.override_at is not null, 'battery_mark', coalesce(p_battery_mark, false)));
  return jsonb_build_object('code', o.code, 'status', 'packed');
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_dispatch_open(p_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.wh_carrier_accounts;
  d public.wh_dispatches;
begin
  select * into a from public.wh_carrier_accounts where id = p_account for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('dispatch', a.warehouse_code) then raise exception 'FORBIDDEN: packers, supervisors and admins hand parcels over'; end if;
  perform 1 from public.warehouses where code=a.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if not a.active then raise exception 'ACCOUNT_OFF: % is switched off', a.name; end if;
  select * into d from public.wh_dispatches where account_id = a.id and status = 'open';
  if d.id is not null then return jsonb_build_object('id', d.id, 'code', d.code, 'existing', true); end if;
  insert into public.wh_dispatches (warehouse_code, account_id, created_by) values (a.warehouse_code, a.id, auth.uid()) returning * into d;
  perform write_audit('wh_dispatch.opened', 'wh_dispatches', d.id::text, jsonb_build_object('code', d.code, 'account', a.name, 'carrier', a.carrier));
  return jsonb_build_object('id', d.id, 'code', d.code, 'existing', false);
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_dispatch_scan(p_dispatch uuid, p_scan text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d public.wh_dispatches;
  x public.wh_shipments;
  v_scan text := upper(btrim(coalesce(p_scan, '')));
  v_order text;
  v_seq smallint;
begin
  select * into d from public.wh_dispatches where id = p_dispatch for update;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('dispatch', d.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=d.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  perform 1 from public.wh_carrier_accounts where id=d.account_id and warehouse_code=d.warehouse_code and active for share;
  if not found then raise exception 'ACCOUNT_OFF: Check the carrier account before dispatch.'; end if;
  if d.status <> 'open' then raise exception 'DISPATCH_CLOSED: % is %', d.code, d.status; end if;
  select * into x from public.wh_shipments where tracking_no = v_scan and warehouse_code = d.warehouse_code and status <> 'voided' order by (account_id=d.account_id) desc,id limit 1 for update;
  if x.id is null then
    return jsonb_build_object('ok', false, 'message', format('%s is not an open label at %s.', coalesce(nullif(v_scan, ''), '(empty)'), d.warehouse_code));
  end if;
  select o.code, p.seq into v_order, v_seq from public.wh_orders o join public.wh_parcels p on p.id = x.parcel_id where o.id = x.order_id;
  if x.account_id <> d.account_id then
    return jsonb_build_object('ok', false, 'message', format('%s (%s parcel %s) goes with another carrier account; put it in that batch.', v_scan, v_order, v_seq));
  end if;
    perform 1 from public.wh_parcels parcel join public.wh_orders ord on ord.id=parcel.order_id
     where parcel.id=x.parcel_id and ord.id=x.order_id and parcel.status='closed'
       and ord.status in ('packed','labelled') and ord.warehouse_code=d.warehouse_code
       and parcel.warehouse_code=d.warehouse_code and x.warehouse_code=d.warehouse_code
       and x.account_id=d.account_id for share of parcel,ord;
    if not found then raise exception 'NOT_READY: Check the parcel closure, order and warehouse before dispatch.'; end if;
  if x.dispatch_id = d.id then
    return jsonb_build_object('ok', true, 'message', format('%s is already in %s.', v_scan, d.code), 'already', true);
  end if;
  if x.status = 'labelled' then
    return jsonb_build_object('ok', false, 'message', format('Check the label of %s parcel %s first (Label check).', v_order, v_seq));
  end if;
  if x.status <> 'confirmed' then
    return jsonb_build_object('ok', false, 'message', format('%s was already handed over.', v_scan));
  end if;
  if x.dispatch_id is not null then
    return jsonb_build_object('ok', false, 'message', format('%s is in another open batch.', v_scan));
  end if;
  update public.wh_shipments set dispatch_id = d.id, updated_at = now() where id = x.id;
  perform write_audit('wh_dispatch.added', 'wh_orders', x.order_id::text, jsonb_build_object('code', v_order, 'parcel', v_seq, 'dispatch', d.code, 'tracking_no', x.tracking_no));
  return jsonb_build_object('ok', true, 'message', format('%s parcel %s added to %s.', v_order, v_seq, d.code),
                            'count', (select count(*) from public.wh_shipments where dispatch_id = d.id and status <> 'voided'));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_dispatch_close(p_dispatch uuid, p_handed_to text, p_manifest_no text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d public.wh_dispatches;
  w public.warehouses;
  x public.wh_shipments;
  v_to text := nullif(btrim(coalesce(p_handed_to, '')), '');
  v_mf text := nullif(btrim(coalesce(p_manifest_no, '')), '');
  v_n integer := 0;
  v_shipped integer := 0;
  v_order uuid;
begin
  select * into d from public.wh_dispatches where id = p_dispatch for update;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('dispatch', d.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.warehouses where code=d.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  perform 1 from public.wh_carrier_accounts where id=d.account_id and warehouse_code=d.warehouse_code and active for share;
  if not found then raise exception 'ACCOUNT_OFF: Check the carrier account before dispatch.'; end if;
  if d.status <> 'open' then raise exception 'DISPATCH_CLOSED: % is %', d.code, d.status; end if;
  if v_to is null then raise exception 'HANDED_TO_REQUIRED: enter who took the parcels (driver or pickup reference)'; end if;
  if length(v_to) > 120 or length(coalesce(v_mf, '')) > 64 then raise exception 'TOO_LONG: up to 120 characters for who took it, 64 for the manifest number'; end if;
  if not exists (select 1 from public.wh_shipments where dispatch_id = d.id and status = 'confirmed') then raise exception 'EMPTY_DISPATCH: scan labels into % first', d.code; end if;
  select * into w from public.warehouses where code = d.warehouse_code;
  for x in select * from public.wh_shipments where dispatch_id = d.id and status = 'confirmed' for update loop
    perform 1 from public.wh_parcels parcel join public.wh_orders ord on ord.id=parcel.order_id
     where parcel.id=x.parcel_id and ord.id=x.order_id and parcel.status='closed'
       and ord.status in ('packed','labelled') and ord.warehouse_code=d.warehouse_code
       and parcel.warehouse_code=d.warehouse_code and x.warehouse_code=d.warehouse_code
       and x.account_id=d.account_id for share of parcel,ord;
    if not found then raise exception 'NOT_READY: Check the parcel closure, order and warehouse before dispatch.'; end if;
    update public.wh_shipments set status = 'handed_over', handed_over_at = now(), handed_over_by = auth.uid(), updated_at = now() where id = x.id;
    perform public.wh_tracking_apply(x.id, null, 'handed_over', 'Handed to the carrier', concat_ws(', ', w.city, w.country), clock_timestamp(), 'system', null);
    v_n := v_n + 1;
  end loop;
  if v_n=0 then raise exception 'EMPTY_DISPATCH'; end if;
  update public.wh_dispatches set status = 'handed_over', handed_to = v_to, manifest_no = coalesce(v_mf, 'MF-' || substr(d.code, 4)), closed_by = auth.uid(), closed_at = now(), updated_at = now()
   where id = d.id;
  for v_order in select distinct order_id from public.wh_shipments where dispatch_id = d.id and status = 'handed_over' loop
    if public.wh_order_maybe_ship(v_order) then v_shipped := v_shipped + 1; end if;
  end loop;
  perform write_audit('wh_dispatch.handed_over', 'wh_dispatches', d.id::text,
    jsonb_build_object('code', d.code, 'parcels', v_n, 'orders_shipped', v_shipped, 'handed_to', v_to, 'manifest_no', coalesce(v_mf, 'MF-' || substr(d.code, 4))));
  return jsonb_build_object('code', d.code, 'parcels', v_n, 'orders_shipped', v_shipped, 'manifest_no', coalesce(v_mf, 'MF-' || substr(d.code, 4)));
end $function$
;
CREATE OR REPLACE FUNCTION public.wh_label_confirm(p_order_code text, p_scan text, p_parcel_seq smallint DEFAULT NULL::smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  x public.wh_shipments;
  v_scan text := upper(btrim(coalesce(p_scan, '')));
  v_seq smallint;
  v_other text;
  v_result text;
  v_msg text;
  v_exc uuid;
  v_exc_code text;
begin
  select * into o from public.wh_orders where code = upper(btrim(coalesce(p_order_code, '')));
  if o.id is null or not public.wh_sees(o.warehouse_code) then raise exception 'ORDER_NOT_FOUND: no order % here', upper(btrim(coalesce(p_order_code, ''))); end if;
  if not public.wh_can('dispatch', o.warehouse_code) then raise exception 'FORBIDDEN: packers, supervisors and admins check labels'; end if;
  perform 1 from public.warehouses where code=o.warehouse_code and status='active' for share;
  if not found then raise exception 'WAREHOUSE_NOT_ACTIVE: Choose an active warehouse.'; end if;
  if v_scan = '' then raise exception 'SCAN_REQUIRED: scan the label on the parcel'; end if;
  select * into x from public.wh_shipments s where s.tracking_no = v_scan and s.warehouse_code = o.warehouse_code
   order by (s.status = 'voided'), (s.order_id=o.id) desc, s.created_at desc limit 1 for update;
  if x.id is not null and x.order_id = o.id and x.status <> 'voided' then
    select seq into v_seq from public.wh_parcels where id = x.parcel_id;
    if p_parcel_seq is not null and p_parcel_seq <> v_seq then
      v_result := 'wrong_parcel';
      v_msg := format('This is the label of parcel %s, not parcel %s. Put each label on its own parcel.', v_seq, p_parcel_seq);
    elsif x.status <> 'labelled' then
      insert into public.wh_label_scans (warehouse_code, order_id, shipment_id, code, result, actor_id) values (o.warehouse_code, o.id, x.id, left(v_scan, 128), 'already', auth.uid());
      return jsonb_build_object('ok', true, 'result', 'already', 'parcel', v_seq, 'message', format('Parcel %s of %s was already checked.', v_seq, o.code));
    else
      update public.wh_shipments set status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid(), updated_at = now() where id = x.id;
      insert into public.wh_label_scans (warehouse_code, order_id, shipment_id, code, result, actor_id) values (o.warehouse_code, o.id, x.id, left(v_scan, 128), 'ok', auth.uid());
      perform write_audit('wh_label.confirmed', 'wh_orders', o.id::text, jsonb_build_object('code', o.code, 'parcel', v_seq, 'tracking_no', v_scan));
      perform public.wh_exceptions_resolve_where('order_id', o.id, array['label'], format('The right label was scanned for parcel %s', v_seq), 'label_ok');
      return jsonb_build_object('ok', true, 'result', 'ok', 'parcel', v_seq,
        'message', format('Label matches %s parcel %s.', o.code, v_seq),
        'all_confirmed', not exists (select 1 from public.wh_shipments s where s.order_id = o.id and s.status = 'labelled'));
    end if;
  elsif x.id is not null and x.status = 'voided' then
    v_result := 'voided';
    v_msg := format('This label (%s) was voided. Take it off and stick the new label on.', v_scan);
  elsif x.id is not null then
    select format('%s parcel %s', oo.code, pp.seq) into v_other from public.wh_orders oo join public.wh_parcels pp on pp.id = x.parcel_id where oo.id = x.order_id;
    v_result := 'wrong_order';
    v_msg := format('Wrong label: this is the label of %s, not %s. Do not ship it.', v_other, o.code);
  else
    v_result := 'unknown';
    v_msg := format('%s is not a label we printed at %s. Do not ship this parcel.', v_scan, o.warehouse_code);
  end if;
  v_exc := public.wh_exception_open(o.warehouse_code, 'label',
    format('Label check on %s refused: %s', o.code, v_msg), o.id, null, null, null, o.org_id);
  select code into v_exc_code from public.wh_exceptions
   where id = coalesce(v_exc, (select e.id from public.wh_exceptions e where e.order_id = o.id and e.parcel_id is null and e.kind = 'label' and e.status <> 'resolved' limit 1));
  insert into public.wh_label_scans (warehouse_code, order_id, shipment_id, code, result, exception_id, actor_id)
  values (o.warehouse_code, o.id, case when v_result in ('wrong_parcel', 'voided') then x.id end, left(v_scan, 128), v_result,
          (select id from public.wh_exceptions where code = v_exc_code), auth.uid());
  perform write_audit('wh_label.wrong_scan', 'wh_orders', o.id::text, jsonb_build_object('code', o.code, 'scan', left(v_scan, 128), 'result', v_result, 'exception', v_exc_code));
  return jsonb_build_object('ok', false, 'result', v_result, 'exception', v_exc_code,
    'message', v_msg || case when v_exc_code is not null then format(' Logged as %s.', v_exc_code) else '' end);
end $function$
;
