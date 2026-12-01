-- Owner decision (1 Dec 2026): dropship buyers and merchants never see the carrier's tracking number.
-- The number itself names the carrier (4PX numbers usually start with "4PX"), so no text scrub can help. What is shown
-- or pushed instead is OUR reference: the warehouse label code (WS-000123) or the shipment code (SHP-…). Tracking then
-- happens on our own /t/ page, whose link is already sent with every store push.
--   c1_wh_order_shipped              store push task: tracking_numbers = our label codes (Shopify trackingInfo.number,
--                                    WooCommerce note, Magento track, PrestaShop, CSV); the /t/ link stays the tracking URL
--   c0_tracking_export               the merchant's tracking CSV: our label codes
--   wh_public_tracking               public /t/ page (warehouse orders): parcel reference = our label code
--   get_public_dropship_tracking     public /t/ page (dropship shipments): our shipment code
--   list_my_dropship_sample_orders   the merchant's sample orders: our shipment code
-- JSON keys and column names are unchanged (still "tracking_no" / "tracking_numbers"), so no reader breaks; only the
-- value changes. The carrier's number stays stored on wh_shipments / shipments for staff, carrier polling and
-- reconciliation. B2B freight consignees keep the real AWB on their own order pages: lib/tracking/customer-events.ts,
-- the same exception.
-- Not covered here: DS14 partner-shipped orders carry the partner's own carrier number (fix 3 will need an Octopus
-- reference for those too).
-- Down: supabase/migrations/down/20261101000281_dropship_reference_not_carrier_number.down.sql

CREATE OR REPLACE FUNCTION public.c1_wh_order_shipped()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
begin
  if new.status = 'shipped' and old.status is distinct from 'shipped' and new.store_order_id is not null then
    select * into so from public.store_orders where id = new.store_order_id;
    -- the merchant's channel setting "send tracking to my store" (DS14; on unless switched off)
    if so.id is not null and coalesce((select s.send_tracking from public.dropship_channel_settings s where s.org_id = so.org_id and s.channel = so.channel), true) then
      perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'send_tracking', jsonb_build_object(
        'wh_order_code', new.code,
        'tracking_token', new.tracking_token,
        'tracking_numbers', coalesce((select jsonb_agg(s.code order by s.created_at)  -- 281: our reference, never the carrier's number
                                      from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided'), '[]'::jsonb),
        'carrier', (select s.carrier from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided' order by s.created_at limit 1),
        'shipped_at', coalesce(new.shipped_at, now())));
    end if;
  end if;
  return new;
end $function$;


CREATE OR REPLACE FUNCTION public.c0_tracking_export(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  v_from date := coalesce(p_from, current_date - 30);
  v_to date := coalesce(p_to, current_date);
begin
  perform ds_feature_guard('stores');
  v_org := ds_org_read();
  if v_to < v_from or v_to - v_from > 366 then raise exception 'INVALID_INPUT: Choose up to one year.'; end if;
  return coalesce((select jsonb_agg(t order by t.shipped_at desc, t.order_number) from (
    select so.order_number, so.external_order_id, so.external_order_name, so.channel, wo.shipped_at, wo.tracking_token,
           (select string_agg(s.code, ' ' order by s.created_at)  /* 281: our reference */ from public.wh_shipments s where s.order_id = wo.id and s.status <> 'voided') as tracking_numbers,
           coalesce((select n.company_name from public.wh_shipments s
                       join public.carrier_tracking_names n on n.carrier = s.carrier
                                                          and n.platform = case when so.channel = any (public.c0_platforms('store')) then so.channel else 'csv' end
                      where s.order_id = wo.id and s.status <> 'voided' order by s.created_at limit 1), 'Other') as tracking_company
      from public.store_orders so
      join public.wh_orders wo on wo.store_order_id = so.id
     where so.org_id = v_org and wo.shipped_at is not null and wo.shipped_at >= v_from and wo.shipped_at < v_to + 1
  ) t), '[]'::jsonb);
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
      select jsonb_agg(jsonb_build_object('seq', p.seq, 'tracking_no', s.code,  -- 281: our reference (key kept for the page)
               
               'status', coalesce(s.status, case when fp.status = 'dispatched' then 'handed_over' end)) order by p.seq)
        from public.wh_parcels p
        left join public.wh_shipments s on s.parcel_id = p.id and s.status <> 'voided'
        left join public.wh_freight_parcels f on f.parcel_id = p.id
        left join public.wh_freight_pallets fp on fp.id = f.pallet_id
       where p.order_id = o.id), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('status', lbl ->> 'status', 'description', lbl ->> 'label', 'location', null, 'occurred_at', e.occurred_at,
               'parcel', e.seq) order by e.occurred_at desc)
        -- 279: buyer-safe wording only; raw carrier description and location never leave the database here
        from (select ev.status, ev.description, ev.location, ev.occurred_at, p.seq
                from public.wh_tracking_events ev join public.wh_shipments s on s.id = ev.shipment_id join public.wh_parcels p on p.id = s.parcel_id
               where s.order_id = o.id and s.status <> 'voided'
              union all
              select ev.status, ev.description, ev.location, ev.occurred_at, null::smallint
                from public.wh_tracking_events ev
               where ev.pallet_id in (select f.pallet_id from public.wh_freight_parcels f where f.order_id = o.id)) e
        cross join lateral (select public.tracking_event_public_label(e.status) as lbl) l), '[]'::jsonb));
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

  v_events := public.tracking_events_public(v_ship.id);  -- 279: buyer-safe wording only

  return jsonb_build_object(
    'order_ref', coalesce(v_so.external_order_name, v_so.order_number),
    'seller_name', coalesce(nullif(btrim(coalesce(v_sp.brand_name, '')), ''), 'Online Store'),
    'destination_country', v_so.destination_country,
    'tracking_no', v_ship.code,  -- 281: our reference (key kept for the page)
    'status', coalesce(v_map ->> 'merchant_status', 'shipped'),
    'status_label', coalesce(v_map ->> 'merchant_label', initcap(replace(v_ship.status::text, '_', ' '))),
    'eta', v_ship.eta,
    'last_event_at', coalesce(v_ship.last_event_at, v_ship.created_at),
    'events', v_events
  );
end $function$;


CREATE OR REPLACE FUNCTION public.list_my_dropship_sample_orders(p_product_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(store_order_id uuid, order_number text, product_id uuid, variant_id uuid, model_no text, title_snapshot text, variant_label text, qty integer, destination_country text, shipping_method text, incoterm text, product_cents bigint, processing_cents bigint, shipping_cents bigint, duties_cents bigint, total_cents bigint, merchant_status text, tracking_no text, created_at timestamp with time zone, delivered_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid := dropship_merchant_any_org();
begin
  if v_uid is null or v_org is null then
    raise exception 'DROPSHIP_NOT_ENABLED';
  end if;

  return query
    select so.id as store_order_id,
           so.order_number,
           soi.product_id,
           soi.variant_id,
           soi.model_no,
           soi.title_snapshot,
           soi.variant_label,
           soi.qty,
           so.destination_country::text,
           so.shipping_method,
           so.incoterm,
           so.product_cents,
           so.processing_cents,
           so.shipping_cents,
           so.duties_cents,
           so.total_cents,
           so.merchant_status,
           sh.code as tracking_no,  -- 281: our reference, never the carrier's number
           so.created_at,
           so.delivered_at
      from public.store_orders so
      join public.store_order_items soi on soi.store_order_id = so.id
      left join lateral (
        select s.code
          from public.shipments s
         where s.store_order_id = so.id
         order by s.created_at desc
         limit 1
      ) sh on true
     where so.org_id = v_org
       and so.kind = 'sample'
       and (p_product_id is null or soi.product_id = p_product_id)
     order by so.created_at desc, so.id desc
     limit 25;
end $function$;
