-- Integration fix 1 (owner, 1 Dec 2026): raw carrier tracking text must never reach a buyer.
-- Carrier events are stored as received (staff still see them). Raw text was returned unchanged by the public tracking
-- page (wh_public_tracking, get_public_dropship_tracking) and the merchant API, so a description like "到达深圳转运中心
-- 4PX" or a location like "Shenzhen hub" would show the buyer which partner we use.
--
-- The display layer sits on top of the two existing pieces, not beside them:
--   resolve_dropship_status_mapping('3pl_shipment', …) -> the staff-maintained buyer label for the status
--   scrub_dropship_whitelabel_text(…)                 -> the label is scrubbed; anything scrubbed -> generic wording
-- Fails closed: an unknown/unmapped status, a missing label or a label that needed scrubbing all become
-- "Shipment update" (status 'info'). The raw description is never used. Location is dropped for now
-- (backlog: country/city level later). Status codes pass through only if they are one of our own codes.
-- Carrier names (4PX, 递四方, YunExpress, 云途, YunTrack) are added to the scrub word list through a small new
-- table, whitelabel_blocked_terms, read by dropship_whitelabel_hits (one union added, and 2-character carrier terms
-- such as 云途 allowed; otherwise unchanged). The hits function is also used by catalogue white-label checks, so only
-- unambiguous names are seeded (no short codes like "fpx" or common words like "四方" that would flag product text).
-- Down: supabase/migrations/down/20261101000279_public_tracking_fail_closed.down.sql

create table if not exists public.whitelabel_blocked_terms (
  term text primary key check (length(btrim(term)) between 2 and 80),
  kind text not null default 'carrier_name' check (kind in ('carrier_name', 'partner_name')),
  note text,
  created_at timestamptz not null default now()
);
alter table public.whitelabel_blocked_terms enable row level security;
revoke all on table public.whitelabel_blocked_terms from public, anon, authenticated;
grant select, insert, update, delete on table public.whitelabel_blocked_terms to service_role;

insert into public.whitelabel_blocked_terms (term, kind, note) values
  ('4PX', 'carrier_name', 'carrier'), ('递四方', 'carrier_name', 'carrier, 4PX Chinese name'),
  ('YunExpress', 'carrier_name', 'carrier'), ('Yun Express', 'carrier_name', 'carrier'),
  ('云途', 'carrier_name', 'carrier, YunExpress Chinese name'), ('YunTrack', 'carrier_name', 'carrier tracking site')
on conflict (term) do nothing;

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
      -- 279: carrier and other partner names that must never reach a buyer (whitelabel_blocked_terms)
      select btrim(b.term) as term, b.kind as kind from public.whitelabel_blocked_terms b where length(btrim(b.term)) >= 2
      union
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
     where (length(t.term) >= 3 or t.kind = 'carrier_name')
       and position(lower(t.term) in v_blob) > 0
     order by 2, 1;
end $function$;


-- Buyer-safe label for one tracking status. Internal: called only from the SECURITY DEFINER public functions below.
-- scrub_dropship_whitelabel_text refuses signed-in non-staff callers, so the JWT claims are cleared around the call
-- (same pattern as wh_tracking_apply) — a signed-in buyer opening /t/ must still get the safe label.
create or replace function public.tracking_event_public_label(p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_key text := lower(btrim(coalesce(p_status, '')));
  v_known text[] := array['handed_over', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'returned', 'info',
                          'draft', 'priced', 'created', 'label_ready', 'picked_up'];
  v_status text;
  m jsonb;
  v_claims text;
  v_clean jsonb;
  v_label text;
begin
  v_status := case when v_key = any (v_known) then v_key else 'info' end;
  m := public.resolve_dropship_status_mapping('3pl_shipment', coalesce(public.wh_legacy_status(v_key), v_key));
  v_label := nullif(btrim(coalesce(m ->> 'merchant_label', '')), '');
  if v_label is null then
    return jsonb_build_object('status', v_status, 'label', 'Shipment update');
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    v_clean := public.scrub_dropship_whitelabel_text(v_label);
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    return jsonb_build_object('status', v_status, 'label', 'Shipment update');
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  if coalesce((v_clean ->> 'scrubbed')::boolean, true) or nullif(v_clean ->> 'clean_text', '') is null then
    return jsonb_build_object('status', v_status, 'label', 'Shipment update');
  end if;
  return jsonb_build_object('status', v_status, 'label', v_clean ->> 'clean_text');
end $$;

-- Buyer-safe event list for one dropship shipment (public /t/ page and the merchant API). Newest first.
create or replace function public.tracking_events_public(p_shipment uuid)
returns jsonb
language sql
volatile
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('status', l.lbl ->> 'status', 'description', l.lbl ->> 'label',
                                               'location', null, 'occurred_at', te.occurred_at) order by te.occurred_at desc), '[]'::jsonb)
    from public.tracking_events te
    cross join lateral (select public.tracking_event_public_label(te.status) as lbl) l
   where te.shipment_id = p_shipment;
$$;

revoke all on function public.tracking_event_public_label(text) from public, anon, authenticated;
revoke all on function public.tracking_events_public(uuid) from public, anon, authenticated;
grant execute on function public.tracking_event_public_label(text) to service_role;
grant execute on function public.tracking_events_public(uuid) to service_role;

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
    'tracking_no', v_ship.tracking_no,
    'status', coalesce(v_map ->> 'merchant_status', 'shipped'),
    'status_label', coalesce(v_map ->> 'merchant_label', initcap(replace(v_ship.status::text, '_', ' '))),
    'eta', v_ship.eta,
    'last_event_at', coalesce(v_ship.last_event_at, v_ship.created_at),
    'events', v_events
  );
end $function$;
