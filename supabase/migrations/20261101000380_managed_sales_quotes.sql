-- The customer's existing approval command remains the only order creator.
alter table ops_workflow.tasks drop constraint tasks_kind_check,
  add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance')
  ));
create table ops_workflow.quote_revisions (
  task_id uuid references ops_workflow.tasks not null,
  revision integer not null check (revision>0),
  author uuid not null references public.profiles,
  reviewer uuid references public.profiles check (reviewer<>author),
  request_key uuid not null,
  quote_id uuid unique references public.quotes,
  order_id uuid unique references public.orders,
  unit_cost bigint not null check (unit_cost>=0),
  unit_price bigint not null check (unit_price>0 and unit_price>=unit_cost),
  quantity integer not null check (quantity>0),
  shipping bigint not null check (shipping>=0),
  currency text not null,
  incoterm text not null,
  lead_days integer not null,
  destination text not null,
  created_at timestamptz not null default now(),
  primary key(task_id,revision), unique(task_id,request_key)
);
alter table ops_workflow.quote_revisions enable row level security;
revoke all on ops_workflow.quote_revisions from public,anon,authenticated,service_role;

-- A managed quote may only be issued inside the independent review transaction.
create function ops_workflow.guard_offer() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  t ops_workflow.tasks;
  v ops_workflow.quote_revisions;
  expiry timestamptz;
begin
  if tg_op='UPDATE' then
    if exists(select from ops_workflow.quote_revisions where quote_id=old.id)
       and (to_jsonb(old)-'status') is distinct from (to_jsonb(new)-'status')
      then raise exception 'QUOTE_FROZEN'; end if;
    return new;
  end if;
  select * into t from ops_workflow.tasks where reference_id=new.rfq_id and kind='sales.prepare_quote';
  if not found then return new; end if;
  select * into v from ops_workflow.quote_revisions where task_id=t.id order by revision desc limit 1;
  if not found or v.reviewer is null or v.reviewer is distinct from auth.uid() or v.quote_id is not null
     or (new.unit_price_cents,new.quantity,new.shipping_cents,new.currency,new.incoterm,new.lead_time_days)
        is distinct from (v.unit_price,v.quantity,v.shipping,v.currency::char(3),v.incoterm,v.lead_days)
    then raise exception 'QUOTE_REVIEW_REQUIRED'; end if;
  select least(f.valid_until,r.expires_at) into expiry from ops_workflow.dependencies d
    join ops_workflow.freight_results f on f.task_id=d.predecessor_id
    join ops_workflow.supplier_nominations n on n.task_id=f.nomination_id
    join public.rfqs r on r.id=t.reference_id
    where d.task_id=t.id and n.supplier_id=new.supplier_id;
  if expiry is null or expiry<=clock_timestamp() then raise exception 'FREIGHT_EXPIRED'; end if;
  new.valid_until:=least(new.valid_until,expiry);
  return new;
end;
$$;
revoke all on function ops_workflow.guard_offer() from public,anon,authenticated,service_role;
create trigger ops_guard_offer before insert or update on public.quotes
  for each row execute function ops_workflow.guard_offer();

create function ops_workflow.sales_quote(p_rfq uuid,p_action text,p_revision integer,p_key uuid,p_cost bigint,p_price bigint,p_terms text,p_days integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  t ops_workflow.tasks;
  r public.rfqs;
  v ops_workflow.quote_revisions;
  f ops_workflow.freight_results;
  c public.pricing_calculations;
  supplier uuid;
  q public.quotes;
  sent_id uuid;
  rev integer;
  result jsonb;
begin
  if p_action is null or p_action not in ('read','draft','send') then raise exception 'INVALID_INPUT'; end if;
  perform ops_workflow.require_staff(p_action<>'read');
  select * into t from ops_workflow.tasks where kind='sales.prepare_quote' and reference_id=p_rfq;
  if not found then return null; end if;
  if not public.is_admin() or not ops_workflow.has_scope(t,'view') then
    if p_action='read' then return jsonb_build_object('restricted',true); end if;
    raise exception 'FORBIDDEN';
  end if;
  if p_action<>'read' then
    if not ops_workflow.has_scope(t,'transition') or not public.can('requests','create')
      or p_key is null or p_revision is null then raise exception 'FORBIDDEN'; end if;
    select * into t from ops_workflow.tasks where id=t.id for update;
  end if;
  if p_action<>'read' then perform 1 from public.rfqs where id=p_rfq for update; end if;
  select * into strict r from public.rfqs where id=t.reference_id and org_id=t.org_id and division_id=t.division_id;
  select fr.* into strict f from ops_workflow.dependencies d join ops_workflow.freight_results fr
    on fr.task_id=d.predecessor_id where d.task_id=t.id;
  select * into strict c from public.pricing_calculations where id=f.calculation_id and org_id=t.org_id;
  select supplier_id into strict supplier from ops_workflow.supplier_nominations where task_id=f.nomination_id;
  select * into v from ops_workflow.quote_revisions where task_id=t.id order by revision desc limit 1;
  rev:=coalesce(v.revision,0);
  if v.quote_id is not null then select * into strict q from public.quotes where id=v.quote_id; end if;
  if p_action='read' then
    return jsonb_build_object('revision',rev,'currency',c.currency,'shipping',c.total_minor,'quantity',coalesce(v.quantity,r.quantity),
      'validUntil',least(f.valid_until,r.expires_at,q.valid_until),'state',t.status,'status',q.status,
      'own',v.author=auth.uid(),'cost',v.unit_cost,'price',v.unit_price,'days',v.lead_days,
      'terms',coalesce(v.incoterm,r.incoterm),'code',q.code,
      'issuer', (select legal_name from public.legal_entities where id=public.current_legal_entity_id(coalesce(q.created_at,now()))),
      'history',(select coalesce(jsonb_agg(jsonb_build_object('rev',h.revision,'price',h.unit_price,'code',a.code,'status',a.status)
         order by h.revision desc),'[]'::jsonb) from ops_workflow.quote_revisions h left join public.quotes a on a.id=h.quote_id where h.task_id=t.id));
  end if;
  if p_action='draft' and v.request_key=p_key and v.author=auth.uid() and v.revision=p_revision+1
    and (v.unit_cost,v.unit_price,v.incoterm,v.lead_days) is not distinct from (p_cost,p_price,p_terms,p_days)
    then return jsonb_build_object('revision',rev); end if;
  if p_action='draft' and exists(select from ops_workflow.quote_revisions where task_id=t.id and request_key=p_key)
    then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  if rev<>p_revision then raise exception 'VERSION_CONFLICT'; end if;
  if p_action='send' and v.quote_id is not null and v.reviewer=auth.uid() then return jsonb_build_object('quote',v.quote_id); end if;
  if r.quantity is null or r.quantity<1 or coalesce((to_jsonb(r)->>'line_count')::integer,1)>1
     or (select count(*) from public.rfq_lines where rfq_id=r.id)>1
     or exists(select from public.rfq_lines where rfq_id=r.id and quantity is distinct from r.quantity)
    then raise exception 'SINGLE_LINE_REQUIRED'; end if;
  if t.status not in ('ready','in_progress') or t.approval_id is not null
     or r.status not in ('assigned','quoting','quoted') then raise exception 'INVALID_TRANSITION'; end if;
  perform 1 from ops_workflow.rfq_routes where org_id=t.org_id and division_id=t.division_id and branch_id=t.branch_id
    and legal_entity_id=t.legal_entity_id and handoffs_enabled for share;
  if not found then raise exception 'WORKFLOW_DISABLED'; end if;
  perform 1 from public.shipping_rate_versions where id=f.rate_id and published and status='active'
    and approved_by is not null and (effective_to is null or effective_to>clock_timestamp()) for share;
  if not found or least(f.valid_until,r.expires_at)<=clock_timestamp() or r.currency is distinct from c.currency
    or r.destination_country is distinct from (c.inputs->>'country')::char(2)
    or auth.uid() is null or r.currency is distinct from public.current_platform_currency()::char(3)
    then raise exception 'FREIGHT_EXPIRED'; end if;
  if p_action='draft' then
    if v.quote_id is not null and q.status not in ('rejected','expired') then raise exception 'QUOTE_ALREADY_SENT'; end if;
    if p_cost is null or p_cost<0 or p_price is null or p_price<1 or p_price<p_cost
      or p_price::numeric*r.quantity+c.total_minor>9007199254740991
      or p_days is null or p_days not between 0 and 3650 or p_terms is null
      or p_terms not in ('EXW','FCA','CPT','CIP','DAP','DPU','DDP','FAS','FOB','CFR','CIF')
      then raise exception 'INVALID_INPUT'; end if;
    if t.status='ready' then
      perform ops_workflow.mutate_task(t.id,'transition',t.version,'draft:'||p_key,null,'in_progress');
    end if;
    insert into ops_workflow.quote_revisions(task_id,revision,author,request_key,unit_cost,unit_price,quantity,shipping,currency,incoterm,lead_days,destination)
      values(t.id,rev+1,auth.uid(),p_key,p_cost,p_price,r.quantity,c.total_minor,c.currency,p_terms,p_days,r.destination_country);
    result:=jsonb_build_object('revision',rev+1);
  else
    if rev=0 or v.author=auth.uid() or v.quote_id is not null then raise exception 'INDEPENDENT_REVIEW_REQUIRED'; end if;
    if (r.quantity,c.total_minor,r.destination_country::text) is distinct from (v.quantity,v.shipping,v.destination)
      then raise exception 'VERSION_CONFLICT'; end if;
    perform 1 from public.suppliers where id=supplier and division_id=t.division_id and verified and identity_status='ok'
      and archived_at is null for share;
    if not found then raise exception 'INVALID_INPUT'; end if;
    update ops_workflow.quote_revisions set reviewer=auth.uid() where task_id=t.id and revision=rev;
    sent_id:=public.send_quote(p_rfq,supplier,v.unit_price,v.quantity,v.incoterm,v.lead_days,v.shipping);
    select * into strict q from public.quotes where id=sent_id;
    update ops_workflow.quote_revisions set quote_id=q.id where task_id=t.id and revision=rev;
    insert into public.pricing_quote_freezes(target_type,target_id,calc_code,calculation_id,rate_version_ids,
      currency,inputs_snapshot,frozen_payload,frozen_by)
    values('quote',q.id,'I',c.id,c.rate_version_ids,q.currency,
      jsonb_build_object('revision',rev,'rfq_id',p_rfq),
      jsonb_build_object('quantity',q.quantity,'unit_price_cents',q.unit_price_cents,'shipping_cents',q.shipping_cents,
        'currency',q.currency,'incoterm',q.incoterm,'lead_time_days',q.lead_time_days,'valid_until',q.valid_until),auth.uid());
    result:=jsonb_build_object('quote',q.id);
  end if;
  insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,details)
    values('staff',auth.uid(),'operations_quote.'||p_action,'operations_quote',t.id::text,t.org_id,t.division_id,t.trace_id,result);
  return result;
end;
$$;
create function public.ops_v1_sales_quote(p_rfq uuid,p_action text,p_revision integer default null,p_key uuid default null,
 p_cost bigint default null,p_price bigint default null,p_terms text default null,p_days integer default null)
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.sales_quote(p_rfq,p_action,p_revision,p_key,p_cost,p_price,p_terms,p_days);
$$;
revoke all on function ops_workflow.sales_quote(uuid,text,integer,uuid,bigint,bigint,text,integer),
 public.ops_v1_sales_quote(uuid,text,integer,uuid,bigint,bigint,text,integer) from public,anon,authenticated,service_role;
grant execute on function ops_workflow.sales_quote(uuid,text,integer,uuid,bigint,bigint,text,integer),
 public.ops_v1_sales_quote(uuid,text,integer,uuid,bigint,bigint,text,integer) to authenticated;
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
  if new.kind='finance.clearance' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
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
-- Attach only to a real managed order in the existing buyer acceptance transaction.
create function ops_workflow.accept_sale() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v ops_workflow.quote_revisions;
  t ops_workflow.tasks;
  child ops_workflow.tasks;
  frozen public.pricing_quote_freezes;
begin
  select * into v from ops_workflow.quote_revisions where quote_id=new.quote_id;
  if not found then return new; end if;
  select * into strict t from ops_workflow.tasks where id=v.task_id for update;
  select * into strict frozen from public.pricing_quote_freezes where target_type='quote' and target_id=new.quote_id;
  if t.status<>'in_progress' or t.approval_id is not null or v.order_id is not null
    or (new.org_id,new.division_id,new.rfq_id,new.quantity,new.unit_price_cents,new.shipping_cents,new.currency::text,new.incoterm)
       is distinct from (t.org_id,t.division_id,t.reference_id,v.quantity,v.unit_price,v.shipping,v.currency,v.incoterm)
    or not exists(select from public.quotes q join public.rfqs r on r.id=q.rfq_id
      where q.id=new.quote_id and q.status='approved' and q.valid_until>clock_timestamp() and r.status='accepted'
        and r.org_id=t.org_id and r.division_id=t.division_id and r.quantity=v.quantity and r.destination_country::text=v.destination
        and q.supplier_id=new.supplier_id)
    or not exists(select from ops_workflow.freight_results f join ops_workflow.dependencies d on d.predecessor_id=f.task_id
      where d.task_id=t.id and f.calculation_id=frozen.calculation_id and f.valid_until>clock_timestamp())
    then raise exception 'QUOTE_ACCEPTANCE_CONFLICT'; end if;
  insert into public.pricing_quote_acceptances(freeze_id,target_type,target_id,revision_no,calculation_id,scope_hash,output_hash,accepted_by)
    values(frozen.id,'quote',new.quote_id,v.revision,frozen.calculation_id,
      public._pricing_json_hash(frozen.inputs_snapshot),public._pricing_json_hash(frozen.frozen_payload),auth.uid());
  update ops_workflow.quote_revisions set order_id=new.id where quote_id=new.quote_id;
  update ops_workflow.tasks set status='completed',version=version+1,updated_at=clock_timestamp() where id=t.id;
  insert into ops_workflow.tasks(reference_id,org_id,division_id,legal_entity_id,branch_id,source_department,
    destination_department,kind,status,idempotency_key,source_event_id,trace_id,priority)
    values(t.reference_id,t.org_id,t.division_id,t.legal_entity_id,t.branch_id,'sales','finance',
      'finance.clearance','ready','finance.clearance:'||t.reference_id,t.source_event_id,t.trace_id,t.priority)
    returning * into child;
  insert into ops_workflow.dependencies values(child.id,t.id,t.org_id,t.division_id,t.legal_entity_id,t.branch_id);
  insert into public.audit_log(actor_kind,action,entity,entity_id,org_id,division_id,trace_id,after)
    select 'system',case when x.id=t.id then 'operations_task.transition' else 'operations_task.created' end,
      'operations_task',x.id::text,x.org_id,x.division_id,x.trace_id,ops_workflow.task_data(x)
      from ops_workflow.tasks x where x.id in (t.id,child.id);
  return new;
end;
$$;
revoke all on function ops_workflow.accept_sale() from public,anon,authenticated,service_role;
create trigger ops_accept_sale after insert on public.orders for each row when (new.quote_id is not null)
 execute function ops_workflow.accept_sale();

-- Mirror the existing Foshan sales administrators for queue visibility only.
insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_assign,can_transition)
 select s.user_id,s.legal_entity_id,s.branch_id,'finance',false,false
 from ops_workflow.staff_scope s join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
 join ops_workflow.branch_network n on n.branch_id=s.branch_id and n.legal_entity_id=s.legal_entity_id
 join public.legal_entities l on l.id=n.legal_entity_id and l.code='HK-SANFORD'
 join public.branches b on b.id=n.branch_id and b.city='Foshan'
 where s.department='sales' and n.receives_src_from is not null
 on conflict do nothing;
