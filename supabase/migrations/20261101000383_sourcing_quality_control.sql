-- Only sourcing orders linked to a managed revision enter this workflow.
alter table ops_workflow.staff_scope drop constraint staff_scope_department_check,
 add constraint staff_scope_department_check check(department in ('sales','catalog','logistics','finance','core','procurement','qc','warehouse'));
alter table ops_workflow.tasks drop constraint tasks_source_department_check,
 add constraint tasks_source_department_check check(source_department in ('sales','catalog','logistics','finance','core','procurement','qc')),
 drop constraint tasks_destination_department_check,
 add constraint tasks_destination_department_check check(destination_department in ('sales','catalog','logistics','finance','core','procurement','qc','warehouse')),
 drop constraint tasks_kind_check,
 add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance'),('procurement.review','finance','procurement'),('qc.inspect','procurement','qc'),('warehouse.receive','qc','warehouse')
 ));


alter table ops_workflow.staff_scope add column can_inspect boolean not null default false;
update ops_workflow.staff_scope s set can_inspect=true from public.user_roles u,public.branches b,public.legal_entities l
 where s.department='qc' and b.id=s.branch_id and b.city='Foshan' and l.id=s.legal_entity_id
 and l.code='HK-SANFORD' and u.user_id=s.user_id and u.role_code='admin';
insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_assign,can_transition)
 select user_id,legal_entity_id,branch_id,'warehouse',false,false from ops_workflow.staff_scope
 where department='qc' and can_inspect on conflict do nothing;

create table ops_workflow.inspections(
 task_id uuid not null references ops_workflow.tasks, round_no integer not null check(round_no>0),
 order_id uuid not null references public.orders, inspector uuid not null references public.profiles,
 due date not null, scheduled_by uuid not null references public.profiles,
 state text not null check(state in ('scheduled','fail','conditional','review','passed')),
 checks jsonb, notes text, rework text, reviewer uuid references public.profiles check(reviewer<>inspector),
 report uuid references public.documents, submitted_at timestamptz, released_at timestamptz,
 primary key(task_id,round_no)
);
create unique index qc_one_release on ops_workflow.inspections(order_id) where state='passed';
-- Keep small, immutable attachments separate from queue and buyer-facing report reads.
create table ops_workflow.qc_files(
 task_id uuid not null, round_no integer not null, mime text not null, content bytea not null
 check(octet_length(content) between 16 and 2097152),
 primary key(task_id,round_no,mime), foreign key(task_id,round_no) references ops_workflow.inspections
);
alter table ops_workflow.inspections enable row level security;
alter table ops_workflow.qc_files enable row level security;
revoke all on ops_workflow.inspections,ops_workflow.qc_files from public,anon,authenticated,service_role;

create function ops_workflow.qc_gate() returns trigger language plpgsql security definer set search_path='' as $$
declare oid_ uuid; released boolean;
begin
 if tg_table_name='orders' then oid_:=new.id; else oid_:=new.order_id; end if;
 if not exists(select from ops_workflow.quote_revisions where order_id=oid_) then return new; end if;
 if tg_table_name='documents' then
   if not exists(select from ops_workflow.inspections where order_id=oid_ and state='passed'
    and reviewer=auth.uid() and report is null) then raise exception 'QC_REPORT_REVIEW_REQUIRED'; end if;
   return new;
 end if;
 select exists(select from ops_workflow.inspections i join ops_workflow.tasks t on t.id=i.task_id
  where i.order_id=oid_ and i.state='passed' and i.report is not null and t.status='completed') into released;
 if tg_table_name='shipments' then
   if not released or exists(select from public.orders where id=oid_ and
     (inspection_status='defect_raised' or status in ('cancelled','disputed')))
   then raise exception 'QC_HOLD'; end if;
 elsif new.status is distinct from old.status and new.status in ('balance_pending','balance_paid','ready_to_ship','shipped','delivered','closed')
 and (not released or new.inspection_status='defect_raised') then raise exception 'QC_HOLD';
 end if;
 return new;
end;
$$;
revoke all on function ops_workflow.qc_gate() from public,anon,authenticated,service_role;
create trigger ops_quality_gate before update of status on public.orders for each row execute function ops_workflow.qc_gate();
create trigger ops_quality_dispatch before insert or update of order_id,status on public.shipments
 for each row when(new.order_id is not null) execute function ops_workflow.qc_gate();
create trigger ops_quality_report before insert or update of status on public.documents
 for each row when(new.doc_type='qc_report' and new.order_id is not null) execute function ops_workflow.qc_gate();

CREATE OR REPLACE FUNCTION ops_workflow.handoff()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  child ops_workflow.tasks;
  next_kind text;
  rfq_status text;
begin
  if new.kind='warehouse.receive' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind='qc.inspect' then
    if not exists(select from ops_workflow.inspections where task_id=new.id and state='passed' and report is not null)
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    next_kind:='warehouse.receive';
  elsif new.kind='procurement.review' then
    if not exists(select from ops_workflow.purchase_orders p join public.orders o on o.id=p.order_id
      where p.task_id=new.id and p.state='qc' and o.status='qc')
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    next_kind:='qc.inspect';
  elsif new.kind='finance.clearance' then
    if not exists(select from ops_workflow.bank_reviews b join public.orders o on o.id=b.order_id
      where b.task_id=new.id and b.checker=auth.uid() and b.payment_id is not null and b.state='approved'
      and o.status='deposit_paid' and o.paid_cents>=coalesce(nullif(o.deposit_cents,0),o.total_cents))
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    next_kind:='procurement.review';
  else
  if new.kind='sales.prepare_quote' then
    if not exists(select from ops_workflow.quote_revisions v
      join public.pricing_quote_acceptances a on a.target_type='quote' and a.target_id=v.quote_id
      where v.task_id=new.id and v.order_id is not null)
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    return new;
  end if;
  if new.kind = 'logistics.freight_quote' and not exists (
    select 1 from ops_workflow.freight_results where task_id=new.id
      and actor_id=auth.uid() and valid_until>clock_timestamp()
  ) then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind = 'catalog.sourcing' and not exists (
    select 1 from ops_workflow.supplier_nominations where task_id = new.id and actor_id = auth.uid()
  ) then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;

  perform 1 from ops_workflow.rfq_routes
    where org_id = new.org_id and division_id = new.division_id and legal_entity_id = new.legal_entity_id
      and branch_id = new.branch_id and handoffs_enabled for share;
  if not found then
    if new.kind <> 'sales.rfq_review' then raise exception 'WORKFLOW_DISABLED'; end if;
    return new;
  end if;
  select status into rfq_status from public.rfqs where id = new.reference_id
    and org_id = new.org_id and division_id = new.division_id for share;
  if not found or rfq_status not in ('assigned','quoting') then
    if new.kind <> 'sales.rfq_review' then raise exception 'INVALID_TRANSITION'; end if;
    return new;
  end if;

  next_kind := case new.kind when 'sales.rfq_review' then 'catalog.sourcing' when 'catalog.sourcing' then 'logistics.freight_quote' else 'sales.prepare_quote' end;
  end if;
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
$function$
;
create trigger inspection_handoff after update of status on ops_workflow.tasks
 for each row when(old.kind='qc.inspect' and old.status='ready' and new.status='completed')
 execute function ops_workflow.handoff();

create function ops_workflow.quality(p_rfq uuid,p_action text,p_round integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; i ops_workflow.inspections; staff jsonb; history jsonb;
 who uuid; due_on date; today date:=(now() at time zone 'Asia/Shanghai')::date;
 note text:=btrim(p_data->>'note'); result text:=p_data->>'result'; items jsonb:=p_data->'checks';
 f record; bytes bytea; doc uuid;
begin
 perform ops_workflow.require_staff(p_action not in ('read','file'));
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='qc.inspect' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not ops_workflow.has_scope(t,'view') then raise exception 'FORBIDDEN'; end if;
 select jsonb_agg(jsonb_build_object('id',s.user_id,'name',coalesce(nullif(p.full_name,''),'Admin '||left(s.user_id::text,6)))) into staff
 from ops_workflow.staff_scope s join public.profiles p on p.id=s.user_id
 join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
 where s.department='qc' and s.can_inspect and s.branch_id=t.branch_id and s.legal_entity_id=t.legal_entity_id;
 if staff is null or not (staff @> jsonb_build_array(jsonb_build_object('id',auth.uid()))) then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.purchase_orders po on po.order_id=x.id
 join ops_workflow.dependencies d on d.predecessor_id=po.task_id
 where d.task_id=t.id and po.state='qc' and x.org_id=t.org_id and x.rfq_id=p_rfq for update of x;
 select * into i from ops_workflow.inspections where task_id=t.id order by round_no desc limit 1;
 if p_action='read' then
   select jsonb_agg(jsonb_build_object('round',r.round_no,'state',r.state,'due',r.due,'inspector',r.inspector,
     'notes',r.notes,'checks',r.checks,'rework',r.rework,'files',coalesce((select jsonb_agg(mime) from ops_workflow.qc_files
      where task_id=t.id and round_no=r.round_no),'[]')) order by r.round_no desc)
   into history from ops_workflow.inspections r where r.task_id=t.id;
   return jsonb_build_object('staff',staff,'history',coalesce(history,'[]'),'today',today,'me',auth.uid(),
     'order',o.code,'product',o.title,'quantity',o.quantity,'status',o.status);
 elsif p_action='file' then
   return (select to_jsonb(encode(content,'base64')) from ops_workflow.qc_files
     where task_id=t.id and round_no=p_round and mime=p_data->>'mime');
 end if;
 if not public.can('orders','edit') or p_action is null then raise exception 'FORBIDDEN'; end if;
 perform public.require_step_up();
 if t.status<>'ready' or o.status<>'qc' or p_round is distinct from coalesce(i.round_no,0)
 or o.inspection_status='defect_raised' then raise exception 'QC_STAGE'; end if;
 if p_action='schedule' then
   who:=(p_data->>'inspector')::uuid; due_on:=(p_data->>'due')::date;
   if i.state in ('review','passed') or due_on is null or not isfinite(due_on) or due_on<today
    or not (staff @> jsonb_build_array(jsonb_build_object('id',who))) then raise exception 'QC_SCHEDULE'; end if;
   if i.state='scheduled' then
     update ops_workflow.inspections set inspector=who,due=due_on,scheduled_by=auth.uid()
      where task_id=t.id and round_no=i.round_no;
   else
     if i.state in ('fail','conditional') and coalesce(length(note),0) not between 5 and 1500 then raise exception 'REWORK_REQUIRED'; end if;
     insert into ops_workflow.inspections(task_id,round_no,order_id,inspector,due,scheduled_by,state,rework)
     values(t.id,p_round+1,o.id,who,due_on,auth.uid(),'scheduled',note) returning * into i;
   end if;
   update ops_workflow.tasks set assignee_id=who,due_at=(due_on+time '17:00') at time zone 'Asia/Shanghai',
    version=version+1,updated_at=clock_timestamp() where id=t.id;
 elsif p_action='submit' then
   if i.state is distinct from 'scheduled' or i.inspector<>auth.uid() or today<i.due then raise exception 'QC_ASSIGNMENT'; end if;
   if result is null or result not in ('fail','conditional','pass') or coalesce(length(note),0) not between 5 and 2000
    or jsonb_typeof(items) is distinct from 'object' or not (items ?& array['quantity','specification','function','packaging'])
    or exists(select from jsonb_each(items) where value not in ('true'::jsonb,'false'::jsonb)
      or key not in ('quantity','specification','function','packaging'))
    or (result='pass' and exists(select from jsonb_each(items) where value='false'::jsonb))
    then raise exception 'QC_CHECKLIST'; end if;
   if jsonb_typeof(p_data->'files') is distinct from 'object' or p_data->'files'='{}'::jsonb then raise exception 'QC_EVIDENCE'; end if;
   for f in select * from jsonb_each_text(p_data->'files') loop
     bytes:=decode(f.value,'base64');
     if bytes is null or octet_length(bytes) not between 16 and 2097152 or not (case f.key
       when 'image/jpeg' then starts_with(encode(substr(bytes,1,3),'hex'),'ffd8ff')
       when 'image/png' then substr(bytes,1,8)=decode('89504e470d0a1a0a','hex')
       when 'application/pdf' then substr(bytes,1,5)=decode('255044462d','hex')
       else false end) then raise exception 'QC_EVIDENCE'; end if;
     insert into ops_workflow.qc_files values(t.id,p_round,f.key,bytes);
   end loop;
   update ops_workflow.inspections set state=case when result='pass' then 'review' else result end,
     notes=note,checks=items,submitted_at=clock_timestamp() where task_id=t.id and round_no=p_round;
   update ops_workflow.tasks set assignee_id=null,due_at=null,version=version+1,updated_at=clock_timestamp() where id=t.id;
 elsif p_action in ('return','release') then
   if i.state is distinct from 'review' or i.inspector=auth.uid() then raise exception 'QC_REVIEWER'; end if;
   if coalesce(length(note),0) not between 5 and 2000 then raise exception 'QC_SUMMARY'; end if;
   update ops_workflow.inspections set reviewer=auth.uid(),state=case when p_action='return' then 'conditional' else 'passed' end,
     notes=case when p_action='return' then notes||chr(10)||'Review: '||note else notes end
     where task_id=t.id and round_no=p_round;
   if p_action='release' then
     doc:=(public.save_order_qc_report(o.id,note,'pass')->>'document_id')::uuid;
     if doc is null then raise exception 'QC_REPORT_REQUIRED'; end if;
     update ops_workflow.inspections set report=doc,released_at=clock_timestamp() where task_id=t.id and round_no=p_round;
     update ops_workflow.tasks set status='completed',version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
     insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
     values('staff',auth.uid(),'operations_task.transition','operations_task',t.id::text,t.org_id,t.division_id,t.trace_id,ops_workflow.task_data(t));
   end if;
 else raise exception 'INVALID_INPUT'; end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_qc.'||p_action,'operations_qc',t.id::text,t.org_id,t.division_id,t.trace_id,
 jsonb_build_object('round',i.round_no,'result',result,'document',doc,'inspector',who,'due',due_on));
 return jsonb_build_object('ok',true);
end;
$$;
create function public.ops_v1_quality(p_rfq uuid,p_action text,p_round integer default null,p_data jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.quality(p_rfq,p_action,p_round,p_data);
$$;
revoke all on function ops_workflow.quality(uuid,text,integer,jsonb),public.ops_v1_quality(uuid,text,integer,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.quality(uuid,text,integer,jsonb),public.ops_v1_quality(uuid,text,integer,jsonb) to authenticated;
