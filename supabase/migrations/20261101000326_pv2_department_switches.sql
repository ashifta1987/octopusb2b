-- 326 · Pricing v2 (W1 PV2-Core): Department launch switches (all OFF by default),
-- maker-checker switch requests, dependency/validation pricing_launch_checks(department),
-- audited blocking/owner overrides, and strict separation from wallet_enabled / auto-debit / live billing.
--
-- Reversible: docs/pricing-v2/wip/20261101000326_pv2_department_switches.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278: explicit REVOKE/GRANT on every function.

-- ───────────────────────── 1. pricing_department_switches (All OFF by Default) ─────────────────────────
create table public.pricing_department_switches (
  department text primary key check (
    department in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')
  ),
  enabled boolean not null default false,
  published boolean not null default false,
  -- Separate financial controls: department switch RPCs NEVER flip these to true.
  auto_debit_enabled boolean not null default false,
  live_billing_enabled boolean not null default false,
  effective_from timestamptz null,
  changed_by uuid null,
  changed_at timestamptz null,
  proposed_by uuid null,
  approved_by uuid null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person', 'owner_override', 'rollback')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  blocking_override boolean not null default false,
  blocking_override_reason text null check (blocking_override_reason is null or length(btrim(blocking_override_reason)) between 10 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pricing_dept_switches_two_person check (
    approved_by is null
    or approved_by <> proposed_by
    or (approval_kind in ('owner_override', 'rollback') and override_reason is not null)
  ),
  constraint pricing_dept_switches_override_shape check (
    (approval_kind in ('owner_override', 'rollback')) = (override_reason is not null)
  ),
  constraint pricing_dept_switches_blocking_override_shape check (
    (not blocking_override) or (blocking_override_reason is not null and length(btrim(blocking_override_reason)) >= 10)
  )
);

insert into public.pricing_department_switches (department, enabled, published, auto_debit_enabled, live_billing_enabled)
values
  ('SRC', false, false, false, false),
  ('MMB', false, false, false, false),
  ('POOL', false, false, false, false),
  ('TK', false, false, false, false),
  ('3PL', false, false, false, false),
  ('SHIP', false, false, false, false),
  ('DS', false, false, false, false),
  ('ADS', false, false, false, false),
  ('SAAS', false, false, false, false),
  ('WALLET', false, false, false, false)
on conflict (department) do nothing;

alter table public.pricing_department_switches enable row level security;
revoke all on table public.pricing_department_switches from public, anon;
grant select on table public.pricing_department_switches to authenticated;
create policy pricing_department_switches_staff_read
  on public.pricing_department_switches
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.is_admin()
    )
  );

create or replace function public.guard_pricing_department_switches()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('octopus.allow_pricing_switch_change', true), '') <> 'true' then
    raise exception 'PRICING_SWITCH_IMMUTABLE: use pricing_*_department_switch RPCs';
  end if;
  if tg_op = 'UPDATE' then
    if new.auto_debit_enabled is distinct from old.auto_debit_enabled
       or new.live_billing_enabled is distinct from old.live_billing_enabled then
      raise exception 'SEPARATE_CONTROL_REQUIRED: department launch switches cannot modify wallet auto-debit or live billing flags';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

revoke all on function public.guard_pricing_department_switches() from public, anon, authenticated;
grant execute on function public.guard_pricing_department_switches() to service_role;

create trigger trg_guard_pricing_department_switches
  before insert or update or delete on public.pricing_department_switches
  for each row execute function public.guard_pricing_department_switches();

-- ───────────────────────── 2. Maker-Checker Switch Requests ─────────────────────────
create table public.pricing_department_switch_requests (
  id uuid primary key default gen_random_uuid(),
  department text not null references public.pricing_department_switches(department),
  target_enabled boolean not null,
  target_published boolean not null default false,
  effective_from timestamptz null,
  status text not null default 'pending_approval' check (
    status in ('pending_approval','approved','rejected','withdrawn','cancelled')
  ),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  proposed_at timestamptz not null default now(),
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person', 'owner_override')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  blocking_override boolean not null default false,
  blocking_override_reason text null check (blocking_override_reason is null or length(btrim(blocking_override_reason)) between 10 and 1000),
  launch_checks_snapshot jsonb null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pricing_switch_req_two_person check (
    approved_by is null
    or approved_by <> proposed_by
    or (approval_kind = 'owner_override' and override_reason is not null)
  ),
  constraint pricing_switch_req_override_shape check (
    (approval_kind = 'owner_override') = (override_reason is not null)
  ),
  constraint pricing_switch_req_blocking_override_shape check (
    (not blocking_override) or (blocking_override_reason is not null and length(btrim(blocking_override_reason)) >= 10)
  )
);

create index pricing_dept_switch_req_dept_idx
  on public.pricing_department_switch_requests (department, status, created_at desc);

alter table public.pricing_department_switch_requests enable row level security;
revoke all on table public.pricing_department_switch_requests from public, anon;
grant select on table public.pricing_department_switch_requests to authenticated;
create policy pricing_department_switch_requests_staff_read
  on public.pricing_department_switch_requests
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.is_admin()
    )
  );

create or replace function public.guard_pricing_dept_switch_requests()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('octopus.allow_pricing_switch_change', true), '') <> 'true' then
    raise exception 'PRICING_SWITCH_REQUEST_IMMUTABLE: use pricing_*_department_switch RPCs';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'PRICING_SWITCH_REQUEST_IMMUTABLE: switch requests cannot be deleted';
  end if;
  if tg_op = 'UPDATE' and old.status <> 'pending_approval' then
    raise exception 'PRICING_SWITCH_REQUEST_TERMINAL: % request cannot be modified', old.status;
  end if;
  return new;
end $$;

revoke all on function public.guard_pricing_dept_switch_requests() from public, anon, authenticated;
grant execute on function public.guard_pricing_dept_switch_requests() to service_role;

create trigger trg_guard_pricing_dept_switch_requests
  before insert or update or delete on public.pricing_department_switch_requests
  for each row execute function public.guard_pricing_dept_switch_requests();

-- ───────────────────────── 3. Launch Checks (Counts + Codes ONLY; Zero Values) ─────────────────────────
create or replace function public.pricing_launch_checks(p_department text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept text := upper(btrim(coalesce(p_department, '')));
  v_counts jsonb;
  v_findings jsonb := '[]'::jsonb;
  v_blocking_codes integer := 0;
  v_warning_codes integer := 0;
  v_missing_db integer;
  v_missing_calc integer;
  v_missing_billing integer;
  v_missing_wallet integer;
  v_hardcoded integer;
  v_ignored integer;
  v_blockers integer;
  v_pending integer;
  v_unconf_non_quote integer := 0;
  v_has_wallet_gateway boolean;
  v_has_billable_events boolean;
  v_has_wallet_mandates boolean;
  v_active_fee_vers integer := 0;
  v_active_wh_vers integer := 0;
  v_active_rate_cards integer := 0;
  v_active_legal_entities integer := 0;
  v_other_approvers integer := 0;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  if v_dept not in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET') then
    raise exception 'INVALID_DEPARTMENT: %', p_department;
  end if;

  v_counts := public.pricing_readiness_counts(v_dept);
  v_missing_db := coalesce((v_counts ->> 'missing_db_fields')::integer, 0);
  v_missing_calc := coalesce((v_counts ->> 'missing_calculators')::integer, 0);
  v_missing_billing := coalesce((v_counts ->> 'missing_billing_integrations')::integer, 0);
  v_missing_wallet := coalesce((v_counts ->> 'missing_wallet_integrations')::integer, 0);
  v_hardcoded := coalesce((v_counts ->> 'hardcoded_pricing')::integer, 0);
  v_ignored := coalesce((v_counts ->> 'ignored_settings')::integer, 0);
  v_blockers := coalesce((v_counts ->> 'commercial_launch_blockers')::integer, 0);
  v_pending := coalesce((v_counts ->> 'pending_approval')::integer, 0);

  select count(*)::int into v_unconf_non_quote
    from public._pricing_live_registry_rows(v_dept)
   where live_state = 'unconfigured'
     and current_status <> 'quote only';

  -- Registry gap checks
  if v_missing_db > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'MISSING_DB_FIELDS', 'severity', 'blocking', 'blocking', true, 'count', v_missing_db));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_missing_calc > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'MISSING_CALCULATORS', 'severity', 'blocking', 'blocking', true, 'count', v_missing_calc));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_missing_billing > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'MISSING_BILLING_INTEGRATIONS', 'severity', 'blocking', 'blocking', true, 'count', v_missing_billing));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_missing_wallet > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'MISSING_WALLET_INTEGRATIONS', 'severity', 'blocking', 'blocking', true, 'count', v_missing_wallet));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_hardcoded > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'HARDCODED_PRICING_LITERALS', 'severity', 'blocking', 'blocking', true, 'count', v_hardcoded));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_blockers > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'REGISTRY_LAUNCH_BLOCKERS', 'severity', 'blocking', 'blocking', true, 'count', v_blockers));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_unconf_non_quote > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'UNCONFIGURED_NON_QUOTE_RATES', 'severity', 'blocking', 'blocking', true, 'count', v_unconf_non_quote));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if v_ignored > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'IGNORED_SETTINGS', 'severity', 'warning', 'blocking', false, 'count', v_ignored));
    v_warning_codes := v_warning_codes + 1;
  end if;
  if v_pending > 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'PENDING_PRICING_APPROVALS', 'severity', 'warning', 'blocking', false, 'count', v_pending));
    v_warning_codes := v_warning_codes + 1;
  end if;

  -- Platform & M322/M323 dependency checks (counts + codes only)
  v_has_wallet_gateway := exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('pay_event', 'wallet_gateway_debit')
  ) and to_regclass('public.billing_controls') is not null;
  v_has_billable_events := to_regclass('public.billable_events') is not null;
  v_has_wallet_mandates := to_regclass('public.wallet_mandates') is not null;

  if not (v_has_wallet_gateway and v_has_billable_events) then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_M322_WALLET_GATEWAY_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
    v_blocking_codes := v_blocking_codes + 1;
  end if;
  if not v_has_wallet_mandates then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_M323_WALLET_MANDATES_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
    v_blocking_codes := v_blocking_codes + 1;
  end if;

  -- Department-specific active rate-table dependencies
  if v_dept in ('DS', 'POOL') then
    select count(*)::int into v_active_fee_vers from public.fee_versions where status = 'active';
    if v_active_fee_vers = 0 then
      v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_ACTIVE_FEE_VERSION_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
      v_blocking_codes := v_blocking_codes + 1;
    end if;
  end if;

  if v_dept = '3PL' then
    select count(*)::int into v_active_wh_vers from public.wh_rate_versions where status = 'active';
    if v_active_wh_vers = 0 then
      v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_ACTIVE_WH_RATES_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
      v_blocking_codes := v_blocking_codes + 1;
    end if;
  end if;

  if v_dept in ('SHIP', 'DS') then
    select count(*)::int into v_active_rate_cards from public.shipping_rate_cards where active = true;
    if v_active_rate_cards = 0 then
      v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_ACTIVE_RATE_CARDS_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
      v_blocking_codes := v_blocking_codes + 1;
    end if;
  end if;

  select count(*)::int into v_active_legal_entities
    from public.legal_entities where status = 'active';
  if v_active_legal_entities = 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_LEGAL_ENTITY_MISSING', 'severity', 'blocking', 'blocking', true, 'count', 1));
    v_blocking_codes := v_blocking_codes + 1;
  end if;

  v_other_approvers := public.pricing_other_approvers();
  if v_other_approvers = 0 then
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('code', 'DEP_SECOND_APPROVER_MISSING', 'severity', 'warning', 'blocking', false, 'count', 1));
    v_warning_codes := v_warning_codes + 1;
  end if;

  return jsonb_build_object(
    'department', v_dept,
    'can_enable', v_blocking_codes = 0,
    'blocking_count', v_blocking_codes,
    'warning_count', v_warning_codes,
    'findings', v_findings
  );
end $$;

revoke all on function public.pricing_launch_checks(text) from public, anon;
grant execute on function public.pricing_launch_checks(text) to authenticated, service_role;

-- ───────────────────────── 4. Maker-Checker Department Switch RPCs ─────────────────────────
create or replace function public.pricing_propose_department_switch(
  p_department text,
  p_enabled boolean,
  p_published boolean default false,
  p_effective_from timestamptz default null,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dept text := upper(btrim(coalesce(p_department, '')));
  v_uid uuid := auth.uid();
  v_id uuid;
  v_checks jsonb;
begin
  if not (public.pricing_can('propose') or public.pricing_can('approve')) then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED';
  end if;
  if v_dept not in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET') then
    raise exception 'INVALID_DEPARTMENT: %', p_department;
  end if;

  v_checks := public.pricing_launch_checks(v_dept);

  perform set_config('octopus.allow_pricing_switch_change', 'true', true);
  begin
    insert into public.pricing_department_switch_requests (
      department, target_enabled, target_published, effective_from,
      status, note, proposed_by, launch_checks_snapshot
    ) values (
      v_dept, coalesce(p_enabled, false), coalesce(p_published, false), p_effective_from,
      'pending_approval', nullif(btrim(coalesce(p_note, '')), ''), v_uid, v_checks
    )
    returning id into v_id;
  exception when others then
    perform set_config('octopus.allow_pricing_switch_change', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_switch_change', '', true);

  perform public.write_audit(
    'pricing.dept_switch.proposed',
    'pricing_department_switch_requests',
    v_id::text,
    jsonb_build_object(
      'department', v_dept,
      'target_enabled', coalesce(p_enabled, false),
      'target_published', coalesce(p_published, false),
      'blocking_count', (v_checks ->> 'blocking_count')::integer
    )
  );

  return v_id;
end $$;

revoke all on function public.pricing_propose_department_switch(text, boolean, boolean, timestamptz, text) from public, anon;
grant execute on function public.pricing_propose_department_switch(text, boolean, boolean, timestamptz, text) to authenticated, service_role;

create or replace function public.pricing_approve_department_switch(
  p_request_id uuid,
  p_owner_override boolean default false,
  p_override_reason text default null,
  p_blocking_override boolean default false,
  p_blocking_override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.pricing_department_switch_requests;
  v_checks jsonb;
  v_blocking integer;
  v_codes text;
  v_kind text := 'second_person';
  v_ov_reason text := nullif(btrim(coalesce(p_override_reason, '')), '');
  v_blk_reason text := nullif(btrim(coalesce(p_blocking_override_reason, '')), '');
  v_used_blocking_override boolean := false;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED';
  end if;

  select * into v_req
    from public.pricing_department_switch_requests
   where id = p_request_id
   for update;

  if v_req.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if v_req.status <> 'pending_approval' then
    raise exception 'PRICING_SWITCH_NOT_PENDING: got %', v_req.status;
  end if;

  if v_req.proposed_by = v_uid then
    if not public.is_admin() then
      raise exception 'TWO_PERSON_REQUIRED: approver must be different from proposer';
    end if;
    if not coalesce(p_owner_override, false) then
      raise exception 'TWO_PERSON_REQUIRED: approver must be different from proposer (or invoke owner override)';
    end if;
    if v_ov_reason is null or length(v_ov_reason) < 10 then
      raise exception 'REASON_REQUIRED: owner override requires a reason of at least 10 characters';
    end if;
    v_kind := 'owner_override';
  else
    v_ov_reason := null;
  end if;

  v_checks := public.pricing_launch_checks(v_req.department);
  v_blocking := coalesce((v_checks ->> 'blocking_count')::integer, 0);

  if (v_req.target_enabled or v_req.target_published) and v_blocking > 0 then
    select string_agg(f ->> 'code', ', ')
      into v_codes
      from jsonb_array_elements(coalesce(v_checks -> 'findings', '[]'::jsonb)) f
     where (f ->> 'blocking')::boolean = true;

    if not (coalesce(p_blocking_override, false) and public.is_admin()) then
      raise exception 'LAUNCH_CHECKS_BLOCKING: % blocking launch check(s) for % (%)', v_blocking, v_req.department, coalesce(v_codes, 'UNKNOWN');
    end if;
    if v_blk_reason is null or length(v_blk_reason) < 10 then
      raise exception 'REASON_REQUIRED: blocking launch check override requires a reason of at least 10 characters';
    end if;
    v_used_blocking_override := true;
  else
    v_blk_reason := null;
  end if;

  perform set_config('octopus.allow_pricing_switch_change', 'true', true);
  begin
    update public.pricing_department_switch_requests
       set status = 'approved',
           approved_by = v_uid,
           approved_at = now(),
           approval_kind = v_kind,
           override_reason = v_ov_reason,
           blocking_override = v_used_blocking_override,
           blocking_override_reason = v_blk_reason,
           launch_checks_snapshot = v_checks,
           updated_at = now()
     where id = p_request_id;

    -- Explicitly NEVER touches auto_debit_enabled, live_billing_enabled, or site_settings['wallet_enabled'].
    update public.pricing_department_switches
       set enabled = v_req.target_enabled,
           published = v_req.target_published,
           effective_from = coalesce(v_req.effective_from, now()),
           changed_by = v_uid,
           changed_at = now(),
           proposed_by = v_req.proposed_by,
           approved_by = v_uid,
           approval_kind = v_kind,
           override_reason = v_ov_reason,
           blocking_override = v_used_blocking_override,
           blocking_override_reason = v_blk_reason,
           updated_at = now()
     where department = v_req.department;
  exception when others then
    perform set_config('octopus.allow_pricing_switch_change', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_switch_change', '', true);

  perform public.write_audit(
    case
      when v_used_blocking_override then 'pricing.dept_switch.blocking_override'
      when v_kind = 'owner_override' then 'pricing.dept_switch.override_approved'
      else 'pricing.dept_switch.approved'
    end,
    'pricing_department_switches',
    v_req.department,
    jsonb_build_object(
      'request_id', p_request_id,
      'enabled', v_req.target_enabled,
      'published', v_req.target_published,
      'approval_kind', v_kind,
      'blocking_override', v_used_blocking_override,
      'blocking_count', v_blocking,
      'override_reason', v_ov_reason,
      'blocking_override_reason', v_blk_reason
    )
  );

  return jsonb_build_object(
    'department', v_req.department,
    'request_id', p_request_id,
    'enabled', v_req.target_enabled,
    'published', v_req.target_published,
    'approval_kind', v_kind,
    'blocking_override', v_used_blocking_override,
    'auto_debit_enabled', false,
    'live_billing_enabled', false
  );
end $$;

revoke all on function public.pricing_approve_department_switch(uuid, boolean, text, boolean, text) from public, anon;
grant execute on function public.pricing_approve_department_switch(uuid, boolean, text, boolean, text) to authenticated, service_role;

create or replace function public.pricing_reject_department_switch(
  p_request_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_req public.pricing_department_switch_requests;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED';
  end if;

  select * into v_req from public.pricing_department_switch_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'NOT_FOUND'; end if;
  if v_req.status <> 'pending_approval' then raise exception 'PRICING_SWITCH_NOT_PENDING'; end if;

  perform set_config('octopus.allow_pricing_switch_change', 'true', true);
  begin
    update public.pricing_department_switch_requests
       set status = 'rejected', reject_reason = v_reason, updated_at = now()
     where id = p_request_id;
  exception when others then
    perform set_config('octopus.allow_pricing_switch_change', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_switch_change', '', true);

  perform public.write_audit(
    'pricing.dept_switch.rejected', 'pricing_department_switch_requests', p_request_id::text,
    jsonb_build_object('department', v_req.department, 'reason', v_reason)
  );
  return jsonb_build_object('request_id', p_request_id, 'department', v_req.department, 'status', 'rejected');
end $$;

revoke all on function public.pricing_reject_department_switch(uuid, text) from public, anon;
grant execute on function public.pricing_reject_department_switch(uuid, text) to authenticated, service_role;

create or replace function public.pricing_withdraw_department_switch(
  p_request_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.pricing_department_switch_requests;
begin
  if not (public.pricing_can('propose') or public.pricing_can('approve')) then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  select * into v_req from public.pricing_department_switch_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'NOT_FOUND'; end if;
  if v_req.status <> 'pending_approval' then raise exception 'PRICING_SWITCH_NOT_PENDING'; end if;
  if v_uid is not null and v_req.proposed_by <> v_uid then
    raise exception 'NOT_YOURS';
  end if;

  perform set_config('octopus.allow_pricing_switch_change', 'true', true);
  begin
    update public.pricing_department_switch_requests
       set status = 'withdrawn', reject_reason = nullif(btrim(coalesce(p_reason, '')), ''), updated_at = now()
     where id = p_request_id;
  exception when others then
    perform set_config('octopus.allow_pricing_switch_change', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_switch_change', '', true);

  perform public.write_audit(
    'pricing.dept_switch.withdrawn', 'pricing_department_switch_requests', p_request_id::text,
    jsonb_build_object('department', v_req.department)
  );
  return jsonb_build_object('request_id', p_request_id, 'department', v_req.department, 'status', 'withdrawn');
end $$;

revoke all on function public.pricing_withdraw_department_switch(uuid, text) from public, anon;
grant execute on function public.pricing_withdraw_department_switch(uuid, text) to authenticated, service_role;

create or replace function public.pricing_rollback_department_switch(
  p_department text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dept text := upper(btrim(coalesce(p_department, '')));
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_dept not in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET') then
    raise exception 'INVALID_DEPARTMENT: %', p_department;
  end if;
  if v_reason is null or length(v_reason) < 10 then
    raise exception 'REASON_REQUIRED: rollback reason must be at least 10 characters';
  end if;

  perform set_config('octopus.allow_pricing_switch_change', 'true', true);
  begin
    update public.pricing_department_switches
       set enabled = false,
           published = false,
           changed_by = v_uid,
           changed_at = now(),
           proposed_by = coalesce(v_uid, proposed_by),
           approved_by = v_uid,
           approval_kind = 'rollback',
           override_reason = v_reason,
           blocking_override = false,
           blocking_override_reason = null,
           updated_at = now()
     where department = v_dept;
  exception when others then
    perform set_config('octopus.allow_pricing_switch_change', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_switch_change', '', true);

  perform public.write_audit(
    'pricing.dept_switch.rolled_back', 'pricing_department_switches', v_dept,
    jsonb_build_object('department', v_dept, 'reason', v_reason)
  );

  return jsonb_build_object('department', v_dept, 'enabled', false, 'published', false);
end $$;

revoke all on function public.pricing_rollback_department_switch(text, text) from public, anon;
grant execute on function public.pricing_rollback_department_switch(text, text) to authenticated, service_role;

create or replace function public.pricing_list_department_switches()
returns setof public.pricing_department_switches
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;
  return query
    select * from public.pricing_department_switches order by department;
end $$;

revoke all on function public.pricing_list_department_switches() from public, anon;
grant execute on function public.pricing_list_department_switches() to authenticated, service_role;
