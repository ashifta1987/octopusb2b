CREATE OR REPLACE FUNCTION public.wh_order_detail(p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.wh_orders;
  st record;
  b public.wh_boxes;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into o from public.wh_orders where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if o.id is null or not public.wh_sees(o.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  select * into st from public.wh_settings_for(o.warehouse_code);
  select * into b from public.wh_boxes where id = o.box_id;
  return jsonb_build_object(
    'order', public.wh_order_row(o) || jsonb_build_object(
      'ship_phone', o.ship_phone, 'ship_address', o.ship_address, 'cancel_reason', o.cancel_reason, 'cancelled_at', o.cancelled_at,
      'box', case when b.id is null then null else jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'tare_g', b.tare_g,
               'length_mm', b.length_mm, 'width_mm', b.width_mm, 'height_mm', b.height_mm) end,
      'expected_weight_g', o.expected_weight_g, 'tolerance_g', o.tolerance_g, 'measured_weight_g', o.measured_weight_g,
      'weighed_by_name', (select full_name from public.profiles where id = o.weighed_by),
      'battery_mark', o.battery_mark, 'override_attempts', o.override_attempts, 'override_locked_at', o.override_locked_at,
      'override_by_id', o.override_by, 'override_by_name', (select full_name from public.profiles where id = o.override_by), 'override_reason', o.override_reason,
      'override_weight_g', o.override_weight_g, 'override_at', o.override_at,
      'created_by_name', (select full_name from public.profiles where id = o.created_by),
      'packed_by_name', (select full_name from public.profiles where id = o.packed_by)),
    'me', auth.uid(),
    'settings', jsonb_build_object('tolerance_g', st.tolerance_g, 'tolerance_pct', st.tolerance_pct, 'retention_days', st.retention_days),
    'can_pick', public.wh_can('pick', o.warehouse_code),
    'can_pack', public.wh_can('pack', o.warehouse_code),
    'can_resolve', public.wh_can('resolve_exception', o.warehouse_code),
    'can_unlock', public.wh_role(o.warehouse_code) = 'admin',
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'sku', l.sku, 'barcode', l.barcode, 'name', l.name, 'qty', l.qty,
               'picked', l.picked_qty, 'short', l.short_qty, 'packed', l.packed_qty, 'unit_weight_g', l.unit_weight_g,
               'dg', to_jsonb(public.wh_dg_kinds(l.item_id)),
               'suggest', coalesce((
                 select jsonb_agg(jsonb_build_object('bin', x.bin, 'lot', x.lot, 'qty', x.qty) order by x.rn)
                   from (select n.code bin, t.lot_code lot, s.qty,
                                row_number() over (order by coalesce(t.original_received_at,t.created_at), t.lot_code, (s.pallet_id is not null), n.code) rn
                           from public.wh_bin_stock s join public.wh_lots t on t.id = s.lot_id join public.wh_bins n on n.id = s.bin_id
                          where n.status='active' and s.warehouse_code = o.warehouse_code and s.item_id = l.item_id
                            and t.org_id is not distinct from o.org_id and t.status = 'released') x
                  where x.rn <= 3), '[]'::jsonb)) order by l.sku)
        from public.wh_order_lines l where l.order_id = o.id), '[]'::jsonb),
    'picks', coalesce((
      select jsonb_agg(jsonb_build_object('sku', l.sku, 'bin', n.code, 'lot', t.lot_code, 'pallet', p.code, 'qty', k.qty,
               'by_name', pr.full_name, 'at', k.created_at) order by k.created_at)
        from public.wh_pick_records k join public.wh_order_lines l on l.id = k.line_id join public.wh_bins n on n.id = k.bin_id
        join public.wh_lots t on t.id = k.lot_id left join public.wh_pallets p on p.id = k.pallet_id left join public.profiles pr on pr.id = k.picked_by
       where k.order_id = o.id), '[]'::jsonb),
    'scans', coalesce((
      select jsonb_agg(x order by x ->> 'at') from (
        select jsonb_build_object('station', s.station, 'code', s.code, 'result', s.result, 'qty', s.qty, 'by_name', pr.full_name, 'at', s.created_at) x
          from public.wh_scan_log s left join public.profiles pr on pr.id = s.actor_id
         where s.order_id = o.id order by s.created_at desc limit 300) q), '[]'::jsonb),
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'path', e.storage_path, 'at', e.created_at,
               'retention_until', e.retention_until, 'by_name', pr.full_name) order by e.created_at)
        from public.wh_pack_evidence e left join public.profiles pr on pr.id = e.uploaded_by where e.order_id = o.id), '[]'::jsonb),
    'attempts', coalesce((
      select jsonb_agg(jsonb_build_object('ok', a.ok, 'reason', a.reason, 'supervisor_name', ps.full_name, 'by_name', pa.full_name,
               'expected_g', a.expected_weight_g, 'measured_g', a.measured_weight_g, 'at', a.created_at) order by a.created_at)
        from public.wh_override_attempts a left join public.profiles ps on ps.id = a.supervisor_id left join public.profiles pa on pa.id = a.actor_id
       where a.order_id = o.id), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('action', g.action, 'at', g.created_at, 'by_name', pr.full_name,
               'details', g.details - 'movement_id' - 'taken' - 'store_order_id' - 'supervisor') order by g.created_at)
        from public.audit_log g left join public.profiles pr on pr.id = g.actor_id
       where g.entity = 'wh_orders' and g.entity_id = o.id::text), '[]'::jsonb),
    'boxes', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name, 'tare_g', x.tare_g,
               'length_mm', x.length_mm, 'width_mm', x.width_mm, 'height_mm', x.height_mm) order by x.code)
        from public.wh_boxes x where x.warehouse_code = o.warehouse_code and x.active), '[]'::jsonb),
    'supervisors', coalesce((
      select jsonb_agg(jsonb_build_object('id', sp.user_id, 'name', coalesce(pr.full_name, pr.email)) order by pr.full_name)
        from public.wh_supervisor_pins sp join public.profiles pr on pr.id = sp.user_id
       where sp.locked_at is null and public.wh_user_can(sp.user_id, 'approve_override', o.warehouse_code)
         -- two people: not whoever weighed or scanned this parcel
         and sp.user_id is distinct from o.weighed_by
         and not exists (select 1 from public.wh_scan_log s where s.order_id = o.id and s.station = 'pack' and s.result = 'ok' and s.actor_id = sp.user_id)), '[]'::jsonb));
end $function$
;
