-- Departmental workflow pilot. The RFQ domain keeps ownership of review and all monetary actions.
create schema ops_workflow;
revoke all on schema ops_workflow from public, anon, authenticated, service_role;
grant usage on schema ops_workflow to authenticated, service_role;
alter default privileges in schema ops_workflow revoke execute on functions from public;

create table ops_workflow.rfq_routes (
  org_id uuid not null references public.organizations,
  division_id uuid not null references public.divisions,
  legal_entity_id uuid not null references public.legal_entities,
  branch_id uuid not null references public.branches,
  primary key (org_id, division_id)
);

create table ops_workflow.staff_scope (
  user_id uuid not null references public.profiles on delete cascade,
  legal_entity_id uuid not null references public.legal_entities,
  branch_id uuid not null references public.branches,
  department text not null check (department in ('sales', 'catalog', 'logistics', 'finance', 'core')),
  can_assign boolean not null default false,
  can_transition boolean not null default false,
  primary key (user_id, legal_entity_id, branch_id, department)
);

create table ops_workflow.tasks (
  id uuid primary key default gen_random_uuid(),
  reference_no bigint generated always as identity unique,
  reference_type text not null default 'rfq' check (reference_type = 'rfq'),
  reference_id uuid not null,
  org_id uuid not null references public.organizations,
  division_id uuid not null references public.divisions,
  legal_entity_id uuid not null references public.legal_entities,
  branch_id uuid not null references public.branches,
  source_department text not null check (source_department in ('core', 'sales', 'catalog', 'logistics', 'finance')),
  destination_department text not null check (destination_department in ('core', 'sales', 'catalog', 'logistics', 'finance')),
  kind text not null check (kind = 'sales.rfq_review'),
  assignee_id uuid references public.profiles,
  priority smallint not null default 2 check (priority between 1 and 3),
  due_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'ready', 'in_progress', 'blocked', 'completed', 'cancelled')),
  approval_id uuid references public.staff_approvals,
  idempotency_key text not null unique,
  source_event_id uuid not null,
  trace_id text not null,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, reference_id),
  unique (id, org_id, division_id, legal_entity_id, branch_id)
);

create table ops_workflow.dependencies (
  task_id uuid not null,
  predecessor_id uuid not null,
  org_id uuid not null,
  division_id uuid not null,
  legal_entity_id uuid not null,
  branch_id uuid not null,
  primary key (task_id, predecessor_id),
  check (task_id <> predecessor_id),
  foreign key (task_id, org_id, division_id, legal_entity_id, branch_id)
    references ops_workflow.tasks (id, org_id, division_id, legal_entity_id, branch_id),
  foreign key (predecessor_id, org_id, division_id, legal_entity_id, branch_id)
    references ops_workflow.tasks (id, org_id, division_id, legal_entity_id, branch_id)
);

alter table ops_workflow.rfq_routes enable row level security;
alter table ops_workflow.staff_scope enable row level security;
alter table ops_workflow.tasks enable row level security;
alter table ops_workflow.dependencies enable row level security;
revoke all on all tables in schema ops_workflow from public, anon, authenticated, service_role;
revoke all on all sequences in schema ops_workflow from public, anon, authenticated, service_role;

create index ops_workflow_history_idx on public.audit_log (entity_id, id desc)
  where entity = 'operations_task';
create index ops_workflow_replay_idx on public.audit_log (entity_id, actor_id, (details->>'idempotency_key'))
  where entity = 'operations_task' and details ? 'idempotency_key';
create index ops_workflow_staff_queue_idx on ops_workflow.tasks (legal_entity_id, branch_id, destination_department, id desc);
create index ops_workflow_rfq_review_event_idx on public.outbox_events (aggregate_id)
  where event_type = 'rfq.reviewed' and aggregate_type = 'rfq';

insert into public.site_settings (key, value, description, is_public)
values ('operations_workflow_enabled', 'false'::jsonb, 'Enable the departmental RFQ workflow pilot.', false)
on conflict (key) do nothing;

create function ops_workflow.require_staff(p_mutation boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.setting_bool('operations_workflow_enabled') then
    raise exception 'WORKFLOW_DISABLED';
  end if;
  if not public.is_staff() or not public.has_permission(auth.uid(), 'requests', 'view')
     or not exists (
       select 1 from auth.sessions s
       where s.id::text = auth.jwt()->>'session_id' and s.user_id = auth.uid()
         and (s.not_after is null or s.not_after > now())
     ) then
    raise exception 'FORBIDDEN';
  end if;
  if p_mutation and (not public.mfa_fresh() or not public.has_permission(auth.uid(), 'requests', 'edit')) then
    raise exception 'FORBIDDEN';
  end if;
end;
$$;

create function ops_workflow.has_scope(p_task ops_workflow.tasks, p_action text)
returns boolean language sql stable set search_path = '' as $$
  select public.in_division(p_task.division_id) and exists (
    select 1 from ops_workflow.staff_scope s
    where s.user_id = auth.uid() and s.legal_entity_id = p_task.legal_entity_id
      and s.branch_id = p_task.branch_id and s.department = p_task.destination_department
      and case p_action when 'view' then true when 'assign' then s.can_assign
                        when 'transition' then s.can_transition else false end
  );
$$;

create function ops_workflow.task_data(p_task ops_workflow.tasks)
returns jsonb language sql stable set search_path = '' as $$
  select (to_jsonb(p_task) - 'idempotency_key' - 'source_event_id' - 'reference_no')
    || jsonb_build_object('reference', 'OPS-' || p_task.reference_no::text,
      'dependencies', coalesce((
        select jsonb_agg(d.predecessor_id order by d.predecessor_id)
        from ops_workflow.dependencies d where d.task_id = p_task.id
      ), '[]'::jsonb));
$$;

create function ops_workflow.read_tasks(p_mode text, p_id uuid, p_after uuid, p_before bigint, p_limit integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_task ops_workflow.tasks;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_data jsonb;
  v_next text;
begin
  perform ops_workflow.require_staff(false);
  if p_mode = 'list' then
    with page as (
      select t as task, t.id
      from ops_workflow.tasks t
      join ops_workflow.staff_scope s on s.user_id = auth.uid()
        and s.legal_entity_id = t.legal_entity_id and s.branch_id = t.branch_id
        and s.department = t.destination_department
      where public.in_division(t.division_id) and (p_after is null or t.id < p_after)
      order by t.id desc limit v_limit + 1
    ), numbered as (
      select *, row_number() over (order by id desc) as n from page
    )
    select coalesce(jsonb_agg(ops_workflow.task_data(task) order by id desc) filter (where n <= v_limit), '[]'::jsonb),
           case when count(*) > v_limit then max(id::text) filter (where n = v_limit) end
      into v_data, v_next from numbered;
    return jsonb_build_object('data', v_data, 'next_cursor', v_next);
  end if;

  select * into v_task from ops_workflow.tasks where id = p_id;
  if not found or not ops_workflow.has_scope(v_task, 'view') then raise exception 'NOT_FOUND'; end if;
  if p_mode = 'get' then return jsonb_build_object('data', ops_workflow.task_data(v_task)); end if;
  if p_mode <> 'history' or p_mode is null then raise exception 'INVALID_INPUT'; end if;

  with page as (
    select a.id, a.action, a.actor_id, a.actor_kind, a.created_at, a.trace_id,
           a.before->>'status' as previous_status, a.after->>'status' as status,
           a.before->>'assignee_id' as previous_assignee_id, a.after->>'assignee_id' as assignee_id,
           a.after->'version' as version
    from public.audit_log a
    where a.entity = 'operations_task' and a.entity_id = p_id::text and (p_before is null or a.id < p_before)
    order by a.id desc limit v_limit + 1
  ), numbered as (
    select *, row_number() over (order by id desc) as n from page
  )
  select coalesce(jsonb_agg((to_jsonb(numbered) - 'n') || jsonb_build_object('id', id::text)
                  order by id desc) filter (where n <= v_limit), '[]'::jsonb),
         case when count(*) > v_limit then max(id::text) filter (where n = v_limit) end
    into v_data, v_next from numbered;
  return jsonb_build_object('data', v_data, 'next_cursor', v_next);
end;
$$;

create function ops_workflow.mutate_task(
  p_id uuid, p_action text, p_expected_version integer, p_key text, p_assignee uuid, p_status text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_task ops_workflow.tasks;
  v_before jsonb;
  v_after jsonb;
  v_prior public.audit_log;
  v_request jsonb := jsonb_build_object('action', p_action, 'version', p_expected_version,
                                        'assignee', p_assignee, 'status', p_status);
begin
  perform ops_workflow.require_staff(true);
  if p_key is null or p_key !~ '^[A-Za-z0-9._:-]{1,128}$'
     or p_expected_version is null or p_expected_version < 1
     or p_action is null or p_action not in ('assign', 'transition')
     or (p_action = 'assign' and p_status is not null)
     or (p_action = 'transition' and (p_status is null or p_assignee is not null)) then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_task from ops_workflow.tasks where id = p_id;
  if not found or not ops_workflow.has_scope(v_task, 'view') then raise exception 'NOT_FOUND'; end if;
  if not ops_workflow.has_scope(v_task, p_action) then raise exception 'FORBIDDEN'; end if;
  select * into strict v_task from ops_workflow.tasks where id = p_id for update;

  select * into v_prior from public.audit_log
    where entity = 'operations_task' and entity_id = p_id::text and actor_id = auth.uid()
      and details ? 'idempotency_key' and details->>'idempotency_key' = p_key;
  if found then
    if v_prior.details->'request' is distinct from v_request then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return jsonb_build_object('data', v_prior.after);
  end if;
  if v_task.version <> p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  if v_task.status in ('completed', 'cancelled') then raise exception 'INVALID_TRANSITION'; end if;
  v_before := ops_workflow.task_data(v_task);

  if p_action = 'assign' then
    if p_assignee is not null and not exists (
      select 1 from ops_workflow.staff_scope s
      join public.profiles pr on pr.id = s.user_id and pr.active
      where s.user_id = p_assignee and s.legal_entity_id = v_task.legal_entity_id
        and s.branch_id = v_task.branch_id and s.department = v_task.destination_department
        and s.can_transition and public.has_permission(p_assignee, 'requests', 'view')
        and public.has_permission(p_assignee, 'requests', 'edit')
        and exists (select 1 from public.user_roles ur join public.roles r on r.code = ur.role_code
                    where ur.user_id = p_assignee and r.is_staff)
        and (exists (select 1 from public.division_members d where d.user_id = p_assignee and d.division_id = v_task.division_id)
          or exists (select 1 from public.user_roles ur where ur.user_id = p_assignee
                       and ur.role_code in ('admin', 'finance', 'support')))
    ) then raise exception 'INVALID_ASSIGNEE'; end if;
    update ops_workflow.tasks set assignee_id = p_assignee, version = version + 1, updated_at = clock_timestamp()
      where id = p_id returning * into v_task;
  else
    if not coalesce(case v_task.status
      when 'pending' then p_status in ('ready', 'blocked', 'cancelled')
      when 'ready' then p_status in ('in_progress', 'blocked', 'cancelled')
      when 'in_progress' then p_status in ('blocked', 'completed', 'cancelled')
      when 'blocked' then p_status in ('ready', 'cancelled')
      end, false) then raise exception 'INVALID_TRANSITION'; end if;
    if p_status in ('ready', 'in_progress', 'completed') and exists (
      select 1 from ops_workflow.dependencies d join ops_workflow.tasks t on t.id = d.predecessor_id
      where d.task_id = p_id and t.status <> 'completed'
    ) then raise exception 'MISSING_DEPENDENCY'; end if;
    if p_status = 'completed' and (
      v_task.approval_id is not null or not exists (
        select 1 from public.rfqs r
        join public.outbox_events e on e.aggregate_id = r.id
          and e.aggregate_type = 'rfq' and e.event_type = 'rfq.reviewed'
        where r.id = v_task.reference_id and r.org_id = v_task.org_id and r.division_id = v_task.division_id
          and r.status in ('assigned', 'quoting', 'quoted', 'accepted')
      )
    ) then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    update ops_workflow.tasks set status = p_status, version = version + 1, updated_at = clock_timestamp()
      where id = p_id returning * into v_task;
  end if;

  v_after := ops_workflow.task_data(v_task);
  insert into public.audit_log (actor_id, actor_kind, action, entity, entity_id, org_id, division_id, trace_id, before, after, details)
  values (auth.uid(), 'staff', 'operations_task.' || p_action, 'operations_task', p_id::text,
          v_task.org_id, v_task.division_id, v_task.trace_id, v_before, v_after,
          jsonb_build_object('idempotency_key', p_key, 'request', v_request));
  return jsonb_build_object('data', v_after);
end;
$$;

create function ops_workflow.ingest_rfq(p_event uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_event public.outbox_events;
  v_rfq public.rfqs;
  v_route ops_workflow.rfq_routes;
  v_task ops_workflow.tasks;
begin
  if not public.setting_bool('operations_workflow_enabled') then return 'disabled'; end if;
  select * into v_event from public.outbox_events
   where id = p_event and event_type = 'rfq.submitted' and aggregate_type = 'rfq';
  if not found then raise exception 'INVALID_EVENT'; end if;
  select * into v_rfq from public.rfqs where id = v_event.aggregate_id for share;
  if not found then return 'skipped'; end if;
  if v_event.payload->>'org_id' is distinct from v_rfq.org_id::text then raise exception 'INVALID_EVENT'; end if;
  if v_rfq.status not in ('submitted', 'assigned', 'quoting', 'quoted', 'accepted') then return 'skipped'; end if;

  select r.* into v_route from ops_workflow.rfq_routes r
  join public.legal_entities le on le.id = r.legal_entity_id and le.status = 'active'
  join public.branches b on b.id = r.branch_id and b.active
  where r.org_id = v_rfq.org_id and r.division_id = v_rfq.division_id;
  if not found then return 'unrouted'; end if;

  insert into ops_workflow.tasks (
    reference_id, org_id, division_id, legal_entity_id, branch_id, source_department,
    destination_department, kind, status, idempotency_key, source_event_id, trace_id, due_at
  )
  values (
    v_rfq.id, v_rfq.org_id, v_rfq.division_id, v_route.legal_entity_id, v_route.branch_id, 'core',
    'sales', 'sales.rfq_review', 'ready', 'sales.rfq_review:' || v_rfq.id::text, v_event.id,
    coalesce(v_event.trace_id, v_rfq.trace_id, v_event.id::text), v_rfq.expires_at
  )
  on conflict (kind, reference_id) do nothing returning * into v_task;
  if not found then return 'duplicate'; end if;

  insert into public.audit_log (actor_kind, action, entity, entity_id, org_id, division_id, trace_id, after)
  values ('system', 'operations_task.created', 'operations_task', v_task.id::text,
          v_task.org_id, v_task.division_id, v_task.trace_id, ops_workflow.task_data(v_task));
  return 'created';
end;
$$;

-- Only these RPCs are exposed in the public Data API schema. The definer bodies live in a private schema.
create function public.ops_v1_read_tasks(
  p_mode text, p_id uuid default null, p_after uuid default null, p_before bigint default null, p_limit integer default 25
)
returns jsonb language sql security invoker set search_path = '' as $$
  select ops_workflow.read_tasks(p_mode, p_id, p_after, p_before, p_limit);
$$;

create function public.ops_v1_mutate_task(
  p_id uuid, p_action text, p_expected_version integer, p_key text, p_assignee uuid default null, p_status text default null
)
returns jsonb language sql security invoker set search_path = '' as $$
  select ops_workflow.mutate_task(p_id, p_action, p_expected_version, p_key, p_assignee, p_status);
$$;

create function public.ops_v1_ingest_rfq(p_event uuid)
returns text language sql security invoker set search_path = '' as $$
  select ops_workflow.ingest_rfq(p_event);
$$;

revoke all on all functions in schema ops_workflow from public, anon, authenticated, service_role;
revoke all on function public.ops_v1_read_tasks(text, uuid, uuid, bigint, integer),
  public.ops_v1_mutate_task(uuid, text, integer, text, uuid, text), public.ops_v1_ingest_rfq(uuid)
  from public, anon, authenticated, service_role;
grant execute on function ops_workflow.read_tasks(text, uuid, uuid, bigint, integer),
  ops_workflow.mutate_task(uuid, text, integer, text, uuid, text),
  public.ops_v1_read_tasks(text, uuid, uuid, bigint, integer),
  public.ops_v1_mutate_task(uuid, text, integer, text, uuid, text) to authenticated;
grant execute on function ops_workflow.ingest_rfq(uuid), public.ops_v1_ingest_rfq(uuid) to service_role;
