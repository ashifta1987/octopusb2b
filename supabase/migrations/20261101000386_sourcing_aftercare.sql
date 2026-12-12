-- Only sourcing orders linked to a managed revision enter this workflow.
alter table ops_workflow.staff_scope drop constraint staff_scope_department_check,
 add constraint staff_scope_department_check check(department in ('sales','catalog','logistics','finance','core','procurement','qc','warehouse','support'));
alter table ops_workflow.tasks drop constraint tasks_destination_department_check,
 add constraint tasks_destination_department_check check(destination_department in ('core','sales','catalog','logistics','finance','procurement','qc','warehouse','support')),
 drop constraint tasks_kind_check,
 add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance'),('procurement.review','finance','procurement'),('qc.inspect','procurement','qc'),('warehouse.receive','qc','warehouse'),('logistics.dispatch','warehouse','logistics'),('support.aftercare','logistics','support')
 ));




insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_assign,can_transition)
 select s.user_id,s.legal_entity_id,s.branch_id,'support',false,false from ops_workflow.staff_scope s
 join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
 where s.department='warehouse' and s.receiving_site='FS-01' on conflict do nothing;

create table ops_workflow.claims(
 id uuid primary key default gen_random_uuid(), task_id uuid not null references ops_workflow.tasks,
 order_id uuid not null references public.orders, ticket_id uuid not null references public.tickets,
 issue text not null check(issue in ('damaged','missing','incorrect','quality','other')),
 remedy text not null check(remedy in ('return','replacement','refund','credit','explanation')),
 liable text not null check(liable in ('supplier','carrier','internal')),
 external_ref text, amount bigint not null check(amount>=0), reason text not null,
 maker uuid not null references public.profiles, reviewer uuid references public.profiles check(reviewer<>maker),
 state text not null check(state in ('review','approved','rejected','resolved')),
 credit_id uuid unique references public.documents, resolution text, extra_cost bigint check(extra_cost>=0),
 created_at timestamptz not null default clock_timestamp(), resolved_at timestamptz
);
create unique index active_ticket_claim on ops_workflow.claims(ticket_id) where state in ('review','approved');
create unique index active_credit_review on ops_workflow.claims(order_id) where state='approved' and amount>0 and credit_id is null;
alter table ops_workflow.claims enable row level security;
revoke all on ops_workflow.claims from public,anon,authenticated,service_role;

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
  if new.kind='support.aftercare' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind='logistics.dispatch' then
    if not exists(select from ops_workflow.dispatches where task_id=new.id and state='delivered')
      then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
    next_kind:='support.aftercare';
  elsif new.kind='warehouse.receive' then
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
create trigger dispatch_handoff after update of status on ops_workflow.tasks for each row
 when(old.kind='logistics.dispatch' and old.status='ready' and new.status='completed') execute function ops_workflow.handoff();

-- Existing scheduled closure continues for orders outside managed sourcing.
CREATE OR REPLACE FUNCTION public.job_close_claim_windows()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n int;
begin
  update orders set status = 'closed' where status = 'delivered' and claim_hidden_until < now() and not exists(select from ops_workflow.quote_revisions v where v.order_id=orders.id);
  get diagnostics n = row_count; return n;
end $function$
;
create function ops_workflow.aftercare_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare c ops_workflow.claims; o public.orders;
begin
 if tg_table_name='orders' then
   if exists(select from ops_workflow.quote_revisions where order_id=new.id)
    and not exists(select from ops_workflow.tasks where reference_id=new.rfq_id and kind='support.aftercare' and status='completed')
   then raise exception 'AFTERCARE_REQUIRED'; end if;
 elsif tg_table_name='tickets' then
   if exists(select from ops_workflow.quote_revisions where order_id=new.order_id) then
     select * into strict o from public.orders where id=new.order_id for update;
     if o.org_id<>new.org_id then raise exception 'TICKET_ORDER_MISMATCH'; end if;
   end if;
 else
   select x.* into o from public.orders x join ops_workflow.dispatches d on d.order_id=x.id
    where d.state='delivered' and (x.id=new.order_id or x.id=(select order_id from public.documents where id=new.original_document_id))
    for update of x;
   if not found then return new; end if;
   select * into c from ops_workflow.claims where order_id=o.id and state='approved' and amount>0 and credit_id is null for update;
   if not found or new.order_id is distinct from o.id or new.org_id<>o.org_id or new.amount_cents is distinct from c.amount
    or new.currency is distinct from o.currency or new.status<>'issued'
    or not exists(select from public.documents where id=new.original_document_id and order_id=o.id
      and doc_type='commercial_invoice' and legal_entity_id=new.legal_entity_id and org_id=o.org_id)
    or (c.remedy='credit' and coalesce(new.data->>'refund_destination','') <>'wallet')
    or (c.remedy='refund' and coalesce(new.data->>'refund_destination','') not in ('cash','original_method'))
   then raise exception 'APPROVED_CLAIM_REQUIRED'; end if;
   update ops_workflow.claims set credit_id=new.id where id=c.id;
 end if;
 return new;
end;
$$;
revoke all on function ops_workflow.aftercare_guard() from public,anon,authenticated,service_role;
create trigger ops_aftercare_close before update of status on public.orders for each row
 when(new.status='closed' and old.status is distinct from new.status) execute function ops_workflow.aftercare_guard();
create trigger ops_aftercare_ticket before insert or update of order_id,org_id,status on public.tickets for each row
 when(new.order_id is not null) execute function ops_workflow.aftercare_guard();
create trigger ops_aftercare_credit after insert on public.documents for each row
 when(new.doc_type='credit_note') execute function ops_workflow.aftercare_guard();

create function ops_workflow.aftercare(p_rfq uuid,p_action text,p_version integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; c ops_workflow.claims; k public.tickets;
 cases jsonb; links jsonb; note text:=btrim(p_data->>'note'); deadline timestamptz;
 product bigint; freight bigint; credits bigint; extras bigint; margin bigint; pending bigint;
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='support.aftercare' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not public.can('support','edit') or not ops_workflow.has_scope(t,'view')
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
$$;
create function public.ops_v1_aftercare(p_rfq uuid,p_action text,p_version integer default null,p_data jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.aftercare(p_rfq,p_action,p_version,p_data);
$$;
revoke all on function ops_workflow.aftercare(uuid,text,integer,jsonb),public.ops_v1_aftercare(uuid,text,integer,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.aftercare(uuid,text,integer,jsonb),public.ops_v1_aftercare(uuid,text,integer,jsonb) to authenticated;
