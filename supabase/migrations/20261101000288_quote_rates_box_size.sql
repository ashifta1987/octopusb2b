-- 288 · Rate-card quotes that respect box size. 4 Dec 2026.
--
-- quote_carrier_rates() prices by actual weight only; it never reads shipping_rate_cards.volumetric_divisor. The logistics
-- quote endpoint uses rate cards as its FALLBACK when a carrier's live price fails or times out, so on exactly that path
-- a light, bulky parcel was underpriced. Owner decision: the divisor stays on the rate card (volumetric_divisor, numeric,
-- not null, default 5000, > 0 — the same value publish_shipping_rate_card(p_volumetric_divisor) writes), and the
-- fallback uses it.
--
-- Additive: a NEW function next to quote_carrier_rates (which is unchanged, so no existing caller moves). Per card:
--   box weight (g)  = ceil(length_cm × width_cm × height_cm ÷ volumetric_divisor × 1000)   (only when all three sizes > 0)
--   billable (g)    = greatest(actual weight, box weight)
--   price           = the same formula as quote_carrier_rates, on the billable weight; the card must carry the billable
--                     weight (max_weight_g). Without sizes it prices exactly like quote_carrier_rates.
-- Same access rule as quote_carrier_rates. Granted explicitly (migration-278 rule: a new function is private unless granted).
-- Down: supabase/migrations/down/20261101000288_quote_rates_box_size.down.sql

create or replace function public.quote_carrier_rates_boxed(
  p_carrier_code text,
  p_country text,
  p_weight_g integer,
  p_parcels integer default 1,
  p_length_cm numeric default null,
  p_width_cm numeric default null,
  p_height_cm numeric default null
)
returns table (
  rate_card_id uuid,
  carrier_code text,
  method text,
  carrier_service_code text,
  service_label text,
  price_cents bigint,
  days_min integer,
  days_max integer,
  version integer,
  billable_weight_g integer,
  box_weight_g integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_carrier text := lower(btrim(coalesce(p_carrier_code, '')));
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_weight integer := coalesce(p_weight_g, 0);
  v_parcels integer := greatest(1, coalesce(p_parcels, 1));
  v_volume numeric := case
    when coalesce(p_length_cm, 0) > 0 and coalesce(p_width_cm, 0) > 0 and coalesce(p_height_cm, 0) > 0
      then p_length_cm * p_width_cm * p_height_cm
    else null end;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    is_staff()
    and not distributor_restricted()
    and (
      is_admin()
      or can('orders', 'edit')
      or can('warehouse', 'view')
      or can('finance', 'view')
      or dropship_can_see_costs(division_id_of('DS'))
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_weight <= 0 or v_country !~ '^[A-Z]{2}$' then
    return;
  end if;
  if v_volume is not null and v_volume > 1e9 then
    raise exception 'INVALID_INPUT: Box size is too large.';
  end if;

  return query
    with c as (
      select rc.*,
             case when v_volume is null then null
                  else ceil(v_volume / rc.volumetric_divisor * 1000)::integer end as box_g
        from public.shipping_rate_cards rc
       where rc.active
         and lower(btrim(rc.carrier_code)) = v_carrier
         and rc.country = v_country
    ), b as (
      select c.*, greatest(v_weight, coalesce(c.box_g, 0)) as bill_g from c
    )
    select b.id,
           b.carrier_code,
           b.method,
           b.carrier_service_code,
           coalesce(b.service_label, initcap(b.method) || ' (' || b.carrier_service_code || ')'),
           (
             round(
               (
                 b.base_cents
                 + (ceil(b.bill_g::numeric / b.step_g::numeric)::bigint * b.per_100g_cents)
               )::numeric * (10000 + coalesce(b.fuel_surcharge_bp, 0)) / 10000.0
             )::bigint * v_parcels::bigint
           ) as price_cents,
           b.days_min,
           b.days_max,
           b.version,
           b.bill_g,
           b.box_g
      from b
     where b.bill_g <= b.max_weight_g
     order by b.days_min asc, price_cents asc;
end $$;

comment on function public.quote_carrier_rates_boxed(text, text, integer, integer, numeric, numeric, numeric) is
  'Rate-card quote on BILLABLE weight: greatest(actual, box weight from the card''s volumetric_divisor). Used by the logistics quote fallback. Same access rule as quote_carrier_rates; without sizes it prices identically.';

revoke all on function public.quote_carrier_rates_boxed(text, text, integer, integer, numeric, numeric, numeric) from public, anon;
grant execute on function public.quote_carrier_rates_boxed(text, text, integer, integer, numeric, numeric, numeric) to authenticated, service_role;
