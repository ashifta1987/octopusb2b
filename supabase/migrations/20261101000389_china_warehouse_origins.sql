-- Sourcing origins are physical sites, independent of the legal entity and owning branch.
create table ops_workflow.site_access(
 user_id uuid not null references public.profiles, site text not null references public.warehouses(code) on update cascade,
 primary key(user_id,site)
);

create table ops_workflow.origin_moves(
 id uuid primary key default gen_random_uuid(), rfq uuid not null references public.rfqs,
 source text not null references public.warehouses(code) on update cascade,
 destination text not null references public.warehouses(code) on update cascade check(destination<>source),
 dispatch_ref text not null, sent_by uuid not null references public.profiles, sent_at timestamptz not null default clock_timestamp(),
 received_by uuid references public.profiles, received_at timestamptz, destination_bin uuid references public.wh_bins,
 source_lots jsonb not null
);
create unique index one_origin_move on ops_workflow.origin_moves(rfq) where received_at is null;
alter table ops_workflow.site_access enable row level security;
alter table ops_workflow.origin_moves enable row level security;
revoke all on ops_workflow.site_access,ops_workflow.origin_moves from public,anon,authenticated,service_role;
alter table ops_workflow.freight_results add column origin text references public.warehouses(code) on update cascade;
update ops_workflow.freight_results set origin='FS-01' where origin is null;
alter table ops_workflow.freight_results alter column origin set not null;

create function ops_workflow.site_allowed(uid uuid,site_code text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.warehouses w where w.code=site_code and w.country='CN' and w.status='active'
 and (exists(select from ops_workflow.site_access a where a.user_id=uid and a.site=w.code)
   or exists(select from ops_workflow.staff_scope s where s.user_id=uid and s.receiving_site=w.code)
   or exists(select from public.warehouse_staff ws where ws.user_id=uid and ws.warehouse_code=w.code and ws.role in ('admin','supervisor')))
 and not exists(select from public.warehouse_staff ws where ws.user_id=uid and ws.warehouse_code=w.code and ws.suspended_at is not null));
$$;
create function ops_workflow.origin_for(rid uuid) returns text language sql stable security definer set search_path='' as $$
 select coalesce((select destination from ops_workflow.origin_moves where rfq=rid and received_at is not null order by received_at desc limit 1),
 (select f.origin from ops_workflow.freight_results f join ops_workflow.tasks t on t.id=f.task_id where t.reference_id=rid));
$$;
revoke all on function ops_workflow.site_allowed(uuid,text),ops_workflow.origin_for(uuid) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION ops_workflow.parcel_options(country_code text, cur text)
 RETURNS SETOF shipping_rate_versions
 LANGUAGE sql
 SET search_path TO ''
AS $function$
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
 and exists(select from public.warehouses w where w.code=coalesce(r.warehouse_code,'FS-01')
    and w.country='CN' and w.status='active' and exists(select from public.wh_bins b where b.warehouse_code=w.code and b.status='active'))
 and exists(select from public.carriers c where c.code=r.carrier_code and c.active and c.kind='parcel');
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.freight(p_id uuid, p_expected_version integer, p_key text, p_rate uuid, p_parcel jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t ops_workflow.tasks;
  prior ops_workflow.freight_results;
  r public.rfqs;
  rate public.shipping_rate_versions;
  nomination uuid;
  result jsonb;
  expiry timestamptz; origin_code text;
begin
  perform ops_workflow.require_staff(true);
  if p_rate is null or p_key is null or p_key !~ '^[A-Za-z0-9._:-]{1,128}$'
    or p_expected_version is null or p_expected_version < 1 or jsonb_typeof(p_parcel) is distinct from 'object'
    then raise exception 'INVALID_INPUT'; end if;
  if p_parcel - array['weightG','lengthCm','widthCm','heightCm','postcode','standardGoods'] <> '{}'::jsonb
    or p_parcel->'standardGoods' is distinct from 'true'::jsonb
    or jsonb_typeof(p_parcel->'postcode') is distinct from 'string'
    or p_parcel->>'postcode' !~ '^[A-Za-z0-9][A-Za-z0-9 -]{0,15}$'
    or exists (select from unnest(array['weightG','lengthCm','widthCm','heightCm']) k
      where jsonb_typeof(p_parcel->k) is distinct from 'number' or p_parcel->>k !~ '^[1-9][0-9]{0,5}$'
        or (k <> 'weightG' and length(p_parcel->>k)>3))
    then raise exception 'INVALID_INPUT'; end if;
  select * into t from ops_workflow.tasks where id=p_id and kind='logistics.freight_quote' for update;
  if not found or not ops_workflow.has_scope(t,'view') then raise exception 'NOT_FOUND'; end if;
  if not ops_workflow.has_scope(t,'transition') or not public.step6b_rate_card_read() then raise exception 'FORBIDDEN'; end if;
  select * into prior from ops_workflow.freight_results where task_id=p_id;
  if found then
    if prior.actor_id<>auth.uid() or prior.request_key<>p_key or prior.rate_id<>p_rate or prior.parcel<>p_parcel
      then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return ops_workflow.mutate_task(p_id,'transition',p_expected_version,p_key,null,'completed');
  end if;
  if t.version<>p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  if t.status<>'in_progress' then raise exception 'INVALID_TRANSITION'; end if;
  select n.task_id into nomination from ops_workflow.dependencies d
    join ops_workflow.supplier_nominations n on n.task_id=d.predecessor_id
    join public.suppliers s on s.id=n.supplier_id
    where d.task_id=t.id and s.division_id=t.division_id and s.verified and s.identity_status='ok'
      and s.archived_at is null and not exists(select from public.supplier_switches where supplier_id=s.id and not rfq_replies)
    for share of s;
  if not found then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  select * into r from public.rfqs where id=t.reference_id and org_id=t.org_id and division_id=t.division_id
    and status in ('assigned','quoting') and (expires_at is null or expires_at>clock_timestamp()) for share;
  if not found then raise exception 'INVALID_TRANSITION'; end if;
  select * into rate from public.shipping_rate_versions where id=p_rate and published
    and public._pricing_is_row_effective(status,approved_by,effective_from,effective_to,clock_timestamp(),false)
    and division_code in ('SRC','ALL') and t.division_id=public.division_id_of('SRC')
    and country=r.destination_country and currency=r.currency and carrier_code is not null
    and method in ('standard','express','economy') and freight_mode='parcel'
    and rounding_code='ceil_step' and unit='per_step_g' and step_g>0 and volumetric_divisor>0
    and min_amount_minor is null and max_amount_minor is null and coalesce(remote_area_fee_minor,0)=0
    and (coalesce(freight_markup_bp,0)=0 or coalesce(freight_markup_fixed_minor,0)=0)
    and rate_status in ('FIXED','USAGE') and amount_minor>=0 and max_weight_g>0 for share;
  if not found then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  origin_code:=coalesce(rate.warehouse_code,'FS-01');
  perform 1 from public.warehouses where code=origin_code and country='CN' and status='active' for share;
  if not found or not ops_workflow.site_allowed(auth.uid(),origin_code)
    or not exists(select from ops_workflow.parcel_options(r.destination_country,r.currency) opt where opt.id=rate.id)
    then raise exception 'RATE_UNAVAILABLE'; end if;
  result := ops_workflow.record_parcel(jsonb_build_object(
    'org_id',t.org_id,'division_code','SRC','country',r.destination_country,'currency',r.currency,
    'method',rate.method,'freight_mode','parcel','carrier_code',rate.carrier_code,
    'postcode',p_parcel->>'postcode','actual_weight_g',p_parcel->'weightG',
    'length_cm',p_parcel->'lengthCm','width_cm',p_parcel->'widthCm','height_cm',p_parcel->'heightCm',
    'warehouse_code',origin_code,'task_id',t.id,'rfq_id',r.id,'rate_id',p_rate),p_rate);
  select least(c.valid_until,rate.effective_to,r.expires_at) into expiry
    from public.pricing_calculations c where c.id=(result->>'calculation_id')::uuid
    and c.org_id=t.org_id and c.created_by=auth.uid() and c.calc_code='I' and c.currency=r.currency
    and c.valid_until>clock_timestamp() and not c.requires_quote and c.total_minor>=0
    and c.rate_version_refs @> jsonb_build_array(jsonb_build_object('table','shipping_rate_versions','id',rate.id,'version',rate.version))
    and result @> '{"ok":true,"route_valid":true,"blocked_reasons":[]}'::jsonb
    and (result->>'billed_weight_g')::numeric between 1 and rate.max_weight_g;
  if not found then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  insert into ops_workflow.freight_results(task_id,nomination_id,calculation_id,rate_id,actor_id,request_key,parcel,valid_until,origin)
    values(p_id,nomination,(result->>'calculation_id')::uuid,p_rate,auth.uid(),p_key,p_parcel,expiry,origin_code);
  return ops_workflow.mutate_task(p_id,'transition',p_expected_version,p_key,null,'completed');
end;
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.has_scope(p_task ops_workflow.tasks, p_action text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select public.in_division(p_task.division_id)
  and (p_task.kind not in ('warehouse.receive','logistics.dispatch')
    or ops_workflow.site_allowed(auth.uid(),ops_workflow.origin_for(p_task.reference_id))
    or (p_task.kind='warehouse.receive' and exists(select from ops_workflow.origin_moves m where m.rfq=p_task.reference_id
        and m.received_at is null and ops_workflow.site_allowed(auth.uid(),m.destination))))
  and exists (
    select 1 from ops_workflow.staff_scope s
    where s.user_id = auth.uid() and s.legal_entity_id = p_task.legal_entity_id
      and s.branch_id = p_task.branch_id and s.department = p_task.destination_department
      and case p_action when 'view' then true when 'assign' then s.can_assign
                        when 'transition' then s.can_transition else false end
  );
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.read_tasks(p_mode text, p_id uuid, p_after uuid, p_before bigint, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_task ops_workflow.tasks;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_data jsonb;
  v_next text;
begin
  perform ops_workflow.require_staff(false);
  if p_mode = 'list' then
    with page as (
      select t as task, t.id
      from ops_workflow.tasks t
      join ops_workflow.staff_scope s on s.user_id = auth.uid()
        and s.legal_entity_id = t.legal_entity_id and s.branch_id = t.branch_id
        and s.department = t.destination_department
      where ops_workflow.has_scope(t,'view') and (p_after is null or t.id < p_after)
      order by t.id desc limit v_limit + 1
    ), numbered as (
      select *, row_number() over (order by id desc) as n from page
    )
    select coalesce(jsonb_agg(ops_workflow.task_data(task) order by id desc) filter (where n <= v_limit), '[]'::jsonb),
           case when count(*) > v_limit then max(id::text) filter (where n = v_limit) end
      into v_data, v_next from numbered;
    return jsonb_build_object('data', v_data, 'next_cursor', v_next);
  end if;

  select * into v_task from ops_workflow.tasks where id = p_id;
  if not found or not ops_workflow.has_scope(v_task, 'view') then raise exception 'NOT_FOUND'; end if;
  if p_mode = 'get' then return jsonb_build_object('data', ops_workflow.task_data(v_task)); end if;
  if p_mode <> 'history' or p_mode is null then raise exception 'INVALID_INPUT'; end if;

  with page as (
    select a.id, a.action, a.actor_id, a.actor_kind, a.created_at, a.trace_id,
           a.before->>'status' as previous_status, a.after->>'status' as status,
           a.before->>'assignee_id' as previous_assignee_id, a.after->>'assignee_id' as assignee_id,
           a.after->'version' as version
    from public.audit_log a
    where a.entity = 'operations_task' and a.entity_id = p_id::text and (p_before is null or a.id < p_before)
    order by a.id desc limit v_limit + 1
  ), numbered as (
    select *, row_number() over (order by id desc) as n from page
  )
  select coalesce(jsonb_agg((to_jsonb(numbered) - 'n') || jsonb_build_object('id', id::text)
                  order by id desc) filter (where n <= v_limit), '[]'::jsonb),
         case when count(*) > v_limit then max(id::text) filter (where n = v_limit) end
    into v_data, v_next from numbered;
  return jsonb_build_object('data', v_data, 'next_cursor', v_next);
end;
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.rfq_workspace(p_rfq uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t ops_workflow.tasks; stages jsonb:='[]'; options jsonb; country text; cur text; writable boolean;
begin
 if not exists(select from ops_workflow.tasks where reference_id=p_rfq) then return null; end if;
 perform ops_workflow.require_staff(false);
 for t in select z.* from ops_workflow.tasks z where reference_id=p_rfq and ops_workflow.has_scope(z,'view')
   order by reference_no loop
   options:='[]'; writable:=ops_workflow.has_scope(t,'transition') and t.status in ('ready','in_progress');
   if t.kind='catalog.sourcing' then
     writable:=writable and public.can('suppliers','view') and not public.distributor_restricted();
     if writable then
       select jsonb_agg(jsonb_build_object('id',s.id,'label',s.code||' · '||s.legal_name) order by s.code) into options
       from public.suppliers s where s.division_id=t.division_id and s.verified and s.identity_status='ok' and s.archived_at is null
       and not exists(select from public.supplier_switches z where z.supplier_id=s.id and not z.rfq_replies);
     end if;
   elsif t.kind='logistics.freight_quote' then
     writable:=writable and public.step6b_rate_card_read();
     if writable then
       select destination_country,currency into country,cur from public.rfqs where id=p_rfq and org_id=t.org_id;
       select jsonb_agg(jsonb_build_object('id',r.id,'origin',w.code,'city',w.city,'label',r.carrier_code||' · '||coalesce(r.carrier_service_code,r.method)||' · '||r.country||' · '||r.currency||' · v'||r.version)
        order by (w.code='FS-01') desc,w.code,r.carrier_code,r.version desc) into options from ops_workflow.parcel_options(country,cur) r join public.warehouses w on w.code=coalesce(r.warehouse_code,'FS-01') where ops_workflow.site_allowed(auth.uid(),w.code);
     end if;
   elsif t.kind<>'sales.rfq_review' then
     if not public.is_admin() or not exists(select from ops_workflow.staff_scope s where s.user_id=auth.uid()
       and s.department=t.destination_department and s.legal_entity_id=t.legal_entity_id and s.branch_id=t.branch_id
       and case t.kind when 'finance.clearance' then s.can_review_bank when 'procurement.review' then s.can_purchase
       when 'qc.inspect' then s.can_inspect when 'warehouse.receive' then true
       when 'logistics.dispatch' then s.can_dispatch when 'support.aftercare' then s.can_resolve else true end)
     then continue; end if;
   end if;
   stages:=stages||jsonb_build_array(jsonb_build_object('id',t.id,'kind',t.kind,'status',t.status,'version',t.version,
     'origin',ops_workflow.origin_for(p_rfq),'reference','OPS-'||t.reference_no,'writable',writable,'options',coalesce(options,'[]')));
 end loop;
 return jsonb_build_object('stages',stages);
end;
$function$
;
CREATE OR REPLACE FUNCTION ops_workflow.receive_goods(p_rfq uuid, p_action text, p_version integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 t ops_workflow.tasks; o public.orders; r ops_workflow.receipts; site text;
 bins jsonb; lots jsonb; good bigint; pending bigint; unpacked bigint;
 qty integer; bad integer; slot uuid; boxes integer; weight integer; seq_no integer; mv ops_workflow.origin_moves; dest text; targets jsonb;
 v_note text:=nullif(btrim(p_data->>'note'),''); scan text:=upper(btrim(p_data->>'scan'));
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 select * into t from ops_workflow.tasks where reference_id=p_rfq and kind='warehouse.receive' for update;
 if not found and p_action='read' then return null; end if;
 site:=ops_workflow.origin_for(p_rfq);
 select * into mv from ops_workflow.origin_moves where rfq=p_rfq and received_at is null;
 perform 1 from public.warehouses where code=site and status='active' and country='CN' for share;
 if not found then raise exception 'SITE_UNAVAILABLE'; end if;
 if site is null or not public.is_admin() or not ops_workflow.has_scope(t,'view') then raise exception 'FORBIDDEN'; end if;
 select x.* into strict o from public.orders x join ops_workflow.inspections i on i.order_id=x.id
 join ops_workflow.dependencies d on d.predecessor_id=i.task_id
 where d.task_id=t.id and i.state='passed' and i.report is not null and x.org_id=t.org_id and x.rfq_id=p_rfq for update of x;
 select coalesce(sum(received-damaged),0),coalesce(sum(damaged) filter(where returned_at is null),0),
 coalesce(sum(received-damaged) filter(where packed_at is null),0),coalesce(max(seq),0)+1
 into good,pending,unpacked,seq_no from ops_workflow.receipts where task_id=t.id;
 if p_action='read' then
   select jsonb_agg(code order by code) into bins from public.wh_bins where warehouse_code=coalesce(mv.destination,site)
     and ops_workflow.site_allowed(auth.uid(),warehouse_code) and status='active';
   select jsonb_agg(jsonb_build_object('code',w.code,'city',w.city) order by w.code) into targets
    from public.warehouses w where w.code<>site and w.country='CN' and w.status='active'
    and exists(select from public.wh_bins b where b.warehouse_code=w.code and b.status='active')
    and exists(select from ops_workflow.parcel_options((select destination from ops_workflow.quote_revisions where order_id=o.id),o.currency) a
      where coalesce(a.warehouse_code,'FS-01')=w.code)
    and exists(select from ops_workflow.staff_scope s where s.department='warehouse' and s.branch_id=t.branch_id
      and s.legal_entity_id=t.legal_entity_id and ops_workflow.active_staff(s.user_id) and ops_workflow.site_allowed(s.user_id,w.code));
   select jsonb_agg(jsonb_build_object('barcode',a.barcode,'bin',b.code,'warehouse',b.warehouse_code,'active',b.status='active',
    'received',a.received,'damaged',a.damaged,'note',a.note,'returned',a.return_ref,
    'cartons',a.cartons,'grams',a.grams) order by a.seq) into lots
    from ops_workflow.receipts a join public.wh_bins b on b.id=a.bin_id where a.task_id=t.id;
   return jsonb_build_object('order',o.code,'product',o.title,'site',site,'targets',coalesce(targets,'[]'),'transfer',mv.destination,'transferRef',mv.dispatch_ref,
    'canAccept',ops_workflow.site_allowed(auth.uid(),mv.destination),
    'moves',coalesce((select jsonb_agg(jsonb_build_object('from',source,'to',destination,'ref',dispatch_ref,'received',received_at is not null) order by sent_at) from ops_workflow.origin_moves where rfq=p_rfq),'[]'),'bins',coalesce(bins,'[]'),
    'lots',coalesce(lots,'[]'),'quantity',o.quantity,'good',good,'pending',pending,'unpacked',unpacked,
    'version',t.version,'released',t.status='completed','status',o.status,'inspection',o.inspection_status,
    'paid',o.paid_cents=o.total_cents,'inspectionClear',o.inspection_status in ('accepted','window_elapsed'));
 end if;
 if p_action is null or p_action not in ('receive','return','move','pack','release','transfer','accept_transfer') or not public.can('orders','edit')
 then raise exception 'FORBIDDEN'; end if;
 perform public.require_step_up();
 if t.status<>'ready' or p_version is distinct from t.version or o.status not in ('qc','balance_pending','balance_paid')
 then raise exception 'STALE_RECEIPT'; end if;
 if mv.id is not null and p_action<>'accept_transfer' then raise exception 'TRANSFER_PENDING'; end if;
 if p_action in ('move','receive') then
   select id into slot from public.wh_bins where warehouse_code=site and code=upper(btrim(p_data->>'bin')) and status='active' for share;
   if slot is null then raise exception 'BIN_UNAVAILABLE'; end if;
 end if;
 if p_action='transfer' then
   dest:=upper(btrim(p_data->>'destination'));
   if good<>o.quantity or pending<>0 or unpacked<>good or coalesce(length(v_note),0) not between 3 and 120
     or not ops_workflow.site_allowed(auth.uid(),site) then raise exception 'TRANSFER_HOLD'; end if;
   perform 1 from public.warehouses where code=dest and code<>site and country='CN' and status='active' for share;
   if not found or not exists(select from public.wh_bins where warehouse_code=dest and status='active')
     or not exists(select from ops_workflow.parcel_options((select destination from ops_workflow.quote_revisions where order_id=o.id),o.currency) a
       where coalesce(a.warehouse_code,'FS-01')=dest)
     or not exists(select from ops_workflow.staff_scope s where s.department='warehouse' and s.branch_id=t.branch_id
        and s.legal_entity_id=t.legal_entity_id and ops_workflow.active_staff(s.user_id) and ops_workflow.site_allowed(s.user_id,dest))
     then raise exception 'SITE_UNAVAILABLE'; end if;
   insert into ops_workflow.origin_moves(rfq,source,destination,dispatch_ref,sent_by,source_lots)
     select p_rfq,site,dest,v_note,auth.uid(),jsonb_agg(jsonb_build_object('barcode',barcode,'bin',bin_id,'units',received-damaged))
     from ops_workflow.receipts where task_id=t.id and received>damaged;
 elsif p_action='accept_transfer' then
   if mv.id is null or not ops_workflow.site_allowed(auth.uid(),mv.destination) or v_note is distinct from mv.dispatch_ref
    or (p_data->>'quantity')::integer is distinct from good then raise exception 'TRANSFER_HOLD'; end if;
   select id into slot from public.wh_bins where warehouse_code=mv.destination and status='active' and code=upper(btrim(p_data->>'bin')) for share;
   if slot is null then raise exception 'BIN_UNAVAILABLE'; end if;
   update ops_workflow.receipts set bin_id=slot where task_id=t.id and received>damaged;
   update ops_workflow.origin_moves set destination_bin=slot,received_at=clock_timestamp(),received_by=auth.uid() where id=mv.id;
 elsif p_action='receive' then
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
 f ops_workflow.freight_results; site text; dest text; boxes integer; grams bigint; options jsonb;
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
 site:=ops_workflow.origin_for(p_rfq);
 select sum(cartons),sum(a.grams) into boxes,grams from ops_workflow.receipts a where order_id=o.id and packed_at is not null;
 select * into d from ops_workflow.dispatches where task_id=t.id;
 if p_action='read' then
   select jsonb_agg(jsonb_build_object('id',id,'label',carrier_code||' · '||coalesce(carrier_service_code,method)||' · v'||version)) into options
    from ops_workflow.parcel_options(dest,o.currency) where coalesce(warehouse_code,'FS-01')=site;
   return jsonb_build_object('site',site,'version',t.version,'order',o.code,'title',o.title,'country',dest,'postcode',f.parcel->>'postcode',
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
   perform 1 from public.warehouses where code=site and country='CN' and status='active' for share;
   if not found or exists(select from ops_workflow.receipts a join public.wh_bins b on b.id=a.bin_id
    where a.order_id=o.id and a.received>a.damaged and (b.warehouse_code<>site or b.status<>'active'))
    then raise exception 'SITE_UNAVAILABLE'; end if;
   perform 1 from public.shipping_rate_versions where id=d.rate_id for share;
   select * into r from ops_workflow.parcel_options(dest,o.currency) where id=d.rate_id and coalesce(warehouse_code,'FS-01')=site;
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
     'warehouse_code',site,'parcels',d.parcels,'task_id',t.id,'rfq_id',p_rfq,'rate_id',r.id);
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
create function ops_workflow.sites(p_action text,p_data jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare site_code text:=upper(btrim(p_data->>'code')); uid uuid:=(p_data->>'user')::uuid; result jsonb;
begin
 perform ops_workflow.require_staff(p_action is distinct from 'read');
 if not public.is_admin() or not public.in_division(public.division_id_of('SRC'))
   or not exists(select from ops_workflow.staff_scope where user_id=auth.uid() and department='warehouse')
 then raise exception 'FORBIDDEN'; end if;
 if p_action='read' then
   select jsonb_build_object('sites',coalesce((select jsonb_agg(jsonb_build_object('code',w.code,'name',w.name,'city',w.city,
     'default',w.code='FS-01','bins',(select count(*) from public.wh_bins b where b.warehouse_code=w.code and b.status='active'),
     'rates',(select count(*) from public.shipping_rate_versions r where coalesce(r.warehouse_code,'FS-01')=w.code and r.published and r.division_code='SRC'
       and public._pricing_is_row_effective(r.status,r.approved_by,r.effective_from,r.effective_to,clock_timestamp(),false)),
     'staff',(select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name,'allowed',ops_workflow.site_allowed(p.id,w.code),
       'extra',exists(select from ops_workflow.site_access sa where sa.user_id=p.id and sa.site=w.code),
       'managed',exists(select from public.warehouse_staff ws where ws.user_id=p.id and ws.warehouse_code=w.code and (ws.suspended_at is not null or ws.role in ('admin','supervisor')))
         or exists(select from ops_workflow.staff_scope s where s.user_id=p.id and s.receiving_site=w.code)) order by p.full_name)
      from public.profiles p join public.user_roles u on u.user_id=p.id and u.role_code='admin'
      where ops_workflow.active_staff(p.id) and exists(select from ops_workflow.staff_scope s where s.user_id=p.id and s.department='warehouse')))
      order by w.code) from public.warehouses w where w.country='CN' and w.status='active'),'[]')) into result;
   return result;
 end if;
 perform public.require_step_up();
 if p_action='create' then
   if coalesce(site_code,'') !~ '^[A-Z]{2,4}-[0-9]{2}$' or coalesce(length(btrim(p_data->>'name')),0) not between 2 and 100
    or coalesce(length(btrim(p_data->>'city')),0) not between 2 and 80 or coalesce(length(btrim(p_data->>'address')),0) not between 5 and 300
   then raise exception 'INVALID_INPUT'; end if;
   insert into public.warehouses(code,name,city,country,address,status,is_default)
    values(site_code,btrim(p_data->>'name'),btrim(p_data->>'city'),'CN',btrim(p_data->>'address'),'active',false);
 elsif p_action in ('grant','revoke') then
   if not exists(select from public.warehouses where code=site_code and country='CN' and status='active')
     or not exists(select from ops_workflow.staff_scope s join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
       where s.user_id=uid and s.department='warehouse') then raise exception 'INVALID_INPUT'; end if;
   if p_action='grant' then
     if not ops_workflow.active_staff(uid) or exists(select from public.warehouse_staff ws where ws.user_id=uid and ws.warehouse_code=site_code and ws.suspended_at is not null) then raise exception 'FORBIDDEN'; end if;
     insert into ops_workflow.site_access values(uid,site_code) on conflict do nothing;
   else delete from ops_workflow.site_access where user_id=uid and site=site_code; end if;
 else raise exception 'INVALID_INPUT'; end if;
 insert into public.audit_log(actor_id,actor_kind,action,entity,entity_id,division_id,after)
 values(auth.uid(),'staff','operations_origin.'||p_action,'sourcing_site',site_code,public.division_id_of('SRC'),jsonb_build_object('user',uid));
 return jsonb_build_object('code',site_code);
end;
$$;
create function public.ops_v1_sites(p_action text,p_data jsonb default '{}') returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.sites(p_action,p_data);
$$;
revoke all on function ops_workflow.sites(text,jsonb),public.ops_v1_sites(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function ops_workflow.sites(text,jsonb),public.ops_v1_sites(text,jsonb) to authenticated;
