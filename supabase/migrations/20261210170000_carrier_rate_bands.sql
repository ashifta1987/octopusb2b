-- Carrier rate bands: an uploaded carrier rate card, kept the way the carrier wrote it.
--
-- Why this exists. shipping_rate_cards holds ONE straight line per lane — base_cents plus
-- per_100g_cents. Carriers do not price that way. YunExpress prices in weight bands, each with
-- its own rate per kilo: THZXR into the United States has seven of them. A single line can match
-- one band and is wrong at every other weight, which is why the sync in migration 352 records how
-- far its fit sits above the carrier at its worst.
--
-- This table stores the bands themselves, so a quote can be exactly what the carrier charges.
-- It does not replace shipping_rate_cards and changes nothing that exists: the two live side by
-- side, and quote_carrier_bands below is a new read path. Nothing is published here directly —
-- rows arrive through the existing rate_card_imports flow (a named person proposes,
-- a different person approves), so the two-person rule still holds.
--
-- Money is kept as the carrier states it, in the carrier's own currency and minor units, and
-- converted at read time through fx_usd_cache_value so a quote uses the same rate as the rest of
-- the platform. Storing a converted figure would freeze yesterday's exchange rate into a card.

create table if not exists public.carrier_rate_bands (
  id uuid primary key default gen_random_uuid(),
  carrier_code text not null check (btrim(carrier_code) <> ''),
  carrier_service_code text not null check (btrim(carrier_service_code) <> ''),
  service_label text,
  country char(2) not null check (country ~ '^[A-Z]{2}$'),

  -- The band is weight_from_g < W <= weight_to_g. A null ceiling means the band is open-ended,
  -- which is how the last band on some lanes is written.
  weight_from_g integer not null check (weight_from_g >= 0),
  weight_to_g integer check (weight_to_g is null or weight_to_g > weight_from_g),

  -- The carrier's own money. CNY for YunExpress; never pre-converted.
  currency char(3) not null default 'CNY' check (currency ~ '^[A-Z]{3}$'),
  -- per_kg: price_per_kg_minor × billable kg, plus item_fee_minor per parcel.
  -- first_extra: price_per_kg_minor buys the first kilo, item_fee_minor each further one.
  pricing_model text not null default 'per_kg' check (pricing_model in ('per_kg', 'first_extra')),
  price_per_kg_minor bigint not null check (price_per_kg_minor >= 0),
  item_fee_minor bigint not null default 0 check (item_fee_minor >= 0),

  -- How the carrier arrives at the weight it bills. step_g genuinely varies BY BAND on some
  -- lanes — THZXR into Nigeria, Ghana, Uganda, Kenya and Morocco round to 10 g, 500 g and 1 kg in
  -- different bands — so it lives here and not on the lane.
  step_g integer not null default 1 check (step_g > 0),
  min_chargeable_g integer not null default 0 check (min_chargeable_g >= 0),
  -- Null means the lane bills actual weight whatever the size: garment lines and the small-packet
  -- postal lines do. Must be the same on every band of one lane; see the check query at the end.
  volumetric_divisor numeric(8,2) check (volumetric_divisor > 0),

  days_min integer check (days_min is null or days_min > 0),
  days_max integer check (days_max is null or days_max >= days_min),
  allows_battery boolean not null default false,
  allows_liquid boolean not null default false,
  allows_magnet boolean not null default false,
  allows_powder boolean not null default false,

  -- Where this row came from, so a rate can be traced back to the sheet it was read out of.
  source_file text,
  source_note text,
  import_id uuid references public.rate_card_imports(id) on delete set null,

  version integer not null default 1 check (version >= 1),
  active boolean not null default true,
  effective_from timestamptz not null default now(),
  division_id uuid not null default division_id_of('3PL') references public.divisions(id) on delete restrict,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint carrier_rate_bands_3pl check (division_id = division_id_of('3PL'))
);

-- One active row per band of a lane. Replacing a card deactivates the old rows and inserts new ones.
create unique index if not exists carrier_rate_bands_one_active_idx
  on public.carrier_rate_bands
     (lower(btrim(carrier_code)), upper(btrim(carrier_service_code)), country, weight_from_g)
  where active;

create index if not exists carrier_rate_bands_lookup_idx
  on public.carrier_rate_bands (country, lower(carrier_code), active);

comment on table public.carrier_rate_bands is
  '3PL-owned carrier rate cards kept in the carrier''s own weight bands and currency. Read by quote_carrier_bands. Rows arrive through rate_card_imports (propose, then a different person approves).';

alter table public.carrier_rate_bands enable row level security;
revoke all on public.carrier_rate_bands from public, anon, authenticated;
grant select on public.carrier_rate_bands to authenticated;
grant all on public.carrier_rate_bands to service_role;

-- Same readership as shipping_rate_cards: nothing here is wider than what already exists.
drop policy if exists carrier_rate_bands_staff_read on public.carrier_rate_bands;
create policy carrier_rate_bands_staff_read on public.carrier_rate_bands
  for select to authenticated
  using (
    is_staff()
    and not distributor_restricted()
    and (
      in_division(division_id_of('3PL'))
      or in_division(division_id_of('DS'))
      or can('orders', 'view')
      or can('finance', 'view')
    )
  );

-- ───────── quote ─────────
--
-- Billable weight is found the way the carrier finds it, and it takes two passes. The rounding
-- step and the minimum live on the band, but you cannot know the band until you have rounded —
-- and rounding up can push a parcel into the next band. So: pick a band on the raw weight, round
-- with that band's step, then pick the band again on the rounded weight and price from it.

create or replace function public.quote_carrier_bands(
  p_carrier_code text,
  p_country text,
  p_weight_g integer,
  p_length_cm numeric default null,
  p_width_cm numeric default null,
  p_height_cm numeric default null,
  p_parcels integer default 1
)
returns table (
  carrier_service_code text,
  service_label text,
  band_from_g integer,
  band_to_g integer,
  billable_weight_g integer,
  box_weight_g integer,
  price_minor bigint,
  currency char(3),
  price_cents bigint,
  days_min integer,
  days_max integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_carrier text := lower(btrim(coalesce(p_carrier_code, '')));
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_weight integer := greatest(0, coalesce(p_weight_g, 0));
  v_parcels integer := greatest(1, coalesce(p_parcels, 1));
  v_volume numeric := case
    when coalesce(p_length_cm, 0) > 0 and coalesce(p_width_cm, 0) > 0 and coalesce(p_height_cm, 0) > 0
      then p_length_cm * p_width_cm * p_height_cm
    else null end;
begin
  -- Same access rule as quote_carrier_rates_boxed: staff, or the service role.
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (is_staff() and not distributor_restricted()) then
    raise exception 'FORBIDDEN: not permitted to read carrier rate bands';
  end if;

  return query
  with lane as (
    select b.*,
           -- Box weight in grams for this band's divisor; null when the lane ignores volume.
           case when v_volume is null or b.volumetric_divisor is null then null
                else ceil(v_volume / b.volumetric_divisor * 1000.0)::integer end as box_g
    from public.carrier_rate_bands b
    where b.active
      and lower(btrim(b.carrier_code)) = v_carrier
      and b.country = v_country
  ),
  -- Pass one: the band the untouched weight falls in.
  raw as (
    select l.carrier_service_code,
           max(greatest(v_weight, coalesce(l.box_g, 0))) as w_raw
    from lane l group by l.carrier_service_code
  ),
  first_pick as (
    select distinct on (r.carrier_service_code)
           r.carrier_service_code, r.w_raw, l.step_g, l.min_chargeable_g
    from raw r
    join lane l on l.carrier_service_code = r.carrier_service_code
                and r.w_raw > l.weight_from_g
                and (l.weight_to_g is null or r.w_raw <= l.weight_to_g)
    order by r.carrier_service_code, l.weight_from_g
  ),
  -- Pass two: round with that band's step, floor at its minimum, then look the band up again.
  billable as (
    select f.carrier_service_code,
           greatest(ceil(f.w_raw::numeric / f.step_g) * f.step_g, f.min_chargeable_g)::integer as w_bill
    from first_pick f
  )
  select distinct on (l.carrier_service_code)
    l.carrier_service_code,
    l.service_label,
    l.weight_from_g,
    l.weight_to_g,
    b.w_bill,
    l.box_g,
    (case
       when l.pricing_model = 'first_extra'
         then l.price_per_kg_minor + greatest(0, ceil(b.w_bill::numeric / 1000.0)::bigint - 1) * l.item_fee_minor
       else ceil(l.price_per_kg_minor * b.w_bill::numeric / 1000.0)::bigint + l.item_fee_minor
     end) * v_parcels as price_minor,
    l.currency,
    (select case when l.currency = 'USD' then
              (case
                 when l.pricing_model = 'first_extra'
                   then l.price_per_kg_minor + greatest(0, ceil(b.w_bill::numeric / 1000.0)::bigint - 1) * l.item_fee_minor
                 else ceil(l.price_per_kg_minor * b.w_bill::numeric / 1000.0)::bigint + l.item_fee_minor
               end) * v_parcels
            else nullif(public.fx_usd_cache_value(
              (case
                 when l.pricing_model = 'first_extra'
                   then l.price_per_kg_minor + greatest(0, ceil(b.w_bill::numeric / 1000.0)::bigint - 1) * l.item_fee_minor
                 else ceil(l.price_per_kg_minor * b.w_bill::numeric / 1000.0)::bigint + l.item_fee_minor
               end) * v_parcels, l.currency), 0)::bigint
            end) as price_cents,
    l.days_min,
    l.days_max
  from billable b
  join lane l on l.carrier_service_code = b.carrier_service_code
              and b.w_bill > l.weight_from_g
              and (l.weight_to_g is null or b.w_bill <= l.weight_to_g)
  order by l.carrier_service_code, l.weight_from_g;
end;
$$;

comment on function public.quote_carrier_bands(text, text, integer, numeric, numeric, numeric, integer) is
  'Quote from an uploaded carrier rate card, in the carrier''s own weight bands. Billable weight is found in two passes because the rounding step lives on the band and rounding can cross a band edge. Returns the carrier''s minor units and a USD-cent conversion through fx_usd_cache_value.';

revoke all on function public.quote_carrier_bands(text, text, integer, numeric, numeric, numeric, integer) from public, anon;
grant execute on function public.quote_carrier_bands(text, text, integer, numeric, numeric, numeric, integer) to authenticated, service_role;

-- ───────── after a load, check the two values that must not vary within a lane ─────────
--
--   select carrier_code, carrier_service_code, country,
--          count(distinct volumetric_divisor) as divisors,
--          count(distinct min_chargeable_g)   as minimums
--   from public.carrier_rate_bands
--   where active
--   group by 1, 2, 3
--   having count(distinct volumetric_divisor) > 1 or count(distinct min_chargeable_g) > 1;
--
-- step_g is deliberately not in that check: it is allowed to differ band by band.
