-- Tracking ingestion fixes found while wiring AfterShip, 3 Dec 2026 (system_record_tracking, used by the AfterShip and
-- YunExpress webhooks and the AfterShip reconcile job). Requires migration 279 (tracking_event_public_label).
--  1. BUG: a dropship shipment has no order_id, but the function always wrote an order_events row (order_id NOT NULL),
--     so recording ANY tracking event for a dropship parcel raised an error. The timeline row is now written only for
--     shipments of a B2B order.
--  2. WHITE-LABEL: the `shipment.tracking` outbox event (→ in-app notification, email, merchant webhooks) carried the
--     carrier's own description, location and tracking number. It now carries the buyer-safe label, no location, and
--     our shipment reference for dropship shipments.
-- Body otherwise identical; create or replace keeps the grants (service role only).
-- Down: supabase/migrations/down/20261101000286_tracking_record_safe_event.down.sql

CREATE OR REPLACE FUNCTION public.system_record_tracking(p_tracking_no text, p_provider_event text, p_status text, p_description text, p_location text DEFAULT NULL::text, p_occurred_at timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s record; v_new shipment_status; v_order_status order_status; v_inserted uuid; v_lbl jsonb;
  v_order text[] := array['draft','priced','created','label_ready','picked_up','in_transit','out_for_delivery','delivered'];
begin
  select * into s from shipments where tracking_no = p_tracking_no for update;
  if s is null then raise exception 'NOT_FOUND: shipment %', p_tracking_no; end if;
  insert into tracking_events(shipment_id, org_id, provider_event_id, status, description, location, occurred_at)
    values (s.id, s.org_id, p_provider_event, p_status, p_description, p_location, coalesce(p_occurred_at, now()))
    on conflict (provider_event_id) do nothing
    returning id into v_inserted;
  if v_inserted is null then return false; end if;

  if p_status in (select unnest(enum_range(null::shipment_status))::text) then
    v_new := p_status::shipment_status;
    if v_new <> s.status and (v_new in ('exception','returned') or s.status in ('exception')
        or coalesce(array_position(v_order, v_new::text), 0) > coalesce(array_position(v_order, s.status::text), 0)) then
      update shipments set status = v_new, last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at) where id = s.id;
      perform log_status('shipment', s.id, s.status::text, v_new::text, 'carrier webhook');
    else
      update shipments set last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at) where id = s.id;
    end if;
  else
    update shipments set last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at) where id = s.id;
  end if;

  -- 286: the order timeline belongs to B2B orders; a dropship shipment has no order_id (order_events.order_id is NOT
  -- NULL), which made every dropship tracking event fail. B2B freight keeps the carrier's words there (documented
  -- exception: the B2B customer is party to the shipment).
  if s.order_id is not null then
    insert into order_events(order_id, org_id, kind, title, body)
      values (s.order_id, s.org_id, 'tracking', initcap(replace(p_status,'_',' ')), concat_ws(' · ', p_description, p_location));
  end if;
  -- 286: the outbox event feeds in-app notifications, email and merchant-registered webhooks, so it carries buyer-safe
  -- wording only (tracking_event_public_label, migration 279: fails closed to "Shipment update"), no location, and for
  -- dropship shipments our reference instead of the carrier's tracking number (migration 281 rule).
  v_lbl := public.tracking_event_public_label(p_status);
  perform emit_event('shipment.tracking', 'shipment', s.id, jsonb_build_object('org_id', s.org_id, 'order_id', s.order_id,
    'tracking_no', case when s.store_order_id is not null then s.code else p_tracking_no end,
    'status', v_lbl ->> 'status', 'description', v_lbl ->> 'label', 'location', null, 'occurred_at', p_occurred_at));

  if p_status = 'delivered' then
    select status into v_order_status from orders where id = s.order_id;
    if v_order_status = 'shipped' then
      perform system_transition_order(s.order_id, 'delivered', 'Delivered (carrier tracking ' || p_tracking_no || ')');
    end if;
  end if;
  return true;
end $function$;
