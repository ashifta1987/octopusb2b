-- Customer-owned sourcing lots have no item_master SKU. Keep them out of available-to-sell inventory.
alter table ops_workflow.tasks drop constraint tasks_source_department_check,
 add constraint tasks_source_department_check check(source_department in ('sales','catalog','logistics','finance','core','procurement','qc','warehouse')),
 drop constraint tasks_kind_check,
 add constraint tasks_kind_check check ((kind,source_department,destination_department) in (
   ('sales.rfq_review','core','sales'),('catalog.sourcing','sales','catalog'),
   ('logistics.freight_quote','catalog','logistics'),('sales.prepare_quote','logistics','sales'),
   ('finance.clearance','sales','finance'),('procurement.review','finance','procurement'),('qc.inspect','procurement','qc'),('warehouse.receive','qc','warehouse'),('logistics.dispatch','warehouse','logistics')
 ));



alter table ops_workflow.staff_scope add column receiving_site text references public.warehouses(code) on update cascade;
update ops_workflow.staff_scope s set receiving_site=w.code from public.user_roles u,public.branches b,
 public.legal_entities l,public.warehouses w
 where s.department='warehouse' and b.id=s.branch_id and b.city='Foshan' and l.id=s.legal_entity_id
 and l.code='HK-SANFORD' and u.user_id=s.user_id and u.role_code='admin'
 and w.code='FS-01' and w.city=b.city and w.country='CN' and w.status='active';

create table ops_workflow.receipts(
 task_id uuid not null references ops_workflow.tasks, seq integer not null check(seq>0),
 order_id uuid not null references public.orders, barcode text unique not null,
 bin_id uuid not null references public.wh_bins, received integer not null check(received>0),
 damaged integer not null check(damaged between 0 and received),
 note text, received_by uuid not null references public.profiles, received_at timestamptz not null default clock_timestamp(),
 returned_at timestamptz, returned_by uuid references public.profiles, return_ref text,
 cartons integer, grams integer, packed_by uuid references public.profiles, packed_at timestamptz,
 primary key(task_id,seq)
);
alter table ops_workflow.receipts enable row level security;
revoke all on ops_workflow.receipts from public,anon,authenticated,service_role;

create function ops_workflow.dispatch_gate() returns trigger language plpgsql security definer set search_path='' as $$
declare target uuid; o public.orders;
begin
 if tg_table_name='orders' then
   if new.status=old.status or new.status not in ('ready_to_ship','shipped','delivered','closed') then return new; end if;
   target:=new.id; o:=new;
 else
   target:=new.order_id;
 end if;
 if not exists(select from ops_workflow.quote_revisions where order_id=target) then return new; end if;
 if tg_table_name='shipments' then select * into strict o from public.orders where id=target for share; end if;
 if o.status not in ('ready_to_ship','shipped','delivered','closed') or o.paid_cents is distinct from o.total_cents
 or o.inspection_status='defect_raised' or exists(select from public.order_inspection_defects where order_id=target and status='open')
 or not exists(select from ops_workflow.receipts r join ops_workflow.tasks t on t.id=r.task_id
   where r.order_id=target and t.status='completed' group by r.task_id
   having sum(r.received-r.damaged)=o.quantity and bool_and((r.received=r.damaged or r.packed_at is not null)
   and (r.damaged=0 or r.returned_at is not null))) then raise exception 'WAREHOUSE_HOLD'; end if;
 return new;
end;
$$;
revoke all on function ops_workflow.dispatch_gate() from public,anon,authenticated,service_role;
create trigger ops_warehouse_gate before update of status on public.orders for each row execute function ops_workflow.dispatch_gate();
create trigger ops_warehouse_dispatch before insert or update of order_id,status on public.shipments
 for each row when(new.order_id is not null) execute function ops_workflow.dispatch_gate();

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
  if new.kind='logistics.dispatch' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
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
create trigger warehouse_handoff after update of status on ops_workflow.tasks
 for each row when(old.kind='warehouse.receive' and old.status='ready' and new.status='completed')
 execute function ops_workflow.handoff();

create function ops_workflow.receive_goods(p_rfq uuid,p_action text,p_version integer,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t ops_workflow.tasks; o public.orders; r ops_workflow.receipts; site text;
 bins jsonb; lots jsonb; good bigint; pending bigint; unpacked bigint;
 qty integer; bad integer; slot uuid; boxes integer; weight integer; seq_no integer;
 v_note text:=nullif(btrim(p_data->>'note'),''); scan text:=upper(btrim(p_data->>'scan'));
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='warehouse.receive' for update;
 if not found and p_action='read' then return null; end if;
 select s.receiving_site into site from ops_workflow.staff_scope s join public.warehouses w on w.code=s.receiving_site
 where s.user_id=auth.uid() and s.branch_id=t.branch_id and s.legal_entity_id=t.legal_entity_id
 and s.department='warehouse' and w.status='active' for share of w;
 if site is null or not public.is_admin() or not ops_workflow.has_scope(t,'view') then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.inspections i on i.order_id=x.id
 join ops_workflow.dependencies d on d.predecessor_id=i.task_id
 where d.task_id=t.id and i.state='passed' and i.report is not null and x.org_id=t.org_id and x.rfq_id=p_rfq for update of x;
 select coalesce(sum(received-damaged),0),coalesce(sum(damaged) filter(where returned_at is null),0),
 coalesce(sum(received-damaged) filter(where packed_at is null),0),coalesce(max(seq),0)+1
 into good,pending,unpacked,seq_no from ops_workflow.receipts where task_id=t.id;
 if p_action='read' then
   select jsonb_agg(code order by code) into bins from public.wh_bins where warehouse_code=site and status='active';
   select jsonb_agg(jsonb_build_object('barcode',a.barcode,'bin',b.code,'active',b.status='active',
    'received',a.received,'damaged',a.damaged,'note',a.note,'returned',a.return_ref,
    'cartons',a.cartons,'grams',a.grams) order by a.seq) into lots
    from ops_workflow.receipts a join public.wh_bins b on b.id=a.bin_id where a.task_id=t.id;
   return jsonb_build_object('order',o.code,'product',o.title,'site',site,'bins',coalesce(bins,'[]'),
    'lots',coalesce(lots,'[]'),'quantity',o.quantity,'good',good,'pending',pending,'unpacked',unpacked,
    'version',t.version,'released',t.status='completed','status',o.status,'inspection',o.inspection_status,
    'paid',o.paid_cents=o.total_cents,'inspectionClear',o.inspection_status in ('accepted','window_elapsed'));
 end if;
 if p_action is null or p_action not in ('receive','return','move','pack','release') or not public.can('orders','edit')
 then raise exception 'FORBIDDEN'; end if;
 perform public.require_step_up();
 if t.status<>'ready' or p_version is distinct from t.version or o.status not in ('qc','balance_pending','balance_paid')
 then raise exception 'STALE_RECEIPT'; end if;
 if p_action in ('move','receive') then
   select id into slot from public.wh_bins where warehouse_code=site and code=upper(btrim(p_data->>'bin')) and status='active' for share;
   if slot is null then raise exception 'BIN_UNAVAILABLE'; end if;
 end if;
 if p_action='receive' then
   qty:=(p_data->>'quantity')::integer; bad:=(p_data->>'damaged')::integer;
   if qty is null or qty not between 1 and o.quantity-good or bad is null or bad not between 0 and qty
    or (bad>0 and coalesce(length(v_note),0) not between 3 and 500) or length(v_note)>500
   then raise exception 'INVALID_RECEIPT'; end if;
   insert into ops_workflow.receipts(task_id,seq,order_id,barcode,bin_id,received,damaged,note,received_by)
    values(t.id,seq_no,o.id,'GRN-'||t.reference_no||'-'||seq_no,slot,qty,bad,v_note,auth.uid()) returning * into r;
 elsif p_action in ('return','move','pack') then
   select * into r from ops_workflow.receipts where task_id=t.id and barcode=scan for update;
   if not found then raise exception 'SCAN_MISMATCH'; end if;
   if p_action='return' then
     if r.damaged=0 or r.returned_at is not null or coalesce(length(v_note),0) not between 3 and 160
     then raise exception 'RETURN_REFERENCE_REQUIRED'; end if;
     update ops_workflow.receipts set returned_at=clock_timestamp(),returned_by=auth.uid(),return_ref=v_note where barcode=scan;
   elsif p_action='move' then
     update ops_workflow.receipts set bin_id=slot where barcode=scan;
   else
     boxes:=(p_data->>'cartons')::integer; weight:=(p_data->>'grams')::integer;
     if boxes is null or boxes not between 1 and r.received-r.damaged or weight is null or weight<1
       or r.packed_at is not null or (r.damaged>0 and r.returned_at is null) then raise exception 'PACK_HOLD'; end if;
     perform 1 from public.wh_bins where id=r.bin_id and warehouse_code=site and status='active'
      and code=upper(btrim(p_data->>'bin')) for share;
     if not found then raise exception 'BIN_UNAVAILABLE'; end if;
     update ops_workflow.receipts set packed_at=clock_timestamp(),packed_by=auth.uid(),cartons=boxes,grams=weight where barcode=scan;
   end if;
 else
   if good<>o.quantity or pending<>0 or unpacked<>0 then raise exception 'STOCK_HOLD'; end if;
   perform 1 from public.wh_bins b join ops_workflow.receipts a on a.bin_id=b.id where a.task_id=t.id for share of b;
   if exists(select from public.wh_bins b join ops_workflow.receipts a on a.bin_id=b.id where a.task_id=t.id
     and a.received>a.damaged and (b.status<>'active' or b.warehouse_code<>site)) then raise exception 'BIN_UNAVAILABLE'; end if;
   if o.paid_cents is distinct from o.total_cents or o.status not in ('balance_pending','balance_paid')
    then raise exception 'PAYMENT_HOLD'; end if;
   if o.inspection_status is null or o.inspection_status not in ('accepted','window_elapsed')
    or exists(select from public.order_inspection_defects where order_id=o.id and status='open') then raise exception 'INSPECTION_HOLD'; end if;
   if o.status='balance_pending' then perform public.transition_order(o.id,'balance_paid','Full payment verified'); end if;
 end if;
 update ops_workflow.tasks set version=version+1,updated_at=clock_timestamp(),
   status=case when p_action='release' then 'completed' else status end where id=t.id returning * into t;
 if p_action='release' then
   perform public.transition_order(o.id,'ready_to_ship','Packed and released to Logistics');
   insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
   values('staff',auth.uid(),'operations_task.transition','operations_task',t.id::text,t.org_id,t.division_id,t.trace_id,ops_workflow.task_data(t));
 end if;
 insert into public.audit_log(actor_kind,actor_id,action,entity,entity_id,org_id,division_id,trace_id,after)
 values('staff',auth.uid(),'operations_warehouse.'||p_action,'operations_warehouse',t.id::text,t.org_id,t.division_id,t.trace_id,
 jsonb_build_object('barcode',r.barcode,'quantity',qty,'damaged',bad,'prior_bin',r.bin_id,'bin',slot,'cartons',boxes,'grams',weight));
 return jsonb_build_object('barcode',r.barcode,'version',t.version);
end;
$$;
create function public.ops_v1_receiving(p_rfq uuid,p_action text,p_version integer default null,p_data jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.receive_goods(p_rfq,p_action,p_version,p_data);
$$;
revoke all on function ops_workflow.receive_goods(uuid,text,integer,jsonb),public.ops_v1_receiving(uuid,text,integer,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function ops_workflow.receive_goods(uuid,text,integer,jsonb),public.ops_v1_receiving(uuid,text,integer,jsonb) to authenticated;
