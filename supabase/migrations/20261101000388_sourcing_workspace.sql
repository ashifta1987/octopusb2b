-- RFQ task navigation. Metadata and choices are limited to the caller's assigned stages.
create function ops_workflow.rfq_workspace(p_rfq uuid) returns jsonb language plpgsql security definer set search_path='' as $$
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
       select jsonb_agg(jsonb_build_object('id',r.id,'label',r.carrier_code||' · '||coalesce(r.carrier_service_code,r.method)||' · '||r.country||' · '||r.currency||' · v'||r.version)
        order by r.carrier_code,r.version desc) into options from ops_workflow.parcel_options(country,cur) r;
     end if;
   elsif t.kind<>'sales.rfq_review' then
     if not public.is_admin() or not exists(select from ops_workflow.staff_scope s where s.user_id=auth.uid()
       and s.department=t.destination_department and s.legal_entity_id=t.legal_entity_id and s.branch_id=t.branch_id
       and case t.kind when 'finance.clearance' then s.can_review_bank when 'procurement.review' then s.can_purchase
       when 'qc.inspect' then s.can_inspect when 'warehouse.receive' then s.receiving_site is not null
       when 'logistics.dispatch' then s.can_dispatch when 'support.aftercare' then s.can_resolve else true end)
     then continue; end if;
   end if;
   stages:=stages||jsonb_build_array(jsonb_build_object('id',t.id,'kind',t.kind,'status',t.status,'version',t.version,
     'reference','OPS-'||t.reference_no,'writable',writable,'options',coalesce(options,'[]')));
 end loop;
 return jsonb_build_object('stages',stages);
end;
$$;

-- Start and complete in one transaction. Validation failures leave the queue unchanged.
create function ops_workflow.submit_intake(p_task uuid,p_version integer,p_key text,p_choice uuid,p_parcel jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare t ops_workflow.tasks; result jsonb;
begin
 perform ops_workflow.require_staff(true);
 select * into t from ops_workflow.tasks where id=p_task for update;
 if not found or not ops_workflow.has_scope(t,'transition') or t.kind not in ('sales.rfq_review','catalog.sourcing','logistics.freight_quote')
 then raise exception 'FORBIDDEN'; end if;
 if t.version is distinct from p_version or t.status not in ('ready','in_progress') then raise exception 'VERSION_CONFLICT'; end if;
 if p_key is null or p_key !~ '^[a-zA-Z0-9-]{1,80}$' then raise exception 'INVALID_INPUT'; end if;
 if t.status='ready' then
   perform ops_workflow.mutate_task(t.id,'transition',t.version,p_key||'-start',null,'in_progress');
   t.version:=t.version+1;
 end if;
 if t.kind='sales.rfq_review' then
   perform ops_workflow.review_rfq(t.reference_id);
   result:=ops_workflow.mutate_task(t.id,'transition',t.version,p_key,null,'completed');
 elsif t.kind='catalog.sourcing' then
   if not public.can('suppliers','view') then raise exception 'FORBIDDEN'; end if;
   result:=ops_workflow.nominate_supplier(t.id,t.version,p_key,p_choice);
 else
   if not exists(select from public.rfqs r cross join lateral ops_workflow.parcel_options(r.destination_country,r.currency) a
    where r.id=t.reference_id and a.id=p_choice) then raise exception 'RATE_UNAVAILABLE'; end if;
   result:=ops_workflow.freight(t.id,t.version,p_key,p_choice,p_parcel);
 end if;
 return result;
end;
$$;
create function public.ops_v1_rfq_workspace(p_rfq uuid) returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.rfq_workspace(p_rfq);
$$;
create function public.ops_v1_submit_intake(p_task uuid,p_version integer,p_key text,p_choice uuid default null,p_parcel jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$
 select ops_workflow.submit_intake(p_task,p_version,p_key,p_choice,p_parcel);
$$;
revoke all on function ops_workflow.rfq_workspace(uuid),ops_workflow.submit_intake(uuid,integer,text,uuid,jsonb),
 public.ops_v1_rfq_workspace(uuid),public.ops_v1_submit_intake(uuid,integer,text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function ops_workflow.rfq_workspace(uuid),ops_workflow.submit_intake(uuid,integer,text,uuid,jsonb),
 public.ops_v1_rfq_workspace(uuid),public.ops_v1_submit_intake(uuid,integer,text,uuid,jsonb) to authenticated;
