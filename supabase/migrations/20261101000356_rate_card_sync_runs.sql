-- 356 · Rate card sync: a place to keep what a carrier actually quoted, and the card that would fit it.
-- (Renumbered from 352 on 10 Dec 2026: 352 was already used by 20261101000352_nov9_pin_search_path_wrap_auth.sql, applied
-- on staging. This file had not been applied anywhere, so only the number changed; the SQL is identical.)
--
-- Why this is a record and not an approval. shipping_rate_cards set what merchants pay, so the path to a live card is
-- deliberately two-person: save_rate_card_import (a named proposer) → approve_rate_card_import (a DIFFERENT person,
-- enforced by rate_card_imports_two_person) → publish_shipping_rate_card. save_rate_card_import refuses a caller with
-- no auth.uid(), so a cron job CANNOT propose, and nothing here changes that. The job collects carrier prices and does
-- the arithmetic; a person reads the result and proposes; a second person approves. No existing policy, grant or
-- authorization check is touched by this migration.
--
-- What a run holds: for each carrier service on each country, the carrier's own answer at several weights (in the
-- carrier's currency AND converted to USD cents with the rate used), the fitted base + per-100 g, and how far above
-- the carrier the fit sits at its worst. candidates[].method is deliberately NULL: mapping a carrier's service code
-- to economy / standard / express is a judgement about what Octopus promises a merchant, not something a job guesses.
--
-- Additive only: one new table, two new functions, no DDL on anything that exists.

create table if not exists public.rate_card_sync_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'partial', 'failed')),
  carrier_code text,
  carrier_account_id uuid references public.wh_carrier_accounts(id) on delete set null,
  countries text[] not null default '{}',
  weights_g integer[] not null default '{}',
  -- one entry per carrier service × country; see the note above for the shape
  candidates jsonb not null default '[]'::jsonb,
  -- lanes that gave nothing, and why, in the carrier's own words
  notes jsonb not null default '[]'::jsonb,
  error text,
  created_at timestamptz not null default now()
);

comment on table public.rate_card_sync_runs is
  'What a carrier quoted at several weights per lane, and the rate card that would fit it. A record for a person to read before proposing a card — never an approval in itself.';

create index if not exists rate_card_sync_runs_started_idx on public.rate_card_sync_runs (started_at desc);

-- No policies on purpose: with RLS on and none granted, only service_role and the SECURITY DEFINER functions below
-- reach the table. Staff read it through list_rate_card_sync_runs, which applies the same rate_card_can_edit() test
-- the rest of the rate-card screens use.
alter table public.rate_card_sync_runs enable row level security;

-- Written by the cron job (service_role). Not granted to anyone else: see the two-person note above.
create or replace function public.record_rate_card_sync_run(p_run jsonb)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role' then
    raise exception 'FORBIDDEN: rate card sync runs are written by the scheduled job only';
  end if;
  if jsonb_typeof(coalesce(p_run, 'null'::jsonb)) <> 'object' then
    raise exception 'INVALID_INPUT: the run must be a JSON object';
  end if;

  insert into public.rate_card_sync_runs
    (started_at, finished_at, status, carrier_code, carrier_account_id, countries, weights_g, candidates, notes, error)
  values (
    coalesce((p_run ->> 'started_at')::timestamptz, now()),
    now(),
    case when coalesce(p_run ->> 'status', '') in ('ok', 'partial', 'failed') then p_run ->> 'status' else 'failed' end,
    nullif(btrim(coalesce(p_run ->> 'carrier_code', '')), ''),
    nullif(btrim(coalesce(p_run ->> 'carrier_account_id', '')), '')::uuid,
    coalesce((select array_agg(value::text) from jsonb_array_elements_text(coalesce(p_run -> 'countries', '[]'::jsonb)) t(value)), '{}'),
    coalesce((select array_agg(value::integer) from jsonb_array_elements_text(coalesce(p_run -> 'weights_g', '[]'::jsonb)) t(value)), '{}'),
    case when jsonb_typeof(coalesce(p_run -> 'candidates', '[]'::jsonb)) = 'array' then p_run -> 'candidates' else '[]'::jsonb end,
    case when jsonb_typeof(coalesce(p_run -> 'notes', '[]'::jsonb)) = 'array' then p_run -> 'notes' else '[]'::jsonb end,
    nullif(btrim(coalesce(p_run ->> 'error', '')), '')
  )
  returning id into v_id;

  return v_id;
end $$;

revoke all on function public.record_rate_card_sync_run(jsonb) from public, anon, authenticated;

-- Read for the people who may already edit rate cards. Migration 278: a new function is private unless its migration
-- grants it, so the grant is here.
create or replace function public.list_rate_card_sync_runs(p_limit integer default 20)
returns table (
  id uuid, started_at timestamptz, finished_at timestamptz, status text,
  carrier_code text, carrier_account_id uuid, countries text[], weights_g integer[],
  candidates jsonb, notes jsonb, error text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.rate_card_can_edit() then
    raise exception 'FORBIDDEN: only 3PL & Shipping editors, Dropship editors or an admin may read rate card sync runs';
  end if;
  return query
    select r.id, r.started_at, r.finished_at, r.status, r.carrier_code, r.carrier_account_id,
           r.countries, r.weights_g, r.candidates, r.notes, r.error
      from public.rate_card_sync_runs r
     order by r.started_at desc
     limit greatest(1, least(coalesce(p_limit, 20), 200));
end $$;

revoke all on function public.list_rate_card_sync_runs(integer) from public, anon;
grant execute on function public.list_rate_card_sync_runs(integer) to authenticated;
