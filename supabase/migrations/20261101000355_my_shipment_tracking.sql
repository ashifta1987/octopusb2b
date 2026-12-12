-- Customer portal tracking (Task 3, 10 Dec 2026): an org-checked reader for a shipment's buyer-safe tracking events.
-- tracking_events_public() is deliberately not callable by `authenticated` (279: it takes any shipment id), and its only
-- caller-facing wrapper, wh_public_tracking(), is keyed by the public tracking_token. The customer portal needs the
-- timeline for the signed-in merchant's OWN shipment by id, so this wraps tracking_events_public() behind an org check.
--   * same output as tracking_events_public(): status, buyer-safe description, location null, occurred_at — newest first;
--     no carrier name, carrier number or raw carrier text (all scrubbed / failed closed by 279)
--   * only when the shipment belongs to one of the caller's orgs (org_members); anyone else's shipment and a shipment that
--     does not exist raise the same SHIPMENT_NOT_FOUND, so ids cannot be probed
--   * signed-out callers are refused; anon has no execute grant at all (migration 278 rule)
-- volatile: tracking_event_public_label() sets the JWT claims around the scrub call.
-- Down: supabase/migrations/down/20261101000355_my_shipment_tracking.down.sql

create or replace function public.my_shipment_tracking(p_shipment uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '42501';
  end if;

  select coalesce(s.org_id, so.org_id)
    into v_org
    from public.shipments s
    left join public.store_orders so on so.id = s.store_order_id
   where s.id = p_shipment;

  if v_org is null or not exists (select 1 from public.org_members m where m.user_id = v_uid and m.org_id = v_org) then
    raise exception 'SHIPMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  return public.tracking_events_public(p_shipment);
end $$;

comment on function public.my_shipment_tracking(uuid) is
  'Buyer-safe tracking events (same as tracking_events_public) for a shipment of one of the caller''s orgs; SHIPMENT_NOT_FOUND otherwise.';

revoke all on function public.my_shipment_tracking(uuid) from public, anon;
grant execute on function public.my_shipment_tracking(uuid) to authenticated;
