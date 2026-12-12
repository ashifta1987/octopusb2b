-- Managed standard parcels only. Carrier bookings and labels originate outside this command.
create table ops_workflow.dispatches(
 task_id uuid primary key references ops_workflow.tasks, order_id uuid unique not null references public.orders,
 rate_id uuid not null references public.shipping_rate_versions, calculation uuid not null references public.pricing_calculations,
 carrier text not null references public.carriers, service text not null, parcels jsonb not null,
 cost bigint not null check(cost>=0), booking text not null, tracking text not null, label_ref text not null,
 documents text not null, author uuid not null references public.profiles,
 reviewer uuid references public.profiles check(reviewer<>author),
 state text not null check(state in ('review','rejected','approved','shipping','shipped','exception','returned','delivered')),
 shipment_id uuid unique references public.shipments, handover text, resolution text, updated_at timestamptz not null default now()
);
create unique index dispatch_tracking on ops_workflow.dispatches(lower(tracking)) where state<>'rejected';
alter table ops_workflow.dispatches enable row level security;
revoke all on ops_workflow.dispatches from public,anon,authenticated,service_role;

create function ops_workflow.dispatch_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='orders' then
   if not exists(select from ops_workflow.quote_revisions where order_id=new.id) then return new; end if;
   if new.status='shipped' and not exists(select from ops_workflow.dispatches where order_id=new.id and state='shipping')
    then raise exception 'HANDOVER_REQUIRED'; end if;
   if new.status='delivered' and not exists(select from ops_workflow.dispatches d join public.shipments s on s.id=d.shipment_id
    where d.order_id=new.id and s.status='delivered') then raise exception 'DELIVERY_EVENT_REQUIRED'; end if;
 else
   if tg_op='UPDATE' and old.status is distinct from new.status
    and exists(select from ops_workflow.dispatches where shipment_id=old.id) then
     if old.status='delivered' then raise exception 'DELIVERY_FINAL'; end if;
     if new.status='delivered' and not exists(select from public.tracking_events where shipment_id=old.id
       and status='delivered' and provider_event_id is not null) then raise exception 'DELIVERY_EVENT_REQUIRED'; end if;
   end if;
   if tg_op='UPDATE' and exists(select from ops_workflow.dispatches where shipment_id=old.id)
    and (old.order_id,old.tracking_no,old.carrier_code,old.service_code,old.weight_kg,old.parcels,old.rate_cents)
     is distinct from (new.order_id,new.tracking_no,new.carrier_code,new.service_code,new.weight_kg,new.parcels,new.rate_cents)
    then raise exception 'DISPATCH_LOCKED'; end if;
   if (tg_op='INSERT' or new.order_id is distinct from old.order_id)
     and exists(select from ops_workflow.quote_revisions where order_id=new.order_id)
     and not exists(select from ops_workflow.dispatches where order_id=new.order_id and state='shipping'
       and carrier=new.carrier_code and tracking=new.tracking_no and service=new.service_code and shipment_id is null)
     then raise exception 'HANDOVER_REQUIRED'; end if;
 end if;
 return new;
end;
$$;
create trigger ops_z_dispatch before insert or update on public.shipments for each row execute function ops_workflow.dispatch_guard();
create trigger ops_z_delivery before update of status on public.orders for each row
 when(old.status is distinct from new.status and new.status in ('shipped','delivered')) execute function ops_workflow.dispatch_guard();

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
  if new.kind='logistics.dispatch' then
    if not exists(select from ops_workflow.dispatches where task_id=new.id and state='delivered')
      then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    return new;
  end if;
  if new.kind='warehouse.receive' then
    if not exists(select from ops_workflow.receipts r join public.orders o on o.id=r.order_id
      where r.task_id=new.id and o.paid_cents=o.total_cents and o.status='balance_paid'
      group by o.id having sum(r.received-r.damaged)=o.quantity and bool_and((r.received=r.damaged or r.packed_at is not null)
       and (r.damaged=0 or r.returned_at is not null)))
    then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    next_kind:='logistics.dispatch';
  elsif new.kind='qc.inspect' then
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
-- Keep dispatch visible through transit, including exception and return events.
create function ops_workflow.dispatch_tracking() returns trigger language plpgsql security definer set search_path='' as $$
declare d ops_workflow.dispatches; t ops_workflow.tasks;
begin
 select * into d from ops_workflow.dispatches where shipment_id=new.id;
 if not found or d.state='delivered' then return new; end if;
 if new.status in ('exception','returned','delivered') or d.state='exception' then
   update ops_workflow.dispatches set state=case when new.status in ('exception','returned','delivered')
    then new.status::text else 'shipped' end,updated_at=clock_timestamp() where task_id=d.task_id;
   update ops_workflow.tasks set status=case when new.status='delivered' then 'completed' else status end,
    priority=case when new.status in ('exception','returned') then 1 else priority end,
    version=version+1,updated_at=clock_timestamp() where id=d.task_id returning * into t;
   insert into public.audit_log(actor_kind,action,entity,entity_id,org_id,division_id,trace_id,after)
   values('system','operations_task.transition','operations_task',t.id::text,t.org_id,t.division_id,t.trace_id,ops_workflow.task_data(t));
 end if;
 return new;
end;
$$;
create trigger ops_dispatch_tracking after update of status on public.shipments for each row
 when(old.status is distinct from new.status) execute function ops_workflow.dispatch_tracking();
revoke all on function ops_workflow.dispatch_tracking(),ops_workflow.dispatch_guard() from public,anon,authenticated,service_role;

create function ops_workflow.parcel_options(country_code text,cur text)
returns setof public.shipping_rate_versions language sql set search_path='' as $$
 select r.* from public.shipping_rate_versions r where r.id in
 (select id from public.shipping_rate_versions where published
 
    and public._pricing_is_row_effective(status,approved_by,effective_from,effective_to,clock_timestamp(),false)
    and division_code in ('SRC') 
    and country=country_code and currency=cur and carrier_code is not null
    and method in ('standard','express','economy') and freight_mode='parcel'
    and rounding_code='ceil_step' and unit='per_step_g' and step_g>0 and volumetric_divisor>0
    and min_amount_minor is null and max_amount_minor is null and coalesce(remote_area_fee_minor,0)=0
    and (coalesce(freight_markup_bp,0)=0 or coalesce(freight_markup_fixed_minor,0)=0)
    and rate_status in ('FIXED','USAGE') and amount_minor>=0 and max_weight_g>0)
 and (r.warehouse_code is null or r.warehouse_code='FS-01')
 and exists(select from public.carriers c where c.code=r.carrier_code and c.active and c.kind='parcel');
$$;
revoke all on function ops_workflow.parcel_options(text,text) from public,anon,authenticated,service_role;

create function ops_workflow.dispatch(p_rfq uuid,p_action text,p_version integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; d ops_workflow.dispatches; r public.shipping_rate_versions;
 f ops_workflow.freight_results; dest text; boxes integer; grams bigint; options jsonb;
 result jsonb; request_data jsonb; expected bigint; x jsonb; note text:=btrim(p_data->>'note');
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='logistics.dispatch' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not ops_workflow.has_scope(t,'view') then raise exception 'FORBIDDEN'; end if;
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
$$;
create function public.ops_v1_dispatch(p_rfq uuid,p_action text,p_version integer default null,p_data jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.dispatch(p_rfq,p_action,p_version,p_data);
$$;
revoke all on function ops_workflow.dispatch(uuid,text,integer,jsonb),public.ops_v1_dispatch(uuid,text,integer,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.dispatch(uuid,text,integer,jsonb),public.ops_v1_dispatch(uuid,text,integer,jsonb) to authenticated;
