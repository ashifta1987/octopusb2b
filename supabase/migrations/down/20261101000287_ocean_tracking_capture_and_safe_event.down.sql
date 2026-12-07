-- Undo 287: puts system_record_ocean_tracking back exactly as it was applied on staging on 2 Dec.
-- WARNING: that version sends the carrier's wording and location in the shipment.tracking outbox event (buyer-facing).
-- Nothing in the app calls it today, but prefer a fix-forward over running this.
--
-- The captured schema (carriers.kind/scac/aftership_slug, shipments.container_no/booking_no, tracking_events.source, their
-- checks and indexes, the ocean carrier rows, the integrations rows) is LEFT IN PLACE on purpose: on staging it predates
-- 287, and dropping it would lose data. On live it stays as unused, empty additions.
CREATE OR REPLACE FUNCTION public.system_record_ocean_tracking(p_key text, p_provider_event text, p_status text, p_description text, p_location text DEFAULT NULL::text, p_occurred_at timestamp with time zone DEFAULT now(), p_source text DEFAULT 'ocean'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s record;
  v_new shipment_status;
  v_inserted uuid;
  v_desc text;
  v_loc text;
  v_order text[] := array['draft','priced','created','label_ready','picked_up','in_transit','out_for_delivery','delivered'];
begin
  if p_provider_event is null or position(':' in p_provider_event) = 0 then
    raise exception 'BAD_EVENT_ID: provider_event must be prefixed, e.g. vizion:<id> (got %)', p_provider_event;
  end if;

  v_desc := nullif(btrim(coalesce(p_description, '')), '');
  if v_desc is null then v_desc := 'Status update'; end if;
  v_desc := left(v_desc, 300);
  v_loc  := left(nullif(btrim(coalesce(p_location, '')), ''), 120);

  select * into s from shipments
   where container_no = p_key
      or bl_number    = p_key
      or booking_no   = p_key
      or tracking_no  = p_key
   order by (container_no = p_key) desc, (bl_number = p_key) desc, (booking_no = p_key) desc
   limit 1
   for update;

  if s is null then
    raise exception 'NOT_FOUND: no shipment for key %', p_key;
  end if;

  insert into tracking_events(shipment_id, org_id, provider_event_id, status, description, location, occurred_at, source)
    values (s.id, s.org_id, p_provider_event, p_status, v_desc, v_loc, coalesce(p_occurred_at, now()), p_source)
    on conflict (provider_event_id) do nothing
    returning id into v_inserted;

  if v_inserted is null then
    return false;                             -- replay, nothing to do
  end if;

  if p_status in (select unnest(enum_range(null::shipment_status))::text) then
    v_new := p_status::shipment_status;
    if v_new <> s.status and (
         v_new in ('exception','returned')
         or s.status = 'exception'
         or coalesce(array_position(v_order, v_new::text), 0) > coalesce(array_position(v_order, s.status::text), 0)
       ) then
      update shipments
         set status = v_new,
             last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at)
       where id = s.id;
      perform log_status('shipment', s.id, s.status::text, v_new::text, 'ocean tracking');
    else
      update shipments set last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at) where id = s.id;
    end if;
  else
    update shipments set last_event_at = greatest(coalesce(last_event_at, p_occurred_at), p_occurred_at) where id = s.id;
  end if;

  if s.order_id is not null then
    insert into order_events(order_id, org_id, kind, title, body)
      values (s.order_id, s.org_id, 'tracking', initcap(replace(p_status,'_',' ')), concat_ws(' · ', v_desc, v_loc));
  end if;

  perform emit_event('shipment.tracking', 'shipment', s.id, jsonb_build_object(
    'org_id', s.org_id, 'order_id', s.order_id, 'store_order_id', s.store_order_id,
    'container_no', s.container_no, 'bl_number', s.bl_number, 'booking_no', s.booking_no,
    'status', p_status, 'description', v_desc, 'location', v_loc,
    'occurred_at', p_occurred_at, 'source', p_source));

  return true;
end $function$
;

revoke all on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) to service_role;
comment on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) is
  'Ocean container milestone ingestion. Service role only; called from the ocean webhook worker after webhook_inbox verification.';
