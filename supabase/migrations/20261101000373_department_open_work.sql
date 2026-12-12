-- A separate scoped list keeps departmental tasks out of legacy approval counts.
create function ops_workflow.open_work(p_division uuid, p_before bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
begin
  perform ops_workflow.require_staff(false);
  if p_before is not null and p_before<1 then raise exception 'INVALID_INPUT'; end if;
  with page as (
    select t.reference_no,t.kind,t.status,t.reference_id,t.due_at,t.priority,
      case when t.assignee_id is null then 'Unassigned' when t.assignee_id=auth.uid() then 'Me' else 'Team' end as owner
    from ops_workflow.tasks t
    where t.status not in ('completed','cancelled')
      and (p_division is null or t.division_id=p_division)
      and (p_before is null or t.reference_no<p_before)
      and ops_workflow.has_scope(t,'view')
    order by t.reference_no desc limit 26
  ), numbered as (
    select *,row_number() over(order by reference_no desc) as n from page
  )
  select jsonb_build_object('data',coalesce(jsonb_agg(
    (to_jsonb(numbered)-'n'-'reference_no') || jsonb_build_object('reference','OPS-'||reference_no)
    order by reference_no desc) filter(where n<=25),'[]'::jsonb),
    'next_cursor',case when count(*)>25 then max(reference_no) filter(where n=25)::text end)
  into result from numbered;
  return result;
end;
$$;
create function public.ops_v1_open_work(p_division uuid default null,p_before bigint default null)
returns jsonb language sql security invoker set search_path='' as $$
  select ops_workflow.open_work(p_division,p_before);
$$;
revoke all on function ops_workflow.open_work(uuid,bigint), public.ops_v1_open_work(uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function ops_workflow.open_work(uuid,bigint), public.ops_v1_open_work(uuid,bigint) to authenticated;
