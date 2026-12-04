-- Undo 279: restore the three functions exactly as they were before 279, then drop the new helpers and term table.

CREATE OR REPLACE FUNCTION public.dropship_whitelabel_hits(p_texts text[])
 RETURNS TABLE(matched_term text, source_kind text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_blob text := lower(coalesce(array_to_string(p_texts, ' || '), ''));
begin
  if auth.uid() is not null and not (is_staff() and in_division(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  if btrim(v_blob) = '' then return; end if;

  return query
    with terms as (
      select btrim(s.code) as term, 'supplier_code'::text as kind from suppliers s where length(btrim(coalesce(s.code, ''))) >= 3
      union
      select btrim(s.legal_name), 'supplier_name' from suppliers s where length(btrim(coalesce(s.legal_name, ''))) >= 3
      union
      select btrim(s.manufacturer_code), 'manufacturer_code' from suppliers s where length(btrim(coalesce(s.manufacturer_code, ''))) >= 3
      union
      select btrim(regexp_replace(s.handle, '^@+', '')), 'supplier_handle' from suppliers s where length(btrim(regexp_replace(coalesce(s.handle, ''), '^@+', ''))) >= 3
      union
      select btrim(s.external_id), 'supplier_external_id' from suppliers s where length(btrim(coalesce(s.external_id, ''))) >= 3
      union
      select btrim(v.variant_name), 'supplier_name_variant' from supplier_name_variants v where length(btrim(coalesce(v.variant_name, ''))) >= 3
      union
      -- Distinct brand stem of legal_name (after stripping city prefix and Co., Ltd. suffix) when >= 4 chars
      select btrim(regexp_replace(
               regexp_replace(s.legal_name, '^(Shenzhen|Shenzeh|Xiamen|Guangzhou|Yiwu|Ningbo|Foshan|Dongguan|Huizhou)\s+', '', 'i'),
               '\s+(Technology|Techonolgy|Electronics|Lighting|Industrial|Trading|Manufacturing|Industry|Co\.?,?\s*Ltd\.?|Limited|Inc\.?|Corp\.?)(\s+|$).*$',
               '',
               'i'
             )) as term,
             'supplier_brand_stem'::text as kind
        from suppliers s
    )
    select distinct t.term as matched_term, t.kind as source_kind
      from terms t
     where length(t.term) >= 3
       and position(lower(t.term) in v_blob) > 0
     order by 2, 1;
end $function$;

CREATE OR REPLACE FUNCTION public.wh_public_tracking(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tok text := nullif(lower(btrim(coalesce(p_token, ''))), '');
  o public.wh_orders;
  w public.warehouses;
  v_ref text;
  v_sandbox boolean;
  v_freight boolean;
  v_status text;
  v_states text[];
begin
  if v_tok is null or v_tok !~ '^[0-9a-f]{32,64}$' then return null; end if;
  select * into o from public.wh_orders where tracking_token = v_tok and status = 'shipped';
  if o.id is null then return null; end if;
  select coalesce(bool_or(s.sandbox), false) into v_sandbox from public.wh_shipments s where s.order_id = o.id and s.status <> 'voided';
  if v_sandbox and not public.wh_env_is_staging() then return null; end if;
  select * into w from public.warehouses where code = o.warehouse_code;
  select coalesce(o.external_ref, so.external_order_name, so.order_number, o.code) into v_ref
    from (select 1) x left join public.store_orders so on so.id = o.store_order_id;
  v_freight := exists (select 1 from public.wh_freight_parcels f where f.order_id = o.id);
  select array_agg(coalesce(s.status, case when fp.status = 'dispatched' then 'handed_over' end)) into v_states
    from public.wh_parcels p
    left join public.wh_shipments s on s.parcel_id = p.id and s.status <> 'voided'
    left join public.wh_freight_parcels f on f.parcel_id = p.id
    left join public.wh_freight_pallets fp on fp.id = f.pallet_id
   where p.order_id = o.id;
  v_status := case when 'delivered' = all(v_states) then 'delivered'
                   when 'exception' = any(v_states) then 'exception'
                   when 'returned' = any(v_states) then 'returned'
                   when 'out_for_delivery' = any(v_states) then 'out_for_delivery'
                   when 'in_transit' = any(v_states) or 'delivered' = any(v_states) then 'in_transit'
                   else 'shipped' end;
  return jsonb_build_object(
    'order_ref', v_ref,
    'shipped_from_city', w.city,
    'shipped_from_country', w.country,
    'destination_country', o.ship_country,
    'status', v_status,
    'status_label', case v_status when 'delivered' then 'Delivered' when 'exception' then 'Delivery problem — the carrier is on it'
                    when 'returned' then 'Returned to sender' when 'out_for_delivery' then 'Out for delivery' when 'in_transit' then 'In transit'
                    else 'Shipped' end,
    'shipped_at', o.shipped_at,
    'sandbox', v_sandbox,
    'freight', v_freight,
    'parcels', coalesce((
      select jsonb_agg(jsonb_build_object('seq', p.seq, 'tracking_no', s.tracking_no,
               'status', coalesce(s.status, case when fp.status = 'dispatched' then 'handed_over' end)) order by p.seq)
        from public.wh_parcels p
        left join public.wh_shipments s on s.parcel_id = p.id and s.status <> 'voided'
        left join public.wh_freight_parcels f on f.parcel_id = p.id
        left join public.wh_freight_pallets fp on fp.id = f.pallet_id
       where p.order_id = o.id), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('status', e.status, 'description', e.description, 'location', e.location, 'occurred_at', e.occurred_at,
               'parcel', e.seq) order by e.occurred_at desc)
        from (select ev.status, ev.description, ev.location, ev.occurred_at, p.seq
                from public.wh_tracking_events ev join public.wh_shipments s on s.id = ev.shipment_id join public.wh_parcels p on p.id = s.parcel_id
               where s.order_id = o.id and s.status <> 'voided'
              union all
              select ev.status, ev.description, ev.location, ev.occurred_at, null::smallint
                from public.wh_tracking_events ev
               where ev.pallet_id in (select f.pallet_id from public.wh_freight_parcels f where f.order_id = o.id)) e), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.get_public_dropship_tracking(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tok text := nullif(lower(btrim(coalesce(p_token, ''))), '');
  v_ship public.shipments;
  v_so public.store_orders;
  v_sp public.dropship_seller_profiles;
  v_map jsonb;
  v_events jsonb;
begin
  if v_tok is null or v_tok !~ '^[0-9a-f]{32,64}$' then
    return null;
  end if;

  select *
    into v_ship
    from public.shipments s
   where s.tracking_token = v_tok
     and s.store_order_id is not null
   limit 1;

  if v_ship.id is null then
    return null;
  end if;

  select * into v_so from public.store_orders where id = v_ship.store_order_id;
  if v_so.id is null then
    return null;
  end if;

  select *
    into v_sp
    from public.dropship_seller_profiles
   where org_id = v_so.org_id
     and status = 'approved'
   limit 1;

  v_map := public.resolve_dropship_status_mapping('3pl_shipment', v_ship.status::text);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'status', te.status,
               'description', te.description,
               'location', te.location,
               'occurred_at', te.occurred_at
             ) order by te.occurred_at desc
           ),
           '[]'::jsonb
         )
    into v_events
    from public.tracking_events te
   where te.shipment_id = v_ship.id;

  return jsonb_build_object(
    'order_ref', coalesce(v_so.external_order_name, v_so.order_number),
    'seller_name', coalesce(nullif(btrim(coalesce(v_sp.brand_name, '')), ''), 'Online Store'),
    'destination_country', v_so.destination_country,
    'tracking_no', v_ship.tracking_no,
    'status', coalesce(v_map ->> 'merchant_status', 'shipped'),
    'status_label', coalesce(v_map ->> 'merchant_label', initcap(replace(v_ship.status::text, '_', ' '))),
    'eta', v_ship.eta,
    'last_event_at', coalesce(v_ship.last_event_at, v_ship.created_at),
    'events', v_events
  );
end $function$;

drop function if exists public.tracking_events_public(uuid);
drop function if exists public.tracking_event_public_label(text);
drop table if exists public.whitelabel_blocked_terms;
