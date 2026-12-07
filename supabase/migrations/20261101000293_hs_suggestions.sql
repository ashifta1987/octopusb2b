-- AI-suggested HS codes on the dropship product form (5 Dec 2026). Additive: 2 tables, 3 functions.
-- A SUGGESTION, never a classification:
--  - hs_nomenclature: HS 2022 chapters / headings / 6-digit subheadings (UN Comtrade H6 reference; loaded by
--    scripts/load-hs-nomenclature.mjs). Every candidate code must exist here at 6 digits, and the tariff text shown is
--    read from here, never from the model. No national extensions are invented.
--  - hs_suggestion_runs: the audit of every "Suggest codes" run and its acceptance — all candidates (JSON, incl. the
--    duty per route country shown at the time), model name + version, prompt version, who ran it, which candidate was
--    accepted (rank, confidence), by whom and when, and the owner-review flag (a lower-confidence AND lower-duty pick).
--  - ds_hs_neighbours(): codes already used on ATTESTED items (hs_verified) with ≥ 6 digits, ranked by title similarity
--    (pg_trgm) within the same category — "used before on <n> products".
--  - ds_hs_accept_suggestion(): records the acceptance and the flag. It NEVER writes item_master.hs_code and NEVER
--    touches hs_verified: the code reaches the product only through the normal save, and the "I checked this HS code
--    against the tariff" tick stays a separate human action (verify_item_hs_code).
-- Down: supabase/migrations/down/20261101000293_hs_suggestions.down.sql

create table public.hs_nomenclature (
  code text primary key check (code ~ '^([0-9]{2}|[0-9]{4}|[0-9]{6})$'),
  parent text,
  level smallint not null check (level in (2, 4, 6)),
  description text not null,
  edition text not null default 'HS2022'
);
comment on table public.hs_nomenclature is 'HS 2022 nomenclature (2/4/6 digits), UN Comtrade H6 reference. Read-only reference data for HS suggestions.';
alter table public.hs_nomenclature enable row level security;
create policy hs_nomenclature_staff_read on public.hs_nomenclature for select to authenticated using (is_staff());
revoke all on public.hs_nomenclature from anon, authenticated, service_role;
grant select on public.hs_nomenclature to authenticated;
grant select, insert, update on public.hs_nomenclature to service_role;

create table public.hs_suggestion_runs (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.dropship_products(id) on delete set null,
  item_id uuid references public.item_master(id) on delete set null,
  candidates jsonb not null check (jsonb_typeof(candidates) = 'array' and jsonb_array_length(candidates) <= 3),
  sources jsonb not null default '[]'::jsonb,
  model text,
  model_version text,
  prompt_version text not null,
  input_summary jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_index smallint,
  accepted_code text,
  accepted_rank smallint,
  accepted_confidence text,
  accepted_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  owner_flag boolean not null default false,
  owner_flag_reason text,
  constraint hs_suggestion_runs_accept_complete check (
    (accepted_index is null and accepted_by is null and accepted_at is null and accepted_code is null)
    or (accepted_index is not null and accepted_by is not null and accepted_at is not null and accepted_code ~ '^[0-9]{6,10}$'))
);
comment on table public.hs_suggestion_runs is
  'Provenance of every AI-suggested HS code: all candidates shown, model/prompt versions, who accepted which candidate and when, and the owner-review flag. Never written by the model directly.';
create index hs_suggestion_runs_product_idx on public.hs_suggestion_runs (product_id, created_at desc);
create index hs_suggestion_runs_flag_idx on public.hs_suggestion_runs (created_at desc) where owner_flag;
alter table public.hs_suggestion_runs enable row level security;
create policy hs_suggestion_runs_staff_read on public.hs_suggestion_runs for select to authenticated
  using (is_staff() and in_division(division_id_of('DS')));
revoke all on public.hs_suggestion_runs from anon, authenticated, service_role;
grant select on public.hs_suggestion_runs to authenticated;
grant select, insert on public.hs_suggestion_runs to service_role;

create or replace function public.ds_hs_neighbours(p_title text, p_category text, p_exclude_item uuid default null)
returns table (code text, products integer, best_similarity real)
language sql
stable
security definer
set search_path = public
as $$
  with attested as (
    select distinct on (im.id) im.id as item_id, regexp_replace(im.hs_code, '[^0-9]', '', 'g') as code,
           greatest(similarity(lower(coalesce(dp.title, '')), lower(coalesce(p_title, ''))),
                    similarity(lower(coalesce(pr.title, '')), lower(coalesce(p_title, '')))) as sim
      from public.item_master im
      left join public.dropship_variants dv on dv.item_id = im.id
      left join public.dropship_products dp on dp.id = dv.product_id
      left join public.products pr on pr.id = im.sourcing_product_id
      left join public.categories c on c.id = pr.category_id
     where im.hs_verified
       and length(regexp_replace(coalesce(im.hs_code, ''), '[^0-9]', '', 'g')) >= 6
       and (p_exclude_item is null or im.id <> p_exclude_item)
       and (p_category is null or btrim(p_category) = '' or dp.category = p_category or c.name = p_category)
     order by im.id, sim desc
  )
  select a.code, count(*)::integer, max(a.sim)
    from attested a
   where a.sim >= 0.25
     and is_staff() and in_division(division_id_of('DS'))
   group by a.code
   order by max(a.sim) desc, count(*) desc
   limit 3
$$;
revoke all on function public.ds_hs_neighbours(text, text, uuid) from public, anon;
grant execute on function public.ds_hs_neighbours(text, text, uuid) to authenticated, service_role;

-- Acceptance: "Use this code" by a named editor. Records rank/confidence and flags a lower-confidence, lower-duty pick
-- for owner review (never blocks). Writes nothing to item_master and never sets hs_verified.
create or replace function public.ds_hs_accept_suggestion(p_run uuid, p_index integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.hs_suggestion_runs;
  v_c jsonb;
  v_top jsonb;
  v_rank_conf int;
  v_top_conf int;
  v_flag boolean := false;
  v_reason text;
  v_c_duty numeric;
  v_top_duty numeric;
  v_title text;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into v from public.hs_suggestion_runs where id = p_run for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if p_index is null or p_index < 0 or p_index >= jsonb_array_length(v.candidates) then raise exception 'INVALID_CANDIDATE'; end if;
  v_c := v.candidates -> p_index;
  -- the highest-confidence candidate (first in list order among the best confidence)
  select c into v_top from jsonb_array_elements(v.candidates) with ordinality as t(c, i)
   order by case c ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end desc, i limit 1;
  v_rank_conf := case v_c ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end;
  v_top_conf := case v_top ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end;
  -- lowest duty across the product's route countries, as shown when the suggestion was made
  select min((d ->> 'duty_bp')::numeric) into v_c_duty from jsonb_array_elements(coalesce(v_c -> 'duties', '[]'::jsonb)) d where d ? 'duty_bp' and d ->> 'duty_bp' is not null;
  select min((d ->> 'duty_bp')::numeric) into v_top_duty from jsonb_array_elements(coalesce(v_top -> 'duties', '[]'::jsonb)) d where d ? 'duty_bp' and d ->> 'duty_bp' is not null;
  if v_rank_conf < v_top_conf and v_c_duty is not null and v_top_duty is not null and v_c_duty < v_top_duty then
    v_flag := true;
    v_reason := format('Accepted %s (%s confidence, duty %s%%) instead of %s (%s confidence, duty %s%%): lower confidence AND lower duty',
      v_c ->> 'code', v_c ->> 'confidence', round(v_c_duty / 100, 2), v_top ->> 'code', v_top ->> 'confidence', round(v_top_duty / 100, 2));
  end if;
  update public.hs_suggestion_runs
     set accepted_index = p_index, accepted_code = regexp_replace(v_c ->> 'code', '[^0-9]', '', 'g'),
         accepted_rank = p_index + 1, accepted_confidence = v_c ->> 'confidence',
         accepted_by = auth.uid(), accepted_at = now(), owner_flag = v_flag, owner_flag_reason = v_reason
   where id = p_run;
  perform write_audit('dropship.hs_suggestion_accepted', 'hs_suggestion_runs', p_run::text,
    jsonb_build_object('product_id', v.product_id, 'code', v_c ->> 'code', 'rank', p_index + 1, 'confidence', v_c ->> 'confidence',
                       'owner_flag', v_flag, 'model', v.model, 'prompt_version', v.prompt_version));
  if v_flag then
    select title into v_title from public.dropship_products where id = v.product_id;
    -- owner review, not a block
    perform public.staff_notify(null, 'admin', 'hs_review', 'HS code pick needs owner review',
      coalesce(v_title, 'A dropship product') || ': ' || v_reason, '/office/dropship/' || v.product_id::text, 'hs_suggestion_run', p_run::text,
      'hs_review:' || p_run::text);
  end if;
  return jsonb_build_object('ok', true, 'code', v_c ->> 'code', 'owner_flag', v_flag, 'reason', v_reason);
end $$;
revoke all on function public.ds_hs_accept_suggestion(uuid, integer) from public, anon;
grant execute on function public.ds_hs_accept_suggestion(uuid, integer) to authenticated, service_role;

-- Report: every item whose HS code is shorter than 6 digits (not declarable). Read-only.
create or replace function public.ds_hs_short_codes_report()
returns table (item_id uuid, hs_code text, digits integer, hs_verified boolean, dropship_models text, sourcing_sku text)
language sql
stable
security definer
set search_path = public
as $$
  select im.id, im.hs_code, length(regexp_replace(coalesce(im.hs_code, ''), '[^0-9]', '', 'g')), im.hs_verified,
         (select string_agg(distinct dp.model_no, ', ') from public.dropship_variants dv join public.dropship_products dp on dp.id = dv.product_id where dv.item_id = im.id),
         (select pr.sku from public.products pr where pr.id = im.sourcing_product_id)
    from public.item_master im
   where length(regexp_replace(coalesce(im.hs_code, ''), '[^0-9]', '', 'g')) between 1 and 5
     and is_staff()
   order by 6 nulls last, 1
$$;
revoke all on function public.ds_hs_short_codes_report() from public, anon;
grant execute on function public.ds_hs_short_codes_report() to authenticated, service_role;
