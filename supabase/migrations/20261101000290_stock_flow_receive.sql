-- Stock quantity flow, PR 2 (Receive stock + blind count screens), 5 Dec 2026. Additive; builds on 289.
--  1. Decision D — expected quantities only for supervisors, only after counting is finished. The receive screen
--     (wh_asn_detail) and the counts board (wh_counts_board) sent the notice's expected quantity, and each count's
--     figures and notes, to every receiver — so the "recount by someone else" could simply copy the number.
--     Now, per line: expected, the count figures and the count notes are sent only when the caller can approve counts
--     at that warehouse AND the line is finished (blocked = both counts in, or accepted). Who counted and when is
--     always sent. Received quantities and the lot quantity of an ACCEPTED line stay visible to everyone (that is stock
--     on hand, not the expected figure). Keys stay, with null, so older screens don't break.
--  2. wh_count_sheet() (289) also returns the product (model no, title, options) for Octopus stock, whose item label
--     has no name — the counter must see what they are counting. Still no expected quantity.
--  3. wh_stock_item_search(org, q) — the product search for the Receive stock form: Octopus stock = Fast ship dropship
--     variants (our own warehouse stock); a 3PL client = that client's active SKUs. Receivers / supervisors / admins.
--  4. wh_stock_notice_owners() — the active 3PL clients a staff notice can be raised for.
-- Down: supabase/migrations/down/20261101000290_stock_flow_receive.down.sql

CREATE OR REPLACE FUNCTION public.wh_asn_detail(p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.wh_asns;
  v_sup boolean;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  v_sup := public.wh_can('approve_count', v.warehouse_code);
  return jsonb_build_object(
    'asn', to_jsonb(v) || jsonb_build_object(
      'org_name', (select name from public.organizations where id = v.org_id),
      'created_by_name', (select full_name from public.profiles where id = v.created_by)),
    'me', auth.uid(),
    'can_receive', public.wh_can('receive', v.warehouse_code),
    'can_approve', v_sup,
    'slot', (select jsonb_build_object('id', s.id, 'dock', s.dock, 'starts_at', s.starts_at, 'ends_at', s.ends_at, 'status', s.status)
               from public.wh_dock_slots s where s.asn_id = v.id and s.status <> 'cancelled' limit 1),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item_id', l.item_id,
               -- blind counting: expected and the count figures only for a supervisor, once counting is finished
               'expected', case when x.reveal then l.expected_qty end,
               'figures_visible', x.reveal,
               'good', l.received_good, 'damaged', l.received_damaged,
               'status', l.status, 'item', public.wh_item_label(l.item_id), 'cartons', l.cartons,
               'counts', coalesce((select jsonb_agg(jsonb_build_object(
                                     'pass', c.pass,
                                     'good', case when x.reveal then c.qty_good end,
                                     'damaged', case when x.reveal then c.qty_damaged end,
                                     'by', c.counted_by, 'by_name', pr.full_name,
                                     'note', case when x.reveal then c.note end,
                                     'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('id', t.id, 'code', t.lot_code,
                                                 'qty', case when l.status = 'accepted' or x.reveal then t.qty end, 'status', t.status)
                         from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l
        cross join lateral (select v_sup and l.status in ('blocked', 'accepted') as reveal) x
       where l.asn_id = v.id), '[]'::jsonb));
end $function$;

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
    -- lines waiting for a recount: no expected quantity and no first-count figure (the recount is blind)
    'recount', coalesce((
      select jsonb_agg(jsonb_build_object(
               'line_id', l.id, 'asn_code', a.code, 'warehouse_code', a.warehouse_code, 'expected', null, 'item', public.wh_item_label(l.item_id),
               'pass1', (select jsonb_build_object('good', null, 'damaged', null, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at)
                           from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id and c.pass = 1))
             order by a.code)
        from public.wh_asn_lines l join public.wh_asns a on a.id = l.asn_id
       where l.status = 'counted' and (p_warehouse is null or a.warehouse_code = p_warehouse) and public.wh_sees(a.warehouse_code)), '[]'::jsonb),
    -- blocked lots (both counts in): the figures only for whoever can approve them
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object(
               'lot_id', t.id, 'lot_code', t.lot_code, 'qty', case when x.sup then t.qty end, 'asn_code', a.code, 'warehouse_code', t.warehouse_code,
               'expected', case when x.sup then l.expected_qty end,
               'item', public.wh_item_label(t.item_id), 'can_approve', x.sup,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass,
                                     'good', case when x.sup then c.qty_good end, 'damaged', case when x.sup then c.qty_damaged end,
                                     'by', c.counted_by, 'by_name', pr.full_name, 'note', case when x.sup then c.note end) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb))
             order by t.created_at)
        from public.wh_lots t
        cross join lateral (select public.wh_can('approve_count', t.warehouse_code) as sup) x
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
end $function$;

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
               'product', (select jsonb_build_object('model_no', dv.model_no, 'title', dp.title, 'options', dv.options)
                             from public.dropship_variants dv join public.dropship_products dp on dp.id = dv.product_id
                            where dv.item_id = l.item_id limit 1),
               'needs', case l.status when 'pending' then 'count' when 'counted' then 'recount' end,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('code', t.lot_code, 'status', t.status) from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $$;

create or replace function public.wh_stock_item_search(p_org uuid, p_q text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_like text;
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  if length(v_q) < 2 then return '[]'::jsonb; end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  if p_org is null then
    -- Octopus stock: our own warehouse stock = Fast ship dropship variants
    return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
      select jsonb_build_object('item_id', v.item_id, 'sku_id', null, 'model_no', v.model_no, 'title', p.title, 'options', v.options,
                                'product_status', p.status) x
        from public.dropship_variants v join public.dropship_products p on p.id = v.product_id
       where p.fulfilment_type = 'fast_ship'
         and (p.title ilike v_like or v.model_no ilike v_like or p.model_no ilike v_like)
       order by v.model_no limit 20) q), '[]'::jsonb);
  end if;
  if not exists (select 1 from public.wh_clients c where c.org_id = p_org and c.status = 'active') then raise exception 'NOT_A_CLIENT: this company is not an active 3PL client'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
    select jsonb_build_object('item_id', k.item_id, 'sku_id', k.id, 'model_no', k.sku, 'title', k.name, 'options', null, 'barcode', k.barcode) x
      from public.wh_client_skus k
     where k.org_id = p_org and k.status = 'active' and (k.sku ilike v_like or k.name ilike v_like or k.barcode = v_q)
     order by k.sku limit 20) q), '[]'::jsonb);
end $$;

create or replace function public.wh_stock_notice_owners()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('org_id', c.org_id, 'name', o.name, 'preferred_warehouse', c.preferred_warehouse) order by o.name)
                     from public.wh_clients c join public.organizations o on o.id = c.org_id where c.status = 'active'), '[]'::jsonb);
end $$;

revoke all on function public.wh_stock_item_search(uuid, text) from public, anon;
revoke all on function public.wh_stock_notice_owners() from public, anon;
grant execute on function public.wh_stock_item_search(uuid, text) to authenticated, service_role;
grant execute on function public.wh_stock_notice_owners() to authenticated, service_role;
