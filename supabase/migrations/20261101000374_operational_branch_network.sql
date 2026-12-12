-- Operations hierarchy only. The contracting entity and document switch date are independent.
create table ops_workflow.branch_network (
  branch_id uuid primary key references public.branches,
  legal_entity_id uuid not null references public.legal_entities,
  receives_src_from timestamptz
);
create unique index one_default_sourcing_branch on ops_workflow.branch_network ((true))
  where receives_src_from is not null;
alter table ops_workflow.branch_network enable row level security;
revoke all on ops_workflow.branch_network from public,anon,authenticated,service_role;

create or replace function ops_workflow.ingest_rfq(p_event uuid)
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

  -- Materialise the default only for new, submitted sourcing requests.
  -- Explicit per-organisation routes always win, including a paused route.
  if v_rfq.status='submitted' and v_rfq.division_id=public.division_id_of('SRC') then
    insert into ops_workflow.rfq_routes(org_id,division_id,legal_entity_id,branch_id,handoffs_enabled)
      select v_rfq.org_id,v_rfq.division_id,n.legal_entity_id,n.branch_id,true
      from ops_workflow.branch_network n
      join public.branches b on b.id=n.branch_id and b.active
      join public.legal_entities le on le.id=n.legal_entity_id and (le.status='active' or (le.status='upcoming' and le.code='HK-SANFORD'))
      where n.receives_src_from is not null and v_rfq.created_at>=n.receives_src_from
        and v_event.created_at>=n.receives_src_from
        and not exists(select 1 from ops_workflow.rfq_routes r
          where r.org_id=v_rfq.org_id and r.division_id=v_rfq.division_id)
    on conflict (org_id,division_id) do nothing;
  end if;
  select r.* into v_route from ops_workflow.rfq_routes r
  join public.legal_entities le on le.id = r.legal_entity_id
  join public.branches b on b.id = r.branch_id and b.active
  left join ops_workflow.branch_network n on n.branch_id=r.branch_id and n.legal_entity_id=r.legal_entity_id
  where r.org_id = v_rfq.org_id and r.division_id = v_rfq.division_id
    and (le.status='active' or (le.status='upcoming' and le.code='HK-SANFORD' and n.branch_id is not null and r.division_id=public.division_id_of('SRC')))
    and (n.receives_src_from is null or (v_rfq.status='submitted' and v_rfq.created_at>=n.receives_src_from and v_event.created_at>=n.receives_src_from));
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

create function public.ops_v1_branch_directory()
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not public.is_admin() or not public.staff_aal_ok() or auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'parent',le.legal_name,'city',b.city,'active',b.active,
    'receiving',b.active and le.status in ('active','upcoming') and coalesce(n.receives_src_from<=now(),false)
      and public.setting_bool('operations_workflow_enabled')
    ) order by b.active desc,b.city),'[]'::jsonb)
    from ops_workflow.branch_network n join public.branches b on b.id=n.branch_id
    join public.legal_entities le on le.id=n.legal_entity_id);
end;
$$;
revoke all on function public.ops_v1_branch_directory() from public,anon,authenticated,service_role;
grant execute on function public.ops_v1_branch_directory() to authenticated;
