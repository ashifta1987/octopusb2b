-- Separate bank matching from approval for managed sourcing orders only.
alter table ops_workflow.staff_scope drop constraint staff_scope_department_check,
 add constraint staff_scope_department_check check(department in ('sales','catalog','logistics','finance','core','procurement'));
alter table ops_workflow.tasks drop constraint tasks_destination_department_check,
 add constraint tasks_destination_department_check check(destination_department in ('sales','catalog','logistics','finance','core','procurement')),
 drop constraint tasks_kind_check,
 add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance'),('procurement.review','finance','procurement')
 ));
create table ops_workflow.bank_reviews(
 id uuid primary key default gen_random_uuid(),
 task_id uuid not null references ops_workflow.tasks,
 order_id uuid not null references public.orders,
 bank_id uuid not null references public.company_bank_accounts,
 ref text not null check(length(ref) between 3 and 100),
 amount bigint not null check(amount>0),
 maker uuid not null references public.profiles,
 checker uuid references public.profiles check(checker<>maker),
 state text not null default 'pending' check(state in ('pending','approved','rejected')),
 payment_id uuid unique references public.payments,
 created_at timestamptz not null default now(), decided_at timestamptz
);
create unique index bank_review_reference on ops_workflow.bank_reviews(bank_id,lower(ref)) where state<>'rejected';
create unique index bank_review_pending on ops_workflow.bank_reviews(order_id) where state='pending';
alter table ops_workflow.bank_reviews enable row level security;
revoke all on ops_workflow.bank_reviews from public,anon,authenticated,service_role;

-- Require a matching approval even when an older payment screen is used.
create function ops_workflow.check_bank_match() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from ops_workflow.quote_revisions where order_id=new.order_id)
 and not exists(select from ops_workflow.bank_reviews b join ops_workflow.tasks t on t.id=b.task_id
 where b.order_id=new.order_id and b.checker=auth.uid() and b.state='approved' and b.payment_id is null
 and new.status='confirmed' and new.method='bank_transfer' and new.reference=b.ref
 and new.legal_entity_id=t.legal_entity_id and new.org_id=t.org_id and new.amount_cents=b.amount)
 then raise exception 'FINANCE_REVIEW_REQUIRED'; end if;
 return new;
end;
$$;
create trigger ops_bank_match before insert on public.payments for each row when(new.order_id is not null)
 execute function ops_workflow.check_bank_match();

create function ops_workflow.check_release() returns trigger language plpgsql security definer set search_path='' as $$
declare required bigint:=coalesce(nullif(old.deposit_cents,0),old.total_cents);
begin
 if not exists(select from ops_workflow.quote_revisions where order_id=old.id) then return new; end if;
 if (new.total_cents,new.deposit_cents,new.currency,new.org_id,new.quote_id) is distinct from
    (old.total_cents,old.deposit_cents,old.currency,old.org_id,old.quote_id)
 then raise exception 'ORDER_TERMS_LOCKED'; end if;
 if new.paid_cents>old.paid_cents and new.paid_cents is distinct from
  (select sum(amount) from ops_workflow.bank_reviews where order_id=old.id and state='approved')
 then raise exception 'FINANCE_REVIEW_REQUIRED'; end if;
 if new.status is distinct from old.status and new.status not in ('deposit_pending','cancelled','disputed')
 and (new.paid_cents<required or not exists(
 select from ops_workflow.bank_reviews b join ops_workflow.tasks t on t.id=b.task_id
 where b.order_id=old.id and b.state='approved' and
 (t.status='completed' or (new.status='deposit_paid' and b.checker=auth.uid() and b.payment_id is null))))
 then raise exception 'FINANCE_CLEARANCE_REQUIRED'; end if;
 return new;
end;
$$;
create trigger ops_check_release before update on public.orders for each row execute function ops_workflow.check_release();
revoke all on function ops_workflow.check_release(),ops_workflow.check_bank_match() from public,anon,authenticated,service_role;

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
  if new.kind='procurement.review' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  if new.kind='finance.clearance' then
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

insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_assign,can_transition)
 select s.user_id,s.legal_entity_id,s.branch_id,'procurement',false,false
 from ops_workflow.staff_scope s join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
 join public.legal_entities l on l.id=s.legal_entity_id and l.code='HK-SANFORD'
 join public.branches b on b.id=s.branch_id and b.city='Foshan'
 where s.department='finance' on conflict do nothing;

create trigger finance_handoff after update of status on ops_workflow.tasks
 for each row when(old.kind='finance.clearance' and old.status='ready' and new.status='completed')
 execute function ops_workflow.handoff();

alter table ops_workflow.staff_scope add column can_review_bank boolean not null default false;
update ops_workflow.staff_scope s set can_review_bank=true
 from public.user_roles u,public.legal_entities l,public.branches b
 where s.department='finance' and u.user_id=s.user_id and u.role_code='admin'
 and l.id=s.legal_entity_id and l.code='HK-SANFORD' and b.id=s.branch_id and b.city='Foshan';

create function ops_workflow.finance(p_rfq uuid,p_action text,p_id uuid,p_amount bigint,p_ref text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; b ops_workflow.bank_reviews;
 pay uuid; due bigint; banks jsonb; history jsonb;
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='finance.clearance' for update;
 if not found and p_action='read' then return null; end if;
 if t.id is null or not public.is_admin() or not ops_workflow.has_scope(t,'view')
 or not public.can('finance','approve') or not exists(select from ops_workflow.staff_scope
 where user_id=auth.uid() and legal_entity_id=t.legal_entity_id and branch_id=t.branch_id
 and department='finance' and can_review_bank)
 then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.quote_revisions v on v.order_id=x.id
 join ops_workflow.tasks s on s.id=v.task_id
 where s.reference_id=p_rfq and x.org_id=t.org_id and x.quote_id=v.quote_id for update of x;
 due:=coalesce(nullif(o.deposit_cents,0),o.total_cents);
 select jsonb_agg(jsonb_build_object('id',id,'label',bank_name||' ••'||right(account_number,4))) into banks
 from public.company_bank_accounts where legal_entity_id=t.legal_entity_id and active and currency=o.currency;
 if p_action='read' then
   select jsonb_agg(jsonb_build_object('id',r.id,'amount',r.amount,'ref',r.ref,'state',r.state,
    'own',r.maker=auth.uid(),'bank',a.bank_name||' ••'||right(a.account_number,4),
    'receipt',d.number) order by r.created_at desc) into history
   from ops_workflow.bank_reviews r join public.company_bank_accounts a on a.id=r.bank_id
   left join public.documents d on d.order_id=o.id and d.doc_type='receipt'
    and d.number='RCT-'||upper(substr(r.payment_id::text,1,8))
   where r.task_id=t.id;
   return jsonb_build_object('code',o.code,'currency',o.currency,'total',o.total_cents,'paid',o.paid_cents,
     'required',due,'status',o.status,'released',t.status='completed',
     'banks',coalesce(banks,'[]'),'history',coalesce(history,'[]'));
 end if;
 if p_action is null or p_action not in ('submit','approve','reject') or p_id is null
 then raise exception 'INVALID_INPUT'; end if;
 perform public.require_step_up();
 if p_action='submit' then
   b.bank_id:=p_id; b.amount:=p_amount; b.ref:=btrim(p_ref);
 else
   select * into b from ops_workflow.bank_reviews where task_id=t.id and id=p_id and state='pending' for update;
   if not found then raise exception 'STALE_REVIEW'; end if;
   if b.maker=auth.uid() then raise exception 'SECOND_REVIEWER_REQUIRED'; end if;
 end if;
 if p_action<>'reject' then
   perform 1 from public.company_bank_accounts where id=b.bank_id and legal_entity_id=t.legal_entity_id
     and active and currency=o.currency for share;
   if not found or not exists(select from public.legal_entities where id=t.legal_entity_id and code='HK-SANFORD' and status='active')
   or (select legal_entity_id from public.proforma_invoices where order_id=o.id order by issued_at desc limit 1)
       is distinct from t.legal_entity_id then raise exception 'BANK_UNAVAILABLE'; end if;
   if (t.status,o.status::text) not in (('ready','deposit_pending'),('completed','balance_pending'))
   then raise exception 'PAYMENT_STAGE_CLOSED'; end if;
   if (o.deposit_cents=0 and b.amount<o.total_cents-o.paid_cents) or b.amount is null or b.amount<=0 or b.amount>o.total_cents-o.paid_cents or b.ref is null or length(b.ref) not between 3 and 100
   then raise exception 'INVALID_INPUT'; end if;
 end if;
 if p_action='submit' then
   insert into ops_workflow.bank_reviews(task_id,order_id,bank_id,amount,ref,maker)
   values(t.id,o.id,b.bank_id,b.amount,b.ref,auth.uid()) returning * into b;
 else
   update ops_workflow.bank_reviews set checker=auth.uid(),decided_at=clock_timestamp(),
    state=case when p_action='approve' then 'approved' else 'rejected' end where id=b.id;
   if p_action='approve' then
     pay:=public.record_payment(o.id,b.amount,'bank_transfer',b.ref);
     if not exists(select from public.documents where order_id=o.id and legal_entity_id=t.legal_entity_id
       and doc_type='receipt' and number='RCT-'||upper(substr(pay::text,1,8)) and amount_cents=b.amount)
     then raise exception 'RECEIPT_MISSING'; end if;
     update ops_workflow.bank_reviews set payment_id=pay where id=b.id;
     if t.status='ready' and o.paid_cents+b.amount>=due then
       update ops_workflow.tasks set status='completed',version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
       insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
       values('staff',auth.uid(),'operations_task.transition','operations_task',t.id::text,t.org_id,t.division_id,t.trace_id,ops_workflow.task_data(t));
     end if;
   end if;
 end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_bank.'||p_action,'operations_bank',b.id::text,t.org_id,t.division_id,t.trace_id,
 jsonb_build_object('task',t.id,'amount',b.amount,'payment',pay));
 return jsonb_build_object('id',b.id);
end;
$$;
create function public.ops_v1_finance(p_rfq uuid,p_action text,p_id uuid default null,p_amount bigint default null,p_ref text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.finance(p_rfq,p_action,p_id,p_amount,p_ref);
$$;
revoke all on function ops_workflow.finance(uuid,text,uuid,bigint,text),public.ops_v1_finance(uuid,text,uuid,bigint,text)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.finance(uuid,text,uuid,bigint,text),public.ops_v1_finance(uuid,text,uuid,bigint,text) to authenticated;
