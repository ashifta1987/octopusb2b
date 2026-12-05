-- 308 down · restores the duty / tax / customs module exactly as it was after 307 (structure only).
-- Data that is NOT restored: duty_rate_versions / duty_rate_entries / customs_policy rows (empty on live), store_orders
-- duties_cents / duty_rate_version_id values (live had no store orders), wh_shipment_customs policy fields (live: no rows).
-- dropship_routes.est_duties_cents comes back as 0 and landed_price_cents stays lowered, so every route keeps the same
-- product price (landed - shipping - duties) it had before 308.

-- ───────── tables ─────────
create table public.customs_policy (
  id uuid not null default gen_random_uuid(),
  version integer not null,
  block_below_pct numeric(5,2),
  shipping_in_declared_value text not null default 'follow_destination'::text,
  status text not null default 'pending_approval'::text,
  note text,
  proposed_by uuid not null,
  approved_by uuid,
  effective_from timestamp with time zone,
  superseded_at timestamp with time zone,
  reject_reason text,
  division_id uuid not null default division_id_of('DS'::text),
  created_at timestamp with time zone not null default now(),
  constraint customs_policy_pkey primary key (id),
  constraint customs_policy_version_key unique (version),
  constraint customs_policy_approved_by_fkey foreign key (approved_by) references auth.users(id) on delete restrict,
  constraint customs_policy_division_id_fkey foreign key (division_id) references public.divisions(id) on delete restrict,
  constraint customs_policy_proposed_by_fkey foreign key (proposed_by) references auth.users(id) on delete restrict,
  constraint customs_policy_active_approved check ((status <> 'active'::text) or ((approved_by is not null) and (effective_from is not null))),
  constraint customs_policy_block_below_pct_check check ((block_below_pct is null) or ((block_below_pct > (0)::numeric) and (block_below_pct <= (100)::numeric))),
  constraint customs_policy_shipping_in_declared_value_check check (shipping_in_declared_value = any (array['follow_destination'::text, 'include'::text, 'exclude'::text])),
  constraint customs_policy_status_check check (status = any (array['pending_approval'::text, 'active'::text, 'superseded'::text, 'rejected'::text])),
  constraint customs_policy_two_person check ((approved_by is null) or (approved_by <> proposed_by)),
  constraint customs_policy_version_check check (version >= 1)
);
create unique index customs_policy_one_active_idx on public.customs_policy using btree ((true)) where (status = 'active'::text);
comment on table public.customs_policy is 'EA-1: customs value policy versions (declared value rules). Two-person approval; read and written only through security-definer functions.';
alter table public.customs_policy enable row level security;
revoke all on table public.customs_policy from public, anon, authenticated, service_role;
grant all on table public.customs_policy to service_role;

create table public.duty_rate_versions (
  id uuid not null default gen_random_uuid(),
  version integer not null,
  status text not null default 'draft'::text,
  effective_from timestamp with time zone,
  superseded_at timestamp with time zone,
  note text,
  created_by uuid,
  activated_by uuid,
  created_at timestamp with time zone not null default now(),
  submitted_by uuid,
  submitted_at timestamp with time zone,
  constraint duty_rate_versions_pkey primary key (id),
  constraint duty_rate_versions_version_key unique (version),
  constraint duty_rate_versions_activated_by_fkey foreign key (activated_by) references auth.users(id) on delete set null,
  constraint duty_rate_versions_created_by_fkey foreign key (created_by) references auth.users(id) on delete set null,
  constraint duty_rate_versions_submitted_by_fkey foreign key (submitted_by) references auth.users(id) on delete set null,
  constraint duty_rate_versions_status_check check (status = any (array['draft'::text, 'active'::text, 'superseded'::text])),
  constraint duty_rate_versions_version_check check (version >= 1)
);
create unique index duty_rate_versions_one_active_idx on public.duty_rate_versions using btree ((true)) where (status = 'active'::text);
comment on table public.duty_rate_versions is 'Versioned destination duty & import-tax schedules. Unknown country/HS returns NULL ("not known yet"), never 0.';
alter table public.duty_rate_versions enable row level security;
create policy duty_rate_versions_staff_read on public.duty_rate_versions for select to authenticated using ((is_staff() and (not distributor_restricted())));
revoke all on table public.duty_rate_versions from public, anon, authenticated, service_role;
grant all on table public.duty_rate_versions to service_role;
grant select on table public.duty_rate_versions to authenticated;

create table public.duty_rate_entries (
  id uuid not null default gen_random_uuid(),
  version_id uuid not null,
  country character(2) not null,
  hs_prefix text,
  duty_bp integer,
  tax_bp integer default 0,
  de_minimis_cents integer not null default 0,
  created_at timestamp with time zone not null default now(),
  de_minimis_applies_to text not null default 'duty'::text,
  source text,
  status text not null default 'needs_data'::text,
  verified_by uuid,
  verified_at timestamp with time zone,
  edited_by uuid,
  edited_at timestamp with time zone,
  constraint duty_rate_entries_pkey primary key (id),
  constraint duty_rate_entries_edited_by_fkey foreign key (edited_by) references auth.users(id) on delete set null,
  constraint duty_rate_entries_verified_by_fkey foreign key (verified_by) references auth.users(id) on delete set null,
  constraint duty_rate_entries_version_id_fkey foreign key (version_id) references public.duty_rate_versions(id) on delete cascade,
  constraint duty_rate_entries_confirmed_check check ((status <> 'confirmed'::text) or ((duty_bp is not null) and (tax_bp is not null) and (nullif(btrim(coalesce(source, ''::text)), ''::text) is not null))),
  constraint duty_rate_entries_country_check check (country ~ '^[A-Z]{2}$'::text),
  constraint duty_rate_entries_de_minimis_applies_to_check check (de_minimis_applies_to = any (array['duty'::text, 'duty_and_tax'::text])),
  constraint duty_rate_entries_de_minimis_cents_check check (de_minimis_cents >= 0),
  constraint duty_rate_entries_duty_bp_check check ((duty_bp >= 0) and (duty_bp <= 100000)),
  constraint duty_rate_entries_hs_prefix_check check ((hs_prefix is null) or (hs_prefix ~ '^[0-9]{2,10}$'::text)),
  constraint duty_rate_entries_status_check check (status = any (array['needs_data'::text, 'verify'::text, 'confirmed'::text])),
  constraint duty_rate_entries_tax_bp_check check ((tax_bp >= 0) and (tax_bp <= 100000))
);
create unique index duty_rate_entries_version_country_prefix_key on public.duty_rate_entries using btree (version_id, country, coalesce(hs_prefix, ''::text));
create index duty_rate_entries_lookup_idx on public.duty_rate_entries using btree (version_id, country);
comment on column public.duty_rate_entries.hs_prefix is 'Digits-only HS prefix (2–10 digits), or NULL for country-wide default. Most specific prefix wins.';
comment on column public.duty_rate_entries.de_minimis_applies_to is 'Controls de minimis exemption below de_minimis_cents: ''duty'' exempts customs duty while configured import tax (tax_bp) still applies; ''duty_and_tax'' exempts both duty and import tax.';
alter table public.duty_rate_entries enable row level security;
create policy duty_rate_entries_staff_read on public.duty_rate_entries for select to authenticated using ((is_staff() and (not distributor_restricted())));
revoke all on table public.duty_rate_entries from public, anon, authenticated, service_role;
grant all on table public.duty_rate_entries to service_role;
grant select on table public.duty_rate_entries to authenticated;

-- ───────── columns ─────────
alter table public.store_orders add column duties_cents bigint;
alter table public.store_orders add constraint store_orders_duties_cents_check check ((duties_cents is null) or (duties_cents >= 0));
alter table public.store_orders add column duty_rate_version_id uuid;
alter table public.store_orders add constraint store_orders_duty_rate_version_id_fkey foreign key (duty_rate_version_id) references public.duty_rate_versions(id) on delete restrict;
create index store_orders_duty_version_idx on public.store_orders using btree (duty_rate_version_id);
alter table public.store_orders drop constraint store_orders_fulfilment_shape;
alter table public.store_orders add constraint store_orders_fulfilment_shape check (
  (fulfilment_mode = 'octopus_ships' and incoterm = any (array['DDP'::text, 'DAP'::text]) and shipping_cents is not null and shipping_method is not null)
  or (fulfilment_mode = 'buyer_collects' and incoterm = 'FCA'::text and shipping_cents is null and duties_cents is null and shipping_method is null and shipping_rate_card_id is null));
grant select (duties_cents) on table public.store_orders to authenticated;

alter table public.dropship_routes add column est_duties_cents bigint not null default 0;
alter table public.dropship_routes add constraint dropship_routes_est_duties_cents_check check (est_duties_cents >= 0);
comment on column public.dropship_routes.est_duties_cents is 'Staff only (DS & Finance; hidden from Support and merchants).';
grant select (est_duties_cents) on table public.dropship_routes to authenticated;

alter table public.wh_shipment_customs add column policy_id uuid;
alter table public.wh_shipment_customs add constraint wh_shipment_customs_policy_id_fkey foreign key (policy_id) references public.customs_policy(id) on delete set null;
alter table public.wh_shipment_customs add column block_below_pct numeric;

-- ───────── settings ─────────
insert into public.site_settings (key, value) values ('dropship.country_duty_rules', '{"US": {"incoterm": "DDP", "de_minimis_cents": 0}}'::jsonb)
on conflict (key) do update set value = excluded.value;

-- ───────── functions: drop the 308 versions whose signature / result columns differ ─────────
drop function public.dropship_rate_estimate(integer, text, text);
drop function public.ds_report_orders(uuid, timestamp with time zone, timestamp with time zone, text);
drop function public.get_dropship_orders_report(uuid, timestamp with time zone, timestamp with time zone);
drop function public.list_my_dropship_sample_orders(uuid);

-- ───────── functions: recreated as they were (definitions as pg_get_functiondef returned them before 308) ─────────
CREATE OR REPLACE FUNCTION public.guard_duty_rate_versions()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'DUTY_VERSION_IMMUTABLE: active or superseded duty_rate_versions cannot be deleted';
    end if;
    return old;
  end if;

  if old.status = 'active' then
    if coalesce(current_setting('octopus.allow_duty_version_transition', true), '') <> 'true'
       or new.status <> 'superseded'
       or new.version is distinct from old.version
       or new.effective_from is distinct from old.effective_from then
      raise exception 'DUTY_VERSION_IMMUTABLE: active duty_rate_versions can only transition to superseded';
    end if;
  elsif old.status = 'superseded' then
    raise exception 'DUTY_VERSION_IMMUTABLE: superseded duty_rate_versions cannot be modified';
  end if;
  return new;
end $function$;
revoke all on function public.guard_duty_rate_versions() from public, anon, authenticated, service_role;
grant execute on function public.guard_duty_rate_versions() to public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_duty_rate_entries()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_vid uuid := case when tg_op = 'DELETE' then old.version_id else new.version_id end;
  v_st text;
  v_pref text;
begin
  select status into v_st from public.duty_rate_versions where id = v_vid;
  if v_st in ('active', 'superseded') then
    raise exception 'DUTY_ENTRIES_LOCKED: entries of an % duty_rate_version cannot be modified', v_st;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.country := upper(btrim(new.country))::char(2);
  v_pref := regexp_replace(coalesce(new.hs_prefix, ''), '[^0-9]', '', 'g');
  new.hs_prefix := nullif(v_pref, '');
  return new;
end $function$;
revoke all on function public.guard_duty_rate_entries() from public, anon, authenticated, service_role;
grant execute on function public.guard_duty_rate_entries() to public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lookup_duty_rate(p_country text, p_hs_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ver_id uuid;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_hs text := regexp_replace(coalesce(p_hs_code, ''), '[^0-9]', '', 'g');
  v_entry public.duty_rate_entries;
begin
  if v_country !~ '^[A-Z]{2}$' then
    return null;
  end if;
  select id into v_ver_id from public.duty_rate_versions where status = 'active' limit 1;
  if v_ver_id is null then
    return null;
  end if;

  select e.*
    into v_entry
    from public.duty_rate_entries e
   where e.version_id = v_ver_id
     and e.country = v_country
     and (
       e.hs_prefix is null
       or (v_hs <> '' and v_hs like e.hs_prefix || '%')
     )
   order by coalesce(length(e.hs_prefix), 0) desc
   limit 1;

  if v_entry.id is null then
    return null;
  end if;

  return jsonb_build_object(
    'duty_rate_version_id', v_ver_id,
    'entry_id', v_entry.id,
    'hs_prefix', v_entry.hs_prefix,
    'duty_bp', v_entry.duty_bp,
    'tax_bp', v_entry.tax_bp,
    'de_minimis_cents', v_entry.de_minimis_cents,
    'de_minimis_applies_to', v_entry.de_minimis_applies_to
  );
end $function$;
revoke all on function public.lookup_duty_rate(text,text) from public, anon, authenticated, service_role;
grant execute on function public.lookup_duty_rate(text,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_duty_rate_version(p_note text DEFAULT NULL::text, p_entries jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_ver integer;
  v_id uuid;
  e jsonb;
  v_applies text;
  v_status text;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif v_uid is null or not public.step6b_duty_edit() then
    raise exception 'FORBIDDEN';
  end if;

  select coalesce(max(version), 0) + 1 into v_ver from public.duty_rate_versions;
  insert into public.duty_rate_versions (version, status, note, created_by)
  values (v_ver, 'draft', nullif(btrim(coalesce(p_note, '')), ''), v_uid)
  returning id into v_id;

  for e in select * from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) loop
    v_applies := lower(btrim(coalesce(e ->> 'de_minimis_applies_to', 'duty')));
    if v_applies not in ('duty', 'duty_and_tax') then
      raise exception 'INVALID_DE_MINIMIS_RULE: de_minimis_applies_to must be duty or duty_and_tax';
    end if;
    v_status := lower(btrim(coalesce(e ->> 'status', 'needs_data')));
    -- a person who types (or copies) an entry cannot also confirm it: it starts as 'verify' for a second person
    if v_status = 'confirmed' and v_uid is not null then
      v_status := 'verify';
    end if;
    insert into public.duty_rate_entries (
      version_id, country, hs_prefix, duty_bp, tax_bp, de_minimis_cents, de_minimis_applies_to,
      source, status, verified_by, verified_at, edited_by, edited_at
    ) values (
      v_id,
      upper(btrim(e ->> 'country'))::char(2),
      nullif(regexp_replace(coalesce(e ->> 'hs_prefix', ''), '[^0-9]', '', 'g'), ''),
      (e ->> 'duty_bp')::int,
      coalesce((e ->> 'tax_bp')::int, case when e ? 'duty_bp' then 0 end),
      coalesce((e ->> 'de_minimis_cents')::int, 0),
      v_applies,
      nullif(btrim(coalesce(e ->> 'source', '')), ''),
      v_status,
      case when v_status = 'confirmed' then v_uid end,
      case when v_status = 'confirmed' then now() end,
      v_uid,
      now()
    );
  end loop;

  perform write_audit('duty_rate_version.created', 'duty_rate_versions', v_id::text, jsonb_build_object('version', v_ver));
  return v_id;
end $function$;
revoke all on function public.create_duty_rate_version(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_duty_rate_version(text,jsonb) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.activate_duty_rate_version(p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_target public.duty_rate_versions;
  v_old_id uuid;
  v_open integer;
  v_total integer;
begin
  if v_service then
    null;
  elsif v_uid is null or not public.step6b_duty_publish() then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_target from public.duty_rate_versions where id = p_version_id for update;
  if v_target.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if v_target.status <> 'draft' then
    raise exception 'DUTY_VERSION_BAD_STATUS: only draft versions can be activated';
  end if;
  select count(*), count(*) filter (where status <> 'confirmed') into v_total, v_open
    from public.duty_rate_entries where version_id = p_version_id;
  if v_total = 0 then raise exception 'DUTY_VERSION_EMPTY: add at least one entry'; end if;
  if v_open > 0 then
    raise exception 'DUTY_ENTRIES_NOT_CONFIRMED: % entr(y/ies) still need data or verification', v_open;
  end if;
  -- Step 6b: publishing needs a second person (service_role scripts on staging are exempt from the two-person rule only)
  if not v_service then
    if v_target.submitted_at is null then
      raise exception 'DUTY_NOT_SUBMITTED: submit the version for approval first';
    end if;
    if v_uid = v_target.submitted_by or v_uid = v_target.created_by then
      raise exception 'TWO_PERSON_REQUIRED: the approver must be different from the person who prepared and submitted it';
    end if;
  end if;

  perform set_config('octopus.allow_duty_version_transition', 'true', true);
  begin
    update public.duty_rate_versions
       set status = 'superseded',
           superseded_at = now()
     where status = 'active'
     returning id into v_old_id;

    update public.duty_rate_versions
       set status = 'active',
           effective_from = now(),
           activated_by = v_uid
     where id = p_version_id;
  exception when others then
    perform set_config('octopus.allow_duty_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_duty_version_transition', '', true);

  perform write_audit('duty_rate_version.activated', 'duty_rate_versions', p_version_id::text,
    jsonb_build_object('version', v_target.version, 'superseded_id', v_old_id, 'submitted_by', v_target.submitted_by));
  return jsonb_build_object('activated_id', p_version_id, 'superseded_id', v_old_id, 'version', v_target.version);
end $function$;
revoke all on function public.activate_duty_rate_version(uuid) from public, anon, authenticated, service_role;
grant execute on function public.activate_duty_rate_version(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_duty_rate_version(p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_ver public.duty_rate_versions;
  v_total integer;
  v_open integer;
begin
  if v_uid is null or not public.step6b_duty_edit() then raise exception 'FORBIDDEN'; end if;
  select * into v_ver from public.duty_rate_versions where id = p_version_id for update;
  if v_ver.id is null then raise exception 'NOT_FOUND'; end if;
  if v_ver.status <> 'draft' then raise exception 'DUTY_VERSION_NOT_DRAFT'; end if;
  select count(*), count(*) filter (where status <> 'confirmed') into v_total, v_open
    from public.duty_rate_entries where version_id = p_version_id;
  if v_total = 0 then raise exception 'DUTY_VERSION_EMPTY: add at least one entry'; end if;
  if v_open > 0 then raise exception 'DUTY_ENTRIES_NOT_CONFIRMED: % entr(y/ies) still need data or verification', v_open; end if;
  if exists (select 1 from public.duty_rate_entries where version_id = p_version_id and country = 'US' and de_minimis_cents <> 0) then
    raise exception 'US_NO_DE_MINIMIS: the United States has no de minimis — set it to 0';
  end if;
  update public.duty_rate_versions set submitted_by = v_uid, submitted_at = now() where id = p_version_id;
  perform write_audit('duty_rate_version.submitted', 'duty_rate_versions', p_version_id::text,
    jsonb_build_object('version', v_ver.version, 'entries', v_total));
  return jsonb_build_object('version_id', p_version_id, 'version', v_ver.version, 'entries', v_total);
end $function$;
revoke all on function public.submit_duty_rate_version(uuid) from public, anon, authenticated, service_role;
grant execute on function public.submit_duty_rate_version(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reject_duty_rate_version(p_version_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ver public.duty_rate_versions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null or not public.step6b_duty_publish() then raise exception 'FORBIDDEN'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why this version is sent back'; end if;
  select * into v_ver from public.duty_rate_versions where id = p_version_id for update;
  if v_ver.id is null then raise exception 'NOT_FOUND'; end if;
  if v_ver.status <> 'draft' or v_ver.submitted_at is null then
    raise exception 'DUTY_NOT_SUBMITTED: only versions waiting for approval can be rejected';
  end if;
  update public.duty_rate_versions
     set submitted_by = null, submitted_at = null,
         note = coalesce(note || E'\n', '') || 'Sent back: ' || v_reason
   where id = p_version_id;
  perform write_audit('duty_rate_version.rejected', 'duty_rate_versions', p_version_id::text,
    jsonb_build_object('version', v_ver.version, 'reason', v_reason, 'submitted_by', v_ver.submitted_by));
  return jsonb_build_object('version_id', p_version_id, 'version', v_ver.version);
end $function$;
revoke all on function public.reject_duty_rate_version(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.reject_duty_rate_version(uuid,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_duty_rate_versions()
 RETURNS TABLE(id uuid, version integer, status text, note text, effective_from timestamp with time zone, superseded_at timestamp with time zone, created_by uuid, created_by_name text, submitted_by uuid, submitted_by_name text, submitted_at timestamp with time zone, activated_by uuid, activated_by_name text, created_at timestamp with time zone, entries integer, confirmed integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return query
    select v.id, v.version, v.status, v.note, v.effective_from, v.superseded_at,
           v.created_by, pc.full_name, v.submitted_by, ps.full_name, v.submitted_at,
           v.activated_by, pa.full_name, v.created_at,
           (select count(*)::int from public.duty_rate_entries e where e.version_id = v.id),
           (select count(*)::int from public.duty_rate_entries e where e.version_id = v.id and e.status = 'confirmed')
      from public.duty_rate_versions v
      left join public.profiles pc on pc.id = v.created_by
      left join public.profiles ps on ps.id = v.submitted_by
      left join public.profiles pa on pa.id = v.activated_by
     order by v.version desc;
end $function$;
revoke all on function public.list_duty_rate_versions() from public, anon, authenticated, service_role;
grant execute on function public.list_duty_rate_versions() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.upsert_duty_rate_entry(p_version_id uuid, p_country text, p_hs_prefix text, p_duty_bp integer, p_tax_bp integer, p_de_minimis_cents integer, p_applies_to text, p_source text, p_status text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_ver public.duty_rate_versions;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_pref text := nullif(regexp_replace(coalesce(p_hs_prefix, ''), '[^0-9]', '', 'g'), '');
  v_status text := lower(btrim(coalesce(p_status, 'needs_data')));
  v_applies text := lower(btrim(coalesce(p_applies_to, 'duty')));
  v_id uuid;
  v_old public.duty_rate_entries;
  v_changed boolean;
  v_src text := nullif(btrim(coalesce(p_source, '')), '');
begin
  if v_uid is null or not public.step6b_duty_edit() then raise exception 'FORBIDDEN'; end if;
  select * into v_ver from public.duty_rate_versions where id = p_version_id for update;
  if v_ver.id is null then raise exception 'NOT_FOUND'; end if;
  if v_ver.status <> 'draft' then raise exception 'DUTY_VERSION_NOT_DRAFT: only draft versions can be edited'; end if;
  if v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_COUNTRY'; end if;
  if v_pref is not null and v_pref !~ '^[0-9]{2,10}$' then raise exception 'INVALID_HS_PREFIX: 2 to 10 digits'; end if;
  if v_status not in ('needs_data', 'verify', 'confirmed') then raise exception 'INVALID_STATUS'; end if;
  if v_applies not in ('duty', 'duty_and_tax') then raise exception 'INVALID_DE_MINIMIS_RULE'; end if;
  if v_country = 'US' and coalesce(p_de_minimis_cents, 0) <> 0 then
    raise exception 'US_NO_DE_MINIMIS: the United States has no de minimis — enter 0';
  end if;
  if v_status = 'confirmed' and (p_duty_bp is null or p_tax_bp is null or nullif(btrim(coalesce(p_source, '')), '') is null) then
    raise exception 'CONFIRM_NEEDS_DATA: a confirmed entry needs duty %%, tax %% and a source';
  end if;

  select * into v_old from public.duty_rate_entries
   where version_id = p_version_id and country = v_country and coalesce(hs_prefix, '') = coalesce(v_pref, '');
  v_id := v_old.id;
  v_changed := v_old.id is null
    or v_old.duty_bp is distinct from p_duty_bp
    or v_old.tax_bp is distinct from p_tax_bp
    or v_old.de_minimis_cents is distinct from coalesce(p_de_minimis_cents, 0)
    or v_old.de_minimis_applies_to is distinct from v_applies
    or v_old.source is distinct from v_src;
  -- design v2: confirming needs a second person who checked the source (not the person who entered the data)
  if v_status = 'confirmed' and (v_changed or v_old.edited_by is not distinct from v_uid) then
    if v_old.id is not null and v_old.status = 'confirmed' and not v_changed then
      null; -- already confirmed by someone else; saving again changes nothing
    else
      raise exception 'CONFIRM_NEEDS_SECOND_PERSON: save the entry as Verify; a second person who checked the source confirms it';
    end if;
  end if;

  if v_id is null then
    insert into public.duty_rate_entries (version_id, country, hs_prefix, duty_bp, tax_bp, de_minimis_cents,
      de_minimis_applies_to, source, status, verified_by, verified_at, edited_by, edited_at)
    values (p_version_id, v_country, v_pref, p_duty_bp, p_tax_bp, coalesce(p_de_minimis_cents, 0), v_applies,
      v_src, v_status, null, null, v_uid, now())
    returning id into v_id;
  elsif v_changed then
    update public.duty_rate_entries
       set duty_bp = p_duty_bp, tax_bp = p_tax_bp, de_minimis_cents = coalesce(p_de_minimis_cents, 0),
           de_minimis_applies_to = v_applies, source = v_src, status = v_status,
           verified_by = null, verified_at = null, edited_by = v_uid, edited_at = now()
     where id = v_id;
  elsif v_status is distinct from v_old.status then
    update public.duty_rate_entries
       set status = v_status,
           verified_by = case when v_status = 'confirmed' then v_uid end,
           verified_at = case when v_status = 'confirmed' then now() end
     where id = v_id;
  else
    return v_id; -- nothing changed
  end if;
  -- content changed: any earlier "submitted for approval" no longer describes this draft
  update public.duty_rate_versions set submitted_by = null, submitted_at = null where id = p_version_id and submitted_at is not null;

  perform write_audit('duty_rate_entry.saved', 'duty_rate_entries', v_id::text,
    jsonb_build_object('version_id', p_version_id, 'country', v_country, 'hs_prefix', v_pref, 'duty_bp', p_duty_bp,
      'tax_bp', p_tax_bp, 'de_minimis_cents', p_de_minimis_cents, 'applies_to', v_applies, 'source', p_source, 'status', v_status));
  return v_id;
end $function$;
revoke all on function public.upsert_duty_rate_entry(uuid,text,text,integer,integer,integer,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.upsert_duty_rate_entry(uuid,text,text,integer,integer,integer,text,text,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_duty_rate_entry(p_entry_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_e public.duty_rate_entries;
  v_st text;
begin
  if auth.uid() is null or not public.step6b_duty_edit() then raise exception 'FORBIDDEN'; end if;
  select * into v_e from public.duty_rate_entries where id = p_entry_id;
  if v_e.id is null then raise exception 'NOT_FOUND'; end if;
  select status into v_st from public.duty_rate_versions where id = v_e.version_id;
  if v_st <> 'draft' then raise exception 'DUTY_VERSION_NOT_DRAFT: only draft versions can be edited'; end if;
  delete from public.duty_rate_entries where id = p_entry_id;
  update public.duty_rate_versions set submitted_by = null, submitted_at = null where id = v_e.version_id and submitted_at is not null;
  perform write_audit('duty_rate_entry.deleted', 'duty_rate_entries', p_entry_id::text,
    jsonb_build_object('version_id', v_e.version_id, 'country', v_e.country, 'hs_prefix', v_e.hs_prefix));
end $function$;
revoke all on function public.delete_duty_rate_entry(uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_duty_rate_entry(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.step6b_duty_edit()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select is_staff() and not distributor_restricted()
     and (is_admin() or can('finance', 'approve') or can('products', 'approve') or dropship_can_edit(division_id_of('DS')))
$function$;
revoke all on function public.step6b_duty_edit() from public, anon, authenticated, service_role;
grant execute on function public.step6b_duty_edit() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.step6b_duty_publish()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select is_staff() and not distributor_restricted()
     and (is_admin() or can('finance', 'approve') or dropship_can_edit(division_id_of('DS')))
$function$;
revoke all on function public.step6b_duty_publish() from public, anon, authenticated, service_role;
grant execute on function public.step6b_duty_publish() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.propose_customs_policy(p_block_below_pct numeric, p_shipping_rule text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_rule text := lower(btrim(coalesce(p_shipping_rule, 'follow_destination')));
  v_ver integer;
  v_id uuid;
begin
  if v_uid is null or not public.step6b_duty_edit() then raise exception 'FORBIDDEN'; end if;
  if p_block_below_pct is not null and (p_block_below_pct <= 0 or p_block_below_pct > 100) then
    raise exception 'INVALID_CUSTOMS_POLICY: the block threshold must be above 0 and at most 100 %%';
  end if;
  if v_rule not in ('follow_destination', 'include', 'exclude') then raise exception 'INVALID_CUSTOMS_POLICY: unknown shipping rule'; end if;
  select coalesce(max(version), 0) + 1 into v_ver from public.customs_policy;
  insert into public.customs_policy (version, block_below_pct, shipping_in_declared_value, note, proposed_by)
  values (v_ver, p_block_below_pct, v_rule, nullif(btrim(coalesce(p_note, '')), ''), v_uid)
  returning id into v_id;
  perform write_audit('customs_policy.proposed', 'customs_policy', v_id::text,
    jsonb_build_object('version', v_ver, 'block_below_pct', p_block_below_pct, 'shipping_in_declared_value', v_rule));
  return v_id;
end $function$;
revoke all on function public.propose_customs_policy(numeric,text,text) from public, anon, authenticated, service_role;
grant execute on function public.propose_customs_policy(numeric,text,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.approve_customs_policy(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_t public.customs_policy;
  v_old uuid;
begin
  if v_uid is null or not public.step6b_duty_publish() then raise exception 'FORBIDDEN'; end if;
  select * into v_t from public.customs_policy where id = p_id for update;
  if v_t.id is null then raise exception 'NOT_FOUND'; end if;
  if v_t.status <> 'pending_approval' then raise exception 'CUSTOMS_POLICY_NOT_PENDING'; end if;
  if v_t.proposed_by = v_uid then raise exception 'TWO_PERSON_REQUIRED: the approver must be a different person'; end if;
  update public.customs_policy set status = 'superseded', superseded_at = now() where status = 'active' returning id into v_old;
  update public.customs_policy set status = 'active', approved_by = v_uid, effective_from = now() where id = p_id;
  perform write_audit('customs_policy.approved', 'customs_policy', p_id::text,
    jsonb_build_object('version', v_t.version, 'superseded_id', v_old));
  return jsonb_build_object('activated_id', p_id, 'superseded_id', v_old, 'version', v_t.version);
end $function$;
revoke all on function public.approve_customs_policy(uuid) from public, anon, authenticated, service_role;
grant execute on function public.approve_customs_policy(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reject_customs_policy(p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t public.customs_policy;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null or not (public.step6b_duty_edit() or public.step6b_duty_publish()) then raise exception 'FORBIDDEN'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why this is rejected'; end if;
  select * into v_t from public.customs_policy where id = p_id for update;
  if v_t.id is null then raise exception 'NOT_FOUND'; end if;
  if v_t.status <> 'pending_approval' then raise exception 'CUSTOMS_POLICY_NOT_PENDING'; end if;
  update public.customs_policy set status = 'rejected', reject_reason = v_reason where id = p_id;
  perform write_audit('customs_policy.rejected', 'customs_policy', p_id::text, jsonb_build_object('version', v_t.version, 'reason', v_reason));
  return jsonb_build_object('rejected_id', p_id, 'version', v_t.version);
end $function$;
revoke all on function public.reject_customs_policy(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.reject_customs_policy(uuid,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_customs_policy()
 RETURNS TABLE(id uuid, version integer, block_below_pct numeric, shipping_in_declared_value text, status text, note text, proposed_by uuid, proposed_by_name text, approved_by uuid, approved_by_name text, effective_from timestamp with time zone, superseded_at timestamp with time zone, reject_reason text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  return query
    select c.id, c.version, c.block_below_pct, c.shipping_in_declared_value, c.status, c.note,
           c.proposed_by, pp.full_name, c.approved_by, pa.full_name, c.effective_from, c.superseded_at, c.reject_reason, c.created_at
      from public.customs_policy c
      left join public.profiles pp on pp.id = c.proposed_by
      left join public.profiles pa on pa.id = c.approved_by
     order by c.version desc;
end $function$;
revoke all on function public.list_customs_policy() from public, anon, authenticated, service_role;
grant execute on function public.list_customs_policy() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.dropship_data_completeness()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
begin
  if not (is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  with p as (
    select dp.id,
           bool_and(coalesce(im.hs_verified, false)) as hs_ok,
           bool_and(im.weight_g is not null and im.weight_g > 0 and coalesce(im.box_l_cm, 0) > 0
                    and coalesce(im.box_w_cm, 0) > 0 and coalesce(im.box_h_cm, 0) > 0) as size_ok
      from public.dropship_products dp
      join public.dropship_variants dv on dv.product_id = dp.id
      join public.item_master im on im.id = dv.item_id
     where dp.status = 'active'
     group by dp.id
  )
  select jsonb_build_object('published', count(*), 'hs_verified', count(*) filter (where hs_ok),
                            'weight_and_box', count(*) filter (where size_ok))
    into v from p;
  return v;
end $function$;
revoke all on function public.dropship_data_completeness() from public, anon, authenticated, service_role;
grant execute on function public.dropship_data_completeness() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ds16_country_rule(p_country text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when jsonb_typeof(s.value) = 'object' and jsonb_typeof(s.value -> upper(btrim(coalesce(p_country, '')))) = 'object'
              then s.value -> upper(btrim(coalesce(p_country, ''))) end
    from public.site_settings s where s.key = 'dropship.country_duty_rules'
$function$;
revoke all on function public.ds16_country_rule(text) from public, anon, authenticated, service_role;
grant execute on function public.ds16_country_rule(text) to service_role;

CREATE OR REPLACE FUNCTION public.ds16_duty_mode_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.mode = 'DAP' and public.ds16_country_rule(new.country) ->> 'incoterm' = 'DDP' then
    raise exception 'DDP_ONLY: % is sold duties paid (DDP) only — there is no de minimis. Choose DDP for this country.', new.country;
  end if;
  return new;
end $function$;
revoke all on function public.ds16_duty_mode_guard() from public, anon, authenticated, service_role;
grant execute on function public.ds16_duty_mode_guard() to service_role;

CREATE OR REPLACE FUNCTION public.dropship_rate_estimate(p_weight_g integer, p_unit_cost_cents bigint, p_country text, p_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rc public.shipping_rate_cards;
  fv public.fee_versions;
  v_dl jsonb;
  v_step_units bigint;
  v_ship bigint;
  v_fee bigint;
  v_duty bigint;
begin
  if auth.uid() is not null and not (is_staff() and dropship_can_see_costs(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select * into rc
    from public.shipping_rate_cards
   where active
     and country = upper(btrim(coalesce(p_country, '')))::char(2)
     and method = lower(btrim(coalesce(p_method, '')))
     and greatest(1, coalesce(p_weight_g, 250)) <= max_weight_g
   order by base_cents asc
   limit 1;

  if rc.id is null then
    return null;
  end if;

  select * into fv from public.fee_versions where status = 'active' limit 1;
  v_fee := coalesce(fv.pick_pack_first_cents + fv.packaging_cents, 0);
  v_step_units := ceil(greatest(1, coalesce(p_weight_g, 250))::numeric / rc.step_g::numeric)::bigint;
  v_ship := round((rc.base_cents + (v_step_units * rc.per_100g_cents))::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0)::bigint + v_fee;

  v_dl := public.lookup_duty_rate(rc.country, null);
  if v_dl is null then
    v_duty := 0;
  else
    v_duty := round(
      greatest(0, coalesce(p_unit_cost_cents, 0))::numeric
      * (((v_dl ->> 'duty_bp')::int + (v_dl ->> 'tax_bp')::int)::numeric)
      / 10000.0
    )::bigint;
  end if;

  return jsonb_build_object(
    'country', rc.country,
    'shipping_method', rc.method,
    'est_shipping_cents', v_ship,
    'est_duties_cents', v_duty,
    'fee_cents', v_fee,
    'est_days_min', rc.days_min,
    'est_days_max', rc.days_max,
    'allows_battery', rc.allows_battery,
    'allows_liquid', rc.allows_liquid
  );
end $function$;
revoke all on function public.dropship_rate_estimate(integer,bigint,text,text) from public, anon, authenticated, service_role;
grant execute on function public.dropship_rate_estimate(integer,bigint,text,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ds_report_orders(p_org uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_country text)
 RETURNS TABLE(store_order_id uuid, order_number text, external_order_name text, created_at timestamp with time zone, country text, shipping_method text, buyer_currency text, fx_rate_to_usd numeric, sales_usd_cents bigint, product_cents bigint, processing_cents bigint, shipping_cents bigint, duties_cents bigint, refunds_cents bigint, costs_cents bigint, profit_cents bigint, refunded boolean, full_refund boolean, delivered_at timestamp with time zone, shipped_at timestamp with time zone, delivery_days numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select so.*, x.charged_cents, coalesce(x.refunded_cents, 0)::bigint as refunded, x.charged_at,
           coalesce(x.refunded_cents, 0) >= coalesce(x.charged_cents, 0) and coalesce(x.refunded_cents, 0) > 0 as full_ref,
           (select max(w.shipped_at) from public.wh_orders w where w.store_order_id = so.id and w.status <> 'cancelled') as ship_at,
           case when count(i.id) = 0 or bool_or(i.buyer_unit_price_cents is null) then null
                when so.buyer_currency = 'USD' then round(sum(i.buyer_unit_price_cents * i.qty) * coalesce(so.fx_rate_to_usd, 1))::bigint
                when so.fx_rate_to_usd is null then null
                else round(sum(i.buyer_unit_price_cents * i.qty) * so.fx_rate_to_usd)::bigint end as sales
      from public.store_orders so
      join public.dropship_order_intake x on x.store_order_id = so.id
      left join public.store_order_items i on i.store_order_id = so.id
     where so.org_id = p_org and coalesce(so.kind, 'store') = 'store' and x.charged_at is not null
       and so.created_at >= p_from and so.created_at < p_to
       and (p_country is null or so.destination_country = p_country)
     group by so.id, x.store_order_id
  )
  select b.id, b.order_number, b.external_order_name, b.created_at, b.destination_country::text, b.shipping_method, b.buyer_currency::text,
         b.fx_rate_to_usd,
         case when b.full_ref then 0 else b.sales end,
         case when b.full_ref then 0 else coalesce(b.product_cents, 0) end,
         case when b.full_ref then 0 else coalesce(b.processing_cents, 0) end,
         case when b.full_ref then 0 else coalesce(b.shipping_cents, 0) end,
         case when b.full_ref or b.incoterm <> 'DDP' then 0 else coalesce(b.duties_cents, 0) end,
         case when b.full_ref then 0 else -b.refunded end,
         case when b.full_ref then 0 else coalesce(b.charged_cents, 0) - b.refunded end,
         case when b.full_ref then 0 when b.sales is null then null else b.sales - (coalesce(b.charged_cents, 0) - b.refunded) end,
         b.refunded > 0, b.full_ref, b.delivered_at, b.ship_at,
         case when b.delivered_at is not null then round((extract(epoch from (b.delivered_at - coalesce(b.ship_at, b.charged_at))) / 86400.0)::numeric, 1) end
    from base b
$function$;
revoke all on function public.ds_report_orders(uuid,timestamp with time zone,timestamp with time zone,text) from public, anon, authenticated, service_role;
grant execute on function public.ds_report_orders(uuid,timestamp with time zone,timestamp with time zone,text) to service_role;

CREATE OR REPLACE FUNCTION public.get_dropship_orders_report(p_org_id uuid DEFAULT NULL::uuid, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(store_order_id uuid, order_number text, external_order_name text, org_id uuid, channel text, destination_country character, buyer_currency character, fx_rate_to_usd numeric, shipping_method text, incoterm text, product_cents bigint, processing_cents bigint, shipping_cents bigint, duties_cents bigint, total_cents bigint, payment_state text, merchant_status text, created_at timestamp with time zone, delivered_at timestamp with time zone, escrow_auto_release_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and (in_division(division_id_of('DS')) or can('finance', 'view')));
begin
  if not v_is_staff then
    if v_uid is null then
      return;
    end if;
    if p_org_id is not null and p_org_id not in (select my_org_ids()) then
      return;
    end if;
  end if;

  return query
    select so.id as store_order_id,
           so.order_number,
           so.external_order_name,
           so.org_id,
           so.channel,
           so.destination_country,
           so.buyer_currency,
           so.fx_rate_to_usd,
           so.shipping_method,
           so.incoterm,
           so.product_cents,
           so.processing_cents,
           so.shipping_cents,
           so.duties_cents,
           so.total_cents,
           so.payment_state,
           so.merchant_status,
           so.created_at,
           so.delivered_at,
           eh.auto_release_at as escrow_auto_release_at
      from public.store_orders so
      left join public.escrow_holds eh on eh.id = so.escrow_hold_id
     where (v_is_staff or so.org_id in (select my_org_ids()))
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at <= p_to)
     order by so.created_at desc, so.id desc;
end $function$;
revoke all on function public.get_dropship_orders_report(uuid,timestamp with time zone,timestamp with time zone) from public, anon, authenticated, service_role;
grant execute on function public.get_dropship_orders_report(uuid,timestamp with time zone,timestamp with time zone) to authenticated, service_role;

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
revoke all on function public.list_my_dropship_sample_orders(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_my_dropship_sample_orders(uuid) to authenticated, service_role;

-- ───────── functions: restored to their pre-308 definitions (same signatures; grants were never changed) ─────────
CREATE OR REPLACE FUNCTION public.c0_customs_snapshot_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  -- the only change allowed: a foreign key set to NULL by ON DELETE SET NULL (the store order or the policy row was deleted, e.g. test clean-up)
  if new.shipment_id = old.shipment_id and new.scope = old.scope and new.declared_usd_cents is not distinct from old.declared_usd_cents
     and new.duty_type is not distinct from old.duty_type and new.block_below_pct is not distinct from old.block_below_pct and new.snapshot = old.snapshot
     and new.created_at = old.created_at
     and (new.store_order_id is not distinct from old.store_order_id or new.store_order_id is null)
     and (new.policy_id is not distinct from old.policy_id or new.policy_id is null) then
    return new;
  end if;
  raise exception 'CUSTOMS_SNAPSHOT_LOCKED: the customs snapshot of a label never changes; void the label and make a new one.';
end $function$;

CREATE OR REPLACE FUNCTION public.c4_commercial_invoice(p_shipment uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s public.wh_shipments;
  c public.wh_shipment_customs;
  o public.wh_orders;
  w public.warehouses;
  so public.store_orders;
  b public.dropship_seller_profiles;
  v_exporter jsonb;
begin
  select * into s from public.wh_shipments where id = p_shipment;
  if s.id is null or not public.wh_sees(s.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('dispatch', s.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  if s.status = 'voided' then raise exception 'VOIDED: this label was voided; make a new label first.'; end if;
  select * into c from public.wh_shipment_customs where shipment_id = s.id;
  if c.shipment_id is null then raise exception 'NO_CUSTOMS: this label has no customs record.'; end if;
  if c.scope = 'domestic' then raise exception 'NOT_NEEDED: a domestic parcel needs no commercial invoice.'; end if;
  select * into o from public.wh_orders where id = s.order_id;
  select * into w from public.warehouses where code = s.warehouse_code;
  if o.store_order_id is not null then select * into so from public.store_orders where id = o.store_order_id; end if;
  if c.scope = 'dropship' then
    select * into b from public.dropship_seller_profiles where org_id = so.org_id and status = 'approved';
    if b.org_id is null then raise exception 'BRAND_NOT_APPROVED: Dropshipping staff must approve the seller''s brand and return address first.'; end if;
    v_exporter := jsonb_build_object('name', b.brand_name, 'address', concat_ws(', ', nullif(b.return_name, ''), nullif(b.return_line1, ''), nullif(b.return_line2, '')),
      'city', b.return_city, 'province', b.return_region, 'postcode', b.return_postal_code, 'country', b.return_country, 'phone', null, 'email', null);
  else
    v_exporter := jsonb_build_object('name', w.name, 'address', w.address, 'city', w.city, 'province', w.province, 'postcode', null, 'country', w.country, 'phone', w.phone, 'email', w.email);
  end if;
  perform write_audit('wh_label.commercial_invoice', 'wh_shipments', s.id::text, jsonb_build_object('code', s.code, 'tracking_no', s.tracking_no, 'scope', c.scope));
  return jsonb_build_object(
    'number', 'CI-' || s.code,
    'date', to_char(s.created_at at time zone coalesce(w.timezone, 'UTC'), 'YYYY-MM-DD'),
    'sandbox', s.sandbox,
    'tracking_no', s.tracking_no,
    'service_name', s.service_name,
    'order_code', o.code,
    'reference', coalesce(so.external_order_name, so.order_number, o.external_ref, o.code),
    'exporter', v_exporter,
    'consignee', jsonb_build_object('name', o.ship_name, 'phone', o.ship_phone, 'address', o.ship_address, 'country', o.ship_country),
    'scope', c.scope,
    'duty_type', c.duty_type,
    'incoterm', c.snapshot ->> 'incoterm',
    'currency', 'USD',
    'declared_usd_cents', c.declared_usd_cents,
    'weight_g', s.weight_g,
    'items', coalesce(c.snapshot -> 'items', '[]'::jsonb),
    'policy_shipping_included', c.snapshot #> '{policy,shipping_in_declared_value}');
end $function$;

CREATE OR REPLACE FUNCTION public.cc_order_parts(p_so uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'goods', coalesce(so.product_cents, 0),
    'packaging', least(coalesce(so.processing_cents, 0), coalesce(fv.packaging_cents, 0)),
    'pickpack', coalesce(so.processing_cents, 0) - least(coalesce(so.processing_cents, 0), coalesce(fv.packaging_cents, 0)),
    'shipping', coalesce(so.shipping_cents, 0) + coalesce(so.duties_cents, 0))
    from public.store_orders so
    left join public.fee_versions fv on fv.id = so.fee_version_id
   where so.id = p_so
$function$;

CREATE OR REPLACE FUNCTION public.create_dropship_sample_order(p_variant_id uuid, p_qty integer, p_destination_country text, p_shipping_method text, p_buyer_name text, p_buyer_phone text, p_shipping_address jsonb, p_idempotency_key text, p_incoterm text DEFAULT NULL::text, p_is_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_incoterm text;
  v_existing public.store_orders;
  v_lines jsonb;
  v_quote jsonb;
  v_sub_cents bigint;
  v_total_cents bigint;
  v_cash_balance bigint;
  v_spendable_cash bigint;
  v_unit_prod bigint;
  v_var_label text;
  v_order_id uuid;
  v_order_no text;
  v_journal_id uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  v_org := public.assert_dropship_new_activity();
  perform public.assert_org_kyc_verified(v_org, 'place Dropship sample orders');

  if p_qty is null or p_qty < 1 or p_qty > 3 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SAMPLE_QTY', 'message', 'Sample quantity must be between 1 and 3 per product.');
  end if;
  if btrim(coalesce(p_buyer_name, '')) = '' then
    return jsonb_build_object('ok', false, 'code', 'BUYER_NAME_REQUIRED', 'message', 'Enter the recipient full name.');
  end if;
  if p_shipping_address is null or jsonb_typeof(p_shipping_address) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'ADDRESS_REQUIRED', 'message', 'Enter a shipping address.');
  end if;
  if v_idem is null then
    return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_REQUIRED', 'message', 'Missing idempotency key.');
  end if;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || v_org::text, 'USD')));

  select * into v_existing from public.store_orders where org_id = v_org and kind = 'sample' and channel = 'manual' and external_order_id = v_idem limit 1;
  if v_existing.id is not null then
    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
      'kind', v_existing.kind, 'merchant_status', v_existing.merchant_status, 'payment_state', v_existing.payment_state,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'total_cents', v_existing.total_cents
    );
  end if;

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.'); end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
  end if;

  select * into v_route from public.dropship_routes r
   where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active limit 1;
  if v_route.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ROUTE', 'message', 'No active shipping route for this country and method.');
  end if;

  v_incoterm := upper(btrim(coalesce(nullif(btrim(coalesce(p_incoterm, '')), ''), v_route.incoterm, 'DDP')));
  v_lines := jsonb_build_array(jsonb_build_object('variant_id', p_variant_id, 'qty', p_qty));
  v_quote := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, 'USD', null, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;

  -- 305: duty is the carrier's (no duty amount on the quote any more) — refuse only when the price itself is unknown
  if v_incoterm = 'DDP' and (
    coalesce(v_quote ->> 'duties_status', '') = 'not_known_yet'
    or v_quote -> 'total_cents' is null or v_quote -> 'total_cents' = 'null'::jsonb
  ) then
    return jsonb_build_object('ok', false, 'code', 'DUTIES_NOT_SET', 'message', 'Duties for this country aren''t set yet, choose another country or method');
  end if;

  v_sub_cents := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, v_org, v_sub_cents);
  v_total_cents := v_vat.total_cents;
  v_cash_balance := public.wallet_balance(v_org, 'USD');
  v_spendable_cash := v_cash_balance;

  if v_spendable_cash < v_total_cents then
    return jsonb_build_object(
      'ok', false, 'code', 'WALLET_INSUFFICIENT', 'wallet_balance_cents', greatest(0, v_spendable_cash),
      'required_cents', v_total_cents, 'shortfall_cents', v_total_cents - greatest(0, v_spendable_cash),
      'message', 'Not enough in your wallet'
    );
  end if;

  insert into public.store_orders (
    org_id, kind, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address,
    destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    v_org, 'sample', 'manual', v_idem, 'SAMPLE · ' || v_prod.model_no, btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''), p_shipping_address,
    v_country, 'USD', null, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint, (v_quote ->> 'duties_cents')::bigint,
    v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'paid', 'processing', 'paid_to_assign', coalesce(p_is_test, false), v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_unit_prod := ((v_quote ->> 'product_cents')::bigint / p_qty::bigint);
  select string_agg(value, ' / ') into v_var_label from jsonb_each_text(coalesce(v_var.options, '{}'::jsonb));

  insert into public.store_order_items (
    store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
    fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
  ) values (
    v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title, v_var_label,
    v_prod.fulfilment_type, p_qty, v_unit_prod, (v_quote ->> 'product_cents')::bigint, v_unit_prod, (v_quote ->> 'product_cents')::bigint
  );

  if v_total_cents > 0 then
    v_entries := jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(v_org, 'USD'), 'debit', v_total_cents, 'credit', 0, 'org', v_org),
      jsonb_build_object('account', public.revenue_account('dropship_samples', 'USD'), 'debit', 0, 'credit', v_sub_cents)
    );
    if coalesce(v_vat.vat_cents, 0) > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    v_journal_id := public.post_journal('Dropship sample order ' || v_order_no, v_entries, 'dropship_sample:' || v_order_id::text, 'dropship', 'store_order', v_order_id);
  end if;

  perform public.emit_dropship_domain_event('store_order.paid', 'store_order', v_order_id, 'store_order:' || v_order_id::text || ':paid',
    jsonb_build_object('store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample'), division_id_of('DS'), false);
  perform public.process_dropship_domain_events(25);
  select * into v_existing from public.store_orders where id = v_order_id;

  perform write_audit('dropship.sample_order_paid', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'kind', 'sample', 'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_total_cents, 'journal_id', v_journal_id));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample',
    'payment_state', v_existing.payment_state, 'merchant_status', v_existing.merchant_status,
    'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'vat_label', v_vat.vat_label, 'total_cents', v_total_cents,
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_total_cents)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.create_dropship_store_order(p_org_id uuid, p_channel text, p_external_order_id text, p_external_order_name text, p_buyer_name text, p_buyer_phone text, p_shipping_address jsonb, p_destination_country text, p_buyer_currency text, p_fx_rate_to_usd numeric, p_shipping_method text, p_incoterm text, p_lines jsonb, p_is_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS')));
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext_id text := nullif(btrim(coalesce(p_external_order_id, '')), '');
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_cur char(3) := upper(btrim(coalesce(p_buyer_currency, '')))::char(3);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_fx numeric := p_fx_rate_to_usd;
  v_existing public.store_orders;
  v_quote jsonb;
  v_order_id uuid;
  v_order_no text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_qty integer;
  v_unit_prod bigint;
  v_buyer_unit bigint;
  v_decl_usd bigint;
  v_fx_mult numeric;
  v_entity uuid := current_legal_entity_id(now());
  v_sub bigint;
  v_vat record;
  v_self boolean;
begin
  if not v_is_staff then
    if v_uid is null or p_org_id is null or p_org_id not in (select my_org_ids()) then
      raise exception 'FORBIDDEN';
    end if;
    perform public.assert_dropship_new_activity(p_org_id);
  else
    if exists (
      select 1 from public.company_services cs
       where cs.org_id = p_org_id and cs.service = 'dropship'
         and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))
    ) then
      raise exception 'DROPSHIP_PAUSED: Dropshipping is paused or closed for this company; existing paid orders continue shipping.';
    end if;
  end if;

  if not v_is_staff or not coalesce(p_is_test, false) then
    perform public.assert_org_kyc_verified(p_org_id, 'create real Dropship orders');
  end if;

  if v_cur !~ '^[A-Z]{3}$' then raise exception 'INVALID_CURRENCY: buyer_currency must be a 3-letter ISO code'; end if;
  if v_cur <> 'USD' and (v_fx is null or v_fx <= 0) then raise exception 'FX_RATE_REQUIRED: fx_rate_to_usd is required and must be > 0 when buyer_currency <> USD'; end if;
  if v_cur = 'USD' and v_fx is not null and v_fx <= 0 then raise exception 'INVALID_FX_RATE: fx_rate_to_usd must be > 0'; end if;

  if v_ext_id is not null then
    select * into v_existing from public.store_orders where org_id = p_org_id and channel = v_channel and external_order_id = v_ext_id limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
        'merchant_status', v_existing.merchant_status, 'total_cents', v_existing.total_cents
      );
    end if;
  end if;

  v_quote := public.get_dropship_order_quote(p_lines, v_country, v_method, v_incoterm, v_cur, v_fx, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;
  -- 304: a self-ship quote becomes a collection order (FCA Octopus warehouse): no shipping, duty or rate-card values are stored
  v_self := (v_quote ->> 'fulfilment_mode') = 'buyer_collects';

  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not ((v_line ? 'buyer_paid_cents' and v_line -> 'buyer_paid_cents' <> 'null'::jsonb)
            or (v_line ? 'buyer_unit_price_cents' and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb)) then
      return jsonb_build_object('ok', false, 'code', 'BUYER_PRICE_MISSING',
        'message', format('The price the buyer paid is missing for %s. The customs value must be what the buyer paid, so this order was not taken. Send it again with the buyer''s price.',
                          coalesce((select dv.model_no from public.dropship_variants dv where dv.id = (v_line ->> 'variant_id')::uuid), 'a line')));
    end if;
  end loop;

  v_sub := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, p_org_id, v_sub);

  insert into public.store_orders (
    org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone,
    shipping_address, destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by, fulfilment_mode
  ) values (
    p_org_id, v_channel, v_ext_id, nullif(btrim(coalesce(p_external_order_name, '')), ''), btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address, v_country, v_cur, v_fx, case when v_self then null else v_method end, case when v_self then 'FCA' else v_incoterm end,
    (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint,
    case when v_self then null else (v_quote ->> 'shipping_cents')::bigint end, case when v_self then null else (v_quote ->> 'duties_cents')::bigint end,
    v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_vat.total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'unpaid', 'awaiting_payment', 'unpaid', coalesce(p_is_test, false), v_uid, case when v_self then 'buyer_collects' else 'octopus_ships' end
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_fx_mult := case when v_cur = 'USD' then coalesce(v_fx, 1.0) else v_fx end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    select * into v_prod from public.dropship_products where id = v_var.product_id;

    if v_self then
      v_unit_prod := public.ds_self_ship_unit_cents(v_prod, v_var, v_qty, v_country);   -- same price the self-ship quote used
    elsif v_prod.product_price_cents is not null then
      v_unit_prod := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active
       limit 1;
      v_unit_prod := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    v_buyer_unit := (v_line ->> 'buyer_unit_price_cents')::bigint;
    if (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_decl_usd := round(((v_line ->> 'buyer_paid_cents')::bigint)::numeric * v_fx_mult)::bigint;
    elsif v_buyer_unit is not null then
      v_decl_usd := round((v_buyer_unit * v_qty::bigint)::numeric * v_fx_mult)::bigint;
    else
      raise exception 'BUYER_PRICE_MISSING: no buyer price for %', v_var.model_no;
    end if;

    insert into public.store_order_items (
      store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
      fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
    ) values (
      v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title,
      nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''),
      v_prod.fulfilment_type, v_qty, v_unit_prod, v_unit_prod * v_qty::bigint, v_buyer_unit, v_decl_usd
    );
  end loop;

  perform write_audit('dropship.store_order_created', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'channel', v_channel, 'subtotal_cents', v_sub, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_vat.total_cents));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no,
    'merchant_status', 'awaiting_payment', 'staff_stage', 'unpaid',
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_vat.total_cents)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.ds10_order_detail(p_so uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders := public.ds_order_own(p_so);
  x public.dropship_order_intake;
  w public.wh_orders;
  inv public.documents;
  eh public.escrow_holds;
  v_delivered timestamptz;
  v_packing boolean;
  v_label boolean;
  v_handed boolean;
  v_claim_days int := public.ds10_setting_int('dropship.claim_window_days', 14, 1, 90);
  v_return_days int := public.ds10_setting_int('dropship.return_window_days', 30, 1, 120);
  v_open_claim boolean;
  v_open_return boolean;
  v_timeline jsonb;
  v_units int;
begin
  perform ds_feature_guard('orders');
  select * into x from public.dropship_order_intake where store_order_id = so.id;
  select * into w from public.wh_orders where store_order_id = so.id and status <> 'cancelled' order by created_at desc limit 1;
  select * into inv from public.documents where id = coalesce(x.invoice_id, (select e.invoice_id from public.escrow_holds e where e.id = so.escrow_hold_id));
  select * into eh from public.escrow_holds where id = so.escrow_hold_id;
  v_delivered := public.ds10_delivered_at(so.id);
  v_packing := public.ds_order_packing_started(so.id);
  v_label := public.ds10_label_created(so.id);
  v_handed := public.ds10_handed_over(so.id);
  v_open_claim := exists (select 1 from public.dropship_cases c where c.store_order_id = so.id and c.kind in ('lost', 'damaged') and c.status in ('reported', 'carrier_claim', 'awaiting_approval'));
  v_open_return := exists (select 1 from public.dropship_cases c where c.store_order_id = so.id and c.kind = 'return' and c.status in ('awaiting_return', 'received', 'awaiting_approval'));
  select coalesce(sum(i.qty), 0)::int into v_units from public.store_order_items i where i.store_order_id = so.id;

  select coalesce(jsonb_agg(t.e order by t.at, t.n), '[]'::jsonb) into v_timeline from (
    select e.created_at at, e.seq n, jsonb_build_object('source', 'order', 'kind', e.kind, 'title', e.title, 'body', e.body, 'amount_cents', e.amount_cents, 'at', e.created_at) e
      from public.dropship_order_events e where e.store_order_id = so.id
    union all
    select w.packed_at, 0, jsonb_build_object('source', 'warehouse', 'kind', 'packed', 'title', 'Packed', 'body', null, 'at', w.packed_at) where w.packed_at is not null
    union all
    select w.shipped_at, 0, jsonb_build_object('source', 'warehouse', 'kind', 'shipped', 'title', 'Shipped', 'body', 'The parcel left the warehouse.', 'at', w.shipped_at) where w.shipped_at is not null
    union all
    select te.occurred_at, 0, jsonb_build_object('source', 'tracking', 'kind', te.status, 'title', initcap(replace(te.status, '_', ' ')),
                                                 'body', concat_ws(' · ', nullif(te.description, ''), nullif(te.location, '')), 'at', te.occurred_at)
      from public.tracking_events te join public.shipments s on s.id = te.shipment_id where s.store_order_id = so.id
    union all
    select (h ->> 'at')::timestamptz, 0, jsonb_build_object('source', 'case', 'kind', h ->> 'step', 'title', c.code || ' · ' || case c.kind when 'lost' then 'Lost parcel' when 'damaged' then 'Damaged parcel' else 'Return' end,
                                                             'body', h ->> 'text', 'at', h ->> 'at')
      from public.dropship_cases c cross join lateral jsonb_array_elements(c.history) h where c.store_order_id = so.id
    union all
    select r.created_at, 0, jsonb_build_object('source', 'reweigh', 'kind', 'reweigh', 'title', 'Re-weigh: ' || ds_order_usd(r.amount_cents),
                                               'body', format('The parcel weighed %s g; %s g was billed at payment.', r.billed_weight_g, r.quoted_weight_g), 'at', r.created_at)
      from public.dropship_reweighs r where r.store_order_id = so.id and r.decision = 'charged'
  ) t;

  return jsonb_build_object(
    'order', jsonb_build_object('id', so.id, 'order_number', so.order_number, 'external_order_name', so.external_order_name, 'channel', so.channel,
      'kind', so.kind, 'created_at', so.created_at, 'merchant_status', so.merchant_status, 'payment_state', so.payment_state,
      'destination_country', so.destination_country, 'incoterm', so.incoterm, 'shipping_method', so.shipping_method, 'cancelled_at', so.cancelled_at,
      'delivered_at', v_delivered, 'units', v_units, 'test_order', coalesce(x.test_order, false),
      'reship_of', (select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'external_order_name', o.external_order_name)
                      from public.store_orders o where o.id::text = x.problem_detail ->> 'reship_of')),
    'items', coalesce((select jsonb_agg(jsonb_build_object('title', i.title_snapshot, 'variant', i.variant_label, 'qty', i.qty, 'model_no', i.model_no,
                                                           'item_id', i.item_id) order by i.created_at, i.id)
                         from public.store_order_items i where i.store_order_id = so.id), '[]'::jsonb),
    'other_items', coalesce(x.other_items_count, 0),
    'cost', jsonb_build_object('product_cents', so.product_cents, 'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents,
      'duties_cents', case when so.incoterm = 'DDP' then so.duties_cents end, 'total_cents', so.total_cents, 'refunded_cents', coalesce(x.refunded_cents, 0)),
    'payment', jsonb_build_object('option', x.payment_option, 'charged_cents', x.charged_cents, 'charged_at', x.charged_at,
      'invoice_number', inv.number, 'invoice_status', inv.status, 'protection_status', eh.status, 'protection_release_at', eh.auto_release_at,
      'hold_code', x.hold_code, 'hold_message', x.hold_message, 'expired_at', x.expired_at, 'payment_due_at', x.payment_due_at),
    'ship_to', jsonb_build_object('name', ds_order_buyer_short(so.buyer_name), 'address', so.shipping_address),
    'tracking_token', coalesce(w.tracking_token, (select sh.tracking_token from public.shipments sh where sh.store_order_id = so.id and sh.tracking_token is not null order by sh.created_at desc limit 1)),
    'stage', jsonb_build_object('packing_started', v_packing, 'label_created', v_label, 'handed_over', v_handed, 'delivered', v_delivered is not null,
      'packed', w.packed_at is not null or v_handed, 'address_ok', coalesce(x.address_ok, true)),
    'actions', jsonb_build_object(
      'cancel', so.cancelled_at is null and not v_packing and x.expired_at is null,
      'cancel_reason', case when so.cancelled_at is not null then 'This order is cancelled.' when x.expired_at is not null then 'The payment window ended; the order went back to your store.'
                            when v_packing then 'Packing has started, so this order can''t be cancelled. After delivery you can ask for a return.' end,
      'address', so.cancelled_at is null and so.kind = 'store',
      'address_after_label', v_label,
      'claim', so.cancelled_at is null and v_handed and not v_open_claim and (v_delivered is null or v_delivered > now() - make_interval(days => v_claim_days)),
      'claim_reason', case when so.cancelled_at is not null then 'This order is cancelled.' when not v_handed then 'Lost and damaged parcel claims open once the parcel has shipped.'
                           when v_open_claim then 'A claim for this order is already open.'
                           when v_delivered <= now() - make_interval(days => v_claim_days) then format('Claims are possible up to %s days after delivery.', v_claim_days) end,
      'return', so.cancelled_at is null and v_delivered is not null and not v_open_return and v_delivered > now() - make_interval(days => v_return_days),
      'return_reason', case when so.cancelled_at is not null then 'This order is cancelled.' when v_delivered is null then 'Returns open once the parcel is delivered.'
                            when v_open_return then 'A return for this order is already open.'
                            when v_delivered <= now() - make_interval(days => v_return_days) then format('Returns are possible up to %s days after delivery.', v_return_days) end,
      'claim_window_days', v_claim_days, 'return_window_days', v_return_days),
    'cases', coalesce((select jsonb_agg(public.ds10_case_json(c, false) order by c.created_at desc) from public.dropship_cases c where c.store_order_id = so.id), '[]'::jsonb),
    'reweigh', (select jsonb_build_object('id', r.id, 'amount_cents', r.amount_cents, 'quoted_weight_g', r.quoted_weight_g, 'billed_weight_g', r.billed_weight_g,
                                          'measured_weight_g', r.measured_weight_g, 'tolerance_g', r.tolerance_g, 'dispute_until', r.dispute_until,
                                          'can_dispute', r.dispute_state is null and r.dispute_until > now(), 'dispute_state', r.dispute_state,
                                          'dispute_reason', r.dispute_reason, 'dispute_answer', r.dispute_answer, 'refund_cents', r.refund_cents,
                                          'invoice_number', (select d.number from public.documents d where d.id = r.invoice_id),
                                          'credit_note', (select d.number from public.documents d where d.id = r.credit_document_id),
                                          'photo_path', r.photo_path, 'created_at', r.created_at)
                  from public.dropship_reweighs r where r.store_order_id = so.id and r.decision = 'charged'),
    'tickets', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code, 'subject', t.subject, 'status', t.status, 'updated_at', t.updated_at) order by t.updated_at desc)
                           from public.tickets t where t.store_order_id = so.id), '[]'::jsonb),
    'return_address', jsonb_build_object(
      'merchant', (select jsonb_build_object('name', p.return_name, 'line1', p.return_line1, 'line2', p.return_line2, 'city', p.return_city,
                                             'region', p.return_region, 'postcode', p.return_postal_code, 'country', p.return_country)
                     from public.dropship_seller_profiles p where p.org_id = so.org_id and p.status = 'approved' limit 1),
      'warehouse', (select case when nullif(btrim(coalesce(wh.address, '')), '') is null then null
                                else jsonb_build_object('line1', wh.address, 'city', wh.city, 'country', wh.country) end
                      from public.warehouses wh where wh.code = coalesce(w.warehouse_code, public.default_warehouse_code()))),
    'timeline', v_timeline);
end $function$;

CREATE OR REPLACE FUNCTION public.ds10_reship_create(p_case uuid, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.dropship_cases;
  so public.store_orders;
  v_new uuid;
  v_wo public.wh_orders;
  v_alloc text;
  v_l jsonb;
  v_n int := 0;
begin
  select * into c from public.dropship_cases where id = p_case for update;
  select * into so from public.store_orders where id = c.store_order_id for update;
  insert into public.store_orders (org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address, destination_country,
                                   buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g, product_cents, processing_cents, shipping_cents,
                                   duties_cents, total_cents, shipping_rate_card_id, fee_version_id, duty_rate_version_id, payment_state, staff_stage,
                                   is_test, created_by, kind)
  values (so.org_id, 'manual', null, left(coalesce(so.external_order_name, so.order_number) || ' · reship ' || c.code, 200), so.buyer_name, so.buyer_phone,
          so.shipping_address, so.destination_country, so.buyer_currency, so.fx_rate_to_usd, so.shipping_method, so.incoterm, so.billed_weight_g,
          0, 0, 0, case when so.incoterm = 'DDP' then 0 end, 0, so.shipping_rate_card_id, so.fee_version_id, so.duty_rate_version_id, 'paid', 'packing',
          so.is_test, auth.uid(), 'store')
  returning id into v_new;
  if p_lines is not null and jsonb_typeof(p_lines) = 'array' and jsonb_array_length(p_lines) > 0 then
    for v_l in select * from jsonb_array_elements(p_lines) loop
      if coalesce(v_l ->> 'qty', '') !~ '^[0-9]{1,4}$' or (v_l ->> 'qty')::int <= 0 then raise exception 'INVALID_QTY: Every reship line needs a quantity.'; end if;
      if (v_l ->> 'qty')::int > coalesce((select sum(i.qty) from public.store_order_items i where i.store_order_id = so.id and i.item_id::text = v_l ->> 'item_id'), 0) then
        raise exception 'INVALID_QTY: A reship line asks for more units than the order had.';
      end if;
      insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty,
                                            unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
      select v_new, i.product_id, i.variant_id, i.item_id, i.model_no, i.title_snapshot, i.variant_label, i.fulfilment_type, (v_l ->> 'qty')::int, 0, 0, null,
             round(i.declared_usd_cents::numeric * (v_l ->> 'qty')::int / i.qty)::bigint
        from public.store_order_items i where i.store_order_id = so.id and i.item_id::text = v_l ->> 'item_id'
       order by i.created_at limit 1;
      v_n := v_n + 1;
    end loop;
  else
    insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty,
                                          unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
    select v_new, i.product_id, i.variant_id, i.item_id, i.model_no, i.title_snapshot, i.variant_label, i.fulfilment_type, i.qty, 0, 0, null, i.declared_usd_cents
      from public.store_order_items i where i.store_order_id = so.id;
    get diagnostics v_n = row_count;
  end if;
  if v_n = 0 then raise exception 'NO_LINES: This order has no Octopus items to reship.'; end if;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, charged_cents, charged_at, test_order, problem_detail)
  values (v_new, so.org_id, 'manual', 0, now(), coalesce(so.is_test, false), jsonb_build_object('reship_of', so.id, 'case', c.code));
  perform public.ds_order_event(v_new, so.org_id, 'received', 'Reship created by Octopus',
    format('Free reship of order %s (%s). Nothing is charged.', coalesce(so.external_order_name, so.order_number), c.code));
  -- the warehouse order: default warehouse, allocated by the Warehouse OS (waits as "new" when stock is short)
  insert into public.wh_orders (warehouse_code, source, store_order_id, ship_name, ship_phone, ship_address, ship_country, created_by)
  values (public.default_warehouse_code(), 'dropship', v_new, left(btrim(so.buyer_name), 120), left(nullif(btrim(coalesce(so.buyer_phone, '')), ''), 40),
          so.shipping_address, so.destination_country, auth.uid())
  returning * into v_wo;
  insert into public.wh_order_lines (order_id, item_id, sku, name, qty, unit_weight_g)
  select v_wo.id, i.item_id, left(min(i.model_no), 64), left(min(i.title_snapshot || coalesce(' · ' || nullif(btrim(i.variant_label), ''), '')), 300),
         sum(i.qty)::integer, (select m.weight_g from public.item_master m where m.id = i.item_id)
    from public.store_order_items i where i.store_order_id = v_new group by i.item_id;
  perform public.wh_refresh_dg(v_wo.id);
  perform write_audit('wh_order.created', 'wh_orders', v_wo.id::text,
    jsonb_build_object('code', v_wo.code, 'source', 'dropship', 'store_order_id', v_new, 'reship_of', so.id, 'case', c.code));
  v_alloc := public.wh_allocate(v_wo.id);
  perform public.ds_order_event(v_new, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
    case when v_alloc is null then 'Waiting for stock; packing starts when it arrives.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  -- the store must learn the new tracking number once the reship ships (Step 7 executor; nothing is sent today)
  perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'update_tracking', jsonb_build_object('reship_store_order_id', v_new, 'case', c.code));
  return v_new;
end $function$;

CREATE OR REPLACE FUNCTION public.ds12_period_summary(p_org uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_country text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'orders', count(*),
    'sales_cents', coalesce(sum(r.sales_usd_cents), 0),
    'orders_without_price', count(*) filter (where r.sales_usd_cents is null),
    'costs_cents', coalesce(sum(r.costs_cents), 0),
    'profit_cents', coalesce(sum(r.profit_cents), 0),
    'product_cents', coalesce(sum(r.product_cents), 0),
    'processing_cents', coalesce(sum(r.processing_cents), 0),
    'shipping_cents', coalesce(sum(r.shipping_cents), 0),
    'duties_cents', coalesce(sum(r.duties_cents), 0),
    'refunds_cents', coalesce(sum(r.refunds_cents), 0),
    'refunded_orders', count(*) filter (where r.refunded),
    'refund_rate_bp', case when count(*) = 0 then null else round(10000.0 * count(*) filter (where r.refunded) / count(*))::int end,
    'avg_delivery_days', round(avg(r.delivery_days), 1),
    'delivered_orders', count(*) filter (where r.delivery_days is not null))
  from public.ds_report_orders(p_org, p_from, p_to, p_country) r
$function$;

CREATE OR REPLACE FUNCTION public.ds_collect_only_quote(p_lines jsonb, p_currency text, p_fx numeric, p_mode text, p_is_staff boolean, p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_qty integer;
  v_total_qty integer := 0;
  v_tier bigint;
  v_unit bigint;
  v_product bigint := 0;
  v_processing bigint;
begin
  select * into v_fv from public.fee_versions where status = 'active' limit 1;
  if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null or (not p_is_staff and (v_prod.status <> 'active' or not public.ds_product_visible(v_prod, p_org))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
    end if;
    select t.unit_price_cents into v_tier from public.dropship_price_tiers t where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
    if v_tier is not null then v_unit := greatest(0, v_tier + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then v_unit := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this collection-only product');
    end if;
    if v_var.pool_kind = 'private' then v_unit := 0; end if;   -- 298: the merchant already owns private stock
    v_product := v_product + v_unit * v_qty;
    v_total_qty := v_total_qty + v_qty;
  end loop;
  v_processing := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  return jsonb_build_object(
    'ok', true, 'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA', 'shipping_method', null, 'total_qty', v_total_qty,
    'billed_weight_g', null, 'product_cents', v_product, 'processing_cents', v_processing, 'shipping_cents', null, 'duties_cents', null,
    'duties_status', 'not_applicable', 'duties_label', 'Import duties and taxes at destination are the buyer''s',
    'total_known_cents', v_product + v_processing, 'total_cents', v_product + v_processing,
    'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', v_fv.id, 'duty_rate_version_id', null));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_delivery_options(p_lines jsonb, p_country text, p_method text DEFAULT NULL::text, p_incoterm text DEFAULT NULL::text, p_buyer_currency text DEFAULT 'USD'::text, p_fx_rate_to_usd numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  v_country text := upper(btrim(coalesce(p_country, '')));
  v_method text := lower(nullif(btrim(coalesce(p_method, '')), ''));
  v_inc text := upper(nullif(btrim(coalesce(p_incoterm, '')), ''));
  v_self jsonb;
  v_oct jsonb;
  v_oct_ok boolean;
begin
  if not (public.is_staff() and not public.distributor_restricted()) then v_org := public.dropship_merchant_org(); end if;
  if v_method is null or v_method not in ('economy', 'standard', 'express') then
    v_method := case when v_org is not null then public.ds_default_method(v_org) else 'standard' end;
  end if;
  if v_inc is null or v_inc not in ('DDP', 'DAP') then
    v_inc := case when v_org is not null then public.ds_duty_mode(v_org, v_country) else 'DDP' end;
  end if;
  v_self := public.get_dropship_order_quote(p_lines, v_country, 'self_ship', v_inc, p_buyer_currency, p_fx_rate_to_usd, 'order');
  v_oct := public.get_dropship_order_quote(p_lines, v_country, v_method, v_inc, p_buyer_currency, p_fx_rate_to_usd, 'order');
  v_oct_ok := coalesce((v_oct ->> 'ok')::boolean, false) and not (v_oct ->> 'incoterm' = 'DDP' and v_oct ->> 'duties_status' = 'not_known_yet');
  return jsonb_build_object(
    'self_ship', case when coalesce((v_self ->> 'ok')::boolean, false)
                      then jsonb_build_object('available', true, 'quote', v_self)
                      else jsonb_build_object('available', false, 'code', v_self ->> 'code', 'reason', v_self ->> 'message') end,
    'octopus_shipping', case when v_oct_ok
                      then jsonb_build_object('available', true, 'quote', v_oct)
                      when coalesce((v_oct ->> 'ok')::boolean, false)
                      then jsonb_build_object('available', false, 'code', 'DUTY_NOT_SET', 'reason', 'Duties for this country are not set yet, so Octopus shipping (duties paid) can''t be priced')
                      else jsonb_build_object('available', false, 'code', v_oct ->> 'code', 'reason', v_oct ->> 'message') end);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_escrow_release_revenue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_delta bigint := new.released_cents - old.released_cents;
  so public.store_orders;
  v_j uuid;
  v_div uuid := division_id_of('DS');
  v_items text;
  v_units int;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if new.store_order_id is null or v_delta <= 0 then return new; end if;
  select * into so from public.store_orders where id = new.store_order_id;
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(v_delta, coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0)) s;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', receivable_account(new.org_id, new.currency), 'debit', v_delta, 'credit', 0, 'org', new.org_id),
    jsonb_build_object('account', revenue_account('dropship', new.currency), 'debit', 0, 'credit', v_sub)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(new.currency), 'debit', 0, 'credit', v_vat)
    );
  end if;

  v_j := post_journal('Dropship order ' || coalesce(so.order_number, new.store_order_id::text) || ' · revenue on payment protection release',
    v_entries, 'ds-prot-rev:' || new.id::text || ':' || new.released_cents::text, 'dropship', 'wallet_hold', new.id);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;

  if new.invoice_id is not null and so.id is not null and not exists (select 1 from public.invoice_lines il where il.document_id = new.invoice_id) then
    select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
           coalesce(sum(i.qty), 0)::int into v_items, v_units
      from public.store_order_items i where i.store_order_id = so.id;
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select new.invoice_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (4, 'Duties and tax (DDP)', case when so.incoterm = 'DDP' then so.duties_cents end),
        (5, coalesce(so.vat_label, 'UAE VAT (5%)'), case when coalesce(so.vat_cents, 0) > 0 then so.vat_cents end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;
    update public.dropship_order_intake set invoice_id = coalesce(invoice_id, new.invoice_id), updated_at = now() where store_order_id = so.id;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.ds_export_rows(p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_org uuid := dropship_merchant_any_org();
begin
  if auth.uid() is null or v_org is null then raise exception 'DROPSHIP_NOT_ENABLED: Dropship is not enabled for your company.'; end if;
  if p_kind = 'products' then
    return coalesce((select jsonb_agg(r order by r.title) from (
      select dp.model_no, coalesce(l.title, dp.title) as title, case when exists (select 1 from public.dropship_product_links k where k.org_id = v_org and k.product_id = dp.id and k.status = 'linked') then 'live in store'
                  when l.id is not null then 'edited, not pushed' else 'in import list' end as status, coalesce(l.saved_at, il.created_at) as updated_at
        from public.dropship_products dp
        left join public.dropship_listings l on l.org_id = v_org and l.product_id = dp.id
        left join lateral (select min(x.created_at) created_at from public.dropship_import_list x where x.org_id = v_org and x.product_id = dp.id) il on true
       where l.id is not null or il.created_at is not null
          or exists (select 1 from public.dropship_product_links k where k.org_id = v_org and k.product_id = dp.id)) r), '[]'::jsonb);
  elsif p_kind = 'orders' then
    return coalesce((select jsonb_agg(r order by r.created_at) from (
      select so.order_number, so.external_order_name, so.channel, so.created_at, so.destination_country, so.shipping_method, so.incoterm,
             so.product_cents, so.processing_cents, so.shipping_cents, so.duties_cents, so.total_cents, so.payment_state, so.merchant_status,
             x.charged_at, x.refunded_cents, so.delivered_at, so.cancelled_at
        from public.store_orders so left join public.dropship_order_intake x on x.store_order_id = so.id
       where so.org_id = v_org) r), '[]'::jsonb);
  elsif p_kind = 'invoices' then
    return coalesce((select jsonb_agg(r order by r.created_at) from (
      select d.number, d.created_at, d.doc_type, d.amount_cents, d.paid_cents, d.currency, d.status, d.due_at
        from public.documents d where d.org_id = v_org and d.division_id = division_id_of('DS')
         and d.doc_type in ('commercial_invoice', 'statement', 'credit_note')) r), '[]'::jsonb);
  end if;
  raise exception 'INVALID_INPUT: Choose products, orders or invoices.';
end $function$;

CREATE OR REPLACE FUNCTION public.ds_guard_offers_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if new.offers_delivery and not coalesce(old.offers_delivery, false) and new.status = 'active'
     and not exists (select 1 from public.dropship_routes r where r.product_id = new.id and r.is_active) then
    raise exception 'DELIVERY_NEEDS_ROUTES: add an active delivery route (with its rate card and duty) before offering delivery on a live product';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_charge_core(p_so uuid, p_option text, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  st public.dropship_order_settings;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_opt text;
  v_amt bigint;
  v_sub bigint;
  v_vat bigint;
  v_vat_rate_bp int;
  v_vat_label text;
  v_avail bigint;
  v_inv_id uuid;
  v_inv_no text;
  v_j uuid;
  v_hold uuid;
  v_res jsonb;
  v_net int;
  v_due timestamptz;
  v_items text;
  v_units int;
  v_inv_status text;
  v_entries jsonb;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER: Sample orders are paid when they are placed.'; end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_due_at)
    values (so.id, so.org_id, so.channel, so.created_at + make_interval(days => public.ds_order_expiry_days()))
    returning * into x;
  end if;
  if so.payment_state <> 'unpaid' then
    return jsonb_build_object('ok', true, 'already_paid', true, 'store_order_id', so.id, 'order_number', so.order_number, 'payment_state', so.payment_state);
  end if;
  if x.expired_at is not null then raise exception 'ORDER_EXPIRED: The payment window ended, so this order went back to your store and was not charged.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  perform public.assert_dropship_new_activity(so.org_id);
  perform public.assert_org_kyc_verified(so.org_id, 'pay for Dropship orders');
  if x.hold_code = 'address' then raise exception 'ADDRESS_PROBLEM: Fix the delivery address first. %', coalesce(x.address_issue, ''); end if;
  if x.hold_code = 'duty_unknown' or so.total_cents is null then
    raise exception 'DUTY_UNKNOWN: Duties for this country are not known yet, so the order can''t be charged. Octopus adds them soon, or choose duties paid by the buyer (DAP) in Packing and shipping for new orders.';
  end if;
  if x.hold_code = 'high_risk' and p_mode <> 'merchant' then
    raise exception 'HIGH_RISK: This order is on hold as high risk. Check it in your store, then choose Charge and ship or Cancel.';
  end if;
  if public.ds_order_stock_short(so.id) then
    if x.hold_code is distinct from 'stock_shortage' then
      perform public.ds_order_set_hold(so.id, 'stock_shortage', 'Not enough stock for this order right now. It is not charged; Octopus tells you when it is back.');
    end if;
    raise exception 'STOCK_SHORT: Not enough stock for this order right now, so it was not charged.';
  end if;

  select * into st from public.dropship_order_settings where org_id = so.org_id;
  v_opt := coalesce(nullif(btrim(coalesce(p_option, '')), ''), st.payment_mode, 'wallet');
  if v_opt not in ('wallet', 'protection', 'pay_later') then raise exception 'INVALID_INPUT: Choose how to pay.'; end if;
  if v_opt = 'pay_later' and not public.ds_order_pay_later_ok(so.org_id) then
    if nullif(btrim(coalesce(p_option, '')), '') is not null then raise exception 'OPTION_UNAVAILABLE: This payment option is not available.'; end if;
    v_opt := 'wallet';
  end if;
  v_amt := so.total_cents;
  v_vat := coalesce(so.vat_cents, 0);
  v_vat_rate_bp := coalesce(so.vat_rate_bp, 0);
  v_vat_label := so.vat_label;
  v_sub := coalesce(so.subtotal_cents, greatest(0::bigint, v_amt - v_vat));

  if v_opt in ('wallet', 'protection') then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    v_avail := wallet_balance(so.org_id, 'USD');
    if v_avail < v_amt then
      update public.dropship_order_intake set last_charge_error = 'WALLET_INSUFFICIENT', updated_at = now() where store_order_id = so.id;
      if p_mode = 'auto' and not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'awaiting_funds') then
        perform public.ds_order_event(so.id, so.org_id, 'awaiting_funds', 'Waiting for payment',
          format('Your wallet has %s; this order needs %s. It waits until %s, then goes back to your store unfulfilled.',
                 public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')), v_amt);
      end if;
      return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'store_order_id', so.id, 'order_number', so.order_number,
        'available_cents', v_avail, 'needed_cents', v_amt, 'payment_due_at', x.payment_due_at,
        'message', format('Not enough in your wallet: you have %s and this order needs %s. Add funds; the order waits until %s.',
                          public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')));
    end if;
  end if;

  if x.hold_code is not null then
    perform public.ds_order_set_hold(so.id, null, case when x.hold_code = 'high_risk' then 'You checked the order and chose Charge and ship.' else null end);
  end if;

  select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
         coalesce(sum(i.qty), 0)::int
    into v_items, v_units
    from public.store_order_items i where i.store_order_id = so.id;

  if v_opt = 'protection' then
    v_hold := public.create_escrow_hold_internal(so.org_id, v_div, 'dropship', 'dropship_order', so.id, 'wallet', v_amt, 'USD', 'ds-prot:' || so.id::text, null);
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold;
  else
    if v_opt = 'pay_later' then
      v_res := public.checkout_pay_later(so.org_id, 'dropship', 'dropship_order', so.id, v_amt, 'USD', 'ds-paylater:' || so.id::text);
      v_net := coalesce((v_res ->> 'net_days')::int, 30);
      v_due := now() + make_interval(days => v_net);
      v_inv_status := 'awaiting_payment';
    else
      v_inv_status := 'paid';
    end if;
    v_inv_no := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status,
      payment_option, due_at, credit_terms_days, data
    )
    values (
      so.org_id, v_div, v_entity, 'commercial_invoice', v_inv_no,
      v_sub, v_vat_rate_bp, v_vat, v_vat_label, v_amt, case when v_opt = 'wallet' then v_amt else 0 end, 'USD', v_inv_status,
      case when v_opt = 'wallet' then 'pay_now' else 'pay_later' end, v_due, v_net,
      jsonb_build_object(
        'service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number,
        'external_order_name', so.external_order_name, 'title', 'Dropship order ' || so.order_number,
        'payment_option', case when v_opt = 'wallet' then 'wallet' else 'pay_later' end,
        'product_cents', so.product_cents, 'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents,
        'duties_cents', so.duties_cents, 'incoterm', so.incoterm, 'destination_country', so.destination_country,
        'shipping_method', so.shipping_method, 'billed_weight_g', so.billed_weight_g,
        'buyer_currency', so.buyer_currency, 'fx_rate_to_usd', so.fx_rate_to_usd, 'net_days', v_net, 'due_at', v_due
      ) || public.uae_vat_json(v_entity, v_sub, v_vat_rate_bp, v_vat, v_vat_label)
    )
    returning id into v_inv_id;

    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select v_inv_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (4, 'Duties and tax (DDP)', case when so.incoterm = 'DDP' then so.duties_cents end),
        (5, coalesce(v_vat_label, 'UAE VAT (5%)'), case when v_vat > 0 then v_vat end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;

    if v_opt = 'wallet' then
      v_entries := jsonb_build_array(
        jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · paid from wallet', v_entries, 'ds-charge:' || so.id::text, 'dropship', 'store_order', so.id);
    else
      v_entries := jsonb_build_array(
        jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · pay later (Net ' || v_net || ')', v_entries, 'ds-paylater-ar:' || so.id::text, 'dropship', 'store_order', so.id);
      update public.credit_reservations set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
       where id = (v_res ->> 'reservation_id')::uuid and status = 'reserved';
    end if;
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    perform public.mark_store_order_paid(so.id, null, null);
  end if;

  update public.dropship_order_intake
     set payment_option = v_opt, charged_cents = v_amt, charged_at = now(), charge_journal_id = v_j, invoice_id = v_inv_id,
         legal_entity_id = v_entity, last_charge_error = null, updated_at = now()
   where store_order_id = so.id;
  select * into so from public.store_orders where id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'charged',
    case v_opt when 'wallet' then 'Paid from your wallet' when 'protection' then 'Paid with payment protection' else 'Pay later' end,
    case v_opt when 'wallet' then format('%s charged. Invoice %s.', public.ds_order_usd(v_amt), v_inv_no)
               when 'protection' then format('%s held until 7 days after delivery, then released. The invoice is issued on release.', public.ds_order_usd(v_amt))
               else format('%s on invoice %s, due %s.', public.ds_order_usd(v_amt), v_inv_no, to_char(v_due at time zone 'UTC', 'DD Mon YYYY')) end,
    v_amt);
  if so.staff_stage in ('packing', 'sourcing', 'paid_to_assign') then
    perform public.ds_order_event(so.id, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
      case when so.staff_stage = 'sourcing' then 'Some items are being sourced first; packing starts when they arrive.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  elsif so.hold_reason = 'stock_shortage' then
    update public.dropship_order_intake set hold_code = 'stock_shortage', hold_message = 'Paid. Waiting for stock before packing.', updated_at = now() where store_order_id = so.id;
  end if;
  perform write_audit('ds_order.charged', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'order_number', so.order_number, 'option', v_opt, 'subtotal_cents', v_sub, 'vat_cents', v_vat,
                       'amount_cents', v_amt, 'invoice', v_inv_no, 'journal_id', v_j, 'hold_id', v_hold, 'mode', p_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'store_order_id', so.id, 'order_number', so.order_number, 'option', v_opt,
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', v_amt,
    'invoice_number', v_inv_no, 'payment_state', so.payment_state, 'merchant_status', so.merchant_status);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_intake_core(p_org uuid, p_channel text, p_order jsonb, p_test boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext text := nullif(btrim(coalesce(p_order ->> 'external_order_id', '')), '');
  v_addr jsonb := p_order -> 'address';
  v_country text;
  v_cur text := upper(coalesce(nullif(btrim(p_order ->> 'currency'), ''), 'USD'));
  v_method text;
  v_incoterm text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_lines jsonb := '[]'::jsonb;
  v_other int := greatest(0, coalesce((p_order ->> 'other_items')::int, 0));
  v_qty int;
  v_res jsonb;
  v_so public.store_orders;
  v_risk text := lower(coalesce(nullif(btrim(p_order ->> 'risk'), ''), 'unknown'));
  v_addr_problem text;
  v_hold text;
  v_hold_msg text;
  v_pay jsonb;
  v_existing public.store_orders;
  v_q jsonb;
  v_sq jsonb;
  v_fallback text;
begin
  if p_org is null or not exists (select 1 from public.organizations where id = p_org) then raise exception 'NOT_FOUND: Organisation not found.'; end if;
  if v_channel not in ('shopify', 'woocommerce', 'csv', 'manual', 'api', 'wix', 'bigcommerce', 'magento', 'prestashop', 'opencart', 'ebay', 'tiktok_shop', 'amazon', 'walmart', 'etsy') then raise exception 'INVALID_INPUT: Unknown sales channel.'; end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' or jsonb_typeof(p_order -> 'lines') is distinct from 'array' then
    raise exception 'INVALID_INPUT: The order needs a list of lines.';
  end if;
  if v_ext is null then
    if v_channel = 'manual' then v_ext := 'TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    else raise exception 'INVALID_INPUT: external_order_id is required.'; end if;
  end if;
  if v_risk not in ('low', 'medium', 'high', 'unknown') then v_risk := 'unknown'; end if;
  if not dropship_feature_on('orders') then
    return jsonb_build_object('ok', false, 'code', 'FEATURE_OFF', 'message', 'Orders are not switched on yet.');
  end if;

  -- dedupe on (org, channel, external order id): the second delivery of the same order (webhook retry, hourly catch-up) is ignored
  perform pg_advisory_xact_lock(hashtext('ds-intake:' || p_org::text || ':' || v_channel || ':' || v_ext));
  select * into v_existing from public.store_orders where org_id = p_org and channel = v_channel and external_order_id = v_ext limit 1;
  if v_existing.id is not null then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number);
  end if;

  if exists (select 1 from public.company_services cs where cs.org_id = p_org and cs.service = 'dropship'
                and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'DROPSHIP_PAUSED'));
    return jsonb_build_object('ok', false, 'code', 'DROPSHIP_PAUSED', 'message', 'Dropshipping is paused or closed for this company, so new orders are not taken. Fulfil this order in your store.');
  end if;

  if not coalesce(p_test, false)
     and not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'KYC_NOT_VERIFIED'));
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to accept real Dropship orders.');
  end if;

  -- only Octopus lines are stored; everything else is counted
  for v_line in select * from jsonb_array_elements(p_order -> 'lines') loop
    v_qty := greatest(0, coalesce((v_line ->> 'qty')::int, 0));
    if v_qty = 0 then continue; end if;
    v_var := null;
    if nullif(v_line ->> 'variant_id', '') is not null and (v_line ->> 'variant_id') ~ '^[0-9a-fA-F-]{36}$' then
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    elsif upper(btrim(coalesce(v_line ->> 'model_no', ''))) ~ '^DS-\d{6}-\d{2}$' then
      select * into v_var from public.dropship_variants where model_no = upper(btrim(v_line ->> 'model_no'));
    end if;
    if v_var.id is not null then
      select * into v_prod from public.dropship_products where id = v_var.product_id;
    end if;
    if v_var.id is null or v_prod.id is null or not public.ds_product_visible(v_prod, p_org) then
      v_other := v_other + v_qty;
      continue;
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant_id', v_var.id, 'qty', v_qty,
      'buyer_unit_price_cents', nullif(v_line ->> 'buyer_unit_price_cents', '')::bigint,
      -- C0: the line total the buyer paid (after discounts) is the customs value when the store sends it
      'buyer_paid_cents', nullif(v_line ->> 'buyer_paid_cents', '')::bigint,
      'variant_label', nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''))));
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    return jsonb_build_object('ok', true, 'ignored', true, 'code', 'NO_OCTOPUS_ITEMS', 'message', 'No Octopus items in this order; nothing to do.', 'other_items', v_other);
  end if;

  v_country := upper(btrim(coalesce(nullif(v_addr ->> 'country', ''), p_order ->> 'country', '')));
  if v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_INPUT: The delivery country is missing.'; end if;
  v_method := lower(coalesce(nullif(btrim(p_order ->> 'shipping_method'), ''), public.ds_default_method(p_org)));
  if v_method not in ('economy', 'standard', 'express', 'self_ship') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

  -- 304: Octopus shipping is used only when it can actually be priced — an active rate card for this destination and method, and
  -- for duties-paid (DDP) a duty rate that resolves. Otherwise, when every item is stocked in our warehouse, the order arrives as
  -- Self ship (the customer's courier collects) and is held until the merchant confirms it; it is never charged on its own.
  if v_method <> 'self_ship' then
    v_q := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
    if not coalesce((v_q ->> 'ok')::boolean, false)
       or (v_q ->> 'incoterm' = 'DDP' and v_q ->> 'duties_status' = 'not_known_yet') then
      v_sq := public.get_dropship_order_quote(v_lines, v_country, 'self_ship', v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
      if coalesce((v_sq ->> 'ok')::boolean, false) then
        v_method := 'self_ship';
        v_fallback := case when coalesce((v_q ->> 'ok')::boolean, false) then 'duties for this country are not set yet'
                           else coalesce(nullif(btrim(v_q ->> 'message'), ''), 'it can''t be priced') end;
      end if;
    end if;
  end if;

  v_res := public.create_dropship_store_order(
    p_org, v_channel, v_ext, nullif(btrim(coalesce(p_order ->> 'external_order_name', '')), ''),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_name', '')), ''), nullif(btrim(coalesce(v_addr ->> 'name', '')), ''), 'Buyer'),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_phone', '')), ''), nullif(btrim(coalesce(v_addr ->> 'phone', '')), '')),
    coalesce(v_addr, '{}'::jsonb), v_country, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, v_method, v_incoterm, v_lines, coalesce(p_test, false));
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text,
      jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', v_res ->> 'code'));
    return jsonb_build_object('ok', false, 'code', coalesce(v_res ->> 'code', 'QUOTE_FAILED'), 'message', coalesce(v_res ->> 'message', 'This order could not be priced.'));
  end if;
  if coalesce((v_res ->> 'idempotent')::boolean, false) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_res ->> 'store_order_id', 'order_number', v_res ->> 'order_number');
  end if;
  select * into v_so from public.store_orders where id = (v_res ->> 'store_order_id')::uuid;

  v_addr_problem := case when lower(coalesce(p_order ->> 'address_check', '')) = 'failed'
                         then coalesce(nullif(btrim(p_order ->> 'address_issue'), ''), 'The store''s address check failed. Check the address with the buyer.')
                         else public.ds_order_address_problem(v_addr, v_country) end;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, other_items_count, risk_level, address_ok, address_issue, payment_due_at, test_order)
  values (v_so.id, p_org, v_channel, v_other, v_risk, v_addr_problem is null, left(v_addr_problem, 300),
          now() + make_interval(days => public.ds_order_expiry_days()), coalesce(p_test, false));
  perform public.ds_order_event(v_so.id, p_org, 'received', 'Order received',
    case when v_other > 0 then format('%s from %s. +%s item%s not from Octopus stay with you.', coalesce(v_so.external_order_name, v_so.order_number), v_channel, v_other, case when v_other = 1 then '' else 's' end)
         else format('%s from %s.', coalesce(v_so.external_order_name, v_so.order_number), v_channel) end,
    v_so.total_cents);

  -- holds with exact reasons (before the wallet is charged, so cancelling needs no refund)
  if v_risk = 'high' then
    v_hold := 'high_risk'; v_hold_msg := 'Your store rated this order high risk. It is not charged and not shipped. Check it in your store, then choose.';
  elsif v_fallback is not null then
    v_hold := 'delivery_choice';
    v_hold_msg := format('Octopus shipping isn''t available for this order (%s). It is set to Self ship: your courier collects from the Octopus warehouse and you pay product and processing only. Pay the order to confirm, or cancel it.', v_fallback);
  elsif v_addr_problem is not null and v_so.fulfilment_mode <> 'buyer_collects' then
    v_hold := 'address'; v_hold_msg := v_addr_problem;
  elsif v_so.total_cents is null then
    v_hold := 'duty_unknown'; v_hold_msg := 'Duties for this country are not known yet, so the order can''t be charged.';
  elsif public.ds_order_stock_short(v_so.id) then
    v_hold := 'stock_shortage'; v_hold_msg := 'Not enough stock for this order right now. It is not charged.';
  end if;
  if v_hold is not null then
    perform public.ds_order_set_hold(v_so.id, v_hold, v_hold_msg);
  else
    v_pay := public.ds_order_try_auto(v_so.id);
  end if;
  select * into v_so from public.store_orders where id = v_so.id;
  perform write_audit('ds_order.received', 'store_orders', v_so.id::text,
    jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'order_number', v_so.order_number,
                       'other_items', v_other, 'hold', v_hold, 'charged', coalesce((v_pay ->> 'ok')::boolean, false), 'test', coalesce(p_test, false)));
  return jsonb_build_object('ok', true, 'duplicate', false, 'store_order_id', v_so.id, 'order_number', v_so.order_number,
    'other_items', v_other, 'hold_code', v_hold, 'total_cents', v_so.total_cents, 'payment_state', v_so.payment_state,
    'merchant_status', v_so.merchant_status, 'payment', v_pay);
end
$function$;

CREATE OR REPLACE FUNCTION public.ds_order_octopus_quote(p_so uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  v_lines jsonb;
  v_q jsonb;
begin
  select * into so from public.store_orders where id = p_so;
  if so.id is null then return jsonb_build_object('available', false, 'reason', 'order not found'); end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('variant_id', i.variant_id, 'qty', i.qty, 'buyer_paid_cents', i.declared_usd_cents))
                            order by i.created_at, i.id), '[]'::jsonb)
    into v_lines from public.store_order_items i where i.store_order_id = so.id;
  v_q := public.get_dropship_order_quote(v_lines, so.destination_country, public.ds_default_method(so.org_id),
                                         public.ds_duty_mode(so.org_id, so.destination_country), 'USD', null, 'order');
  if not coalesce((v_q ->> 'ok')::boolean, false) then
    return jsonb_build_object('available', false, 'code', v_q ->> 'code', 'reason', coalesce(v_q ->> 'message', 'it can''t be priced'));
  end if;
  if v_q ->> 'incoterm' = 'DDP' and v_q ->> 'duties_status' = 'not_known_yet' then
    return jsonb_build_object('available', false, 'code', 'DUTY_NOT_SET', 'reason', 'duties for this country are not set yet');
  end if;
  return jsonb_build_object('available', true, 'quote', v_q);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_order_set_fulfilment(p_so uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  so public.store_orders;
  c public.ds_collections;
  v_bad text[];
  v_sub bigint;
  v_vat record;
  v_entity uuid := public.current_legal_entity_id(now());
  v_wh text;
  x public.dropship_order_intake;
  v_q jsonb;
begin
  if p_mode is null or p_mode not in ('octopus_ships', 'buyer_collects') then raise exception 'INVALID_INPUT: Choose how the order is delivered.'; end if;
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if not (public.is_staff() and not public.distributor_restricted() and public.in_division(division_id_of('DS'))) then
    v_org := public.ds_org_read();
    if so.org_id is distinct from v_org then raise exception 'NOT_FOUND: This order was not found.'; end if;
    perform public.ds_feature_guard('orders');
  end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SELF_COLLECT_NOT_FOR_SAMPLES: Samples are shipped by Octopus.'; end if;
  if so.payment_state <> 'unpaid' then raise exception 'DELIVERY_LOCKED: The delivery choice is fixed once the order is paid.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  if so.fulfilment_mode = p_mode then
    -- 304: choosing Self ship on an order that arrived as Self ship (Octopus shipping could not be priced) confirms it
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    if p_mode = 'buyer_collects' and x.hold_code = 'delivery_choice' then
      perform public.ds_order_set_hold(so.id, null, 'You confirmed Self ship: your courier collects from the Octopus warehouse.');
      perform write_audit('ds_order.self_ship_confirmed', 'store_orders', so.id::text, jsonb_build_object('order_number', so.order_number));
      return jsonb_build_object('ok', true, 'unchanged', true, 'confirmed', true, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents);
    end if;
    return jsonb_build_object('ok', true, 'unchanged', true, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents);
  end if;

  if p_mode = 'buyer_collects' then
    v_bad := public.ds_order_collect_blockers(so.id);
    if cardinality(v_bad) > 0 then
      return jsonb_build_object('ok', false, 'code', 'SELF_COLLECT_INELIGIBLE', 'items', to_jsonb(v_bad),
        'message', format('%s %s not stocked in our warehouse for collection, so this order can only be shipped by Octopus.',
                          array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end));
    end if;
    v_sub := so.product_cents + so.processing_cents;
    select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
    v_wh := (public.ds_collection_point(null) ->> 'warehouse_code');
    insert into public.ds_collections (store_order_id, org_id, warehouse_code, status, ship_snapshot)
    values (so.id, so.org_id, v_wh, 'awaiting_payment', jsonb_build_object(
      'shipping_method', so.shipping_method, 'incoterm', so.incoterm, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
      'subtotal_cents', so.subtotal_cents, 'vat_rate_bp', so.vat_rate_bp, 'vat_cents', so.vat_cents, 'vat_label', so.vat_label,
      'total_cents', so.total_cents, 'shipping_rate_card_id', so.shipping_rate_card_id, 'duty_rate_version_id', so.duty_rate_version_id))
    on conflict (store_order_id) do update set status = 'awaiting_payment', ship_snapshot = excluded.ship_snapshot, warehouse_code = excluded.warehouse_code,
      ready_at = null, collection_date = null, carrier_name = null, carrier_ref = null, booked_at = null, booked_by = null, updated_at = now();
    update public.store_orders
       set fulfilment_mode = 'buyer_collects', incoterm = 'FCA', shipping_method = null, shipping_cents = null, duties_cents = null,
           shipping_rate_card_id = null, duty_rate_version_id = null,
           subtotal_cents = v_sub, vat_rate_bp = coalesce(v_vat.vat_rate_bp, 0), vat_cents = coalesce(v_vat.vat_cents, 0), vat_label = v_vat.vat_label,
           total_cents = v_vat.total_cents, updated_at = now()
     where id = so.id;
    -- duties do not apply to a collection order: an "unknown duty" hold no longer stands in the way
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    if x.hold_code = 'duty_unknown' then perform public.ds_order_set_hold(so.id, null, 'Buyer collects: duties are the buyer''s at destination.'); end if;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Buyer collects',
      format('Your carrier collects from the Octopus warehouse (FCA). You pay product and processing only: %s. Liability passes to your carrier at hand-over.',
             public.ds_order_usd(v_vat.total_cents)), v_vat.total_cents);
  else
    select * into c from public.ds_collections where store_order_id = so.id for update;
    if c.id is null then raise exception 'NO_SNAPSHOT: This order has no earlier shipping price to restore.'; end if;
    if not (c.ship_snapshot ? 'total_cents') then
      -- 304: the order arrived as Self ship, so there is no earlier Octopus price — price it now, and only if it can be priced
      v_q := public.ds_order_octopus_quote(so.id);
      if not coalesce((v_q ->> 'available')::boolean, false) then
        return jsonb_build_object('ok', false, 'code', 'OCTOPUS_SHIPPING_UNAVAILABLE',
          'message', format('Octopus shipping isn''t available for this order: %s. It stays Self ship.', coalesce(v_q ->> 'reason', 'it can''t be priced')));
      end if;
      v_q := v_q -> 'quote';
      select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, (v_q ->> 'total_cents')::bigint);
      update public.store_orders
         set fulfilment_mode = 'octopus_ships', incoterm = v_q ->> 'incoterm', shipping_method = v_q ->> 'shipping_method',
             billed_weight_g = (v_q ->> 'billed_weight_g')::int, product_cents = (v_q ->> 'product_cents')::bigint,
             processing_cents = (v_q ->> 'processing_cents')::bigint, shipping_cents = (v_q ->> 'shipping_cents')::bigint,
             duties_cents = (v_q ->> 'duties_cents')::bigint, shipping_rate_card_id = (v_q -> 'version_ids' ->> 'shipping_rate_card_id')::uuid,
             duty_rate_version_id = (v_q -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
             subtotal_cents = (v_q ->> 'total_cents')::bigint, vat_rate_bp = coalesce(v_vat.vat_rate_bp, 0), vat_cents = coalesce(v_vat.vat_cents, 0),
             vat_label = v_vat.vat_label, total_cents = v_vat.total_cents, updated_at = now()
       where id = so.id;
      delete from public.ds_collections where id = c.id;
      select * into x from public.dropship_order_intake where store_order_id = so.id;
      if x.hold_code = 'delivery_choice' then perform public.ds_order_set_hold(so.id, null, 'You chose Octopus shipping.'); end if;
      perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Octopus shipping', format('Octopus ships this order to the buyer: %s.', public.ds_order_usd(v_vat.total_cents)),
        v_vat.total_cents);
      select * into so from public.store_orders where id = so.id;
      perform write_audit('ds_order.fulfilment_set', 'store_orders', so.id::text,
        jsonb_build_object('order_number', so.order_number, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents, 'repriced', true));
      return jsonb_build_object('ok', true, 'fulfilment_mode', so.fulfilment_mode, 'incoterm', so.incoterm, 'product_cents', so.product_cents,
        'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
        'subtotal_cents', so.subtotal_cents, 'vat_cents', so.vat_cents, 'total_cents', so.total_cents);
    end if;
    update public.store_orders
       set fulfilment_mode = 'octopus_ships', incoterm = c.ship_snapshot ->> 'incoterm', shipping_method = c.ship_snapshot ->> 'shipping_method',
           shipping_cents = (c.ship_snapshot ->> 'shipping_cents')::bigint, duties_cents = (c.ship_snapshot ->> 'duties_cents')::bigint,
           shipping_rate_card_id = (c.ship_snapshot ->> 'shipping_rate_card_id')::uuid, duty_rate_version_id = (c.ship_snapshot ->> 'duty_rate_version_id')::uuid,
           subtotal_cents = (c.ship_snapshot ->> 'subtotal_cents')::bigint, vat_rate_bp = coalesce((c.ship_snapshot ->> 'vat_rate_bp')::int, 0),
           vat_cents = coalesce((c.ship_snapshot ->> 'vat_cents')::bigint, 0), vat_label = c.ship_snapshot ->> 'vat_label',
           total_cents = (c.ship_snapshot ->> 'total_cents')::bigint, updated_at = now()
     where id = so.id;
    delete from public.ds_collections where id = c.id;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Octopus ships', 'Octopus ships this order to the buyer again.',
      (c.ship_snapshot ->> 'total_cents')::bigint);
  end if;
  select * into so from public.store_orders where id = so.id;
  perform write_audit('ds_order.fulfilment_set', 'store_orders', so.id::text,
    jsonb_build_object('order_number', so.order_number, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents));
  return jsonb_build_object('ok', true, 'fulfilment_mode', so.fulfilment_mode, 'incoterm', so.incoterm, 'product_cents', so.product_cents,
    'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
    'subtotal_cents', so.subtotal_cents, 'vat_cents', so.vat_cents, 'total_cents', so.total_cents);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_orders_page()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := ds_org_read();
  st public.dropship_order_settings;
  v_status text;
  v_rows jsonb;
  v_credit boolean;
begin
  perform ds_feature_guard('orders');
  select * into st from public.dropship_order_settings where org_id = v_org;
  select status into v_status from public.company_services where org_id = v_org and service = 'dropship';
  select coalesce(credit_eligible, false) into v_credit from public.organizations where id = v_org;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.order_number desc), '[]'::jsonb) into v_rows from (
    select so.id, so.order_number, so.external_order_name, so.channel, so.kind, so.created_at, so.destination_country, so.incoterm, so.shipping_method,
           so.total_cents, so.product_cents, so.processing_cents, so.shipping_cents, so.duties_cents, so.payment_state, so.merchant_status,
           so.cancelled_at, so.delivered_at, public.ds_order_buyer_short(so.buyer_name) as buyer,
           (select coalesce(jsonb_agg(jsonb_build_object('title', i.title_snapshot, 'variant', i.variant_label, 'qty', i.qty, 'model_no', i.model_no) order by i.created_at, i.id), '[]'::jsonb)
              from public.store_order_items i where i.store_order_id = so.id) as items,
           coalesce(x.other_items_count, 0) as other_items, x.hold_code, x.hold_message, x.address_issue, x.payment_option, x.payment_due_at, x.expired_at,
           case when x.payment_due_at is not null and so.payment_state = 'unpaid' and so.cancelled_at is null
                then greatest(0, ceil(extract(epoch from (x.payment_due_at - now())) / 86400.0))::int end as days_left,
           x.cancel_state, x.cancel_message, x.problem_code, coalesce(x.refunded_cents, 0) as refunded_cents, x.last_charge_error, x.charged_at,
           coalesce(x.test_order, false) as test_order,
           d.number as invoice_number, d.due_at as invoice_due_at, d.status as invoice_status,
           eh.status as protection_status, eh.auto_release_at as protection_release_at,
           coalesce((select w.tracking_token from public.wh_orders w where w.store_order_id = so.id and w.tracking_token is not null limit 1),
                    (select sh.tracking_token from public.shipments sh where sh.store_order_id = so.id and sh.tracking_token is not null order by sh.created_at desc limit 1)) as track_token,
           so.shipping_address as address
      from public.store_orders so
      left join public.dropship_order_intake x on x.store_order_id = so.id
      left join public.documents d on d.id = coalesce(x.invoice_id, (select e2.invoice_id from public.escrow_holds e2 where e2.id = so.escrow_hold_id))
      left join public.escrow_holds eh on eh.id = so.escrow_hold_id
     where so.org_id = v_org
     order by so.created_at desc
     limit 200) r;
  return jsonb_build_object(
    'dropship_status', coalesce(v_status, 'off'),
    'wallet', jsonb_build_object('available_cents', wallet_balance(v_org, 'USD'), 'held_cents', public.ds_order_held_cents(v_org)),
    'settings', jsonb_build_object('payment_mode', coalesce(st.payment_mode, 'wallet'), 'auto_pay', coalesce(st.auto_pay, true), 'saved', st.org_id is not null),
    'pay_later', case when v_credit then public.ds_order_pay_later_ok(v_org) end,
    'expiry_days', public.ds_order_expiry_days(),
    'store_connected', exists (select 1 from public.store_connections c where c.org_id = v_org and c.status = 'active'),
    'rows', v_rows);
end $function$;

CREATE OR REPLACE FUNCTION public.ds_reports_page(p_from timestamp with time zone, p_to timestamp with time zone, p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
  v_to timestamptz := coalesce(p_to, now());
  v_from timestamptz := coalesce(p_from, coalesce(p_to, now()) - interval '30 days');
  v_country text := nullif(upper(btrim(coalesce(p_country, ''))), '');
  v_len interval;
  v_cur jsonb;
  v_prev jsonb;
  v_week0 timestamptz := date_trunc('week', now()) - interval '11 weeks';
begin
  perform ds_feature_guard('reports');
  v_org := ds_org_read();
  if v_from >= v_to then raise exception 'INVALID_INPUT: The start date must be before the end date.'; end if;
  if v_to - v_from > interval '400 days' then raise exception 'INVALID_INPUT: Choose a period of up to 400 days.'; end if;
  if v_country is not null and v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_INPUT: Unknown country.'; end if;
  v_len := v_to - v_from;
  v_cur := ds12_period_summary(v_org, v_from, v_to, v_country);
  v_prev := ds12_period_summary(v_org, v_from - v_len, v_from, v_country);
  return jsonb_build_object(
    'from', v_from, 'to', v_to, 'country', v_country,
    'current', v_cur, 'previous', v_prev,
    'delivery_route', (select jsonb_build_object('country', r.country, 'method', r.shipping_method)
                         from public.ds_report_orders(v_org, v_from, v_to, v_country) r where r.delivery_days is not null
                        group by r.country, r.shipping_method order by count(*) desc, r.country limit 1),
    'countries', coalesce((select jsonb_agg(distinct so.destination_country) from public.store_orders so where so.org_id = v_org and so.destination_country is not null), '[]'::jsonb),
    'stores', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'shop_domain', c.shop_domain) order by c.shop_domain) from public.store_connections c where c.org_id = v_org and c.status <> 'disconnected'), '[]'::jsonb),
    'weeks', (select jsonb_agg(jsonb_build_object('week_start', w.ws, 'profit_cents', coalesce(t.p, 0), 'orders', coalesce(t.n, 0)) order by w.ws)
                from generate_series(v_week0, date_trunc('week', now()), interval '1 week') w(ws)
                left join (select date_trunc('week', r.created_at) wk, sum(r.profit_cents)::bigint p, count(*)::int n
                             from public.ds_report_orders(v_org, v_week0, now() + interval '1 second', v_country) r group by 1) t on t.wk = w.ws),
    'top_products', coalesce((select jsonb_agg(tp order by tp.sales_cents desc nulls last, tp.units desc) from (
        select i.product_id, max(i.title_snapshot) as title, min(split_part(i.model_no, '-', 1) || '-' || split_part(i.model_no, '-', 2)) as model_no,
               sum(i.qty) filter (where not r.full_refund)::int as units,
               sum(case when r.full_refund then 0
                        when i.buyer_unit_price_cents is null or (r.buyer_currency <> 'USD' and r.fx_rate_to_usd is null) then null
                        else round(i.buyer_unit_price_cents * i.qty * coalesce(r.fx_rate_to_usd, 1)) end)::bigint as sales_cents,
               sum(case when r.full_refund then 0
                        else coalesce(i.line_product_cents, 0)
                             + case when coalesce(r.product_cents, 0) > 0
                                    then round((r.processing_cents + r.shipping_cents + r.duties_cents + r.refunds_cents)::numeric * coalesce(i.line_product_cents, 0) / r.product_cents)
                                    else 0 end end)::bigint as costs_cents,
               count(distinct r.store_order_id) filter (where r.refunded)::int as refunds,
               round(avg(r.delivery_days), 1) as avg_delivery_days
          from public.ds_report_orders(v_org, v_from, v_to, v_country) r
          join public.store_order_items i on i.store_order_id = r.store_order_id
         group by i.product_id
         order by 4 desc nulls last limit 10) tp), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_self_ship_quote(p_lines jsonb, p_country text, p_mode text, p_is_staff boolean, p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_qty integer;
  v_total_qty integer := 0;
  v_unit bigint;
  v_product bigint := 0;
  v_processing bigint;
  v_bad text[] := '{}';
begin
  -- the processing fee applies to Self ship too (we pick and pack either way)
  select * into v_fv from public.fee_versions where status = 'active' limit 1;
  if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (not p_is_staff and (v_prod.status <> 'active' or not public.ds_product_visible(v_prod, p_org)
                               or not public.dropship_product_supplier_eligible(v_prod))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;
    -- collection is only ever at the Octopus warehouse: every item must be stocked there
    if v_prod.fulfilment_type is distinct from 'fast_ship' then
      v_bad := array_append(v_bad, v_prod.title);
      continue;
    end if;
    v_unit := public.ds_self_ship_unit_cents(v_prod, v_var, v_qty, p_country);
    if v_unit is null then
      return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', format('No product price set for %s', v_prod.title));
    end if;
    v_product := v_product + v_unit * v_qty;
    v_total_qty := v_total_qty + v_qty;
  end loop;
  if cardinality(v_bad) > 0 then
    return jsonb_build_object('ok', false, 'code', 'SELF_SHIP_UNAVAILABLE', 'items', to_jsonb(v_bad),
      'message', format('%s %s not stocked in our warehouse, so your courier can''t collect %s there; this order can only be shipped by Octopus.',
                        array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end,
                        case when cardinality(v_bad) = 1 then 'it' else 'them' end));
  end if;
  v_processing := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  return jsonb_build_object(
    'ok', true, 'option', 'self_ship', 'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA',
    'country', upper(btrim(coalesce(p_country, ''))), 'shipping_method', null, 'total_qty', v_total_qty, 'billed_weight_g', null,
    'product_cents', v_product, 'processing_cents', v_processing,
    'shipping_cents', 0, 'shipping_label', 'Customer''s own collection — your courier collects from the Octopus warehouse',
    'duties_cents', null, 'duties_status', 'not_applicable', 'duties_label', 'Not set by us — import duties and taxes are the buyer''s',
    'total_known_cents', v_product + v_processing, 'total_cents', v_product + v_processing,
    'collection_point', public.ds_collection_point(null),
    'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', v_fv.id, 'duty_rate_version_id', null));
end $function$;

CREATE OR REPLACE FUNCTION public.ds_self_ship_unit_cents(p_prod dropship_products, p_var dropship_variants, p_qty integer, p_country text)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when p_var.pool_kind = 'private' then 0::bigint
    else (select greatest(0::bigint, b.base + coalesce(p_var.price_adjust_cents, 0))
            from (select coalesce(
                    (select t.unit_price_cents from public.dropship_price_tiers t
                      where t.product_id = p_prod.id and t.min_qty <= greatest(coalesce(p_qty, 1), 1) order by t.min_qty desc limit 1),
                    p_prod.product_price_cents,
                    (select r.landed_price_cents - r.est_shipping_cents - r.est_duties_cents from public.dropship_routes r
                      where r.product_id = p_prod.id and r.is_active
                      order by (r.destination_country = upper(btrim(coalesce(p_country, '')))) desc,
                               r.landed_price_cents - r.est_shipping_cents - r.est_duties_cents asc
                      limit 1))::bigint as base) b
           where b.base is not null)
  end
$function$;

CREATE OR REPLACE FUNCTION public.ds_store_order_collect_on_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.shipping_cents is null and new.fulfilment_mode = 'octopus_ships' and coalesce(new.kind, 'store') <> 'sample' then
    new.fulfilment_mode := 'buyer_collects';
    new.incoterm := 'FCA';
    new.shipping_method := null;
    new.duties_cents := null;
    new.shipping_rate_card_id := null;
    new.duty_rate_version_id := null;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.ds_variant_landed(p_variant_id uuid, p_country text, p_method text, p_mode text, p_extra_cents bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_q jsonb;
  v_code text;
begin
  if p_country is null then
    return jsonb_build_object('ok', false, 'code', 'NO_MARKET', 'message', 'Choose your selling countries first.');
  end if;
  begin
    v_q := public.get_dropship_order_quote(jsonb_build_array(jsonb_build_object('variant_id', p_variant_id, 'qty', 1)),
                                           p_country, p_method, p_mode, 'USD', null, 'catalogue');
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'NOT_AVAILABLE', 'message', 'Prices are not available for your account right now.');
  end;
  if not coalesce((v_q ->> 'ok')::boolean, false) then
    v_code := coalesce(v_q ->> 'code', 'NO_QUOTE');
    return jsonb_build_object('ok', false, 'code', v_code, 'message', case v_code
      when 'NO_RATE_SET' then 'No shipping rate to this country with this method yet.'
      when 'NO_FEE_VERSION' then 'Processing fees are not set yet.'
      when 'WEIGHT_SIZE_MISSING' then 'Octopus is still measuring this product.'
      when 'RESTRICTED_ITEM' then 'This shipping method can''t carry this product.'
      when 'MARKET_NOT_ENABLED' then 'This country is not one of your selling countries.'
      when 'PRODUCT_NOT_AVAILABLE' then 'This product is not available right now.'
      else 'No price for this country yet.' end);
  end if;
  if v_q -> 'total_cents' is null or jsonb_typeof(v_q -> 'total_cents') = 'null' then
    return jsonb_build_object('ok', false, 'code', 'DUTY_UNKNOWN',
      'message', 'Duties to this country are not known yet. Choose "Buyer pays (DAP)" in Packing and shipping, or wait for Octopus to confirm them.');
  end if;
  return jsonb_build_object('ok', true,
    'landed_usd_cents', (v_q ->> 'total_cents')::bigint + coalesce(p_extra_cents, 0),
    'product_cents', (v_q ->> 'product_cents')::bigint, 'processing_cents', (v_q ->> 'processing_cents')::bigint,
    'shipping_cents', (v_q ->> 'shipping_cents')::bigint, 'duties_cents', (v_q ->> 'duties_cents')::bigint,
    'packaging_cents', coalesce(p_extra_cents, 0), 'incoterm', v_q ->> 'incoterm', 'country', v_q ->> 'country',
    'method', v_q ->> 'shipping_method', 'billed_weight_g', (v_q ->> 'billed_weight_g')::integer);
end $function$;

CREATE OR REPLACE FUNCTION public.freeze_dropship_rates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  raise exception 'DROPSHIP_RATES_FROZEN: dropship_rates is frozen; use shipping_rate_cards, fee_versions, and duty_rate_entries';
end $function$;

CREATE OR REPLACE FUNCTION public.generate_dropship_weekly_statement(p_org uuid, p_from timestamp with time zone DEFAULT (now() - '7 days'::interval), p_to timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(coalesce(p_to, now()));
  v_items jsonb := '[]'::jsonb;
  v_samples jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_unpaid bigint := 0;
  v_credits jsonb := '[]'::jsonb;
  v_credit_total bigint := 0;
  cn record;
  v_stmt_id uuid;
  v_stmt_no text;
  v_prev_amount bigint;
  v_prev_data jsonb;
  d record;
  s record;
begin
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or (is_staff() and can('finance', 'view'))) then
    raise exception 'FORBIDDEN';
  end if;

  for d in
    select id, number, order_id, subtotal_cents, vat_cents, vat_label, amount_cents, paid_cents, currency, status, due_at, created_at
      from public.documents
     where org_id = p_org and division_id = v_div and doc_type = 'commercial_invoice'
       and coalesce(status, '') not in ('void', 'cancelled') and created_at >= p_from and created_at <= p_to
     order by created_at asc, id asc
  loop
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'invoice_id', d.id, 'number', d.number, 'order_id', d.order_id,
      'subtotal_cents', d.subtotal_cents, 'vat_cents', coalesce(d.vat_cents, 0), 'vat_label', d.vat_label,
      'amount_cents', d.amount_cents, 'paid_cents', d.paid_cents, 'balance_cents', greatest(0, d.amount_cents - d.paid_cents),
      'currency', d.currency, 'status', d.status, 'due_at', d.due_at, 'issued_at', d.created_at
    ));
    v_total := v_total + coalesce(d.amount_cents, 0);
    v_unpaid := v_unpaid + greatest(0, coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0));
  end loop;

  for s in
    select so.id, so.order_number, so.destination_country::text as destination_country, so.shipping_method, so.incoterm,
           so.product_cents, so.processing_cents, so.shipping_cents, so.duties_cents,
           so.subtotal_cents, so.vat_cents, so.vat_label, so.total_cents, so.created_at,
           soi.model_no, soi.title_snapshot, soi.variant_label, coalesce(soi.qty, 1) as qty
      from public.store_orders so
      left join lateral (
        select i.model_no, i.title_snapshot, i.variant_label, i.qty
          from public.store_order_items i where i.store_order_id = so.id order by i.created_at asc limit 1
      ) soi on true
     where so.org_id = p_org and so.kind = 'sample' and so.payment_state = 'paid' and so.cancelled_at is null
       and so.created_at >= p_from and so.created_at <= p_to
     order by so.created_at asc, so.id asc
  loop
    v_samples := v_samples || jsonb_build_array(jsonb_build_object(
      'store_order_id', s.id, 'order_number', s.order_number, 'model_no', s.model_no, 'title', s.title_snapshot,
      'variant_label', s.variant_label, 'qty', s.qty, 'destination_country', s.destination_country,
      'shipping_method', s.shipping_method, 'incoterm', s.incoterm, 'product_cents', s.product_cents,
      'processing_cents', s.processing_cents, 'shipping_cents', s.shipping_cents, 'duties_cents', s.duties_cents,
      'subtotal_cents', s.subtotal_cents, 'vat_cents', coalesce(s.vat_cents, 0), 'vat_label', s.vat_label,
      'total_cents', s.total_cents, 'paid_cents', s.total_cents, 'paid_via', 'wallet', 'created_at', s.created_at
    ));
    v_total := v_total + coalesce(s.total_cents, 0);
  end loop;

  for cn in
    select c.id, c.number, c.subtotal_cents, c.vat_cents, c.amount_cents, c.currency, c.created_at, c.original_document_id, o.number as invoice_number
      from public.documents c left join public.documents o on o.id = c.original_document_id
     where c.org_id = p_org and c.division_id = v_div and c.doc_type = 'credit_note'
       and coalesce(c.status, '') not in ('void', 'cancelled') and c.created_at >= p_from and c.created_at <= p_to
     order by c.created_at asc, c.id asc
  loop
    v_credits := v_credits || jsonb_build_array(jsonb_build_object(
      'credit_note_id', cn.id, 'number', cn.number, 'invoice_number', cn.invoice_number,
      'original_document_id', cn.original_document_id,
      'subtotal_cents', cn.subtotal_cents, 'vat_cents', coalesce(cn.vat_cents, 0),
      'amount_cents', cn.amount_cents, 'currency', cn.currency, 'issued_at', cn.created_at
    ));
    v_credit_total := v_credit_total + coalesce(cn.amount_cents, 0);
  end loop;
  v_total := v_total - v_credit_total;

  v_stmt_no := 'STMT-DS-' || to_char(p_to at time zone 'UTC', 'YYYYMMDD') || '-' || substr(replace(p_org::text, '-', ''), 1, 6);

  select id, amount_cents, data into v_stmt_id, v_prev_amount, v_prev_data
    from public.documents where org_id = p_org and doc_type = 'statement' and number = v_stmt_no limit 1;

  if v_stmt_id is not null then
    if coalesce(v_prev_amount, -1) = v_total
       and coalesce((v_prev_data ->> 'invoice_count')::int, -1) = jsonb_array_length(v_items)
       and coalesce((v_prev_data ->> 'sample_count')::int, -1) = jsonb_array_length(v_samples)
       and coalesce((v_prev_data ->> 'credit_note_count')::int, 0) = jsonb_array_length(v_credits) then
      return jsonb_build_object(
        'statement_id', v_stmt_id, 'number', v_stmt_no, 'legal_entity_id', v_entity,
        'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
        'total_cents', v_total, 'unpaid_cents', v_unpaid, 'repeated', true
      );
    end if;

    update public.documents
       set legal_entity_id = coalesce(legal_entity_id, v_entity),
           amount_cents = v_total,
           paid_cents = greatest(0, v_total - v_unpaid),
           status = case when v_unpaid = 0 then 'paid' else 'awaiting_payment' end,
           data = coalesce(v_prev_data, '{}'::jsonb) || jsonb_build_object(
             'service', 'dropship', 'period_from', p_from, 'period_to', p_to,
             'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
             'total_cents', v_total, 'paid_cents', greatest(0, v_total - v_unpaid), 'unpaid_cents', v_unpaid,
             'invoices', v_items, 'sample_orders', v_samples,
             'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total, 'credit_notes', v_credits
           )
     where id = v_stmt_id;
    delete from public.invoice_lines where document_id = v_stmt_id;
  else
    insert into public.documents (org_id, division_id, legal_entity_id, doc_type, number, amount_cents, paid_cents, currency, status, data)
    values (
      p_org, v_div, v_entity, 'statement', v_stmt_no, v_total, greatest(0, v_total - v_unpaid), 'USD',
      case when v_unpaid = 0 then 'paid' else 'awaiting_payment' end,
      jsonb_build_object(
        'service', 'dropship', 'period_from', p_from, 'period_to', p_to,
        'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
        'total_cents', v_total, 'paid_cents', greatest(0, v_total - v_unpaid), 'unpaid_cents', v_unpaid,
        'invoices', v_items, 'sample_orders', v_samples,
        'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total, 'credit_notes', v_credits
      )
    )
    returning id into v_stmt_id;
  end if;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         'Dropship shipment invoice ' || (inv ->> 'number') || ' (' || coalesce(inv ->> 'status', 'issued') || ')',
         1, coalesce((inv ->> 'amount_cents')::bigint, 0), coalesce((inv ->> 'amount_cents')::bigint, 0), 'document', inv ->> 'invoice_id'
    from jsonb_array_elements(v_items) inv;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         btrim(
           'Sample order ' || (smp ->> 'order_number')
           || case when coalesce(smp ->> 'model_no', '') <> '' then ' · ' || (smp ->> 'model_no') else '' end
           || case when coalesce(smp ->> 'title', '') <> '' then ' ' || (smp ->> 'title') else '' end
           || case when coalesce(smp ->> 'variant_label', '') <> '' then ' (' || (smp ->> 'variant_label') || ')' else '' end
           || ' · ' || coalesce(smp ->> 'destination_country', '') || ' ' || coalesce(smp ->> 'incoterm', 'DDP')
           || case when coalesce((smp ->> 'vat_cents')::bigint, 0) > 0 then ' · incl. UAE VAT' else '' end
           || ' (Paid via Wallet)'
         ),
         greatest(1, coalesce((smp ->> 'qty')::numeric, 1)),
         case when greatest(1, coalesce((smp ->> 'qty')::int, 1)) > 0
           then round(coalesce((smp ->> 'total_cents')::numeric, 0) / greatest(1, coalesce((smp ->> 'qty')::numeric, 1)))::bigint
           else coalesce((smp ->> 'total_cents')::bigint, 0) end,
         coalesce((smp ->> 'total_cents')::bigint, 0), 'store_order', smp ->> 'store_order_id'
    from jsonb_array_elements(v_samples) smp;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         'Credit note ' || (c ->> 'number') || coalesce(' (for invoice ' || (c ->> 'invoice_number') || ')', ''),
         1, - coalesce((c ->> 'amount_cents')::bigint, 0), - coalesce((c ->> 'amount_cents')::bigint, 0), 'document', c ->> 'credit_note_id'
    from jsonb_array_elements(v_credits) c;

  return jsonb_build_object(
    'statement_id', v_stmt_id, 'number', v_stmt_no, 'legal_entity_id', v_entity,
    'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
    'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total,
    'total_cents', v_total, 'unpaid_cents', v_unpaid
  );
end $function$;

CREATE OR REPLACE FUNCTION public.get_dropship_catalogue(p_country text, p_search text DEFAULT NULL::text, p_category text DEFAULT NULL::text, p_page integer DEFAULT 1)
 RETURNS TABLE(product_id uuid, model_no text, title text, description text, category text, images text[], specs jsonb, weight_g integer, dimensions_cm jsonb, min_order_qty integer, fulfilment_type text, only_for_you boolean, only_for_you_count bigint, sourced_rfq_code text, has_battery boolean, restricted_flags jsonb, stock_status text, variants jsonb, routes jsonb, total_count bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid := dropship_merchant_org();
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_q text := nullif(lower(btrim(coalesce(p_search, ''))), '');
  v_cat text := nullif(btrim(coalesce(p_category, '')), '');
  v_page integer := greatest(1, coalesce(p_page, 1));
  v_limit integer := 48;
  v_offset integer := (v_page - 1) * 48;
  v_only_cnt bigint := 0;
  v_rate jsonb;
begin
  if v_uid is null or v_org is null then
    raise exception 'DROPSHIP_NOT_ENABLED';
  end if;

  v_rate := auth_rate_hit('dropship-cat:' || v_uid::text, 120, 60);
  if not coalesce((v_rate ->> 'allowed')::boolean, true) then
    raise exception 'RATE_LIMITED: Too many catalogue requests. Please wait a moment and try again.';
  end if;

  if v_country is null or v_country !~ '^[A-Z]{2}$' then
    return;
  end if;
  if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
    return;
  end if;

  select count(*)
    into v_only_cnt
    from public.dropship_products p
   where p.status = 'active'
     and p.visible_to_org_id = v_org
     and public.dropship_product_supplier_eligible(p)
     and exists (
       select 1 from public.dropship_routes r
        where r.product_id = p.id
          and r.destination_country = v_country
          and r.is_active
     );

  return query
    with eligible as (
      select p.id,
             p.model_no,
             p.title,
             p.description,
             p.category,
             p.images,
             p.specs,
             p.weight_g,
             p.dimensions_cm,
             p.min_order_qty,
             p.fulfilment_type,
             (p.visible_to_org_id = v_org) as is_only_for_you,
             (select rf.code from public.rfqs rf where rf.id = p.sourced_from_rfq_id) as rfq_code,
             p.created_at,
             pv.id as primary_variant_id,
             coalesce(im.has_battery, false) as im_battery,
             jsonb_build_object(
               'battery', coalesce(im.has_battery, false),
               'liquid', coalesce(im.has_liquid, false),
               'magnet', coalesce(im.has_magnet, false),
               'powder', coalesce(im.has_powder, false),
               'fragile', coalesce(im.is_fragile, false)
             ) as im_flags,
             (
               select coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'id', v.id,
                     'model_no', v.model_no,
                     'options', v.options,
                     'price_adjust_cents', v.price_adjust_cents,
                     'stock_status', (
                       select case
                         when p.fulfilment_type = 'extended_catalog'
                              and not coalesce((st ->> 'stock_tracked')::boolean, false)
                         then 'extended'
                         else coalesce(st ->> 'stock_status', 'in_stock')
                       end
                       from (select public.get_dropship_variant_stock(v.id) as st) s
                     )
                   ) order by v.sort, v.model_no
                 ),
                 '[]'::jsonb
               )
               from public.dropship_variants v
              where v.product_id = p.id
             ) as variants_json,
             (
               select jsonb_agg(
                 (
                   select jsonb_build_object(
                     'destination_country', r.destination_country,
                     'shipping_method', r.shipping_method,
                     'incoterm', r.incoterm,
                     'product_cents', (qt ->> 'product_cents')::bigint,
                     'processing_cents', (qt ->> 'processing_cents')::bigint,
                     'shipping_cents', (qt ->> 'shipping_cents')::bigint,
                     'duties_cents', (qt ->> 'duties_cents')::bigint,
                     'duties_status', coalesce(qt ->> 'duties_status', 'estimate'),
                     'duties_label', qt ->> 'duties_label',
                     'landed_price_cents', coalesce((qt ->> 'total_cents')::bigint, r.landed_price_cents),
                     'billed_weight_g', (qt ->> 'billed_weight_g')::int,
                     'est_days_min', coalesce((qt ->> 'days_min')::int, r.est_days_min),
                     'est_days_max', coalesce((qt ->> 'days_max')::int, r.est_days_max)
                   )
                   from (
                     select case
                       when pv.id is not null
                       then public.get_dropship_quote(pv.id, r.destination_country, r.shipping_method, 1, r.incoterm)
                       else '{}'::jsonb
                     end as qt
                   ) q
                 ) order by r.est_days_min, r.landed_price_cents, r.shipping_method
               )
               from public.dropship_routes r
              where r.product_id = p.id
                and r.destination_country = v_country
                and r.is_active
             ) as routes_json
        from public.dropship_products p
        left join lateral (
          select v.id, v.item_id
            from public.dropship_variants v
           where v.product_id = p.id
           order by v.sort asc, v.model_no asc
           limit 1
        ) pv on true
        left join public.item_master im on im.id = pv.item_id
       where p.status = 'active'
         and (p.visible_to_org_id is null or p.visible_to_org_id = v_org)
         and public.dropship_product_supplier_eligible(p)
         and exists (
           select 1 from public.dropship_routes r
            where r.product_id = p.id
              and r.destination_country = v_country
              and r.is_active
         )
         and (
           v_q is null
           or lower(p.title) like '%' || v_q || '%'
           or lower(coalesce(p.description, '')) like '%' || v_q || '%'
           or lower(coalesce(p.category, '')) like '%' || v_q || '%'
           or lower(p.model_no) like '%' || v_q || '%'
         )
         and (v_cat is null or lower(coalesce(p.category, '')) = lower(v_cat))
    )
    select e.id as product_id,
           e.model_no,
           e.title,
           e.description,
           e.category,
           e.images,
           e.specs,
           e.weight_g,
           e.dimensions_cm,
           e.min_order_qty,
           e.fulfilment_type,
           e.is_only_for_you as only_for_you,
           v_only_cnt as only_for_you_count,
           e.rfq_code as sourced_rfq_code,
           e.im_battery as has_battery,
           e.im_flags as restricted_flags,
           case
             when exists (select 1 from jsonb_array_elements(e.variants_json) x where x ->> 'stock_status' = 'in_stock') then 'in_stock'
             when exists (select 1 from jsonb_array_elements(e.variants_json) x where x ->> 'stock_status' = 'extended') then 'extended'
             when exists (select 1 from jsonb_array_elements(e.variants_json) x where x ->> 'stock_status' = 'low') then 'low'
             else 'out'
           end as stock_status,
           e.variants_json as variants,
           e.routes_json as routes,
           count(*) over() as total_count
      from eligible e
     order by e.is_only_for_you desc, e.created_at desc, e.id
     limit v_limit offset v_offset;
end $function$;

CREATE OR REPLACE FUNCTION public.get_dropship_order_quote(p_lines jsonb, p_country text, p_method text, p_incoterm text DEFAULT 'DDP'::text, p_buyer_currency text DEFAULT 'USD'::text, p_fx_rate_to_usd numeric DEFAULT NULL::numeric, p_quote_mode text DEFAULT 'order'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted());
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_buyer_currency text := upper(btrim(coalesce(p_buyer_currency, 'USD')));
  v_quote_mode text := lower(btrim(coalesce(p_quote_mode, 'order')));
  v_fx numeric;
  v_rc public.shipping_rate_cards;
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_im public.item_master;
  v_route public.dropship_routes;
  v_qty integer;
  v_total_qty integer := 0;
  v_sum_actual_weight_g bigint := 0;
  v_sum_box_volume_cm3 numeric := 0;
  v_combined_vol_g bigint := 0;
  v_raw_parcel_weight_g bigint := 0;
  v_billed_weight_g integer;
  v_tier_cents bigint;
  v_unit_prod_cents bigint;
  v_line_prod_cents bigint;
  v_product_cents bigint := 0;
  v_line_buyer_minor bigint;
  v_line_declared_usd_cents bigint;
  v_declared_value_usd_cents bigint := 0;
  v_all_buyer_prices_supplied boolean := true;
  v_duty_lines jsonb := '[]'::jsonb;
  v_dl_elem jsonb;
  v_elem_decl bigint;
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_duty_lookup jsonb;
  v_duty_ver_id uuid := null;
  v_duties_known boolean := true;
  v_duties_cents bigint := 0;
  v_duties_status text;
  v_duty_bp integer;
  v_tax_bp integer;
  v_de_min integer;
  v_de_min_applies text;
  -- DS16
  v_rule jsonb;
  v_ddp_forced boolean := false;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  -- C0: the declared value is only ever what the buyer paid; estimates use a separate duty basis
  v_basis_cents bigint;
  v_basis_total bigint := 0;
  v_buyer_price_missing boolean := false;
begin
  if not v_is_staff then
    v_org := dropship_merchant_org();
    if v_uid is null or v_org is null then
      raise exception 'DROPSHIP_NOT_ENABLED';
    end if;
    if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
      return jsonb_build_object('ok', false, 'code', 'MARKET_NOT_ENABLED', 'message', 'Destination country is not in your selling countries');
    end if;
  end if;

  if v_country !~ '^[A-Z]{2}$'
     or v_method not in ('economy', 'standard', 'express', 'self_ship')   -- 304: 'self_ship' is a quote option only, never a route or rate-card method
     or (v_method <> 'self_ship' and v_incoterm not in ('DDP', 'DAP'))
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
  end if;

  -- DS16 (owner 26 Nov): countries sold duties-paid only (US) are always quoted DDP
  v_rule := public.ds16_country_rule(v_country);
  if v_rule ->> 'incoterm' = 'DDP' and v_incoterm = 'DAP' then
    v_incoterm := 'DDP';
    v_ddp_forced := true;
  end if;

  if v_buyer_currency <> 'USD' and (p_fx_rate_to_usd is null or p_fx_rate_to_usd <= 0) then
    return jsonb_build_object('ok', false, 'code', 'FX_RATE_REQUIRED', 'message', 'Locked FX rate to USD is required when buyer currency is not USD');
  end if;
  if p_fx_rate_to_usd is not null and p_fx_rate_to_usd <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_FX_RATE', 'message', 'FX rate to USD must be > 0');
  end if;
  v_fx := case
    when v_buyer_currency = 'USD' then coalesce(p_fx_rate_to_usd, 1.0)
    else p_fx_rate_to_usd
  end;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_LINES', 'message', 'At least one order line is required');
  end if;

  -- 304: Self ship — the customer's own courier collects from the Octopus warehouse. No rate card, no duty, no carrier, no
  -- restricted-goods or max-weight check; shipping is zero (the customer's own collection, not free shipping). The processing
  -- fee still applies (we pick and pack either way), so NO_FEE_VERSION still refuses it.
  if v_method = 'self_ship' then
    return public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
  end if;

  select *
    into v_rc
    from public.shipping_rate_cards rc
   where rc.active
     and rc.country = v_country
     and rc.method = v_method
   order by rc.base_cents asc, rc.created_at desc
   limit 1;

  if v_rc.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set');
  end if;

  select *
    into v_fv
    from public.fee_versions
   where status = 'active'
   limit 1;

  if v_fv.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1');
    end if;

    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then
      return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found');
    end if;

    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (
         not v_is_staff
         and (
           v_prod.status <> 'active'
           or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
           or not public.dropship_product_supplier_eligible(v_prod)
         )
       ) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;

    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'WEIGHT_SIZE_MISSING',
        'needs_data', true,
        'message', 'Weight/size missing'
      );
    end if;

    if (v_im.has_battery and not v_rc.allows_battery)
       or (v_im.has_liquid and not v_rc.allows_liquid)
       or (v_im.has_magnet and not v_rc.allows_magnet)
       or (v_im.has_powder and not v_rc.allows_powder) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;

    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    v_tier_cents := null;
    select t.unit_price_cents
      into v_tier_cents
      from public.dropship_price_tiers t
     where t.product_id = v_prod.id
       and t.min_qty <= v_qty
     order by t.min_qty desc
     limit 1;

    if v_tier_cents is not null then
      v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then
      v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id
         and r.destination_country = v_country
         and r.shipping_method = v_method
         and r.is_active
       limit 1;
      if v_route.id is null then
        return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination');
      end if;
      v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    -- 298: a private-pool variant sells stock the merchant already owns — no product charge
    if v_var.pool_kind = 'private' then
      v_unit_prod_cents := 0;
    end if;

    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      -- C0: a catalogue quote is an ESTIMATE with no declared value (the product price is the merchant's cost, never a customs value)
      v_all_buyer_prices_supplied := false;
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    else
      -- C0: no buyer price → no declared value (never the cost price); create_dropship_store_order refuses such a line
      v_all_buyer_prices_supplied := false;
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;

    -- the duty ESTIMATE basis: what the buyer paid when known, otherwise the product price (estimate only, never declared)
    v_basis_cents := coalesce(v_line_declared_usd_cents, v_line_prod_cents);
    v_basis_total := v_basis_total + v_basis_cents;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    v_duty_lines := v_duty_lines || jsonb_build_array(
      jsonb_build_object('hs_code', v_im.hs_code, 'declared_usd_cents', v_basis_cents)
    );
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
  if v_billed_weight_g > v_rc.max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  v_processing_cents := v_fv.pick_pack_first_cents
    + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents)
    + v_fv.packaging_cents;

  v_shipping_cents := v_rc.base_cents
    + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
  -- EA-1: carrier fuel surcharge on the shipping line (0 unless the rate card sets one)
  v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
  -- DS16: rate cards are carrier cost; the merchant's shipping line = cost × (1 + dropship.shipping_markup_pct), integer cents, half-up
  v_ship_cost_cents := v_shipping_cents;
  v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

  -- 305: duty is never Octopus money. A rate card holds the carrier's (DDP) price, so a separately computed duty was charged on
  -- top of it — twice. No duty amount, no duty line; the carrier (or the buyer, DAP) handles duty. HS codes still matter: the
  -- carrier declares from them. (duty_rate_versions / duty_rate_entries / lookup_duty_rate are kept, not read here.)
  v_duties_known := true;
  v_duties_cents := null;
  v_duties_status := case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end;

  return jsonb_build_object(
    'ok', true,
    'option', 'octopus_shipping',
    'fulfilment_mode', 'octopus_ships',
    'country', v_country,
    'shipping_method', v_method,
    'incoterm', v_incoterm,
    'ddp_only', v_ddp_forced or coalesce(v_rule ->> 'incoterm' = 'DDP', false),
    'total_qty', v_total_qty,
    'actual_weight_g', v_sum_actual_weight_g,
    'volumetric_weight_g', v_combined_vol_g,
    'billed_weight_g', v_billed_weight_g,
    'days_min', v_rc.days_min,
    'days_max', v_rc.days_max,
    'product_cents', v_product_cents,
    'processing_cents', v_processing_cents,
    'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
    -- remote-area fee depends on the buyer postcode (Release 3): only say it may apply, never guess an amount
    'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'duty_estimate_basis_usd_cents', v_basis_total,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duty_basis', case
      when v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then 'product_price'
      else 'buyer_paid_price_usd'
    end,
    'duties_cents', v_duties_cents,
    'duties_status', v_duties_status,
    'duties_label', case
      when v_incoterm = 'DAP' then 'Duties paid by buyer'
      else 'Duty handled by the carrier — not charged by Octopus'
    end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents + coalesce(v_duties_cents, 0),
    'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'version_ids', jsonb_build_object(
      'shipping_rate_card_id', v_rc.id,
      'fee_version_id', v_fv.id,
      'duty_rate_version_id', v_duty_ver_id
    )
  ) || case when v_is_staff
            -- staff only: the carrier cost behind the merchant's shipping line (merchants never see cost or markup)
            then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct)
            else '{}'::jsonb end;
end $function$;

CREATE OR REPLACE FUNCTION public.get_dropship_product(p_product_id uuid, p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid := dropship_merchant_org();
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_prod public.dropship_products;
  v_primary_var public.dropship_variants;
  v_im public.item_master;
  v_rate jsonb;
  v_vars jsonb;
  v_prod_stock text;
  v_res jsonb;
begin
  if v_uid is null or v_org is null then
    raise exception 'DROPSHIP_NOT_ENABLED';
  end if;
  if p_product_id is null then
    return null;
  end if;

  v_rate := auth_rate_hit('dropship-cat:' || v_uid::text, 120, 60);
  if not coalesce((v_rate ->> 'allowed')::boolean, true) then
    raise exception 'RATE_LIMITED: Too many catalogue requests. Please wait a moment and try again.';
  end if;

  if v_country is null or v_country !~ '^[A-Z]{2}$' then
    return null;
  end if;
  if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
    return null;
  end if;

  select *
    into v_prod
    from public.dropship_products p
   where p.id = p_product_id
     and p.status = 'active'
     and (p.visible_to_org_id is null or p.visible_to_org_id = v_org)
     and public.dropship_product_supplier_eligible(p)
     and exists (
       select 1 from public.dropship_routes r
        where r.product_id = p.id and r.destination_country = v_country and r.is_active
     );

  if v_prod.id is null then
    return null;
  end if;

  select *
    into v_primary_var
    from public.dropship_variants v
   where v.product_id = p_product_id
   order by v.sort asc, v.model_no asc
   limit 1;

  if v_primary_var.item_id is not null then
    select * into v_im from public.item_master where id = v_primary_var.item_id;
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', v.id,
               'model_no', v.model_no,
               'options', v.options,
               'price_adjust_cents', v.price_adjust_cents,
               'stock_status', (
                 select case
                   when v_prod.fulfilment_type = 'extended_catalog'
                        and not coalesce((st ->> 'stock_tracked')::boolean, false)
                   then 'extended'
                   else coalesce(st ->> 'stock_status', 'in_stock')
                 end
                 from (select public.get_dropship_variant_stock(v.id) as st) s
               )
             ) order by v.sort, v.model_no
           ),
           '[]'::jsonb
         )
    into v_vars
    from public.dropship_variants v
   where v.product_id = p_product_id;

  v_prod_stock := case
    when exists (select 1 from jsonb_array_elements(v_vars) x where x ->> 'stock_status' = 'in_stock') then 'in_stock'
    when exists (select 1 from jsonb_array_elements(v_vars) x where x ->> 'stock_status' = 'extended') then 'extended'
    when exists (select 1 from jsonb_array_elements(v_vars) x where x ->> 'stock_status' = 'low') then 'low'
    else 'out'
  end;

  v_res := jsonb_build_object(
    'product_id', v_prod.id,
    'model_no', v_prod.model_no,
    'title', v_prod.title,
    'description', v_prod.description,
    'category', v_prod.category,
    'images', to_jsonb(v_prod.images),
    'specs', v_prod.specs,
    'weight_g', coalesce(v_im.weight_g, v_prod.weight_g),
    'dimensions_cm', case
      when v_im.box_l_cm is not null and v_im.box_w_cm is not null and v_im.box_h_cm is not null
      then jsonb_build_object('l', v_im.box_l_cm, 'w', v_im.box_w_cm, 'h', v_im.box_h_cm)
      else v_prod.dimensions_cm
    end,
    'min_order_qty', v_prod.min_order_qty,
    'fulfilment_type', v_prod.fulfilment_type,
    'only_for_you', (v_prod.visible_to_org_id = v_org),
    'sourced_rfq_code', (select rf.code from public.rfqs rf where rf.id = v_prod.sourced_from_rfq_id),
    'stock_status', v_prod_stock,
    'shipping_customs', jsonb_build_object(
      'weight_g', coalesce(v_im.weight_g, v_prod.weight_g),
      'box_l_cm', v_im.box_l_cm,
      'box_w_cm', v_im.box_w_cm,
      'box_h_cm', v_im.box_h_cm,
      'billed_weight_g', case when v_im.id is not null then public.calc_billed_weight_g(v_im.id) else null end,
      'hs_code', v_im.hs_code,
      'hs_verified', coalesce(v_im.hs_verified, false),
      'origin_country', coalesce(btrim(v_im.origin_country::text), btrim(v_prod.origin_country::text)),
      'has_battery', coalesce(v_im.has_battery, false),
      'has_liquid', coalesce(v_im.has_liquid, false),
      'has_magnet', coalesce(v_im.has_magnet, false),
      'has_powder', coalesce(v_im.has_powder, false),
      'is_fragile', coalesce(v_im.is_fragile, false)
    ),
    'variants', v_vars,
    'price_tiers', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'min_qty', t.min_qty,
          'unit_price_cents', t.unit_price_cents
        ) order by t.min_qty asc
      )
      from public.dropship_price_tiers t
     where t.product_id = v_prod.id
    ), '[]'::jsonb),
    'routes', coalesce((
      select jsonb_agg(
        (
          select jsonb_build_object(
            'destination_country', r.destination_country,
            'shipping_method', r.shipping_method,
            'incoterm', r.incoterm,
            'product_cents', (qt ->> 'product_cents')::bigint,
            'processing_cents', (qt ->> 'processing_cents')::bigint,
            'shipping_cents', (qt ->> 'shipping_cents')::bigint,
            'duties_cents', (qt ->> 'duties_cents')::bigint,
            'duties_status', coalesce(qt ->> 'duties_status', 'estimate'),
            'duties_label', qt ->> 'duties_label',
            'landed_price_cents', coalesce((qt ->> 'total_cents')::bigint, r.landed_price_cents),
            'billed_weight_g', (qt ->> 'billed_weight_g')::int,
            'est_days_min', coalesce((qt ->> 'days_min')::int, r.est_days_min),
            'est_days_max', coalesce((qt ->> 'days_max')::int, r.est_days_max)
          )
          from (
            select case
              when v_primary_var.id is not null
              then public.get_dropship_quote(v_primary_var.id, r.destination_country, r.shipping_method, 1, r.incoterm)
              else '{}'::jsonb
            end as qt
          ) q
        ) order by r.est_days_min, r.landed_price_cents, r.shipping_method
      )
      from public.dropship_routes r
     where r.product_id = v_prod.id and r.destination_country = v_country and r.is_active
    ), '[]'::jsonb),
    'all_country_routes', coalesce((
      select jsonb_agg(
        (
          select jsonb_build_object(
            'destination_country', r.destination_country,
            'shipping_method', r.shipping_method,
            'incoterm', r.incoterm,
            'product_cents', (qt ->> 'product_cents')::bigint,
            'processing_cents', (qt ->> 'processing_cents')::bigint,
            'shipping_cents', (qt ->> 'shipping_cents')::bigint,
            'duties_cents', (qt ->> 'duties_cents')::bigint,
            'duties_status', coalesce(qt ->> 'duties_status', 'estimate'),
            'duties_label', qt ->> 'duties_label',
            'landed_price_cents', (qt ->> 'total_cents')::bigint,
            'billed_weight_g', (qt ->> 'billed_weight_g')::int,
            'est_days_min', coalesce((qt ->> 'days_min')::int, r.est_days_min),
            'est_days_max', coalesce((qt ->> 'days_max')::int, r.est_days_max)
          )
          from (
            select case
              when v_primary_var.id is not null
              then public.get_dropship_quote(v_primary_var.id, r.destination_country, r.shipping_method, 1, r.incoterm)
              else '{}'::jsonb
            end as qt
          ) q
        ) order by (r.destination_country = v_country) desc, r.destination_country, r.est_days_min, r.shipping_method
      )
      from public.dropship_routes r
      join public.dropship_markets m on m.org_id = v_org and m.country = r.destination_country
     where r.product_id = v_prod.id and r.is_active
    ), '[]'::jsonb)
  );

  return v_res;
end $function$;

CREATE OR REPLACE FUNCTION public.im_save_shipping(p_item uuid, p_input jsonb, p_reason text, p_accept_warnings boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  chk jsonb;
  v jsonb;
  im public.item_master;
  p public.products;
  v_items uuid[];
  v_reason text := btrim(coalesce(p_reason, ''));
  v_affected integer;
  v_changes jsonb := '[]'::jsonb;
  v_claims text;
  f record;
  dp record;
  rt record;
  est jsonb;
  v_billed integer;
  v_routes integer := 0;
  v_mm text;
  fmt_box text;
begin
  perform public.im_guard();
  if length(v_reason) < 5 then raise exception 'REASON_REQUIRED: say why the figures are being corrected (e.g. "supplier re-measured the carton")'; end if;
  chk := public.im_shipping_check(p_item, p_input);
  if not (chk ->> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'errors', chk -> 'errors', 'warnings', chk -> 'warnings');
  end if;
  if jsonb_array_length(chk -> 'warnings') > 0 and not coalesce(p_accept_warnings, false) then
    return jsonb_build_object('ok', false, 'needs_confirmation', true, 'errors', '[]'::jsonb, 'warnings', chk -> 'warnings');
  end if;
  v := chk -> 'values';
  select * into im from public.item_master where id = p_item for update;
  select * into p from public.products where item_id = im.id limit 1;
  v_items := public.im_linked_items(im.id);
  v_affected := jsonb_array_length(chk -> 'affected_products');

  -- what changes (old → new), for the audit
  for f in
    select * from (values
      ('net_weight_g', im.weight_g::text, v ->> 'net_weight_g', p_input ->> 'net_weight', p_input ? 'net_weight'),
      ('gross_weight_g', im.carton_gross_g::text, v ->> 'gross_weight_g', p_input ->> 'gross_weight', p_input ? 'gross_weight'),
      ('qty_per_carton', im.qty_per_carton::text, v ->> 'qty_per_carton', p_input ->> 'qty_per_carton', p_input ? 'qty_per_carton'),
      ('moq', p.moq::text, v ->> 'moq', p_input ->> 'moq', p_input ? 'moq'),
      ('hs_code', im.hs_code, v ->> 'hs_code', p_input ->> 'hs_code', p_input ? 'hs_code'),
      ('origin_country', im.origin_country::text, v ->> 'origin_country', p_input ->> 'origin_country', p_input ? 'origin_country'),
      ('product_size_cm', case when im.product_l_cm is not null then concat_ws(' × ', im.product_l_cm, im.product_w_cm, im.product_h_cm) end,
         case when v -> 'product_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'product_cm' ->> 0, v -> 'product_cm' ->> 1, v -> 'product_cm' ->> 2) end,
         p_input ->> 'product_size', p_input ? 'product_size'),
      ('retail_box_cm', case when im.box_l_cm is not null then concat_ws(' × ', im.box_l_cm, im.box_w_cm, im.box_h_cm) end,
         case when v -> 'retail_box_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'retail_box_cm' ->> 0, v -> 'retail_box_cm' ->> 1, v -> 'retail_box_cm' ->> 2) end,
         p_input ->> 'retail_box', p_input ? 'retail_box'),
      ('carton_size_cm', case when im.carton_l_cm is not null then concat_ws(' × ', im.carton_l_cm, im.carton_w_cm, im.carton_h_cm) end,
         case when v -> 'carton_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'carton_cm' ->> 0, v -> 'carton_cm' ->> 1, v -> 'carton_cm' ->> 2) end,
         p_input ->> 'carton_size', p_input ? 'carton_size')
    ) as t(field, old_v, new_v, raw, given)
    where given and old_v is distinct from new_v
  loop
    insert into public.item_master_changes (item_id, product_id, field, old_value, new_value, raw_input, reason, affected_products, changed_by)
    values (im.id, p.id, f.field, f.old_v, f.new_v, f.raw, v_reason, v_affected, auth.uid());
    v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', f.field, 'old', f.old_v, 'new', f.new_v));
  end loop;
  if jsonb_array_length(v_changes) = 0 then
    return jsonb_build_object('ok', true, 'unchanged', true, 'changes', '[]'::jsonb, 'affected', v_affected);
  end if;

  -- the Sourcing item and every dropship item linked to it get the same figures (system step: clear caller claims around the
  -- cross-division writes, then restore them — the pattern of migration 291)
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.item_master t
       set weight_g = (v ->> 'net_weight_g')::int,
           carton_gross_g = (v ->> 'gross_weight_g')::int,
           qty_per_carton = (v ->> 'qty_per_carton')::int,
           hs_code = v ->> 'hs_code',
           origin_country = (v ->> 'origin_country')::char(2),
           product_l_cm = (v -> 'product_cm' ->> 0)::numeric, product_w_cm = (v -> 'product_cm' ->> 1)::numeric, product_h_cm = (v -> 'product_cm' ->> 2)::numeric,
           box_l_cm = (v -> 'retail_box_cm' ->> 0)::numeric, box_w_cm = (v -> 'retail_box_cm' ->> 1)::numeric, box_h_cm = (v -> 'retail_box_cm' ->> 2)::numeric,
           carton_l_cm = (v -> 'carton_cm' ->> 0)::numeric, carton_w_cm = (v -> 'carton_cm' ->> 1)::numeric, carton_h_cm = (v -> 'carton_cm' ->> 2)::numeric,
           updated_at = now()
     where t.id = any(v_items);

    -- the Sourcing record shows the corrected figures in normalised text (the supplier's original stays in the audit trail)
    if p.id is not null then
      update public.products
         set net_weight = case when p_input ? 'net_weight' then (v ->> 'net_weight_g') || 'g' else net_weight end,
             gross_weight = case when p_input ? 'gross_weight' then case when v ->> 'gross_weight_g' is null then null else (v ->> 'gross_weight_g') || 'g' end else gross_weight end,
             qty_per_carton = case when p_input ? 'qty_per_carton' then case when v ->> 'qty_per_carton' is null then null else (v ->> 'qty_per_carton') || 'pcs/CTN' end else qty_per_carton end,
             product_size_mm = case when p_input ? 'product_size' then case when v -> 'product_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'product_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'product_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'product_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else product_size_mm end,
             colour_box_mm = case when p_input ? 'retail_box' then case when v -> 'retail_box_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'retail_box_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'retail_box_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'retail_box_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else colour_box_mm end,
             carton_size_mm = case when p_input ? 'carton_size' then case when v -> 'carton_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'carton_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'carton_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'carton_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else carton_size_mm end,
             origin_country = case when p_input ? 'origin_country' then v ->> 'origin_country' else origin_country end,
             moq = case when p_input ? 'moq' then (v ->> 'moq')::int else moq end,
             updated_at = now()
       where id = p.id;
    end if;

    -- recompute billed weight and the cached shipping / duty estimates of every affected dropship route; the landed price
    -- the merchant pays is NOT changed here (staff decide) — active listings are flagged "needs review" by the existing trigger
    for dp in select d.* from public.dropship_products d
               where exists (select 1 from public.dropship_variants dv where dv.product_id = d.id and dv.item_id = any(v_items)) loop
      v_billed := public.calc_billed_weight_g((select dv.item_id from public.dropship_variants dv where dv.product_id = dp.id order by dv.sort, dv.id limit 1), 5000, 100);
      update public.dropship_products d set weight_g = coalesce((select im2.weight_g from public.item_master im2 join public.dropship_variants dv on dv.item_id = im2.id
                                                                   where dv.product_id = d.id order by dv.sort, dv.id limit 1), d.weight_g),
                                            dimensions_cm = coalesce((select jsonb_build_object('l', im2.box_l_cm, 'w', im2.box_w_cm, 'h', im2.box_h_cm) from public.item_master im2
                                                                       join public.dropship_variants dv on dv.item_id = im2.id where dv.product_id = d.id and im2.box_l_cm is not null
                                                                      order by dv.sort, dv.id limit 1), d.dimensions_cm),
                                            origin_country = coalesce((v ->> 'origin_country'), d.origin_country), updated_at = now()
       where d.id = dp.id;
      if v_billed is not null then
        for rt in select * from public.dropship_routes where product_id = dp.id loop
          begin
            est := public.dropship_rate_estimate(v_billed, coalesce(dp.unit_cost_cents, 0), rt.destination_country, rt.shipping_method);
          exception when others then est := null;
          end;
          if est is not null and est ->> 'est_shipping_cents' is not null then
            update public.dropship_routes
               set est_shipping_cents = (est ->> 'est_shipping_cents')::bigint,
                   est_duties_cents = case when rt.incoterm = 'DAP' then 0 else coalesce((est ->> 'est_duties_cents')::bigint, est_duties_cents) end,
                   updated_at = now()
             where id = rt.id;
            v_routes := v_routes + 1;
          end if;
        end loop;
      end if;
      -- the owner of the product hears that a source figure changed
      if dp.created_by is not null then
        perform public.staff_notify(dp.created_by, null, 'item_master_changed', format('Source figures changed: %s', coalesce(dp.model_no, dp.title)),
          format('%s. Reason: %s', (select string_agg(x ->> 'field' || ' ' || coalesce(x ->> 'old', '—') || ' → ' || coalesce(x ->> 'new', '—'), '; ') from jsonb_array_elements(v_changes) x), v_reason),
          '/office/dropship/' || dp.id, 'dropship_product', dp.id::text, 'im-chg:' || dp.id || ':' || extract(epoch from now())::bigint);
      else
        perform public.staff_notify(null, 'admin', 'item_master_changed', format('Source figures changed: %s', coalesce(dp.model_no, dp.title)),
          format('Reason: %s', v_reason), '/office/dropship/' || dp.id, 'dropship_product', dp.id::text, 'im-chg:' || dp.id || ':' || extract(epoch from now())::bigint);
      end if;
    end loop;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform write_audit('item_master.corrected', 'item_master', im.id::text,
    jsonb_build_object('changes', v_changes, 'reason', v_reason, 'affected_products', v_affected, 'routes_recomputed', v_routes));
  return jsonb_build_object('ok', true, 'changes', v_changes, 'affected', v_affected, 'routes_recomputed', v_routes);
end $function$;

CREATE OR REPLACE FUNCTION public.ship_route_coverage()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (auth.role() = 'service_role' or (auth.uid() is not null and public.is_staff() and not public.distributor_restricted())) then
    raise exception 'FORBIDDEN';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'country', x.destination_country, 'method', x.shipping_method,
             'products', x.products, 'live_products', x.live_products, 'ddp_routes', x.ddp_routes,
             'rate_card', exists (select 1 from public.shipping_rate_cards rc where rc.active and rc.country = x.destination_country and rc.method = x.shipping_method),
             'duty_entry', exists (select 1 from public.duty_rate_entries e join public.duty_rate_versions v on v.id = e.version_id
                                    where v.status = 'active' and e.country = x.destination_country))
           order by x.destination_country, x.shipping_method)
      from (select r.destination_country, r.shipping_method, count(distinct r.product_id) products,
                   count(distinct r.product_id) filter (where p.status = 'active') live_products,
                   count(*) filter (where r.incoterm = 'DDP') ddp_routes
              from public.dropship_routes r join public.dropship_products p on p.id = r.product_id
             where r.is_active and p.status <> 'archived'
             group by r.destination_country, r.shipping_method) x), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION public.wh_customs_check(p_parcel uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  p public.wh_parcels;
  o public.wh_orders;
  w public.warehouses;
  so public.store_orders;
  pol public.customs_policy;
  r record;
  v_scope text;
  v_fx numeric;
  v_duty text;
  v_problems jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_checks jsonb;
  v_items jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_desc text;
  v_hs text;
  v_wt integer;
  v_val bigint;
  v_unit bigint;
  v_store bigint;
begin
  select * into p from public.wh_parcels where id = p_parcel;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  select * into o from public.wh_orders where id = p.order_id;
  select * into w from public.warehouses where code = o.warehouse_code;
  select * into pol from public.customs_policy where status = 'active' order by version desc limit 1;
  v_scope := case when o.source = 'dropship' then 'dropship' when o.ship_country = w.country then 'domestic' else 'client_order' end;
  if v_scope = 'dropship' then
    select * into so from public.store_orders where id = o.store_order_id;
    v_fx := case when so.buyer_currency = 'USD' then coalesce(so.fx_rate_to_usd, 1.0) else so.fx_rate_to_usd end;
    -- DS16: countries sold duties-paid only (US) always ship DDP, whatever the order says
    v_duty := case when public.ds16_country_rule(so.destination_country) ->> 'incoterm' = 'DDP' then 'DDP' else coalesce(so.incoterm, 'DDP') end;
  end if;

  for r in
    select l.sku, l.name, l.unit_weight_g, i.qty::bigint as pqty, im.id as im_id, im.hs_code, im.hs_verified, im.origin_country, im.weight_g as im_weight,
           im.has_battery, im.has_liquid, im.has_magnet, im.has_powder, s.soi_qty, s.decl, s.store_minor, s.priced_qty, s.title
      from public.wh_parcel_items i
      join public.wh_order_lines l on l.id = i.line_id
      left join public.item_master im on im.id = l.item_id
      left join lateral (select sum(x.qty)::bigint as soi_qty, sum(x.declared_usd_cents)::bigint as decl,
                                sum(x.buyer_unit_price_cents * x.qty)::bigint as store_minor,
                                sum(case when x.buyer_unit_price_cents is not null then x.qty end)::bigint as priced_qty,
                                min(x.title_snapshot) as title
                           from public.store_order_items x
                          where o.store_order_id is not null and x.store_order_id = o.store_order_id and x.item_id = l.item_id) s on true
     where i.parcel_id = p.id
     order by l.sku
  loop
    v_checks := '[]'::jsonb;
    v_desc := btrim(coalesce(case when v_scope = 'dropship' then r.title end, r.name, ''));
    v_hs := regexp_replace(coalesce(r.hs_code, ''), '[^0-9]', '', 'g');
    v_wt := coalesce(nullif(r.unit_weight_g, 0), nullif(r.im_weight, 0));
    v_val := null;
    v_unit := null;
    if v_scope = 'dropship' then
      if coalesce(r.soi_qty, 0) = 0 then
        v_problems := v_problems || public.c0_customs_problem('NOT_ON_STORE_ORDER', r.sku, 'this item is not on the store order, so there is no price the buyer paid to declare.');
      else
        -- the declared value is what the buyer paid (store_order_items.declared_usd_cents, locked at intake), split by the parcel's quantity
        v_val := round(r.decl::numeric * r.pqty / r.soi_qty)::bigint;
        v_unit := round(r.decl::numeric / r.soi_qty)::bigint;
        if v_val <= 0 then
          v_problems := v_problems || public.c0_customs_problem('ZERO_VALUE', r.sku, 'the price the buyer paid is 0, so there is no customs value. Check the order with the merchant.');
        end if;
        if pol.block_below_pct is not null then
          if r.store_minor is null or coalesce(r.priced_qty, 0) <> r.soi_qty then
            v_problems := v_problems || public.c0_customs_problem('STORE_PRICE_UNKNOWN', r.sku, 'the store price is not known, so the customs policy minimum can''t be checked.');
          else
            v_store := round(r.store_minor::numeric * v_fx)::bigint;
            if r.decl::numeric < v_store::numeric * pol.block_below_pct / 100.0 then
              v_problems := v_problems || public.c0_customs_problem('BELOW_POLICY', r.sku,
                format('the declared value (US$%s) is below %s %% of the store price (US$%s).', to_char(r.decl / 100.0, 'FM999999990.00'), trim_scale(pol.block_below_pct), to_char(v_store / 100.0, 'FM999999990.00')));
            end if;
          end if;
        end if;
      end if;
    end if;
    -- English: Latin letters, no Chinese / Japanese / Korean / Arabic / Hebrew / Cyrillic / Indic / Thai text, no control characters
    if length(v_desc) not between 3 and 200 or v_desc !~ '[A-Za-z]{2}' or v_desc ~ '[[:cntrl:]]'
       or v_desc ~ '[\u0400-\u04FF\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0FFF\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]' then
      v_checks := v_checks || public.c0_customs_problem('DESCRIPTION_NOT_ENGLISH', r.sku, 'the customs description must be in English (Latin letters, 3 to 200 characters, no Chinese, Arabic or other non-Latin text).');
    end if;
    if r.im_id is null then
      v_checks := v_checks || public.c0_customs_problem('ITEM_DATA_MISSING', r.sku, 'the item data (HS code, origin, weight, battery / liquid / magnet) is missing.');
    else
      if v_hs !~ '^[0-9]{6,10}$' then
        v_checks := v_checks || public.c0_customs_problem('HS_MISSING', r.sku, 'the HS code is missing.');
      elsif not coalesce(r.hs_verified, false) then
        v_checks := v_checks || public.c0_customs_problem('HS_NOT_VERIFIED', r.sku, 'the HS code is not verified by staff yet.');
      end if;
      if coalesce(r.origin_country::text, '') !~ '^[A-Z]{2}$' then
        v_checks := v_checks || public.c0_customs_problem('ORIGIN_MISSING', r.sku, 'the country of origin is missing.');
      end if;
    end if;
    if v_wt is null then
      v_checks := v_checks || public.c0_customs_problem('WEIGHT_MISSING', r.sku, 'the weight per item is missing.');
    end if;
    if coalesce(r.pqty, 0) <= 0 then
      v_checks := v_checks || public.c0_customs_problem('QTY_MISSING', r.sku, 'the quantity is missing.');
    end if;
    -- Dropship parcels are blocked; client orders (3PL) get the same checks as warnings (their customer price is not in Warehouse OS);
    -- domestic parcels need no customs data
    if v_scope = 'dropship' then v_problems := v_problems || v_checks;
    elsif v_scope = 'client_order' then v_warnings := v_warnings || v_checks; end if;
    v_total := v_total + coalesce(v_val, 0);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'sku', r.sku, 'description_en', v_desc, 'hs_code', nullif(v_hs, ''), 'hs_verified', coalesce(r.hs_verified, false), 'qty', r.pqty,
      'unit_value_cents', v_unit, 'value_cents', v_val, 'origin_country', r.origin_country, 'unit_weight_g', v_wt,
      'battery', coalesce(r.has_battery, false), 'liquid', coalesce(r.has_liquid, false), 'magnet', coalesce(r.has_magnet, false), 'powder', coalesce(r.has_powder, false)));
  end loop;
  if jsonb_array_length(v_items) = 0 and v_scope = 'dropship' then
    v_problems := v_problems || public.c0_customs_problem('NO_ITEMS', null, 'the parcel has no items.');
  end if;

  return jsonb_build_object(
    'ok', jsonb_array_length(v_problems) = 0,
    'scope', v_scope,
    'currency', 'USD',
    'declared_usd_cents', case when v_scope = 'dropship' then v_total end,
    'duty_type', v_duty,
    'incoterm', so.incoterm,
    'destination_country', coalesce(so.destination_country::text, o.ship_country::text),
    'policy', jsonb_build_object('id', pol.id, 'version', pol.version, 'block_below_pct', pol.block_below_pct,
                                 'block_below_label', case when pol.block_below_pct is null then 'not set' else trim_scale(pol.block_below_pct)::text || ' %' end,
                                 'shipping_in_declared_value', pol.shipping_in_declared_value),
    'problems', v_problems,
    'warnings', v_warnings,
    'items', v_items,
    -- the store order as it was when the label was made (no buyer name, phone or address: those are deleted 60 days after delivery)
    'store_order', case when so.id is not null then jsonb_build_object(
      'id', so.id, 'order_number', so.order_number, 'channel', so.channel, 'external_order_name', so.external_order_name,
      'buyer_currency', so.buyer_currency, 'fx_rate_to_usd', so.fx_rate_to_usd, 'destination_country', so.destination_country, 'incoterm', so.incoterm,
      'lines', coalesce((select jsonb_agg(jsonb_build_object('model_no', x.model_no, 'title', x.title_snapshot, 'variant', x.variant_label, 'qty', x.qty,
                                                            'buyer_unit_price_cents', x.buyer_unit_price_cents, 'declared_usd_cents', x.declared_usd_cents) order by x.model_no, x.id)
                           from public.store_order_items x where x.store_order_id = so.id), '[]'::jsonb)) end,
    'checked_at', now());
end $function$;

CREATE OR REPLACE FUNCTION public.wh_label_record(p_parcel uuid, p_service uuid, p_rule_version uuid, p_tracking_no text, p_label_path text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  p public.wh_parcels;
  o public.wh_orders;
  s public.wh_carrier_services;
  a public.wh_carrier_accounts;
  v_dg text[];
  v_problem text;
  v_no text := upper(btrim(coalesce(p_tracking_no, '')));
  v_path text := btrim(coalesce(p_label_path, ''));
  v_id uuid;
  v_code text;
  v_state text;
  v_customs jsonb;
begin
  p := public.wh_label_parcel_check(p_parcel);
  select * into o from public.wh_orders where id = p.order_id;
  select * into s from public.wh_carrier_services where id = p_service;
  select * into a from public.wh_carrier_accounts where id = s.account_id;
  if s.id is null or s.warehouse_code <> o.warehouse_code then raise exception 'INVALID_SERVICE: choose a service of %', o.warehouse_code; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_dg
    from public.wh_parcel_items i join public.wh_order_lines l on l.id = i.line_id cross join lateral unnest(public.wh_dg_kinds(l.item_id)) x
   where i.parcel_id = p.id;
  v_problem := public.wh_service_problem(s.id, v_dg, p.measured_weight_g);
  if v_problem is not null then raise exception 'SERVICE_CANNOT_CARRY: %', v_problem; end if;
  -- C0: the customs check again at the moment the label is recorded (the plan is not trusted)
  v_customs := public.wh_customs_check(p.id);
  if not coalesce((v_customs ->> 'ok')::boolean, false) then
    raise exception 'CUSTOMS_BLOCKED: %', (select string_agg(x ->> 'message', ' ') from jsonb_array_elements(v_customs -> 'problems') x);
  end if;
  if v_no !~ '^[A-Z0-9-]{6,40}$' then raise exception 'INVALID_TRACKING_NO: 6 to 40 letters, digits or dashes'; end if;
  if (a.mode = 'sandbox') <> (v_no like 'SBX%') then
    raise exception 'TRACKING_MODE_MISMATCH: sandbox labels start with SBX and only sandbox labels do';
  end if;
  if v_path <> format('%s/%s/P%s-%s.pdf', o.warehouse_code, o.code, p.seq, v_no) then
    raise exception 'INVALID_LABEL_PATH: expected %/%/P%-%.pdf', o.warehouse_code, o.code, p.seq, v_no;
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'wh-labels' and name = v_path) then
    raise exception 'LABEL_NOT_UPLOADED: upload the label PDF first';
  end if;
  if exists (select 1 from public.wh_shipments x where x.carrier = a.carrier and x.tracking_no = v_no and x.status <> 'voided') then
    raise exception 'DUPLICATE_TRACKING_NO: % is already on another label', v_no;
  end if;
  if p_rule_version is not null and not exists (select 1 from public.wh_carrier_rule_versions where id = p_rule_version and warehouse_code = o.warehouse_code) then
    raise exception 'INVALID_RULE_VERSION';
  end if;
  insert into public.wh_shipments (order_id, parcel_id, warehouse_code, account_id, service_id, carrier, service_code, service_name, rule_version_id, rule_reason,
                                   tracking_no, label_path, sandbox, weight_g, created_by)
  values (o.id, p.id, o.warehouse_code, a.id, s.id, a.carrier, s.code, s.name, p_rule_version, left(nullif(btrim(coalesce(p_reason, '')), ''), 600),
          v_no, v_path, a.mode = 'sandbox', p.measured_weight_g, auth.uid())
  returning id, code into v_id, v_code;
  -- C0: the customs snapshot (incl. the store order as it is now) is saved with the label and never changes
  insert into public.wh_shipment_customs (shipment_id, scope, store_order_id, declared_usd_cents, duty_type, policy_id, block_below_pct, snapshot)
  values (v_id, v_customs ->> 'scope', o.store_order_id, (v_customs ->> 'declared_usd_cents')::bigint, v_customs ->> 'duty_type',
          (v_customs #>> '{policy,id}')::uuid, (v_customs #>> '{policy,block_below_pct}')::numeric, v_customs);
  perform write_audit('wh_label.created', 'wh_orders', o.id::text,
    jsonb_build_object('code', o.code, 'parcel', p.seq, 'label', v_code, 'carrier', a.carrier, 'service', s.code, 'tracking_no', v_no,
                       'sandbox', a.mode = 'sandbox', 'reason', p_reason,
                       'customs_scope', v_customs ->> 'scope', 'declared_usd_cents', (v_customs ->> 'declared_usd_cents')::bigint, 'duty_type', v_customs ->> 'duty_type'));
  -- a "no carrier" exception of this parcel is answered by the label
  perform public.wh_exceptions_resolve_where('parcel_id', p.id, array['carrier'], format('Label %s made with %s', v_no, s.name), 'label_made');
  v_state := public.wh_order_label_state(o.id);
  return jsonb_build_object('id', v_id, 'code', v_code, 'tracking_no', v_no, 'sandbox', a.mode = 'sandbox', 'order_status', v_state,
                            'service_name', s.name, 'carrier', a.carrier, 'parcel', p.seq,
                            'declared_usd_cents', (v_customs ->> 'declared_usd_cents')::bigint, 'duty_type', v_customs ->> 'duty_type');
end $function$;

-- ───────── triggers ─────────
create trigger trg_guard_duty_rate_versions before delete or update on public.duty_rate_versions for each row execute function guard_duty_rate_versions();
create trigger trg_guard_duty_rate_entries before insert or delete or update on public.duty_rate_entries for each row execute function guard_duty_rate_entries();
create trigger trg_ds16_duty_mode_guard before insert or update on public.dropship_duty_modes for each row execute function ds16_duty_mode_guard();
