-- Record Sales review in the RFQ domain before the independent workflow task can complete.
create function ops_workflow.review_rfq(p_rfq_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_task ops_workflow.tasks;
  v_rfq public.rfqs;
begin
  perform ops_workflow.require_staff(true);

  select * into v_task from ops_workflow.tasks
    where kind = 'sales.rfq_review' and reference_id = p_rfq_id;
  if not found or not ops_workflow.has_scope(v_task, 'view') then raise exception 'NOT_FOUND'; end if;
  if not ops_workflow.has_scope(v_task, 'transition') then raise exception 'FORBIDDEN'; end if;

  select * into v_rfq from public.rfqs
    where id = p_rfq_id and org_id = v_task.org_id and division_id = v_task.division_id
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_rfq.status = 'submitted' then
    if v_task.status in ('completed', 'cancelled') then raise exception 'INVALID_TRANSITION'; end if;
    update public.rfqs set status = 'assigned' where id = p_rfq_id;
    perform public.log_status('rfq', p_rfq_id, 'submitted', 'assigned', 'Sales reviewed RFQ');
    v_rfq.status := 'assigned';
  elsif v_rfq.status not in ('assigned', 'quoting', 'quoted', 'accepted') or not exists (
    select 1 from public.outbox_events
    where aggregate_id = p_rfq_id and aggregate_type = 'rfq' and event_type = 'rfq.reviewed'
  ) then
    raise exception 'INVALID_TRANSITION';
  end if;

  return jsonb_build_object('data', jsonb_build_object('id', p_rfq_id, 'status', v_rfq.status));
end;
$$;

-- Same authenticated identity and exact operational scope as the Sales task.
create function public.ops_v1_review_rfq(p_rfq_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select ops_workflow.review_rfq(p_rfq_id);
$$;

revoke all on function ops_workflow.review_rfq(uuid), public.ops_v1_review_rfq(uuid)
  from public, anon, authenticated, service_role;
grant execute on function ops_workflow.review_rfq(uuid), public.ops_v1_review_rfq(uuid) to authenticated;
