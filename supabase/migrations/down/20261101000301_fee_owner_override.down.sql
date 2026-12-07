-- down 301 · fee version owner override. Refuses (CHECK) if any version was approved by owner override or withdrawn — those
-- rows are history and must be resolved by hand first.
drop function if exists public.close_fee_versions_bulk(uuid[], text);
drop function if exists public.withdraw_fee_version(uuid, text);
drop function if exists public.approve_fee_version_as_owner(uuid, text, boolean);
drop function if exists public.fee_other_approvers();
drop function if exists public.list_fee_versions();
create or replace function public.list_fee_versions()
returns table (
  id uuid, version integer, status text,
  pick_pack_first_cents bigint, pick_pack_extra_cents bigint, packaging_cents bigint,
  storage_per_cbm_day_cents bigint, return_handling_cents bigint,
  weigh_tolerance_g integer, weigh_tolerance_pct numeric, dispute_window_days integer, branded_packaging_cents bigint,
  insurance_bp integer, effective_from timestamptz, superseded_at timestamptz, note text,
  proposed_by uuid, proposed_by_name text, approved_by uuid, approved_by_name text, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.step6b_staff_read() then raise exception 'FORBIDDEN'; end if;
  return query
    select f.id, f.version, f.status, f.pick_pack_first_cents, f.pick_pack_extra_cents, f.packaging_cents,
           f.storage_per_cbm_day_cents, f.return_handling_cents, f.weigh_tolerance_g, f.weigh_tolerance_pct, f.dispute_window_days, f.branded_packaging_cents,
           f.insurance_bp, f.effective_from, f.superseded_at, f.note,
           f.proposed_by, pp.full_name, f.approved_by, pa.full_name, f.created_at
      from public.fee_versions f
      left join public.profiles pp on pp.id = f.proposed_by
      left join public.profiles pa on pa.id = f.approved_by
     order by f.version desc;
end $$;
revoke all on function public.list_fee_versions() from public, anon;
grant execute on function public.list_fee_versions() to authenticated, service_role;

create or replace function public.activate_fee_version(
  p_fee_version_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_target public.fee_versions;
  v_old_id uuid;
begin
  if v_uid is null or not (is_staff() and (is_admin() or can('finance', 'approve'))) then
    raise exception 'FORBIDDEN: only Finance approvers or an admin may activate a fee version';
  end if;

  select * into v_target from public.fee_versions where id = p_fee_version_id for update;
  if v_target.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if v_target.status <> 'pending_approval' then
    raise exception 'FEE_VERSION_BAD_STATUS: only pending_approval fee versions can be activated (got %)', v_target.status;
  end if;
  if v_target.proposed_by = v_uid then
    raise exception 'TWO_PERSON_REQUIRED: approver must be different from proposer';
  end if;

  perform set_config('octopus.allow_fee_version_transition', 'true', true);
  begin
    update public.fee_versions
       set status = 'superseded',
           superseded_at = now()
     where status = 'active'
     returning id into v_old_id;

    update public.fee_versions
       set status = 'active',
           approved_by = v_uid,
           effective_from = now(),
           note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note)
     where id = p_fee_version_id;
  exception when others then
    perform set_config('octopus.allow_fee_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_fee_version_transition', '', true);

  perform write_audit(
    'fee_version.activated',
    'fee_versions',
    p_fee_version_id::text,
    jsonb_build_object('version', v_target.version, 'superseded_id', v_old_id, 'note', nullif(btrim(coalesce(p_note, '')), ''))
  );

  return jsonb_build_object(
    'activated_id', p_fee_version_id,
    'superseded_id', v_old_id,
    'version', v_target.version
  );
end $$;

drop function if exists public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint, uuid);
create or replace function public.propose_fee_version(
  p_pick_pack_first_cents bigint,
  p_pick_pack_extra_cents bigint,
  p_packaging_cents bigint default 0,
  p_storage_per_cbm_day_cents bigint default 0,
  p_return_handling_cents bigint default 0,
  p_note text default null,
  p_weigh_tolerance_g integer default null,
  p_weigh_tolerance_pct numeric default null,
  p_dispute_window_days integer default null,
  p_branded_packaging_cents bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ver integer;
  v_id uuid;
begin
  if v_uid is null or not (is_staff() and (public.warehouse_can_edit() or can('finance', 'approve'))) then
    raise exception 'FORBIDDEN: only 3PL staff, Finance approvers, or an admin may propose a fee version';
  end if;

  if (p_weigh_tolerance_g is not null and p_weigh_tolerance_g < 0)
     or (p_weigh_tolerance_pct is not null and (p_weigh_tolerance_pct < 0 or p_weigh_tolerance_pct > 100))
     or (p_dispute_window_days is not null and (p_dispute_window_days < 0 or p_dispute_window_days > 90))
     or (p_branded_packaging_cents is not null and p_branded_packaging_cents < 0) then
    raise exception 'INVALID_FEE_VERSION: tolerance must be 0 g or more, 0–100 %%, dispute window 0–90 days';
  end if;

  select coalesce(max(version), 0) + 1 into v_ver from public.fee_versions;

  insert into public.fee_versions (
    version,
    pick_pack_first_cents,
    pick_pack_extra_cents,
    packaging_cents,
    storage_per_cbm_day_cents,
    return_handling_cents,
    insurance_bp,
    status,
    note,
    proposed_by,
    weigh_tolerance_g,
    weigh_tolerance_pct,
    dispute_window_days,
    branded_packaging_cents
  ) values (
    v_ver,
    p_pick_pack_first_cents,
    p_pick_pack_extra_cents,
    coalesce(p_packaging_cents, 0),
    coalesce(p_storage_per_cbm_day_cents, 0),
    coalesce(p_return_handling_cents, 0),
    0,
    'pending_approval',
    nullif(btrim(coalesce(p_note, '')), ''),
    v_uid,
    p_weigh_tolerance_g,
    p_weigh_tolerance_pct,
    p_dispute_window_days,
    p_branded_packaging_cents
  )
  returning id into v_id;

  perform write_audit(
    'fee_version.proposed',
    'fee_versions',
    v_id::text,
    jsonb_build_object(
      'version', v_ver,
      'pick_pack_first_cents', p_pick_pack_first_cents,
      'pick_pack_extra_cents', p_pick_pack_extra_cents,
      'packaging_cents', coalesce(p_packaging_cents, 0),
      'weigh_tolerance_g', p_weigh_tolerance_g,
      'weigh_tolerance_pct', p_weigh_tolerance_pct,
      'dispute_window_days', p_dispute_window_days,
      'branded_packaging_cents', p_branded_packaging_cents
    )
  );

  return v_id;
end $$;
revoke all on function public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint) from public, anon;
grant execute on function public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint) to authenticated, service_role;

create or replace function public.guard_fee_versions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'FEE_VERSION_IMMUTABLE: fee_versions rows cannot be deleted';
  end if;

  if new.version is distinct from old.version
     or new.pick_pack_first_cents is distinct from old.pick_pack_first_cents
     or new.pick_pack_extra_cents is distinct from old.pick_pack_extra_cents
     or new.packaging_cents is distinct from old.packaging_cents
     or new.storage_per_cbm_day_cents is distinct from old.storage_per_cbm_day_cents
     or new.return_handling_cents is distinct from old.return_handling_cents
     or new.insurance_bp is distinct from old.insurance_bp
     or new.weigh_tolerance_g is distinct from old.weigh_tolerance_g
     or new.weigh_tolerance_pct is distinct from old.weigh_tolerance_pct
     or new.dispute_window_days is distinct from old.dispute_window_days
     or new.branded_packaging_cents is distinct from old.branded_packaging_cents
     or new.proposed_by is distinct from old.proposed_by
     or new.division_id is distinct from old.division_id then
    raise exception 'FEE_VERSION_IMMUTABLE: fee_versions amounts and proposer cannot be modified';
  end if;

  if coalesce(current_setting('octopus.allow_fee_version_transition', true), '') <> 'true' then
    raise exception 'FEE_VERSION_IMMUTABLE: use activate_fee_version / reject_fee_version to change status';
  end if;

  if old.status = 'active' then
    -- Item 12: once active, ONLY active -> superseded is allowed
    if new.status <> 'superseded'
       or new.approved_by is distinct from old.approved_by
       or new.effective_from is distinct from old.effective_from then
      raise exception 'FEE_VERSION_ACTIVE_LOCKED: an active fee_version can only transition from active to superseded';
    end if;
  elsif old.status = 'pending_approval' then
    if new.status not in ('active', 'rejected') then
      raise exception 'FEE_VERSION_BAD_TRANSITION: pending_approval can only transition to active or rejected';
    end if;
  else
    raise exception 'FEE_VERSION_TERMINAL: % fee_version cannot be modified', old.status;
  end if;

  return new;
end $$;

alter table public.fee_versions drop constraint if exists fee_versions_override_shape;
alter table public.fee_versions drop constraint if exists fee_versions_two_person;
alter table public.fee_versions add constraint fee_versions_two_person check (approved_by is null or approved_by <> proposed_by);
alter table public.fee_versions drop constraint if exists fee_versions_status_check;
alter table public.fee_versions add constraint fee_versions_status_check check (status in ('pending_approval', 'active', 'superseded', 'rejected'));
alter table public.fee_versions drop column if exists override_reason;
alter table public.fee_versions drop column if exists approval_kind;
