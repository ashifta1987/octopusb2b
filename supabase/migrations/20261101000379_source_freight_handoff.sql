-- Private evidence from Calculator I. Never send a customer quote from a task.
alter table ops_workflow.tasks drop constraint tasks_kind_check,
  add constraint tasks_kind_check check (
    (kind, source_department, destination_department) in (
      ('sales.rfq_review','core','sales'),
      ('catalog.sourcing','sales','catalog'),
      ('logistics.freight_quote','catalog','logistics'),
      ('sales.prepare_quote','logistics','sales')
    )
  );


create table if not exists ops_workflow.freight_results (
  task_id uuid primary key references ops_workflow.tasks,
  nomination_id uuid not null references ops_workflow.supplier_nominations(task_id),
  calculation_id uuid unique not null references public.pricing_calculations,
  rate_id uuid not null references public.shipping_rate_versions,
  actor_id uuid not null references public.profiles,
  request_key text not null, parcel jsonb not null,
  valid_until timestamptz not null, created_at timestamptz not null default now()
);
alter table ops_workflow.freight_results enable row level security;
revoke all on ops_workflow.freight_results from public, anon, authenticated, service_role;

create or replace function ops_workflow.handoff() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  child ops_workflow.tasks;
  next_kind text;
  rfq_status text;
begin
  if new.kind = 'sales.prepare_quote' then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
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
$$;

create or replace function ops_workflow.freight(p_id uuid,p_expected_version integer,p_key text,p_rate uuid,p_parcel jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  t ops_workflow.tasks;
  prior ops_workflow.freight_results;
  r public.rfqs;
  rate public.shipping_rate_versions;
  nomination uuid;
  result jsonb;
  expiry timestamptz;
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
  result := ops_workflow.record_parcel(jsonb_build_object(
    'org_id',t.org_id,'division_code','SRC','country',r.destination_country,'currency',r.currency,
    'method',rate.method,'freight_mode','parcel','carrier_code',rate.carrier_code,
    'postcode',p_parcel->>'postcode','actual_weight_g',p_parcel->'weightG',
    'length_cm',p_parcel->'lengthCm','width_cm',p_parcel->'widthCm','height_cm',p_parcel->'heightCm',
    'task_id',t.id,'rfq_id',r.id,'rate_id',p_rate),p_rate);
  select least(c.valid_until,rate.effective_to,r.expires_at) into expiry
    from public.pricing_calculations c where c.id=(result->>'calculation_id')::uuid
    and c.org_id=t.org_id and c.created_by=auth.uid() and c.calc_code='I' and c.currency=r.currency
    and c.valid_until>clock_timestamp() and not c.requires_quote and c.total_minor>=0
    and c.rate_version_refs @> jsonb_build_array(jsonb_build_object('table','shipping_rate_versions','id',rate.id,'version',rate.version))
    and result @> '{"ok":true,"route_valid":true,"blocked_reasons":[]}'::jsonb
    and (result->>'billed_weight_g')::numeric between 1 and rate.max_weight_g;
  if not found then raise exception 'DOMAIN_OUTCOME_REQUIRED'; end if;
  insert into ops_workflow.freight_results(task_id,nomination_id,calculation_id,rate_id,actor_id,request_key,parcel,valid_until)
    values(p_id,nomination,(result->>'calculation_id')::uuid,p_rate,auth.uid(),p_key,p_parcel,expiry);
  return ops_workflow.mutate_task(p_id,'transition',p_expected_version,p_key,null,'completed');
end;
$$;
create or replace function public.ops_v1_freight(p_id uuid,p_expected_version integer,p_key text,p_rate uuid,p_parcel jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select ops_workflow.freight(p_id,p_expected_version,p_key,p_rate,p_parcel);
$$;
revoke all on function ops_workflow.freight(uuid,integer,text,uuid,jsonb),public.ops_v1_freight(uuid,integer,text,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function ops_workflow.freight(uuid,integer,text,uuid,jsonb),public.ops_v1_freight(uuid,integer,text,uuid,jsonb)
  to authenticated;
