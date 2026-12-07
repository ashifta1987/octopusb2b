-- 301 · Fee versions for a one-person team: no duplicate proposals, the proposer can withdraw / replace their own, bulk close,
-- and an OWNER OVERRIDE that is recorded as such. The second-approver rule stays: activate_fee_version still refuses the
-- proposer, and a non-admin can never approve their own proposal by any route.
--   · owner = the admin role (the role shown as "Owner"); override = approve_fee_version_as_owner(id, reason, ack): admin only,
--     typed reason required, the owner must explicitly invoke "Approve as owner (no second approver available)"; recorded as
--     approval_kind = 'owner_override' + override_reason on the version row, audit action 'fee_version.override_approval'
--     (a normal approval is approval_kind = 'second_person', audit 'fee_version.activated')
--   · the CHECK that kept approver ≠ proposer is kept, with the override as its only, recorded exception

alter table public.fee_versions add column if not exists approval_kind text check (approval_kind is null or approval_kind in ('second_person', 'owner_override'));
alter table public.fee_versions add column if not exists override_reason text check (override_reason is null or length(btrim(override_reason)) between 10 and 1000);
alter table public.fee_versions drop constraint if exists fee_versions_status_check;
alter table public.fee_versions add constraint fee_versions_status_check check (status in ('pending_approval', 'active', 'superseded', 'rejected', 'withdrawn'));
alter table public.fee_versions drop constraint if exists fee_versions_two_person;
alter table public.fee_versions add constraint fee_versions_two_person check (
  approved_by is null or approved_by <> proposed_by or (approval_kind = 'owner_override' and override_reason is not null));
alter table public.fee_versions drop constraint if exists fee_versions_override_shape;
alter table public.fee_versions add constraint fee_versions_override_shape check ((approval_kind = 'owner_override') = (override_reason is not null));
-- versions activated before 301 were all second-person approvals
alter table public.fee_versions disable trigger trg_guard_fee_versions;
update public.fee_versions set approval_kind = 'second_person' where approved_by is not null and approval_kind is null;
alter table public.fee_versions enable trigger trg_guard_fee_versions;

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
       or new.effective_from is distinct from old.effective_from
       or new.approval_kind is distinct from old.approval_kind
       or new.override_reason is distinct from old.override_reason then
      raise exception 'FEE_VERSION_ACTIVE_LOCKED: an active fee_version can only transition from active to superseded';
    end if;
  elsif old.status = 'pending_approval' then
    if new.status not in ('active', 'rejected', 'withdrawn') then
      raise exception 'FEE_VERSION_BAD_TRANSITION: pending_approval can only transition to active, rejected or withdrawn';
    end if;
  else
    raise exception 'FEE_VERSION_TERMINAL: % fee_version cannot be modified', old.status;
  end if;

  return new;
end $$;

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
  p_branded_packaging_cents bigint default null,
  p_supersede uuid default null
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
  v_dup public.fee_versions;
  v_old public.fee_versions;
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

  -- 301: an identical proposal already waiting is never created twice (proposing again looks like a retry)
  select * into v_dup from public.fee_versions f
   where f.status = 'pending_approval' and (p_supersede is null or f.id <> p_supersede)
     and f.pick_pack_first_cents = p_pick_pack_first_cents and f.pick_pack_extra_cents = p_pick_pack_extra_cents
     and f.packaging_cents = coalesce(p_packaging_cents, 0) and f.storage_per_cbm_day_cents = coalesce(p_storage_per_cbm_day_cents, 0)
     and f.return_handling_cents = coalesce(p_return_handling_cents, 0)
     and f.weigh_tolerance_g is not distinct from p_weigh_tolerance_g and f.weigh_tolerance_pct is not distinct from p_weigh_tolerance_pct
     and f.dispute_window_days is not distinct from p_dispute_window_days and f.branded_packaging_cents is not distinct from p_branded_packaging_cents
   order by f.version limit 1;
  if v_dup.id is not null then
    raise exception 'DUPLICATE_PENDING: An identical proposal (version %) is already waiting for approval — nothing new was created. [%]', v_dup.version, v_dup.id;
  end if;
  -- 301: the proposer may replace their own pending proposal with new values (the old one is withdrawn, not deleted)
  if p_supersede is not null then
    select * into v_old from public.fee_versions where id = p_supersede for update;
    if v_old.id is null or v_old.status <> 'pending_approval' then raise exception 'NOT_PENDING: only a proposal still waiting can be replaced'; end if;
    if v_old.proposed_by <> v_uid then raise exception 'NOT_YOURS: only the person who proposed it can replace it'; end if;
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

  if v_old.id is not null then
    perform set_config('octopus.allow_fee_version_transition', 'true', true);
    update public.fee_versions set status = 'withdrawn', note = coalesce(note || E'\n', '') || format('Withdrawn: replaced by version %s', v_ver)
     where id = v_old.id;
    perform set_config('octopus.allow_fee_version_transition', '', true);
    perform write_audit('fee_version.withdrawn', 'fee_versions', v_old.id::text, jsonb_build_object('version', v_old.version, 'replaced_by', v_ver));
  end if;

  return v_id;
end $$;
revoke all on function public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint) from public, anon, authenticated;
drop function if exists public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint);
revoke all on function public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint, uuid) from public, anon;
grant execute on function public.propose_fee_version(bigint, bigint, bigint, bigint, bigint, text, integer, numeric, integer, bigint, uuid) to authenticated, service_role;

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
           approval_kind = 'second_person',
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

-- the people who could approve a fee version besides the caller (admins and Finance approvers who can sign in)
create or replace function public.fee_other_approvers()
returns integer language sql stable security definer set search_path = public as $$
  select count(distinct u.id)::int
    from auth.users u
   where u.id is distinct from auth.uid()
     and u.deleted_at is null and (u.banned_until is null or u.banned_until < now())
     and (exists (select 1 from public.user_roles r where r.user_id = u.id and r.role_code = 'admin')
          or exists (select 1 from public.user_roles r join public.role_permissions rp on rp.role_code = r.role_code
                      where r.user_id = u.id and rp.area = 'finance' and rp.action = 'approve'))
$$;
revoke all on function public.fee_other_approvers() from public, anon;
grant execute on function public.fee_other_approvers() to authenticated, service_role;

-- OWNER OVERRIDE: the owner activates a version they proposed, with a typed reason, explicitly invoked. Recorded as an override.
create or replace function public.approve_fee_version_as_owner(p_fee_version_id uuid, p_reason text, p_no_second_approver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_target public.fee_versions;
  v_old_id uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_others integer := public.fee_other_approvers();
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'FORBIDDEN: only the owner can approve as owner — everyone else needs a second person';
  end if;
  if not coalesce(p_no_second_approver, false) then
    raise exception 'OVERRIDE_NOT_INVOKED: choose "Approve as owner (no second approver available)" to use the owner override';
  end if;
  if v_reason is null or length(v_reason) < 10 then
    raise exception 'REASON_REQUIRED: write why you approve this yourself (at least 10 characters)';
  end if;
  select * into v_target from public.fee_versions where id = p_fee_version_id for update;
  if v_target.id is null then raise exception 'NOT_FOUND'; end if;
  if v_target.status <> 'pending_approval' then
    raise exception 'FEE_VERSION_BAD_STATUS: only pending_approval fee versions can be activated (got %)', v_target.status;
  end if;

  perform set_config('octopus.allow_fee_version_transition', 'true', true);
  begin
    update public.fee_versions set status = 'superseded', superseded_at = now() where status = 'active' returning id into v_old_id;
    update public.fee_versions
       set status = 'active', approved_by = v_uid, effective_from = now(),
           approval_kind = case when v_target.proposed_by = v_uid then 'owner_override' else 'second_person' end,
           override_reason = case when v_target.proposed_by = v_uid then v_reason end,
           note = coalesce(note || E'\n', '') || case when v_target.proposed_by = v_uid then 'Owner override: ' || v_reason else 'Approved: ' || v_reason end
     where id = p_fee_version_id;
  exception when others then
    perform set_config('octopus.allow_fee_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_fee_version_transition', '', true);

  perform write_audit(case when v_target.proposed_by = v_uid then 'fee_version.override_approval' else 'fee_version.activated' end,
    'fee_versions', p_fee_version_id::text,
    jsonb_build_object('version', v_target.version, 'superseded_id', v_old_id, 'approval_kind',
                       case when v_target.proposed_by = v_uid then 'owner_override' else 'second_person' end,
                       'reason', v_reason, 'other_approvers_available', v_others));
  return jsonb_build_object('activated_id', p_fee_version_id, 'superseded_id', v_old_id, 'version', v_target.version,
    'approval_kind', case when v_target.proposed_by = v_uid then 'owner_override' else 'second_person' end, 'other_approvers', v_others);
end $$;
revoke all on function public.approve_fee_version_as_owner(uuid, text, boolean) from public, anon;
grant execute on function public.approve_fee_version_as_owner(uuid, text, boolean) to authenticated, service_role;

-- the proposer withdraws their own pending proposal
create or replace function public.withdraw_fee_version(p_fee_version_id uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_target public.fee_versions;
begin
  if v_uid is null or not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into v_target from public.fee_versions where id = p_fee_version_id for update;
  if v_target.id is null then raise exception 'NOT_FOUND'; end if;
  if v_target.status <> 'pending_approval' then raise exception 'NOT_PENDING: only a proposal still waiting can be withdrawn'; end if;
  if v_target.proposed_by <> v_uid then raise exception 'NOT_YOURS: only the person who proposed it can withdraw it (others reject it)'; end if;
  perform set_config('octopus.allow_fee_version_transition', 'true', true);
  update public.fee_versions set status = 'withdrawn',
         note = coalesce(note || E'\n', '') || 'Withdrawn' || coalesce(': ' || nullif(btrim(coalesce(p_reason, '')), ''), '')
   where id = p_fee_version_id;
  perform set_config('octopus.allow_fee_version_transition', '', true);
  perform write_audit('fee_version.withdrawn', 'fee_versions', p_fee_version_id::text,
    jsonb_build_object('version', v_target.version, 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return jsonb_build_object('withdrawn_id', p_fee_version_id, 'version', v_target.version);
end $$;
revoke all on function public.withdraw_fee_version(uuid, text) from public, anon;
grant execute on function public.withdraw_fee_version(uuid, text) to authenticated, service_role;

-- bulk clean-up: own proposals are withdrawn, others' are rejected (reject rights needed); each one reported on its own
create or replace function public.close_fee_versions_bulk(p_ids uuid[], p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_out jsonb := '[]'::jsonb;
  v_target public.fee_versions;
begin
  if v_uid is null or not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 100 then raise exception 'INVALID_INPUT: choose 1 to 100 proposals'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'REASON_REQUIRED: say why these proposals are closed'; end if;
  foreach v_id in array p_ids loop
    select * into v_target from public.fee_versions where id = v_id;
    begin
      if v_target.proposed_by = v_uid then
        perform public.withdraw_fee_version(v_id, p_reason);
        v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'version', v_target.version, 'result', 'withdrawn'));
      else
        perform public.reject_fee_version(v_id, p_reason);
        v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'version', v_target.version, 'result', 'rejected'));
      end if;
    exception when others then
      v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'version', v_target.version, 'result', 'skipped', 'reason', regexp_replace(sqlerrm, '^[A-Z_]+:\s*', '')));
    end;
  end loop;
  return v_out;
end $$;
revoke all on function public.close_fee_versions_bulk(uuid[], text) from public, anon;
grant execute on function public.close_fee_versions_bulk(uuid[], text) to authenticated, service_role;

drop function if exists public.list_fee_versions();
create or replace function public.list_fee_versions()
returns table (
  id uuid, version integer, status text,
  pick_pack_first_cents bigint, pick_pack_extra_cents bigint, packaging_cents bigint,
  storage_per_cbm_day_cents bigint, return_handling_cents bigint,
  weigh_tolerance_g integer, weigh_tolerance_pct numeric, dispute_window_days integer, branded_packaging_cents bigint,
  insurance_bp integer, effective_from timestamptz, superseded_at timestamptz, note text,
  proposed_by uuid, proposed_by_name text, approved_by uuid, approved_by_name text, created_at timestamptz,
  approval_kind text, override_reason text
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
           f.proposed_by, pp.full_name, f.approved_by, pa.full_name, f.created_at,
           f.approval_kind, f.override_reason
      from public.fee_versions f
      left join public.profiles pp on pp.id = f.proposed_by
      left join public.profiles pa on pa.id = f.approved_by
     order by f.version desc;
end $$;
revoke all on function public.list_fee_versions() from public, anon;
grant execute on function public.list_fee_versions() to authenticated, service_role;
