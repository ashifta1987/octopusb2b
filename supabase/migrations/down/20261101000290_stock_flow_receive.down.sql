-- Undo 290: wh_asn_detail and wh_counts_board back as before 290 (they send expected quantities and count figures to every
-- receiver again), wh_count_sheet back to the 289 version, the product search and owner list removed.
drop function if exists public.wh_stock_notice_owners();
drop function if exists public.wh_stock_item_search(uuid, text);

CREATE OR REPLACE FUNCTION public.wh_asn_detail(p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.wh_asns;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object(
    'asn', to_jsonb(v) || jsonb_build_object(
      'org_name', (select name from public.organizations where id = v.org_id),
      'created_by_name', (select full_name from public.profiles where id = v.created_by)),
    'me', auth.uid(),
    'can_receive', public.wh_can('receive', v.warehouse_code),
    'can_approve', public.wh_can('approve_count', v.warehouse_code),
    'slot', (select jsonb_build_object('id', s.id, 'dock', s.dock, 'starts_at', s.starts_at, 'ends_at', s.ends_at, 'status', s.status)
               from public.wh_dock_slots s where s.asn_id = v.id and s.status <> 'cancelled' limit 1),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item_id', l.item_id, 'expected', l.expected_qty, 'good', l.received_good, 'damaged', l.received_damaged,
               'status', l.status, 'item', public.wh_item_label(l.item_id),
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'good', c.qty_good, 'damaged', c.qty_damaged,
                                     'by', c.counted_by, 'by_name', pr.full_name, 'note', c.note, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('id', t.id, 'code', t.lot_code, 'qty', t.qty, 'status', t.status)
                         from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $function$
;

CREATE OR REPLACE FUNCTION public.wh_counts_board(p_warehouse text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'me', auth.uid(),
    'recount', coalesce((
      select jsonb_agg(jsonb_build_object(
               'line_id', l.id, 'asn_code', a.code, 'warehouse_code', a.warehouse_code, 'expected', l.expected_qty, 'item', public.wh_item_label(l.item_id),
               'pass1', (select jsonb_build_object('good', c.qty_good, 'damaged', c.qty_damaged, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at)
                           from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id and c.pass = 1))
             order by a.code)
        from public.wh_asn_lines l join public.wh_asns a on a.id = l.asn_id
       where l.status = 'counted' and (p_warehouse is null or a.warehouse_code = p_warehouse) and public.wh_sees(a.warehouse_code)), '[]'::jsonb),
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object(
               'lot_id', t.id, 'lot_code', t.lot_code, 'qty', t.qty, 'asn_code', a.code, 'warehouse_code', t.warehouse_code, 'expected', l.expected_qty,
               'item', public.wh_item_label(t.item_id), 'can_approve', public.wh_can('approve_count', t.warehouse_code),
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'good', c.qty_good, 'damaged', c.qty_damaged, 'by', c.counted_by,
                                     'by_name', pr.full_name, 'note', c.note) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb))
             order by t.created_at)
        from public.wh_lots t
        left join public.wh_asn_lines l on l.id = t.asn_line_id
        left join public.wh_asns a on a.id = l.asn_id
       where t.status = 'blocked' and (p_warehouse is null or t.warehouse_code = p_warehouse) and public.wh_sees(t.warehouse_code)), '[]'::jsonb),
    'lots', coalesce((
      select jsonb_agg(x order by x ->> 'created_at' desc) from (
        select jsonb_build_object('lot_id', t.id, 'lot_code', t.lot_code, 'qty', t.qty, 'status', t.status, 'warehouse_code', t.warehouse_code,
                 'item', public.wh_item_label(t.item_id), 'created_at', t.created_at,
                 'serials', (select count(*) from public.wh_serials z where z.lot_id = t.id),
                 'can_receive', public.wh_can('receive', t.warehouse_code)) x
          from public.wh_lots t
         where (p_warehouse is null or t.warehouse_code = p_warehouse) and public.wh_sees(t.warehouse_code)
         order by t.created_at desc limit 100) q), '[]'::jsonb));
end $function$
;

create or replace function public.wh_count_sheet(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.wh_asns;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('receive', v.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  -- BLIND: no expected quantity and no earlier count's figure leave the database — only who counted and when
  return jsonb_build_object(
    'me', auth.uid(),
    'asn', jsonb_build_object('id', v.id, 'code', v.code, 'warehouse_code', v.warehouse_code, 'status', v.status,
             'supplier_ref', v.supplier_ref, 'expected_date', v.expected_date, 'cartons', v.cartons, 'pallets', v.pallets,
             'owner', case when v.org_id is null then 'Octopus stock' else (select name from public.organizations where id = v.org_id) end),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item', public.wh_item_label(l.item_id), 'cartons', l.cartons, 'status', l.status,
               'needs', case l.status when 'pending' then 'count' when 'counted' then 'recount' end,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('code', t.lot_code, 'status', t.status) from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $$;
