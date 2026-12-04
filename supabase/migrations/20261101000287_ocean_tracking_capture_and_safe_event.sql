-- 287 · Ocean container tracking: capture staging's unrecorded change, and make its outbox event buyer-safe. 3 Dec 2026.
--
-- On 2 Dec (21:41–21:42 UTC) this DDL was applied to STAGING ONLY through the Supabase Management API and committed to
-- no repository. Part 1 captures it exactly (additive, idempotent: a no-op on staging, creates it on live).
--   NOT captured: staging also loosened shipments_tracking_token_check (a /t/ token on non-dropship shipments, and no
--   longer REQUIRED on dropship ones). That is a behaviour change, not a capture; it is left for an explicit decision.
--
-- Part 2 re-creates system_record_ocean_tracking hardened the way 286 hardened system_record_tracking. It is the SECOND
-- emitter of `shipment.tracking` (→ in-app notification, email, merchant-registered webhooks); as applied on staging it
-- sent the carrier's own wording and location. Now the outbox payload carries:
--   - description = the buyer-safe label (tracking_event_public_label, migration 279; fails closed to "Shipment update")
--   - location    = null
--   - tracking_no = our shipment reference (s.code) for dropship shipments (migration 281 rule), carrier number for B2B
--   - container_no / bl_number / booking_no = null for dropship shipments (a container number's prefix is the
--     carrier's SCAC code, e.g. MSCU = MSC, so it names the carrier); kept for B2B
-- Unchanged: tracking_events keeps the raw description/location (the staff record); the order_events row stays guarded on
-- s.order_id is not null and keeps the carrier's wording for B2B (documented exception, as in 286). Do not "simplify"
-- that guard away: order_events.order_id is NOT NULL and dropship shipments have no order_id. BAD_EVENT_ID validation,
-- 300/120-char truncation, replay → false and the status ordering are exactly as before.
--
-- Requires 279 (tracking_event_public_label). Down: supabase/migrations/down/20261101000287_ocean_tracking_capture_and_safe_event.down.sql

-- ───────────────────────── 1. capture (as applied on staging) ─────────────────────────
alter table public.carriers
  add column if not exists kind text not null default 'parcel',
  add column if not exists scac text,
  add column if not exists aftership_slug text;

do $$ begin
  alter table public.carriers add constraint carriers_kind_check check (kind in ('parcel','ocean','freight'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.carriers add constraint carriers_scac_check check (scac is null or scac ~ '^[A-Z]{4}$');
exception when duplicate_object then null; end $$;

update public.carriers set aftership_slug = 'yunexpress' where code = 'yunexpress' and aftership_slug is null;
update public.carriers set aftership_slug = '4px'        where code = '4px'        and aftership_slug is null;

insert into public.carriers (code, name, active, kind, scac) values
  ('msc',       'MSC',                   true,  'ocean', 'MSCU'),
  ('evergreen', 'Evergreen Line',        true,  'ocean', 'EGLV'),
  ('cosco',     'COSCO Shipping',        false, 'ocean', 'COSU'),
  ('maersk',    'Maersk',                false, 'ocean', 'MAEU'),
  ('hapag',     'Hapag-Lloyd',           false, 'ocean', 'HLCU'),
  ('one',       'Ocean Network Express', false, 'ocean', 'ONEY'),
  ('cma-cgm',   'CMA CGM',               false, 'ocean', 'CMDU'),
  ('oocl',      'OOCL',                  false, 'ocean', 'OOLU'),
  ('yangming',  'Yang Ming',             false, 'ocean', 'YMLU'),
  ('zim',       'ZIM',                   false, 'ocean', 'ZIMU'),
  ('hmm',       'HMM',                   false, 'ocean', 'HDMU')
on conflict (code) do nothing;

alter table public.shipments
  add column if not exists container_no text,
  add column if not exists booking_no text;

do $$ begin
  alter table public.shipments add constraint shipments_container_no_check
    check (container_no is null or container_no ~ '^[A-Z]{4}[0-9]{7}$');
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.shipments add constraint shipments_booking_no_check
    check (booking_no is null or (btrim(booking_no) <> '' and length(booking_no) <= 80));
exception when duplicate_object then null; end $$;

create index if not exists shipments_container_no_idx on public.shipments (container_no) where container_no is not null;
create index if not exists shipments_booking_no_idx   on public.shipments (booking_no)   where booking_no is not null;

alter table public.tracking_events add column if not exists source text;

do $$ begin
  alter table public.tracking_events add constraint tracking_events_source_check
    check (source is null or source in ('carrier','ocean','staff','system','sandbox'));
exception when duplicate_object then null; end $$;

insert into public.integrations (code, name, kind, mode, status) values
  ('aftership', 'Parcel tracking (AfterShip)', 'tracking', 'sandbox', 'not_configured'),
  ('ocean',     'Container tracking (ocean)',  'tracking', 'sandbox', 'not_configured')
on conflict (code) do nothing;

comment on column public.carriers.aftership_slug is 'AfterShip courier slug for parcel carriers. NULL for ocean carriers.';
comment on column public.carriers.scac is 'SCAC code for ocean carriers (MSC = MSCU, Evergreen = EGLV).';
comment on column public.shipments.container_no is
  'ISO 6346 container number. Ocean tracking resolves events by this, then bl_number, then booking_no.';
comment on column public.tracking_events.source is
  'Which provider supplied the event. provider_event_id is prefixed per provider (aftership:, vizion:).';

-- ───────────────────────── 2. hardened ocean recorder ─────────────────────────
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
  v_lbl jsonb;
  v_dropship boolean;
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

  -- staff record: the carrier's own words stay here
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

  -- B2B order timeline only (order_events.order_id is NOT NULL; dropship shipments have none). Keeps the carrier's
  -- wording for B2B freight — documented exception, same as 286.
  if s.order_id is not null then
    insert into order_events(order_id, org_id, kind, title, body)
      values (s.order_id, s.org_id, 'tracking', initcap(replace(p_status,'_',' ')), concat_ws(' · ', v_desc, v_loc));
  end if;

  -- 287: the outbox event reaches buyers (notification, email, merchant webhooks): buyer-safe label, no location, and
  -- for dropship our reference and no carrier-identifying ocean numbers.
  v_lbl := public.tracking_event_public_label(p_status);
  v_dropship := s.store_order_id is not null;
  perform emit_event('shipment.tracking', 'shipment', s.id, jsonb_build_object(
    'org_id', s.org_id, 'order_id', s.order_id, 'store_order_id', s.store_order_id,
    'tracking_no',  case when v_dropship then s.code else s.tracking_no end,
    'container_no', case when v_dropship then null else s.container_no end,
    'bl_number',    case when v_dropship then null else s.bl_number end,
    'booking_no',   case when v_dropship then null else s.booking_no end,
    'status', v_lbl ->> 'status', 'description', v_lbl ->> 'label', 'location', null,
    'occurred_at', p_occurred_at, 'source', p_source));

  return true;
end $function$;

-- Private by design (migration-278 rule): called only by the service role from the ocean webhook worker.
-- Do NOT grant execute to authenticated or anon.
revoke all on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) to service_role;

comment on function public.system_record_ocean_tracking(text,text,text,text,text,timestamptz,text) is
  'Ocean container milestone ingestion. Service role only; called from the ocean webhook worker after webhook_inbox verification. Since 287 the shipment.tracking outbox payload is buyer-safe (generic label, no location, our reference and no ocean numbers for dropship); tracking_events keeps the raw text for staff.';
