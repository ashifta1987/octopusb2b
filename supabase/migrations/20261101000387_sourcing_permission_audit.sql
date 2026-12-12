-- Explicit department actions. Keep general task editing separate from business decisions.
alter table ops_workflow.staff_scope
 add column can_dispatch boolean not null default false check(not can_dispatch or department='logistics'),
 add column can_resolve boolean not null default false check(not can_resolve or department='support');

create function ops_workflow.active_staff(uid uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.profiles p join auth.users a on a.id=p.id
  join public.user_roles u on u.user_id=p.id join public.roles r on r.code=u.role_code and r.is_staff
  where p.id=uid and p.active and a.deleted_at is null and (a.banned_until is null or a.banned_until<=now()));
$$;
revoke all on function ops_workflow.active_staff(uuid) from public,anon,authenticated,service_role;

create function ops_workflow.audit_assignment() returns trigger language plpgsql security definer set search_path='' as $$
declare s ops_workflow.staff_scope;
begin
 if tg_op='UPDATE' and new is not distinct from old then return new; end if;
 if tg_op='DELETE' then s:=old; else s:=new; end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,division_id,before,after)
 values(case when auth.uid() is null then 'system' else 'staff' end,auth.uid(),'operations_access.'||lower(tg_op),
  'operations_assignment',s.user_id::text,public.division_id_of('SRC'),
  case when tg_op<>'INSERT' then to_jsonb(old) end,case when tg_op<>'DELETE' then to_jsonb(new) end);
 return null;
end;
$$;
revoke all on function ops_workflow.audit_assignment() from public,anon,authenticated,service_role;
create trigger assignment_audit after insert or update or delete on ops_workflow.staff_scope
 for each row execute function ops_workflow.audit_assignment();

update ops_workflow.staff_scope s set can_dispatch=(s.department='logistics' and s.can_transition),can_resolve=s.department='support'
 from public.user_roles u,public.legal_entities l,public.branches b
 where s.department in ('logistics','support') and u.user_id=s.user_id and u.role_code='admin'
 and l.id=s.legal_entity_id and l.code='HK-SANFORD' and b.id=s.branch_id and b.city='Foshan'
 and ops_workflow.active_staff(s.user_id);

CREATE OR REPLACE FUNCTION ops_workflow.require_staff(p_mutation boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if public.setting_bool('operations_workflow_enabled') is not true then
    raise exception 'WORKFLOW_DISABLED';
  end if;
  if not ops_workflow.active_staff(auth.uid()) or public.is_staff() is not true or not public.has_permission(auth.uid(), 'requests', 'view')
     or not exists (
       select 1 from auth.sessions s
       where s.id::text = auth.jwt()->>'session_id' and s.user_id = auth.uid()
         and (s.not_after is null or s.not_after > now())
     ) then
    raise exception 'FORBIDDEN';
  end if;
  if p_mutation and (public.mfa_fresh() is not true or not public.has_permission(auth.uid(), 'requests', 'edit')) then
    raise exception 'FORBIDDEN';
  end if;
end;
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.mutate_task(p_id uuid, p_action text, p_expected_version integer, p_key text, p_assignee uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if v_task.kind in ('logistics.dispatch','support.aftercare','warehouse.receive','qc.inspect','procurement.review','finance.clearance')
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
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
      where ops_workflow.active_staff(p_assignee) and s.user_id = p_assignee and s.legal_entity_id = v_task.legal_entity_id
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
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.quality(p_rfq uuid, p_action text, p_round integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 where ops_workflow.active_staff(s.user_id) and public.has_permission(s.user_id,'orders','edit') and s.department='qc' and s.can_inspect and s.branch_id=t.branch_id and s.legal_entity_id=t.legal_entity_id;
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
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.dispatch(p_rfq uuid, p_action text, p_version integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 t ops_workflow.tasks; o public.orders; d ops_workflow.dispatches; r public.shipping_rate_versions;
 f ops_workflow.freight_results; dest text; boxes integer; grams bigint; options jsonb;
 result jsonb; request_data jsonb; expected bigint; x jsonb; note text:=btrim(p_data->>'note');
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='logistics.dispatch' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not ops_workflow.has_scope(t,'view')
   or not exists(select from ops_workflow.staff_scope s where s.user_id=auth.uid()
     and s.branch_id=t.branch_id and s.legal_entity_id=t.legal_entity_id and s.department=t.destination_department
     and s.can_dispatch) then raise exception 'FORBIDDEN'; end if;
 select x1.* into strict o from public.orders x1 join ops_workflow.quote_revisions v on v.order_id=x1.id
 where x1.rfq_id=p_rfq and x1.org_id=t.org_id for update of x1;
 select v.destination into strict dest from ops_workflow.quote_revisions v where v.order_id=o.id;
 select fr.* into strict f from ops_workflow.quote_revisions v join ops_workflow.dependencies a on a.task_id=v.task_id
 join ops_workflow.freight_results fr on fr.task_id=a.predecessor_id where v.order_id=o.id;
 select sum(cartons),sum(a.grams) into boxes,grams from ops_workflow.receipts a where order_id=o.id and packed_at is not null;
 select * into d from ops_workflow.dispatches where task_id=t.id;
 if p_action='read' then
   select jsonb_agg(jsonb_build_object('id',id,'label',carrier_code||' · '||coalesce(carrier_service_code,method)||' · v'||version)) into options
    from ops_workflow.parcel_options(dest,o.currency);
   return jsonb_build_object('version',t.version,'order',o.code,'title',o.title,'country',dest,'postcode',f.parcel->>'postcode',
    'currency',o.currency,'quoted',o.shipping_cents,'cartons',boxes,'grams',grams,'options',coalesce(options,'[]'),
    'stage',coalesce(d.state,'new'),'own',d.author=auth.uid(),'carrier',d.carrier,'service',d.service,
    'booking',d.booking,'tracking',d.tracking,'label',d.label_ref,'documents',d.documents,'cost',d.cost,
    'parcels',d.parcels,'note',d.resolution,'handover',d.handover,
    'expected',(select (staff_only_details->>'carrier_cost_minor')::bigint from public.pricing_calculations where id=d.calculation),
    'events',coalesce((select jsonb_agg(jsonb_build_object('status',e.status,'at',e.occurred_at) order by e.occurred_at desc)
      from (select status,occurred_at from public.tracking_events where shipment_id=d.shipment_id order by occurred_at desc limit 20) e),'[]'),
    'status',(select status from public.shipments where id=d.shipment_id));
 end if;
 if not ops_workflow.has_scope(t,'transition') or not public.can('orders','edit') or p_action is null
  or p_action not in ('submit','approve','reject','handover','note') then raise exception 'FORBIDDEN'; end if;
 perform public.require_step_up();
 if t.status not in ('ready','in_progress') or t.version is distinct from p_version then raise exception 'STALE_DISPATCH'; end if;
 if p_action='note' then
   if d.state is null or d.state not in ('exception','returned') or coalesce(length(note),0) not between 5 and 500 then raise exception 'EXCEPTION_NOTE_REQUIRED'; end if;
   update ops_workflow.dispatches set resolution=note,updated_at=clock_timestamp() where task_id=t.id;
 elsif p_action='reject' then
   if d.state is null or d.state not in ('review','approved') or coalesce(length(note),0) not between 3 and 500
    then raise exception 'STALE_DISPATCH'; end if;
   update ops_workflow.dispatches set state='rejected',resolution=note,updated_at=clock_timestamp() where task_id=t.id;
 else
   if o.status<>'ready_to_ship' or o.paid_cents<>o.total_cents or o.inspection_status not in ('accepted','window_elapsed')
    or boxes is null or grams is null or exists(select from public.order_inspection_defects where order_id=o.id and status='open')
    then raise exception 'DISPATCH_HOLD'; end if;
   if p_action='submit' then
     if d.state is not null and d.state<>'rejected' then raise exception 'STALE_DISPATCH'; end if;
     if p_data->>'goods' is distinct from 'standard' or p_data-'goods'-'rate'-'booking'-'tracking'-'label'-'documents'-'cost'-'parcels'<>'{}'::jsonb or f.parcel->'standardGoods' is distinct from 'true'::jsonb
      then raise exception 'RESTRICTED_GOODS'; end if;
     d.rate_id:=(p_data->>'rate')::uuid;
     d.parcels:=p_data->'parcels'; d.cost:=(p_data->>'cost')::bigint;
     d.booking:=btrim(p_data->>'booking'); d.tracking:=upper(btrim(p_data->>'tracking'));
     d.label_ref:=btrim(p_data->>'label'); d.documents:=btrim(p_data->>'documents');
     if coalesce(d.tracking,'') !~ '^[A-Z0-9][A-Z0-9-]{4,63}$' or coalesce(length(d.booking),0) not between 3 and 100
      or coalesce(length(d.label_ref),0) not between 3 and 160 or coalesce(length(d.documents),0) not between 3 and 300
      or d.cost is null or d.cost<0 then raise exception 'INVALID_BOOKING'; end if;
   elsif p_action='approve' then
     if d.state is distinct from 'review' then raise exception 'STALE_DISPATCH'; end if;
     if d.author=auth.uid() then raise exception 'SECOND_REVIEWER_REQUIRED'; end if;
   elsif d.state is distinct from 'approved' or coalesce(length(note),0) not between 3 and 160
     then raise exception 'HANDOVER_REQUIRED'; end if;
   perform 1 from public.shipping_rate_versions where id=d.rate_id for share;
   select * into r from ops_workflow.parcel_options(dest,o.currency) where id=d.rate_id;
   if not found then raise exception 'RATE_UNAVAILABLE'; end if;
   perform 1 from public.carriers where code=r.carrier_code and active and kind='parcel' for share;
   if not found then raise exception 'RATE_UNAVAILABLE'; end if;
   if jsonb_typeof(d.parcels) is distinct from 'array' or jsonb_array_length(d.parcels)<>boxes then raise exception 'PACK_MISMATCH'; end if;
   for x in select value from jsonb_array_elements(d.parcels) loop
     if jsonb_typeof(x)<>'object' or x-array['actual_weight_g','length','width','height']<>'{}'::jsonb
      or exists(select from unnest(array['actual_weight_g','length','width','height']) k
       where jsonb_typeof(x->k) is distinct from 'number' or x->>k !~ '^[1-9][0-9]{0,5}$'
         or (k<>'actual_weight_g' and length(x->>k)>3)) then raise exception 'PACK_MISMATCH'; end if;
   end loop;
   if (select sum((value->>'actual_weight_g')::int) from jsonb_array_elements(d.parcels))<>grams then raise exception 'PACK_MISMATCH'; end if;
   request_data:=jsonb_build_object('org_id',t.org_id,'division_code','SRC','country',dest,'currency',o.currency,
     'method',r.method,'freight_mode','parcel','carrier_code',r.carrier_code,'postcode',f.parcel->>'postcode',
     'parcels',d.parcels,'task_id',t.id,'rfq_id',p_rfq,'rate_id',r.id);
   result:=ops_workflow.record_parcel(request_data,r.id);
   expected:=(result#>>'{staff_only_details,carrier_cost_minor}')::bigint;
   if expected is null or d.cost<>expected then raise exception 'FREIGHT_MISMATCH: %',expected; end if;
   if exists(select from public.shipments where upper(tracking_no)=d.tracking or order_id=o.id) then raise exception 'ALREADY_BOOKED'; end if;
   if p_action='submit' then
     insert into ops_workflow.dispatches(task_id,order_id,rate_id,calculation,carrier,service,parcels,cost,booking,tracking,label_ref,documents,author,state)
      values(t.id,o.id,r.id,(result->>'calculation_id')::uuid,r.carrier_code,coalesce(r.carrier_service_code,r.method),d.parcels,d.cost,d.booking,d.tracking,d.label_ref,d.documents,auth.uid(),'review')
     on conflict(task_id) do update set rate_id=excluded.rate_id,calculation=excluded.calculation,carrier=excluded.carrier,
       service=excluded.service,parcels=excluded.parcels,cost=excluded.cost,booking=excluded.booking,tracking=excluded.tracking,
       label_ref=excluded.label_ref,documents=excluded.documents,author=auth.uid(),reviewer=null,state='review',resolution=null,updated_at=clock_timestamp();
   elsif p_action='approve' then
     update ops_workflow.dispatches set state='approved',reviewer=auth.uid(),updated_at=clock_timestamp() where task_id=t.id;
   else
     update ops_workflow.dispatches set state='shipping',handover=note where task_id=t.id;
     result:=public.create_b2b_shipment(o.id,d.carrier,d.service,d.tracking,null,grams/1000.0,boxes,d.cost,o.currency);
     d.shipment_id:=(result->>'id')::uuid;
     update public.shipments set booking_no=d.booking where id=d.shipment_id;
     update ops_workflow.dispatches set state='shipped',shipment_id=d.shipment_id,updated_at=clock_timestamp() where task_id=t.id;
   end if;
 end if;
 update ops_workflow.tasks set version=version+1,updated_at=clock_timestamp() where id=t.id;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_dispatch.'||p_action,'operations_dispatch',t.id::text,t.org_id,t.division_id,t.trace_id,
 jsonb_build_object('version',p_version,'rate',d.rate_id,'shipment',d.shipment_id,'note',note));
 return jsonb_build_object('ok',true);
end;
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.aftercare(p_rfq uuid, p_action text, p_version integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 t ops_workflow.tasks; o public.orders; c ops_workflow.claims; k public.tickets;
 cases jsonb; links jsonb; note text:=btrim(p_data->>'note'); deadline timestamptz;
 product bigint; freight bigint; credits bigint; extras bigint; margin bigint; pending bigint;
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='support.aftercare' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not public.can('support','edit') or not ops_workflow.has_scope(t,'view')
   or not exists(select from ops_workflow.staff_scope s where s.user_id=auth.uid()
     and s.branch_id=t.branch_id and s.legal_entity_id=t.legal_entity_id and s.department=t.destination_department
     and s.can_resolve)
 then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.dispatches d on d.order_id=x.id
 join ops_workflow.dependencies a on a.predecessor_id=d.task_id
 where a.task_id=t.id and x.org_id=t.org_id and x.rfq_id=p_rfq and d.state='delivered' for update of x;
 deadline:=greatest(o.claim_window_ends_at,o.claim_hidden_until,o.claim_visible_until);
 select p.quantity*p.unit_minor,d.cost into strict product,freight from ops_workflow.purchase_orders p
 join ops_workflow.dispatches d on d.order_id=p.order_id where p.order_id=o.id and p.state='qc';
 select coalesce(sum(amount_cents),0) into credits from public.documents where order_id=o.id
  and doc_type='credit_note' and status not in ('void','cancelled');
 select coalesce(sum(extra_cost),0),coalesce(sum(amount) filter(where state in ('review','approved') and credit_id is null),0)
 into extras,pending from ops_workflow.claims where order_id=o.id;
 margin:=o.total_cents-coalesce(o.vat_cents,0)-product-freight-credits-extras;
 if p_action='read' then
   select jsonb_agg(jsonb_build_object('id',id,'code',code,'subject',subject,'status',status) order by created_at desc)
    into links from public.tickets where order_id=o.id and org_id=o.org_id;
   select jsonb_agg(jsonb_build_object('id',a.id,'ticket',b.code,'issue',a.issue,'remedy',a.remedy,'state',a.state,
    'liable',a.liable,'external',a.external_ref,'amount',a.amount,'reason',a.reason,'own',a.maker=auth.uid(),
    'resolution',a.resolution,'credit',d.number,'extra',a.extra_cost) order by a.created_at desc)
    into cases from ops_workflow.claims a join public.tickets b on b.id=a.ticket_id
    left join public.documents d on d.id=a.credit_id where a.task_id=t.id;
   return jsonb_build_object('order',o.code,'version',t.version,'status',o.status,'deadline',deadline,
     'elapsed',deadline<=now(),'tickets',coalesce(links,'[]'),'claims',coalesce(cases,'[]'),
     'currency',o.currency,'sales',o.total_cents-coalesce(o.vat_cents,0),'product',product,
     'freight',freight,'credits',credits,'extras',extras,'margin',margin,'available',o.paid_cents-credits-pending);
 end if;
 if t.status<>'ready' or o.status not in ('delivered','disputed') or t.version is distinct from p_version then raise exception 'STALE_CASE'; end if;
 perform public.require_step_up();
 if p_action='open' then
   if coalesce(length(note),0) not between 5 and 1500 then raise exception 'CASE_DETAILS'; end if;
   if nullif(p_data->>'ticket','') is null then
     insert into public.tickets(org_id,order_id,division_id,subject,category,priority,status,created_by,sla_due_at)
      values(o.org_id,o.id,o.division_id,'Order '||o.code||' · '||(p_data->>'issue'),'orders','normal','open',auth.uid(),now()+interval '24 hours')
      returning * into k;
   else
     select * into k from public.tickets where id=(p_data->>'ticket')::uuid and org_id=o.org_id and order_id=o.id for update;
     if not found or k.status in ('closed','resolved') then raise exception 'TICKET_UNAVAILABLE'; end if;
   end if;
   c.amount:=coalesce((p_data->>'amount')::bigint,0);
   if c.amount<0 or c.amount+pending+credits>least(o.total_cents,o.paid_cents)
     or ((p_data->>'remedy' in ('refund','credit'))<>(c.amount>0)) then raise exception 'CLAIM_AMOUNT'; end if;
   if p_data->>'liable'<>'internal' and coalesce(length(btrim(p_data->>'external')),0) not between 3 and 160 then raise exception 'EXTERNAL_REFERENCE'; end if;
   insert into ops_workflow.claims(task_id,order_id,ticket_id,issue,remedy,liable,external_ref,amount,reason,maker,state)
    values(t.id,o.id,k.id,p_data->>'issue',p_data->>'remedy',p_data->>'liable',btrim(p_data->>'external'),c.amount,note,auth.uid(),'review')
    returning * into c;
   update public.tickets set status='waiting_internal',assigned_to=auth.uid() where id=k.id;
 elsif p_action in ('approve','reject','resolve') then
   select * into c from ops_workflow.claims where id=(p_data->>'id')::uuid and task_id=t.id for update;
   if not found then raise exception 'STALE_CASE'; end if;
   if p_action='resolve' then
     if c.state<>'approved' or coalesce(length(note),0) not between 5 and 1500 or (p_data->>'extra')::bigint is null
       or (p_data->>'extra')::bigint<0 then raise exception 'CASE_DETAILS'; end if;
     if c.amount>0 and not exists(select from public.documents where id=c.credit_id and status='issued' and amount_cents=c.amount)
       then raise exception 'CREDIT_REQUIRED'; end if;
     update ops_workflow.claims set state='resolved',resolution=note,resolved_at=clock_timestamp(),extra_cost=(p_data->>'extra')::bigint where id=c.id;
     update public.tickets set status='resolved' where id=c.ticket_id and order_id=o.id;
   else
     if c.state<>'review' then raise exception 'STALE_CASE'; end if;
     if c.maker=auth.uid() then raise exception 'SECOND_REVIEWER_REQUIRED'; end if;
     if p_action='approve' and c.amount>0 and (not public.can('finance','approve') or not exists(
       select from ops_workflow.staff_scope where user_id=auth.uid() and department='finance' and can_review_bank
       and legal_entity_id=t.legal_entity_id and branch_id=t.branch_id)) then raise exception 'FINANCE_REVIEW_REQUIRED'; end if;
     if p_action='reject' and coalesce(length(note),0) not between 5 and 1500 then raise exception 'CASE_DETAILS'; end if;
     update ops_workflow.claims set reviewer=auth.uid(),state=case when p_action='approve' then 'approved' else 'rejected' end,
      resolution=case when p_action='reject' then note end where id=c.id;
     if p_action='reject' then update public.tickets set status='open' where id=c.ticket_id; end if;
   end if;
 elsif p_action='dispute' then
   if o.status<>'delivered' or not exists(select from ops_workflow.claims where task_id=t.id and state in ('review','approved'))
     then raise exception 'OPEN_CLAIM_REQUIRED'; end if;
   perform public.transition_order(o.id,'disputed','After-sales dispute under review');
 elsif p_action='close' then
   if exists(select from ops_workflow.claims where order_id=o.id and state in ('review','approved'))
     or exists(select from public.tickets where order_id=o.id and status not in ('resolved','closed'))
     or exists(select from public.order_inspection_defects where order_id=o.id and status='open')
     or o.inspection_status='defect_raised' then raise exception 'OPEN_CASES'; end if;
   if deadline is null or deadline>now() then raise exception 'CLAIM_WINDOW_OPEN'; end if;
   if (p_data->>'margin')::bigint is distinct from margin or not public.can('orders','edit') then raise exception 'REVIEW_MARGIN'; end if;
 else raise exception 'INVALID_INPUT'; end if;
 update ops_workflow.tasks set status=case when p_action='close' then 'completed' else status end,
  version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
 if p_action='close' then perform public.transition_order(o.id,'closed','After-sales review completed'); end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_aftercare.'||p_action,'operations_aftercare',t.id::text,t.org_id,t.division_id,t.trace_id,
  jsonb_build_object('case',c.id,'version',t.version,'margin',margin));
 return jsonb_build_object('id',c.id,'ticket',c.ticket_id);
end;
$function$
;

-- Read-only, scoped workflow audit. No raw before/after payloads or free-form notes.
create function ops_workflow.access_review(p_rfq uuid,p_before bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare entries jsonb; coverage jsonb;
begin
 perform ops_workflow.require_staff(false);
 if not public.is_admin() or not public.can('audit','view') or not public.in_division(public.division_id_of('SRC'))
 then raise exception 'FORBIDDEN'; end if;
 if p_rfq is null then
   select jsonb_agg(to_jsonb(x) order by x.branch,x.department) into coverage from (
     select l.code as issuer,b.city as branch,s.department,count(*) as assigned,
      count(*) filter(where ops_workflow.active_staff(s.user_id) and exists(select from public.user_roles u
       where u.user_id=s.user_id and u.role_code='admin')
       and public.has_permission(s.user_id,'requests','edit')
       and case s.department when 'support' then s.can_resolve and public.has_permission(s.user_id,'support','edit')
         when 'logistics' then s.can_dispatch and s.can_transition
         when 'finance' then s.can_review_bank and public.has_permission(s.user_id,'finance','approve')
         when 'qc' then s.can_inspect when 'warehouse' then exists(select from public.warehouses w where w.code=s.receiving_site and w.status='active')
         when 'procurement' then s.can_purchase else s.can_transition end) as eligible
     from ops_workflow.staff_scope s join public.branches b on b.id=s.branch_id
     join public.legal_entities l on l.id=s.legal_entity_id
     where exists(select from ops_workflow.staff_scope me where me.user_id=auth.uid() and me.branch_id=s.branch_id
      and me.legal_entity_id=s.legal_entity_id and me.department=s.department)
     group by l.code,b.id,b.city,s.department
   ) x;
   return jsonb_build_object('coverage',coalesce(coverage,'[]'));
 end if;
 with allowed as materialized (
   select t.id,t.destination_department department,t.org_id,t.division_id,t.trace_id from ops_workflow.tasks t
   where t.reference_id=p_rfq and ops_workflow.has_scope(t,'view')
 ), page as (
   select a.id,a.created_at as at,a.action,t.department,
     case when a.actor_kind='system' then 'System' when a.actor_kind='staff' then coalesce(nullif(p.full_name,''),'Staff') else 'Customer' end as actor,
     a.after->>'status' as status
   from allowed t join public.audit_log a on a.org_id=t.org_id and a.division_id=t.division_id and a.trace_id=t.trace_id
    and (a.entity_id=t.id::text or a.after->>'task'=t.id::text)
   left join public.profiles p on p.id=a.actor_id
   where a.entity in ('operations_task','operations_quote','operations_bank','operations_purchase','operations_qc','operations_warehouse','operations_dispatch','operations_aftercare')
    and (p_before is null or a.id<p_before)
   order by a.id desc limit 51
 )
 select jsonb_build_object('events',coalesce(jsonb_agg(to_jsonb(x)||jsonb_build_object('id',x.id::text) order by x.id desc)
   filter(where n<=50),'[]'),'next',case when count(*)>50 then min(id) filter(where n<=50)::text end)
 into entries from (select page.*,row_number() over(order by id desc) n from page) x;
 return entries;
end;
$$;
create function public.ops_v1_access_review(p_rfq uuid default null,p_before bigint default null)
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.access_review(p_rfq,p_before);
$$;
revoke all on function ops_workflow.access_review(uuid,bigint),public.ops_v1_access_review(uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function ops_workflow.access_review(uuid,bigint),public.ops_v1_access_review(uuid,bigint) to authenticated;
