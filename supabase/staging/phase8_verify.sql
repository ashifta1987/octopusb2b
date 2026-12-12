-- Verify the installed configuration without fabricating an issuer, route or grants.
begin;
do $test$
declare
  cutover timestamptz;
  org uuid;
  request_id uuid;
  event_id uuid;
  expected text;
  result text;
begin
  if (select value #>> '{}' from public.site_settings where key='app_environment') is distinct from 'staging'
    then raise exception 'Staging only'; end if;
  select n.receives_src_from into strict cutover from ops_workflow.branch_network n
    join public.branches b on b.id=n.branch_id and b.active and b.city='Foshan'
    join public.legal_entities l on l.id=n.legal_entity_id and l.code='HK-SANFORD'
    where n.receives_src_from<=now() and l.id=public.current_legal_entity_id(now());
  insert into public.organizations(name) values('Phase 8 temporary buyer') returning id into org;
  foreach expected in array array['unrouted','created'] loop
    insert into public.rfqs(org_id,division_id,title,quantity,created_at)
      values(org,public.division_id_of('SRC'),'Phase 8 temporary RFQ',1,
        case when expected='unrouted' then cutover-interval '1 second' else now() end)
      returning id into request_id;
    insert into public.outbox_events(event_type,aggregate_type,aggregate_id,payload)
      values('rfq.submitted','rfq',request_id,jsonb_build_object('org_id',org)) returning id into event_id;
    execute 'set local role service_role';
    result:=public.ops_v1_ingest_rfq(event_id);
    if result is distinct from expected then raise exception 'Expected %, got %',expected,result; end if;
    if expected='created' and public.ops_v1_ingest_rfq(event_id) is distinct from 'duplicate'
      then raise exception 'Replay failed'; end if;
    execute 'reset role';
  end loop;
  if (select count(*) from ops_workflow.tasks where org_id=org)<>1 or not exists(
    select from ops_workflow.tasks t join ops_workflow.rfq_routes r
      using(org_id,division_id,branch_id,legal_entity_id)
    join ops_workflow.branch_network n using(branch_id,legal_entity_id)
    where t.org_id=org and t.reference_id=request_id and t.kind='sales.rfq_review'
      and t.status='ready' and r.handoffs_enabled and n.receives_src_from=cutover)
    then raise exception 'Expected one scoped Sales task'; end if;
end;
$test$;
select true as phase8_routing_verified;
rollback;
