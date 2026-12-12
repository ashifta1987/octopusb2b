-- Only sourcing orders linked to a managed revision enter this workflow.
alter table ops_workflow.staff_scope drop constraint staff_scope_department_check,
 add constraint staff_scope_department_check check(department in ('sales','catalog','logistics','finance','core','procurement','qc'));
alter table ops_workflow.tasks drop constraint tasks_source_department_check,
 add constraint tasks_source_department_check check(source_department in ('sales','catalog','logistics','finance','core','procurement')),
 drop constraint tasks_destination_department_check,
 add constraint tasks_destination_department_check check(destination_department in ('sales','catalog','logistics','finance','core','procurement','qc')),
 drop constraint tasks_kind_check,
 add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance'),('procurement.review','finance','procurement'),('qc.inspect','procurement','qc')
 ));

alter table ops_workflow.staff_scope add column can_purchase boolean not null default false;
update ops_workflow.staff_scope s set can_purchase=true
 from public.user_roles u,public.legal_entities l,public.branches b
 where s.department='procurement' and u.user_id=s.user_id and u.role_code='admin'
 and l.id=s.legal_entity_id and l.code='HK-SANFORD' and b.id=s.branch_id and b.city='Foshan';
insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_assign,can_transition)
 select user_id,legal_entity_id,branch_id,'qc',false,false from ops_workflow.staff_scope
 where department='procurement' and can_purchase on conflict do nothing;

create table ops_workflow.purchase_orders (
 id uuid primary key default gen_random_uuid(),
 task_id uuid not null references ops_workflow.tasks,
 revision integer not null check(revision>0),
 order_id uuid not null references public.orders,
 supplier_id uuid not null references public.suppliers,
 product text not null, quantity integer not null check(quantity>0),
 unit_minor bigint not null check(unit_minor>=0), currency text not null,
 advance_minor bigint not null check(advance_minor between 0 and unit_minor*quantity),
 production_due date not null, delivery_due date not null check(delivery_due>=production_due),
 author uuid not null references public.profiles, reviewer uuid references public.profiles check(reviewer<>author),
 state text not null check(state in ('pending','rejected','approved','producing','qc')),
 created_at timestamptz not null default now(), reviewed_at timestamptz,
 acknowledgement text, started_at timestamptz, finished_at timestamptz,
 unique(task_id,revision)
);
create unique index one_active_purchase on ops_workflow.purchase_orders(order_id) where state<>'rejected';
alter table ops_workflow.purchase_orders enable row level security;
revoke all on ops_workflow.purchase_orders from public,anon,authenticated,service_role;

-- Prevent legacy order actions from skipping purchase approval or production.
create function ops_workflow.purchase_gate() returns trigger language plpgsql security definer set search_path='' as $$
declare stage text;
begin
 if not exists(select from ops_workflow.quote_revisions where order_id=old.id) then return new; end if;
 if (new.supplier_id,new.quantity,new.title,new.rfq_id) is distinct from (old.supplier_id,old.quantity,old.title,old.rfq_id)
 then raise exception 'MANAGED_SUPPLY_LOCKED'; end if;
 if new.status=old.status or new.status in ('cancelled','disputed','deposit_paid') then return new; end if;
 select state into stage from ops_workflow.purchase_orders where order_id=old.id and state<>'rejected';
 if not coalesce((new.status='confirmed' and stage='approved')
  or (new.status='in_production' and stage='producing')
  or stage='qc',false) then raise exception 'PURCHASE_STAGE_REQUIRED'; end if;
 return new;
end;
$$;
revoke all on function ops_workflow.purchase_gate() from public,anon,authenticated,service_role;
create trigger ops_purchase_gate before update of status,supplier_id,quantity,title,rfq_id on public.orders
 for each row execute function ops_workflow.purchase_gate();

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
  if new.kind='qc.inspect' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind='procurement.review' then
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
create trigger purchase_handoff after update of status on ops_workflow.tasks
 for each row when(old.kind='procurement.review' and old.status='ready' and new.status='completed')
 execute function ops_workflow.handoff();

create function ops_workflow.purchase(p_rfq uuid,p_action text,p_revision integer,p_advance bigint,p_finish date,p_delivery date,p_ack text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; v ops_workflow.quote_revisions; s public.suppliers;
 po ops_workflow.purchase_orders; eligible boolean; today date:=(now() at time zone 'Asia/Shanghai')::date;
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='procurement.review' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not ops_workflow.has_scope(t,'view')
 or not exists(select from ops_workflow.staff_scope where user_id=auth.uid() and legal_entity_id=t.legal_entity_id
 and branch_id=t.branch_id and department='procurement' and can_purchase)
 then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.quote_revisions r on r.order_id=x.id
 where x.rfq_id=p_rfq and x.org_id=t.org_id and r.quote_id=x.quote_id for update of x;
 select * into strict v from ops_workflow.quote_revisions where order_id=o.id;
 select * into strict s from public.suppliers where id=o.supplier_id for share;
 eligible:=s.verified and s.archived_at is null and s.identity_status='ok' and s.division_id=t.division_id
 and exists(select from ops_workflow.dependencies d join ops_workflow.freight_results f on f.task_id=d.predecessor_id
 join ops_workflow.supplier_nominations n on n.task_id=f.nomination_id where d.task_id=v.task_id and n.supplier_id=s.id);
 select * into po from ops_workflow.purchase_orders where task_id=t.id order by revision desc limit 1;
 if p_action='read' then
   return jsonb_build_object('number','PO-'||t.reference_no||'-'||coalesce(po.revision,1),
    'order',o.code,'supplier',s.legal_name,'eligible',eligible,'product',o.title,'quantity',v.quantity,
    'unit',v.unit_cost,'currency',v.currency,'revision',coalesce(po.revision,0),'state',coalesce(po.state,'new'),
    'own',po.author=auth.uid(),'advance',po.advance_minor,'finish',po.production_due,'delivery',po.delivery_due,
    'ack',po.acknowledgement,'today',today,'orderStatus',o.status);
 end if;
 if not public.can('orders','edit') or p_action is null or p_action not in ('submit','approve','reject','start','finish')
 then raise exception 'FORBIDDEN'; end if;
 perform public.require_step_up();
 if t.status<>'ready' or p_revision is distinct from coalesce(po.revision,0)
 then raise exception 'STALE_PURCHASE'; end if;
 if p_action<>'reject' then
   if eligible is not true then raise exception 'SUPPLIER_UNAVAILABLE'; end if;
   if o.quantity is distinct from v.quantity or o.currency is distinct from v.currency
    or o.paid_cents<coalesce(nullif(o.deposit_cents,0),o.total_cents)
    or not exists(select from ops_workflow.dependencies d join ops_workflow.tasks a on a.id=d.predecessor_id
      where d.task_id=t.id and a.kind='finance.clearance' and a.status='completed')
   then raise exception 'CLEARANCE_REQUIRED'; end if;
 end if;
 if p_action='submit' then
   if o.status<>'deposit_paid' or (po.id is not null and po.state<>'rejected') then raise exception 'STALE_PURCHASE'; end if;
   if p_advance is null or p_advance not between 0 and v.unit_cost*v.quantity
     or p_finish is null or p_delivery is null or not isfinite(p_finish) or not isfinite(p_delivery)
     or p_finish<today or p_delivery<p_finish then raise exception 'INVALID_PURCHASE'; end if;
   insert into ops_workflow.purchase_orders(task_id,revision,order_id,supplier_id,product,quantity,unit_minor,currency,
     advance_minor,production_due,delivery_due,author,state)
   values(t.id,p_revision+1,o.id,s.id,o.title,v.quantity,v.unit_cost,v.currency,p_advance,p_finish,p_delivery,auth.uid(),'pending')
   returning * into po;
 elsif p_action in ('approve','reject') then
   if po.state is distinct from 'pending' or o.status<>'deposit_paid' then raise exception 'STALE_PURCHASE'; end if;
   if po.author=auth.uid() then raise exception 'SECOND_REVIEWER_REQUIRED'; end if;
   if p_action='approve' then
     if po.production_due<today then raise exception 'DATES_EXPIRED'; end if;
     if po.advance_minor>0 and (not public.can('finance','approve') or not exists(
       select from ops_workflow.staff_scope where department='finance' and can_review_bank
       and user_id=auth.uid() and branch_id=t.branch_id and legal_entity_id=t.legal_entity_id))
     then raise exception 'FINANCE_REVIEW_REQUIRED'; end if;
   end if;
   update ops_workflow.purchase_orders set state=case when p_action='approve' then 'approved' else 'rejected' end,
     reviewer=auth.uid(),reviewed_at=clock_timestamp() where id=po.id;
   if p_action='approve' then perform public.transition_order(o.id,'confirmed','Order confirmed'); end if;
 elsif p_action='start' then
   if po.state is distinct from 'approved' or o.status<>'confirmed' then raise exception 'STALE_PURCHASE'; end if;
   if p_ack is null or length(btrim(p_ack)) not between 3 and 160 then raise exception 'ACK_REQUIRED'; end if;
   update ops_workflow.purchase_orders set state='producing',acknowledgement=btrim(p_ack),started_at=clock_timestamp() where id=po.id;
   perform public.transition_order(o.id,'in_production','Production started');
 else
   if po.state is distinct from 'producing' or o.status<>'in_production' then raise exception 'STALE_PURCHASE'; end if;
   update ops_workflow.purchase_orders set state='qc',finished_at=clock_timestamp() where id=po.id;
   perform public.transition_order(o.id,'qc','Ready for inspection');
   update ops_workflow.tasks set status='completed',version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
   insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
   values('staff',auth.uid(),'operations_task.transition','operations_task',t.id::text,t.org_id,t.division_id,t.trace_id,ops_workflow.task_data(t));
 end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_purchase.'||p_action,'operations_purchase',po.id::text,t.org_id,t.division_id,t.trace_id,
 jsonb_build_object('task',t.id,'revision',po.revision));
 return jsonb_build_object('revision',po.revision);
end;
$$;
create function public.ops_v1_purchase(p_rfq uuid,p_action text,p_revision integer default null,p_advance bigint default null,
 p_finish date default null,p_delivery date default null,p_ack text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.purchase(p_rfq,p_action,p_revision,p_advance,p_finish,p_delivery,p_ack);
$$;
revoke all on function ops_workflow.purchase(uuid,text,integer,bigint,date,date,text),public.ops_v1_purchase(uuid,text,integer,bigint,date,date,text)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.purchase(uuid,text,integer,bigint,date,date,text),public.ops_v1_purchase(uuid,text,integer,bigint,date,date,text) to authenticated;
