-- Opt in per route. No backfill or customer-facing quote writes.
alter table ops_workflow.rfq_routes add column handoffs_enabled boolean not null default false;
alter table ops_workflow.tasks drop constraint tasks_kind_check,
  add constraint tasks_kind_check check (
    (kind, source_department, destination_department) in (
      ('sales.rfq_review','core','sales'),
      ('catalog.sourcing','sales','catalog'),
      ('logistics.freight_quote','catalog','logistics')
    )
  );

-- Keep private sourcing evidence out of task summaries, history and replay payloads.
create table ops_workflow.supplier_nominations (
  task_id uuid primary key references ops_workflow.tasks,
  supplier_id uuid not null references public.suppliers,
  actor_id uuid not null references public.profiles,
  request_key text not null,
  created_at timestamptz not null default now()
);
alter table ops_workflow.supplier_nominations enable row level security;
revoke all on ops_workflow.supplier_nominations from public, anon, authenticated, service_role;

create function ops_workflow.handoff() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  child ops_workflow.tasks;
  next_kind text;
  rfq_status text;
begin
  -- This pilot has no verified freight result yet. Sales evidence cannot clear it.
  if new.kind = 'logistics.freight_quote' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind = 'catalog.sourcing' and not exists (
    select 1 from ops_workflow.supplier_nominations where task_id = new.id and actor_id = auth.uid()
  ) then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;

  perform 1 from ops_workflow.rfq_routes
    where org_id = new.org_id and division_id = new.division_id and legal_entity_id = new.legal_entity_id
      and branch_id = new.branch_id and handoffs_enabled for share;
  if not found then
    if new.kind = 'catalog.sourcing' then raise exception 'WORKFLOW_DISABLED'; end if;
    return new;
  end if;
  select status into rfq_status from public.rfqs where id = new.reference_id
    and org_id = new.org_id and division_id = new.division_id for share;
  if not found or rfq_status not in ('assigned','quoting') then
    if new.kind = 'catalog.sourcing' then raise exception 'INVALID_TRANSITION'; end if;
    return new;
  end if;

  next_kind := case new.kind when 'sales.rfq_review' then 'catalog.sourcing' else 'logistics.freight_quote' end;
  insert into ops_workflow.tasks (
    reference_id, org_id, division_id, legal_entity_id, branch_id, source_department,
    destination_department, kind, status, idempotency_key, source_event_id, trace_id, priority
  ) values (
    new.reference_id, new.org_id, new.division_id, new.legal_entity_id, new.branch_id,
    new.destination_department, split_part(next_kind,'.',1), next_kind, 'ready',
    next_kind || ':' || new.reference_id, new.source_event_id, new.trace_id, new.priority
  ) returning * into child;
  insert into ops_workflow.dependencies values
    (child.id, new.id, new.org_id, new.division_id, new.legal_entity_id, new.branch_id);
  insert into public.audit_log (actor_kind, action, entity, entity_id, org_id, division_id, trace_id, after)
    values ('system', 'operations_task.created', 'operations_task', child.id::text,
      child.org_id, child.division_id, child.trace_id, ops_workflow.task_data(child));
  return new;
end;
$$;
revoke all on function ops_workflow.handoff() from public, anon, authenticated, service_role;
create trigger rfq_handoff after update of status on ops_workflow.tasks
  for each row when (old.status = 'in_progress' and new.status = 'completed')
  execute function ops_workflow.handoff();

create function ops_workflow.nominate_supplier(p_id uuid, p_expected_version integer, p_key text, p_supplier uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t ops_workflow.tasks;
  prior ops_workflow.supplier_nominations;
begin
  perform ops_workflow.require_staff(true);
  if p_supplier is null or p_key is null or p_key !~ '^[A-Za-z0-9._:-]{1,128}$'
    or p_expected_version is null or p_expected_version < 1 then raise exception 'INVALID_INPUT'; end if;
  select * into t from ops_workflow.tasks where id = p_id and kind = 'catalog.sourcing' for update;
  if not found or not ops_workflow.has_scope(t,'view') then raise exception 'NOT_FOUND'; end if;
  if not ops_workflow.has_scope(t,'transition') or public.distributor_restricted() then raise exception 'FORBIDDEN'; end if;
  select * into prior from ops_workflow.supplier_nominations where task_id = p_id;
  if found then
    if prior.actor_id <> auth.uid() or prior.request_key <> p_key or prior.supplier_id <> p_supplier
      then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  else
    if t.version <> p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
    if t.status <> 'in_progress' then raise exception 'INVALID_TRANSITION'; end if;
    perform 1 from public.suppliers where id = p_supplier and division_id = t.division_id
      and verified and identity_status = 'ok' and archived_at is null for share;
    if not found then raise exception 'INVALID_INPUT'; end if;
    perform 1 from public.supplier_switches where supplier_id = p_supplier and not rfq_replies for share;
    if found then raise exception 'INVALID_INPUT'; end if;
    insert into ops_workflow.supplier_nominations(task_id,supplier_id,actor_id,request_key)
      values (p_id,p_supplier,auth.uid(),p_key);
  end if;
  return ops_workflow.mutate_task(p_id,'transition',p_expected_version,p_key,null,'completed');
end;
$$;
create function public.ops_v1_nominate_supplier(p_id uuid, p_expected_version integer, p_key text, p_supplier uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select ops_workflow.nominate_supplier(p_id,p_expected_version,p_key,p_supplier);
$$;
revoke all on function ops_workflow.nominate_supplier(uuid,integer,text,uuid),
  public.ops_v1_nominate_supplier(uuid,integer,text,uuid) from public, anon, authenticated, service_role;
grant execute on function ops_workflow.nominate_supplier(uuid,integer,text,uuid),
  public.ops_v1_nominate_supplier(uuid,integer,text,uuid) to authenticated;
