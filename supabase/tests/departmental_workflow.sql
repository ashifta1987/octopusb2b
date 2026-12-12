-- Run as the migration owner on staging. All fixture data and settings roll back.
begin;


create function pg_temp.assert_true(p_ok boolean, p_label text)
returns void language plpgsql as $$
begin
  if p_ok is distinct from true then raise exception 'FAIL: %', p_label; end if;
end;
$$;

create function pg_temp.expect_error(p_sql text, p_error text)
returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'Expected %', p_error;
exception when others then
  if sqlerrm <> p_error then raise exception 'Expected %, got %', p_error, sqlerrm; end if;
end;
$$;

grant execute on function pg_temp.assert_true(boolean,text), pg_temp.expect_error(text,text) to authenticated, service_role;

do $$
declare
  v_actor uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_session uuid := gen_random_uuid();
  v_other_session uuid := gen_random_uuid();
  v_org uuid;
  v_entity uuid;
  v_branch uuid;
  v_other_branch uuid;
  v_division uuid;
  v_rfq uuid;
  v_key uuid:=gen_random_uuid();
  other_rate uuid:=gen_random_uuid();
  v_sent uuid; wh jsonb; ver integer; grn text;
  v_buyer uuid:=gen_random_uuid();
  v_rfq_dep uuid;
  v_event uuid;
  v_duplicate uuid;
  v_task uuid;
  v_dep uuid;
  v_claims jsonb;
  v_other_claims jsonb;
  v_response jsonb;
  v_approval uuid;
  v_history jsonb;
  v_catalog uuid;
  v_supplier uuid;
  v_valid_until timestamptz;
  v_expired uuid := gen_random_uuid();
  v_rate uuid := gen_random_uuid();
  v_parcel jsonb := '{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10,"postcode":"12345","standardGoods":true}';
  v_logistics uuid;
  v_mutate text;
  v_dept text;
  v_expected uuid[];
  v_actual uuid[];
begin
  perform pg_temp.assert_true(
    (select value #>> '{}' from public.site_settings where key = 'app_environment') = 'staging', 'staging guard');
  perform pg_temp.assert_true(not has_function_privilege('anon', 'public.ops_v1_read_tasks(text,uuid,uuid,bigint,integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.ops_v1_ingest_rfq(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.ops_v1_review_rfq(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'ops_workflow.ingest_rfq(uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.ops_v1_ingest_rfq(uuid)', 'EXECUTE')
    and not has_table_privilege('authenticated', 'ops_workflow.tasks', 'SELECT, INSERT, UPDATE, DELETE'),
    'staff and worker grants, and private tables');

  update public.site_settings set value = 'false'::jsonb where key = 'operations_workflow_enabled';
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(gen_random_uuid()) = 'disabled', 'disabled consumer');
  perform pg_temp.expect_error('select public.ops_v1_read_tasks(''list'')', 'WORKFLOW_DISABLED');

  update public.site_settings set value = 'true'::jsonb where key = 'operations_workflow_enabled';
  insert into public.site_settings (key, value, is_public) values
    ('staff_security', '{"enforce_aal2":true,"step_up_minutes":10}'::jsonb, false)
    on conflict (key) do update set value = excluded.value;

  -- Isolate the unrouted case even when staging has a default branch. Rollback restores it.
  delete from ops_workflow.branch_network;
  select id into strict v_entity from public.legal_entities where code='HK-SANFORD';
  update public.legal_entities set status='active',active_from=now()-interval '1 day' where id=v_entity; insert into public.site_settings(key,value) values('legal_entity.switch_schedule',jsonb_build_object('entity_id',v_entity,'effective_at',now()-interval '1 minute')) on conflict(key) do update set value=excluded.value;
  select id into strict v_branch from public.branches where active order by id limit 1;
  insert into public.branches (name, city, country) values ('Workflow SQL fixture', 'Staging', 'CN')
    returning id into v_other_branch;
  select id into strict v_division from public.divisions where code = 'SRC';
  insert into public.organizations (name) values ('Workflow SQL fixture') returning id into v_org;
  insert into auth.users (id, email, aud, role, instance_id)
    select id, id || '@workflow-fixture.example', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'::uuid
    from unnest(array[v_actor, v_other]) id;
  insert into public.profiles (id, full_name) values (v_actor, 'Workflow fixture one'), (v_other, 'Workflow fixture two')
    on conflict (id) do nothing;
  insert into public.user_roles (user_id, role_code) values (v_actor, 'operations'), (v_other, 'operations');
  insert into public.division_members (user_id, division_id, role)
    values (v_actor, v_division, 'manager'), (v_other, v_division, 'manager');
  insert into auth.sessions (id, user_id, aal, not_after)
    values (v_session, v_actor, 'aal2', now() + interval '1 hour'),
           (v_other_session, v_other, 'aal2', now() + interval '1 hour');
  insert into ops_workflow.staff_scope (user_id, legal_entity_id, branch_id, department, can_assign, can_transition)
    values (v_actor, v_entity, v_branch, 'sales', true, true),
           (v_other, v_entity, v_branch, 'catalog', true, true),
           (v_other, v_entity, v_other_branch, 'sales', true, true);

  insert into public.rfqs (org_id, division_id, title, quantity)
    values (v_org, v_division, 'Workflow SQL fixture', 1) returning id into v_rfq;
  insert into public.outbox_events (event_type, aggregate_type, aggregate_id, payload)
    values ('rfq.submitted', 'rfq', v_rfq, jsonb_build_object('org_id', v_org)) returning id into v_event;
  insert into public.outbox_events (event_type, aggregate_type, aggregate_id, payload)
    values ('rfq.submitted', 'rfq', v_rfq, jsonb_build_object('org_id', v_org)) returning id into v_duplicate;

  execute 'set local role service_role';
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event) = 'unrouted', 'unrouted RFQ');
  execute 'reset role';
  insert into ops_workflow.rfq_routes values (v_org, v_division, v_entity, v_branch, true);
  execute 'set local role service_role';
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event) = 'created', 'valid RFQ creates task');
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event) = 'duplicate', 'same event replay');
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_duplicate) = 'duplicate', 'duplicate event for same RFQ');
  execute 'reset role';
  select id into strict v_task from ops_workflow.tasks where reference_id = v_rfq and kind = 'sales.rfq_review';

  insert into public.rfqs (org_id, division_id, title, quantity)
    values (v_org, v_division, 'Predecessor SQL fixture', 1) returning id into v_rfq_dep;
  insert into ops_workflow.tasks (
    reference_id, org_id, division_id, legal_entity_id, branch_id, source_department,
    destination_department, kind, status, idempotency_key, source_event_id, trace_id
  ) values (v_rfq_dep, v_org, v_division, v_entity, v_branch, 'core', 'sales', 'sales.rfq_review',
    'pending', 'fixture:' || v_rfq_dep, v_event, 'workflow-sql-fixture') returning id into v_dep;
  insert into ops_workflow.dependencies values (v_task, v_dep, v_org, v_division, v_entity, v_branch);

  v_claims := jsonb_build_object('sub', v_actor, 'session_id', v_session, 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)));
  v_other_claims := v_claims || jsonb_build_object('sub', v_other, 'session_id', v_other_session);
  perform set_config('request.jwt.claims', v_other_claims::text, true);
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_read_tasks('list')->'data' = '[]'::jsonb, 'department and branch isolation');
  perform pg_temp.expect_error(format('select public.ops_v1_read_tasks(''get'', %L)', v_task), 'NOT_FOUND');
  perform pg_temp.expect_error(format('select public.ops_v1_review_rfq(%L)', v_rfq), 'NOT_FOUND');
  perform pg_temp.expect_error(format('select public.ops_v1_read_tasks(''history'', %L)', v_task), 'NOT_FOUND');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L, ''assign'', 1, ''outside'')', v_task), 'NOT_FOUND');
  execute 'reset role';

  insert into ops_workflow.staff_scope (user_id, legal_entity_id, branch_id, department)
    values (v_other, v_entity, v_branch, 'sales');
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_read_tasks('get', v_task)->'data'->>'id' = v_task::text, 'scoped read-only actor');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L, ''assign'', 1, ''read-only'')', v_task), 'FORBIDDEN');
  perform pg_temp.expect_error(format('select public.ops_v1_review_rfq(%L)', v_rfq), 'FORBIDDEN');
  perform set_config('request.jwt.claims', (v_claims || '{"aal":"aal1"}'::jsonb)::text, true);
  perform pg_temp.expect_error('select public.ops_v1_read_tasks(''list'')', 'FORBIDDEN');
  perform set_config('request.jwt.claims', (v_claims - 'amr')::text, true);
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L, ''assign'', 1, ''stale-mfa'')', v_task), 'FORBIDDEN');
  perform set_config('request.jwt.claims', (v_claims || jsonb_build_object('session_id', gen_random_uuid()))::text, true);
  perform pg_temp.expect_error('select public.ops_v1_read_tasks(''list'')', 'FORBIDDEN');

  perform set_config('request.jwt.claims', v_claims::text, true);
  v_response := public.ops_v1_read_tasks('list', p_limit => 1);
  perform pg_temp.assert_true(jsonb_array_length(v_response->'data') = 1 and v_response->>'next_cursor' is not null, 'task list pagination');
  perform pg_temp.assert_true(jsonb_array_length(public.ops_v1_read_tasks('list',
    p_after => (v_response->>'next_cursor')::uuid, p_limit => 1)->'data') = 1, 'task list next page');

  v_mutate := format('select public.ops_v1_mutate_task(%L, ''transition'', ', v_task);
  perform pg_temp.expect_error(v_mutate || '1, ''blocked-by-dep'', p_status => ''in_progress'')', 'MISSING_DEPENDENCY');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L, ''assign'', 1, ''bad-assignee'', %L)', v_task, v_other),
    'INVALID_ASSIGNEE');
  v_response := public.ops_v1_mutate_task(v_task, 'assign', 1, 'assign-once', v_actor);
  perform pg_temp.assert_true(v_response->'data'->>'version' = '2' and v_response->'data'->>'assignee_id' = v_actor::text, 'scoped assignment');
  perform pg_temp.assert_true(public.ops_v1_mutate_task(v_task, 'assign', 1, 'assign-once', v_actor) = v_response, 'mutation replay');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L, ''assign'', 1, ''assign-once'')', v_task), 'IDEMPOTENCY_CONFLICT');
  perform pg_temp.expect_error(v_mutate || '1, ''stale-writer'', p_status => ''blocked'')', 'VERSION_CONFLICT');
  perform pg_temp.expect_error(v_mutate || '2, ''skip-ahead'', p_status => ''completed'')', 'INVALID_TRANSITION');

  execute 'reset role';
  update ops_workflow.tasks set status = 'completed' where id = v_dep;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_review_rfq(%L)', v_rfq), 'INVALID_TRANSITION');
  execute 'reset role';
  update ops_workflow.tasks set status = 'blocked' where id = v_task;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_review_rfq(%L)', v_rfq), 'INVALID_TRANSITION');
  execute 'reset role';
  update ops_workflow.tasks set status = 'ready' where id = v_task;
  execute 'set local role authenticated';
  perform public.ops_v1_mutate_task(v_task, 'transition', 2, 'start-once', p_status => 'in_progress');
  perform pg_temp.expect_error(v_mutate || '3, ''domain-missing'', p_status => ''completed'')', 'DOMAIN_OUTCOME_REQUIRED');
  execute 'reset role';
  update ops_workflow.tasks set status = 'blocked' where id = v_dep;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_review_rfq(%L)', v_rfq), 'MISSING_DEPENDENCY');
  execute 'reset role';
  update ops_workflow.tasks set status = 'completed' where id = v_dep;
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_review_rfq(v_rfq)->'data'->>'status' = 'assigned', 'authorized RFQ review');
  perform pg_temp.assert_true(public.ops_v1_review_rfq(v_rfq)->'data'->>'status' = 'assigned', 'RFQ review replay');
  perform pg_temp.assert_true(public.ops_v1_read_tasks('get', v_task)->'data'->>'status' = 'in_progress',
    'domain review and task completion are independent');
  execute 'reset role';

  perform pg_temp.assert_true((select count(*) from public.outbox_events where aggregate_id = v_rfq
    and event_type = 'rfq.reviewed') = 1, 'authoritative RFQ trigger emits review evidence once');
  insert into public.staff_approvals (kind, status, requested_by, org_id, ref_type, ref_id, amount_minor,
    amount_usd_minor, limit_usd_minor, currency, reason)
  values ('payment', 'waiting', v_actor, v_org, 'rfq', v_rfq::text, 100, 100, 100, 'USD', 'Fixture')
  returning id into v_approval;
  update ops_workflow.tasks set approval_id = v_approval where id = v_task;

  execute 'set local role authenticated';
  perform pg_temp.expect_error(v_mutate || '3, ''approval-missing'', p_status => ''completed'')', 'DOMAIN_OUTCOME_REQUIRED');
  execute 'reset role';
  update ops_workflow.tasks set approval_id = null where id = v_task;
  execute 'set local role authenticated';

  v_response := public.ops_v1_submit_intake(v_task,3,'complete-once');
  perform pg_temp.assert_true(v_response->'data'->>'status' = 'completed', 'verified completion');
  perform pg_temp.expect_error(v_mutate || '4, ''reopen'', p_status => ''ready'')', 'INVALID_TRANSITION');
  v_history := public.ops_v1_read_tasks('history', v_task, p_limit => 2);
  perform pg_temp.assert_true(jsonb_array_length(v_history->'data') = 2
    and v_history->'data'->0->>'status' = 'completed'
    and v_history->>'next_cursor' is not null, 'audit history and cursor');
  perform pg_temp.assert_true(jsonb_array_length(public.ops_v1_read_tasks('history', v_task,
    p_before => (v_history->>'next_cursor')::bigint, p_limit => 2)->'data') = 2, 'audit history pagination without duplicate mutations');
  execute 'reset role';
  select id into strict v_catalog from ops_workflow.tasks where reference_id = v_rfq and kind = 'catalog.sourcing' and status = 'ready';
  insert into public.suppliers(code,legal_name,country,division_id,verified,identity_status)
    values ('WF-' || left(v_rfq::text,8),'Workflow SQL fixture','CN',v_division,true,'ok') returning id into v_supplier;
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_mutate_task(v_task,'transition',3,'complete-once',p_status=>'completed') = v_response,'sales replay');
  perform pg_temp.expect_error(format('select public.ops_v1_nominate_supplier(%L,2,''source'',%L)',v_catalog,v_supplier),'NOT_FOUND');
  perform set_config('request.jwt.claims', v_other_claims::text, true);
  perform public.ops_v1_mutate_task(v_catalog,'transition',1,'catalog-start',p_status=>'in_progress');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L,''transition'',2,''skip'',null,''completed'')',v_catalog),'DOMAIN_OUTCOME_REQUIRED');
  perform pg_temp.expect_error(format('select public.ops_v1_nominate_supplier(%L,2,''source'',%L)',v_catalog,gen_random_uuid()),'INVALID_INPUT');
  perform pg_temp.expect_error(format('select public.ops_v1_nominate_supplier(%L,1,''source'',%L)',v_catalog,v_supplier),'VERSION_CONFLICT');
  execute 'reset role';
  update ops_workflow.rfq_routes set handoffs_enabled=false where org_id=v_org;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_nominate_supplier(%L,2,''source'',%L)',v_catalog,v_supplier),'WORKFLOW_DISABLED');
  execute 'reset role';
  perform pg_temp.assert_true(not exists(select 1 from ops_workflow.supplier_nominations where task_id=v_catalog),'disabled handoff rolls back nomination');
  update ops_workflow.rfq_routes set handoffs_enabled=true where org_id=v_org;
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_rfq_workspace(v_rfq)::text like '%'||v_supplier::text||'%','verified supplier visible');
  v_response := public.ops_v1_submit_intake(v_catalog,2,'source',v_supplier);
  perform pg_temp.assert_true(v_response->'data'->>'status' = 'completed' and strpos(v_response::text,v_supplier::text)=0,'private supplier nomination');
  perform pg_temp.assert_true(public.ops_v1_nominate_supplier(v_catalog,2,'source',v_supplier)=v_response,'nomination replay');
  perform pg_temp.expect_error(format('select public.ops_v1_nominate_supplier(%L,2,''source'',%L)',v_catalog,gen_random_uuid()),'IDEMPOTENCY_CONFLICT');
  execute 'reset role';
  select id into strict v_logistics from ops_workflow.tasks where reference_id=v_rfq and kind='logistics.freight_quote'
    and status='ready' and branch_id=v_branch and legal_entity_id=v_entity and source_event_id=v_event;
  perform pg_temp.assert_true((select count(*) from ops_workflow.dependencies where
    (task_id,predecessor_id) in ((v_catalog,v_task),(v_logistics,v_catalog)))=2,'handoff dependencies');
  perform pg_temp.assert_true(not exists(select 1 from public.quotes where rfq_id=v_rfq),'no customer quote');
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_read_tasks(''get'',%L)',v_logistics),'NOT_FOUND');
  execute 'reset role';
  insert into ops_workflow.site_access values(v_actor,'FS-01');
  insert into ops_workflow.staff_scope values(v_actor,v_entity,v_branch,'logistics',true,true);
  perform set_config('request.jwt.claims',v_claims::text,true);
  execute 'set local role authenticated';
  perform public.ops_v1_mutate_task(v_logistics,'transition',1,'freight-start',p_status=>'in_progress');
  perform pg_temp.expect_error(format('select public.ops_v1_mutate_task(%L,''transition'',2,''skip'',null,''completed'')',v_logistics),'DOMAIN_OUTCOME_REQUIRED');
  v_response:=public.ops_v1_open_work(v_division,null);
  perform pg_temp.assert_true(v_response->'data' @> jsonb_build_array(jsonb_build_object('kind','logistics.freight_quote','reference_id',v_rfq))
    and not (v_response->'data' @> jsonb_build_array(jsonb_build_object('kind','catalog.sourcing','reference_id',v_rfq)))
    and strpos(v_response::text,v_supplier::text)=0,'only active tasks and no supplier data');
  perform pg_temp.assert_true(public.ops_v1_open_work(gen_random_uuid(),null)->'data'='[]'::jsonb,'division filter');
  perform pg_temp.assert_true(public.ops_v1_open_work(null,1)->'data'='[]'::jsonb,'exclusive pagination');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform pg_temp.assert_true(not (public.ops_v1_open_work(v_division,null)->'data' @> jsonb_build_array(jsonb_build_object('kind','logistics.freight_quote','reference_id',v_rfq))),'other department hidden');
  execute 'reset role';
  perform set_config('request.jwt.claims',v_claims::text,true);
  update public.rfqs set destination_country='AE',currency='USD' where id=v_rfq;
  insert into public.division_members(user_id,division_id,role) values(v_actor,public.division_id_of('3PL'),'staff');
  insert into public.wh_bins(warehouse_code,code) values('FS-01','Z99-96-99');
  insert into public.carriers(code,name,active,kind) values(v_rate::text,'Fixture',true,'parcel');
  insert into public.shipping_rate_versions(id,scope_key,version,proposed_by,approved_by,approved_at,published_by,published_at,
    status,published,effective_from,rate_status,currency,division_code,country,method,freight_mode,carrier_code,
    amount_minor,per_step_minor,step_g,max_weight_g,volumetric_divisor)
    values(v_rate,v_rate::text,1,v_other,v_actor,now(),v_actor,now(),'active',true,now()-interval '1 day','FIXED',
      'USD','SRC','AE','standard','parcel',v_rate::text,100,10,100,1000,5000);
  insert into public.shipping_rate_versions(id,scope_key,version,proposed_by,approved_by,approved_at,published_by,published_at,
    status,published,effective_to,effective_from,rate_status,currency,division_code,country,method,freight_mode,carrier_code,
    amount_minor,per_step_minor,step_g,max_weight_g,volumetric_divisor)
    values(v_expired,v_expired::text,1,v_other,v_actor,now(),v_actor,now(),'active',true,now()-interval '1 hour',now()-interval '1 day','FIXED',
      'USD','SRC','AE','standard','parcel',v_expired::text,100,10,100,1000,5000);
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,gen_random_uuid(),v_parcel),'DOMAIN_OUTCOME_REQUIRED');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,1,''rate'',%L,%L)',v_logistics,v_rate,v_parcel),'VERSION_CONFLICT');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,v_rate,v_parcel||'{"amount":0}'::jsonb),'INVALID_INPUT');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,v_rate,v_parcel||'{"weightG":1001}'::jsonb),'DOMAIN_OUTCOME_REQUIRED');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,v_rate,v_parcel||'{"standardGoods":false}'::jsonb),'INVALID_INPUT');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,v_expired,v_parcel),'DOMAIN_OUTCOME_REQUIRED');
  perform pg_temp.assert_true(public.ops_v1_rfq_workspace(v_rfq)::text like '%'||v_rate::text||'%','active sourcing rate visible');
  v_response:=public.ops_v1_submit_intake(v_logistics,2,'rate',v_rate,v_parcel);
  perform pg_temp.assert_true(public.ops_v1_freight(v_logistics,2,'rate',v_rate,v_parcel)=v_response,'freight replay');
  perform pg_temp.expect_error(format('select public.ops_v1_freight(%L,2,''rate'',%L,%L)',v_logistics,v_rate,v_parcel||'{"weightG":501}'::jsonb),'IDEMPOTENCY_CONFLICT');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks t join ops_workflow.dependencies d on d.task_id=t.id
    where d.predecessor_id=v_logistics and t.kind='sales.prepare_quote' and t.status='ready' and t.reference_id=v_rfq),'one Sales task');
  perform pg_temp.assert_true(not exists(select from public.quotes where rfq_id=v_rfq),'no premature customer quote');
  perform pg_temp.assert_true(exists(select from ops_workflow.freight_results fr join public.pricing_calculations c
    on c.id=fr.calculation_id where fr.task_id=v_logistics and c.total_minor=150 and c.currency='USD'
      and fr.rate_id=v_rate and fr.valid_until>now()),'locked pricing evidence');
  perform pg_temp.assert_true(not has_function_privilege('authenticated','ops_workflow.record_parcel(jsonb,uuid)','EXECUTE')
    and not has_function_privilege('anon','public.ops_v1_freight(uuid,integer,text,uuid,jsonb)','EXECUTE'),'freight grants');
  -- Two different administrators and a customer use the regular quote and order commands.
  execute 'set local role authenticated';
  perform pg_temp.assert_true(public.ops_v1_sales_quote(v_rfq,'read')='{"restricted":true}'::jsonb,'non-admin cannot read costs');
  execute 'reset role';
  insert into public.user_roles(user_id,role_code) values(v_actor,'admin'),(v_other,'admin');
  update ops_workflow.staff_scope set can_transition=true where user_id=v_other and department='sales' and branch_id=v_branch;
  insert into auth.users(id,email,aud,role,instance_id) values(v_buyer,v_buyer||'@buyer-fixture.example','authenticated','authenticated','00000000-0000-0000-0000-000000000000');
  insert into public.profiles(id,full_name) values(v_buyer,'Buyer fixture') on conflict do nothing;
  insert into public.org_members(user_id,org_id) values(v_buyer,v_org);
  perform set_config('request.jwt.claims',v_claims::text,true);
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_sales_quote(%L,''draft'',0,%L,900,800,''FOB'',5)',v_rfq,v_key),'INVALID_INPUT');
  execute 'reset role';
  insert into public.rfq_lines(rfq_id,line_no,title,quantity) values(v_rfq,41,'Fixture line A',1),(v_rfq,42,'Fixture line B',1);
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_sales_quote(%L,''draft'',0,%L,700,1000,''FOB'',5)',v_rfq,v_key),'SINGLE_LINE_REQUIRED');
  execute 'reset role';
  delete from public.rfq_lines where rfq_id=v_rfq and line_no in (41,42);
  execute 'set local role authenticated';
  v_response:=public.ops_v1_sales_quote(v_rfq,'draft',0,v_key,700,1000,'FOB',5);
  perform pg_temp.assert_true(public.ops_v1_sales_quote(v_rfq,'draft',0,v_key,700,1000,'FOB',5)=v_response,'draft replay');
  perform pg_temp.expect_error(format('select public.ops_v1_sales_quote(%L,''send'',1,%L)',v_rfq,v_key),'INDEPENDENT_REVIEW_REQUIRED');
  perform pg_temp.expect_error(format('select public.send_quote(%L,%L,1000,1,''FOB'',5,0)',v_rfq,v_supplier),'QUOTE_REVIEW_REQUIRED');
  perform public.ops_v1_sales_quote(v_rfq,'draft',1,gen_random_uuid(),700,1100,'FOB',5);
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_sales_quote(%L,''send'',1,%L)',v_rfq,v_key),'VERSION_CONFLICT');
  -- A valid draft must be checked again when the second administrator sends it.
  execute 'reset role';
  select valid_until into strict v_valid_until from ops_workflow.freight_results where task_id=v_logistics;
  update ops_workflow.freight_results set valid_until=now()-interval '1 minute' where task_id=v_logistics;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_sales_quote(%L,''send'',2,%L)',v_rfq,v_key),'FREIGHT_EXPIRED');
  execute 'reset role';
  perform pg_temp.assert_true(not exists(select from public.quotes where rfq_id=v_rfq),'expired freight cannot send');
  update ops_workflow.freight_results set valid_until=v_valid_until where task_id=v_logistics;
  execute 'set local role authenticated';
  v_response:=public.ops_v1_sales_quote(v_rfq,'send',2,v_key);
  v_sent:=(v_response->>'quote')::uuid;
  perform pg_temp.assert_true(public.ops_v1_sales_quote(v_rfq,'read')->>'status'='sent','staff quote status');
  perform pg_temp.assert_true(public.ops_v1_sales_quote(v_rfq,'send',2,v_key)=v_response,'send replay');
  execute 'reset role';
  perform pg_temp.expect_error(format('update public.quotes set shipping_cents=0 where id=%L',v_sent),'QUOTE_FROZEN');
  perform pg_temp.assert_true(not exists(select from ops_workflow.tasks where reference_id=v_rfq and kind='finance.clearance'),'no early finance');
  perform set_config('request.jwt.claims',v_claims::text,true);
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_buyer,'role','authenticated')::text,true);
  perform public.reject_quote(v_sent,'Revision requested');
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform public.ops_v1_sales_quote(v_rfq,'draft',2,gen_random_uuid(),700,1050,'FOB',5);
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  v_sent:=(public.ops_v1_sales_quote(v_rfq,'send',3,gen_random_uuid())->>'quote')::uuid;
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_buyer,'role','authenticated')::text,true);
  -- A buyer outside this organization cannot see or accept the quote.
  begin
    execute 'reset role';
    delete from public.org_members where user_id=v_buyer and org_id=v_org;
    execute 'set local role authenticated';
    perform pg_temp.assert_true(not exists(select 1 from public.quotes where id=v_sent),'unrelated buyer quote hidden');
    perform pg_temp.expect_error(format('select public.approve_quote(%L)',v_sent),'FORBIDDEN');
    raise exception using errcode='Z7001',message='restore buyer membership';
  exception when sqlstate 'Z7001' then null;
  end;
  perform pg_temp.assert_true(exists(select 1 from public.quotes where id=v_sent and rfq_id=v_rfq
    and unit_price_cents=1050 and shipping_cents=150),'buyer sees revised goods and freight');
  perform pg_temp.expect_error(format('select public.ops_v1_rfq_workspace(%L)',v_rfq),'FORBIDDEN');
  perform pg_temp.expect_error(format('select public.ops_v1_access_review(%L)',v_rfq),'FORBIDDEN');
  perform pg_temp.expect_error('select public.ops_v1_read_tasks(''list'')','FORBIDDEN');
  v_response:=public.approve_quote(v_sent);
  perform pg_temp.assert_true(exists(select 1 from public.orders where id=(v_response->>'order_id')::uuid
    and org_id=v_org and quote_id=v_sent and status='deposit_pending'),'buyer sees the accepted order');
  perform pg_temp.expect_error(format('select public.approve_quote(%L)',v_sent),'QUOTE_NOT_APPROVABLE: approved');
  execute 'reset role';
  perform pg_temp.assert_true(exists(select from public.proforma_invoices where order_id=(v_response->>'order_id')::uuid),'proforma linked');
  perform pg_temp.assert_true(not exists(select from public.pricing_quote_freezes where target_id=v_sent
    and (frozen_payload ? 'unit_cost' or inputs_snapshot ? 'unit_cost')),'private cost excluded');
  perform pg_temp.assert_true(exists(select from public.orders where id=(v_response->>'order_id')::uuid and quote_id=v_sent
    and unit_price_cents=1050 and shipping_cents=150 and status='deposit_pending'),'unpaid order for exact revision');
  perform pg_temp.assert_true(exists(select from public.pricing_quote_acceptances where target_id=v_sent and revision_no=3),'accepted revision');
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='finance.clearance' and status='ready'),'one finance task');

  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_review_bank)
  values(v_actor,v_entity,v_branch,'finance',true),(v_other,v_entity,v_branch,'finance',true);
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_finance(%L,''submit'',%L,1,''abc'')',v_rfq,v_key),'BANK_UNAVAILABLE');
  perform pg_temp.expect_error(format('update public.orders set status=''confirmed'' where id=%L',v_response->>'order_id'),'FINANCE_CLEARANCE_REQUIRED');
  perform pg_temp.expect_error(format('select public.record_payment(%L,1,''bank_transfer'',''test'')',v_response->>'order_id'),'FINANCE_REVIEW_REQUIRED');
  update public.company_bank_accounts set active=false where active and currency='USD';
  insert into public.company_bank_accounts(id,legal_entity_id,currency,bank_name,account_holder,account_number,active)
    select v_key,v_entity,currency,'Fixture','Fixture','000000',true from public.orders where id=(v_response->>'order_id')::uuid;
  execute 'set local role authenticated';
  v_response:=public.ops_v1_finance(v_rfq,'read');
  v_sent:=(public.ops_v1_finance(v_rfq,'submit',v_key,1,'reject-me')->>'id')::uuid;
  perform pg_temp.expect_error(format('select public.ops_v1_finance(%L,''approve'',%L)',v_rfq,v_sent),'SECOND_REVIEWER_REQUIRED');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_finance(v_rfq,'reject',v_sent);
  v_sent:=(public.ops_v1_finance(v_rfq,'submit',v_key,1,'partial')->>'id')::uuid;
  perform set_config('request.jwt.claims',v_claims::text,true);
  -- A receiving account may be disabled while a receipt is pending.
  execute 'reset role';
  update public.company_bank_accounts set active=false where id=v_key;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_finance(%L,''approve'',%L)',v_rfq,v_sent),'BANK_UNAVAILABLE');
  execute 'reset role';
  perform pg_temp.assert_true(exists(select from ops_workflow.bank_reviews where id=v_sent
    and state='pending' and payment_id is null and checker is null),'inactive account leaves match pending');
  update public.company_bank_accounts set active=true where id=v_key;
  execute 'set local role authenticated';
  perform public.ops_v1_finance(v_rfq,'approve',v_sent);
  perform pg_temp.expect_error(format('select public.ops_v1_finance(%L,''approve'',%L)',v_rfq,v_sent),'STALE_REVIEW');
  perform pg_temp.assert_true((public.ops_v1_finance(v_rfq,'read')->>'released')='false','partial blocked');
  begin
    perform public.ops_v1_finance(v_rfq,'submit',v_key,1,' PARTIAL ');
    raise exception 'duplicate reference accepted';
  exception when unique_violation then
    if position('bank_review_reference' in sqlerrm)=0 then raise; end if;
  end;
  perform pg_temp.assert_true((public.ops_v1_finance(v_rfq,'read')->>'paid')::bigint=1,'retries preserve paid amount');
  v_sent:=(public.ops_v1_finance(v_rfq,'submit',v_key,(v_response->>'required')::bigint-1,'deposit')->>'id')::uuid;
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_finance(v_rfq,'approve',v_sent);
  perform pg_temp.assert_true((public.ops_v1_finance(v_rfq,'read')->>'released')='true','approved');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='procurement.review'),'one procurement');

  perform pg_temp.expect_error(format('update public.orders set status=''confirmed'' where code=%L',v_response->>'code'),'PURCHASE_STAGE_REQUIRED');
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''read'')',v_rfq),'FORBIDDEN');
  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_purchase)
    values(v_actor,v_entity,v_branch,'procurement',true),(v_other,v_entity,v_branch,'procurement',true);
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''submit'',0,999999999,current_date+2,current_date+3)',v_rfq),'INVALID_PURCHASE');
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''submit'',0,0,current_date+3,current_date+2)',v_rfq),'INVALID_PURCHASE');
  perform public.ops_v1_purchase(v_rfq,'submit',0,0,current_date+2,current_date+3);
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''approve'',1)',v_rfq),'SECOND_REVIEWER_REQUIRED');
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform public.ops_v1_purchase(v_rfq,'reject',1);
  perform public.ops_v1_purchase(v_rfq,'submit',1,50,current_date+3,current_date+4);
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''approve'',1)',v_rfq),'STALE_PURCHASE');
  -- Recheck the supplier at approval, even if it was eligible at submission.
  execute 'reset role';
  update public.suppliers set verified=false where id=v_supplier;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''approve'',2)',v_rfq),'SUPPLIER_UNAVAILABLE');
  execute 'reset role';
  update public.suppliers set verified=true where id=v_supplier;
  execute 'set local role authenticated';
  perform public.ops_v1_purchase(v_rfq,'approve',2);
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''start'',2)',v_rfq),'ACK_REQUIRED');
  perform public.ops_v1_purchase(v_rfq,'start',2,null,null,null,'Fixture acknowledgement');
  perform pg_temp.expect_error(format('select public.transition_order(id,''balance_pending'') from public.orders where code=%L',v_response->>'code'),'PURCHASE_STAGE_REQUIRED');
  perform public.ops_v1_purchase(v_rfq,'finish',2);
  perform pg_temp.expect_error(format('select public.ops_v1_purchase(%L,''finish'',2)',v_rfq),'STALE_PURCHASE');
  perform pg_temp.assert_true(public.ops_v1_purchase(v_rfq,'read')->>'state'='qc','QC handoff');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='qc.inspect' and status='ready'),'one QC task');
  perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''read'')',v_rfq),'FORBIDDEN');
  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_inspect)
   values(v_actor,v_entity,v_branch,'qc',true),(v_other,v_entity,v_branch,'qc',true);
  select id into v_sent from public.orders where code=v_response->>'code';
  perform pg_temp.expect_error(format('select public.save_order_qc_report(%L,''legacy bypass'')',v_sent),'QC_REPORT_REVIEW_REQUIRED');
  execute 'set local role authenticated';
  for k in 1..3 loop
    perform set_config('request.jwt.claims',v_other_claims::text,true);
    if k>1 then
      perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''schedule'',%s,%L)',v_rfq,k-1,
        jsonb_build_object('inspector',v_actor,'due',(now() at time zone 'Asia/Shanghai')::date)),'REWORK_REQUIRED');
    end if;
    perform public.ops_v1_quality(v_rfq,'schedule',k-1,jsonb_build_object('inspector',v_actor,'due',(now() at time zone 'Asia/Shanghai')::date,'note','Supplier corrected packaging'));
    perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''submit'',%s)',v_rfq,k),'QC_ASSIGNMENT');
    perform set_config('request.jwt.claims',v_claims::text,true);
    perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''submit'',%s,%L)',v_rfq,k,
      '{"result":"pass","note":"Internal","checks":{"quantity":true,"specification":false,"packaging":true,"function":true}}'),'QC_CHECKLIST');
    perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''submit'',%s,%L)',v_rfq,k,
      '{"result":"pass","note":"Internal","checks":{"quantity":true,"specification":true,"packaging":true,"function":true}}'),'QC_EVIDENCE');
    perform public.ops_v1_quality(v_rfq,'submit',k,jsonb_build_object(
      'result',case k when 1 then 'fail' when 2 then 'conditional' else 'pass' end,
      'note','Internal QC fixture','checks',jsonb_build_object('quantity',true,'specification',true,'function',true,'packaging',k=3),
      'files',jsonb_build_object('image/png','iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=')));
    perform pg_temp.assert_true(public.ops_v1_quality(v_rfq,'file',k,'{"mime":"image/png"}') is not null,'assigned evidence');
    perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''release'',%s)',v_rfq,k),'QC_REVIEWER');
    execute 'reset role';
    perform pg_temp.expect_error(format('update public.orders set status=''balance_pending'' where id=%L',v_sent),'QC_HOLD');
    perform pg_temp.expect_error(format('insert into public.shipments(order_id,org_id) values(%L,%L)',v_sent,v_org),'QC_HOLD');
    perform pg_temp.assert_true(not exists(select from ops_workflow.tasks where reference_id=v_rfq and kind='warehouse.receive'),'no early release');
    execute 'set local role authenticated';
  end loop;
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_quality(v_rfq,'release',3,'{"note":"Approved inspection fixture"}');
  perform pg_temp.expect_error(format('select public.ops_v1_quality(%L,''release'',3)',v_rfq),'QC_STAGE');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='warehouse.receive' and status='ready'),'one warehouse task');
  perform pg_temp.assert_true((select count(*)=1 from public.documents where order_id=v_sent and doc_type='qc_report' and status='issued' and data->>'summary'='Approved inspection fixture'),'one buyer report');
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''read'')',v_rfq),'FORBIDDEN');
  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,receiving_site)
    values(v_actor,v_entity,v_branch,'warehouse','FS-01'),(v_other,v_entity,v_branch,'warehouse','FS-01');
  perform public.ops_v1_sites('create','{"code":"TST-99","name":"Fixture depot","city":"Ningbo","address":"Fixture warehouse address"}');
  perform pg_temp.assert_true(not ops_workflow.site_allowed(v_actor,'TST-99'),'site isolated');
  perform public.ops_v1_sites('grant',jsonb_build_object('code','TST-99','user',v_actor));
  perform public.ops_v1_sites('grant',jsonb_build_object('code','TST-99','user',v_other));
  perform public.ops_v1_sites('revoke',jsonb_build_object('code','TST-99','user',v_actor));
  perform pg_temp.assert_true(not ops_workflow.site_allowed(v_actor,'TST-99'),'revoke enforced');
  perform public.ops_v1_sites('grant',jsonb_build_object('code','TST-99','user',v_actor));
  perform pg_temp.assert_true(public.ops_v1_sites('read')::text like '%TST-99%','admin sites');
  insert into public.wh_bins(warehouse_code,code) values('TST-99','Z99-97-99');
  insert into public.shipping_rate_versions(warehouse_code,id,scope_key,version,proposed_by,approved_by,approved_at,published_by,published_at,
    status,published,effective_from,rate_status,currency,division_code,country,method,freight_mode,carrier_code,
    amount_minor,per_step_minor,step_g,max_weight_g,volumetric_divisor)
    values('TST-99',other_rate,other_rate::text,1,v_other,v_actor,now(),v_actor,now(),'active',true,now()-interval '1 day','FIXED',
      'USD','SRC','AE','standard','parcel',v_rate::text,100,10,100,1000,5000);
  insert into public.wh_bins(warehouse_code,code) values('FS-01','Z99-98-99'),('FS-01','Z99-99-99');
  perform pg_temp.expect_error(format('insert into public.shipments(order_id,org_id) values(%L,%L)',v_sent,v_org),'WAREHOUSE_HOLD');
  execute 'set local role authenticated';
  wh:=public.ops_v1_receiving(v_rfq,'read');
  ver:=(wh->>'version')::int;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''receive'',%s,%L)',v_rfq,ver,'{"bin":"BAD","quantity":1,"damaged":0}'),'BIN_UNAVAILABLE');
  grn:=public.ops_v1_receiving(v_rfq,'receive',ver,'{"bin":"Z99-98-99","quantity":1,"damaged":1,"note":"Crushed"}')->>'barcode';
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''receive'',%s,%L)',v_rfq,ver,'{}'),'STALE_RECEIPT');
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''release'',%s)',v_rfq,ver),'STOCK_HOLD');
  perform public.ops_v1_receiving(v_rfq,'return',ver,jsonb_build_object('scan',grn,'note','Return fixture'));
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''receive'',%s,%L)',v_rfq,ver,
   jsonb_build_object('bin','Z99-98-99','quantity',(wh->>'quantity')::int+1,'damaged',0)),'INVALID_RECEIPT');
  grn:=public.ops_v1_receiving(v_rfq,'receive',ver,jsonb_build_object('bin','Z99-98-99','quantity',wh->>'quantity','damaged',0))->>'barcode';
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''move'',%s,%L)',v_rfq,ver,
    jsonb_build_object('scan',grn||'-wrong','bin','Z99-99-99')),'SCAN_MISMATCH');
  perform public.ops_v1_receiving(v_rfq,'move',ver,jsonb_build_object('scan',grn,'bin','Z99-99-99'));
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''pack'',%s,%L)',v_rfq,ver,
   jsonb_build_object('bin','Z99-98-99','scan',grn,'cartons',1,'grams',400)),'BIN_UNAVAILABLE');
  perform public.ops_v1_receiving(v_rfq,'transfer',ver,'{"destination":"TST-99","note":"Transfer fixture"}');
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''release'',%s)',v_rfq,ver),'TRANSFER_PENDING');
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''accept_transfer'',%s,%L)',v_rfq,ver,
   jsonb_build_object('bin','Z99-99-99','quantity',wh->>'quantity','note','Transfer fixture')),'BIN_UNAVAILABLE');
  perform public.ops_v1_receiving(v_rfq,'accept_transfer',ver,jsonb_build_object('bin','Z99-97-99','quantity',wh->>'quantity','note','Transfer fixture'));
  ver:=ver+1;
  perform pg_temp.assert_true(public.ops_v1_receiving(v_rfq,'read')->>'site'='TST-99','receiving moved');
  perform public.ops_v1_receiving(v_rfq,'pack',ver,jsonb_build_object('bin','Z99-97-99','scan',grn,'cartons',1,'grams',400));
  ver:=ver+1;
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''release'',%s)',v_rfq,ver),'PAYMENT_HOLD');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_buyer,'role','authenticated')::text,true);
  perform public.accept_order_for_payment(v_sent);
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''release'',%s)',v_rfq,ver),'PAYMENT_HOLD');
  execute 'reset role';
  execute 'set local role authenticated';
  v_sent:=(public.ops_v1_finance(v_rfq,'submit',v_key,(v_response->>'total')::bigint-(v_response->>'required')::bigint,'balance')->>'id')::uuid;
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform public.ops_v1_finance(v_rfq,'approve',v_sent);
  perform pg_temp.assert_true((public.ops_v1_finance(v_rfq,'read')->>'status')='balance_paid','balance confirmed');
  perform public.ops_v1_receiving(v_rfq,'release',ver);
  perform pg_temp.expect_error(format('select public.ops_v1_receiving(%L,''release'',%s)',v_rfq,ver),'STALE_RECEIPT');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='logistics.dispatch' and status='ready'),'one dispatch');
  perform pg_temp.assert_true(exists(select from public.orders where code=v_response->>'code' and status='ready_to_ship'),'dispatch ready');

  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_transition)
   values(v_other,v_entity,v_branch,'logistics',true);
  update ops_workflow.staff_scope set can_dispatch=true where user_id in(v_actor,v_other) and department='logistics';
  perform set_config('request.jwt.claims',v_claims::text,true);
  wh:=public.ops_v1_dispatch(v_rfq,'read');
  ver:=(wh->>'version')::int;
  select id into v_sent from public.orders where code=wh->>'order';
  perform pg_temp.expect_error(format('select public.create_b2b_shipment(%L,%L,''standard'',''TEST000'',null,0.4,1,140)',v_sent,v_rate),'HANDOVER_REQUIRED');
  execute 'set local role authenticated';
  grn:='TEST'||upper(replace(v_rate::text,'-',''));
  wh:=jsonb_build_object('goods','standard','tracking',grn,'booking','BK-fixture','documents','Invoice and packing list','label','Fixture label',
   'rate',other_rate,'cost',140,'parcels','[{"actual_weight_g":400,"length":10,"height":10,"width":10}]'::jsonb);
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''submit'',%s,%L)',v_rfq,ver,wh||'{"goods":"battery"}'::jsonb),'RESTRICTED_GOODS');
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''submit'',%s,%L)',v_rfq,ver,wh||'{"cost":141}'::jsonb),'FREIGHT_MISMATCH: 140');
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''submit'',%s,%L)',v_rfq,ver,jsonb_set(wh,'{parcels,0,actual_weight_g}','401')),'PACK_MISMATCH');
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''submit'',%s,%L)',v_rfq,ver,wh||jsonb_build_object('rate',v_rate)),'RATE_UNAVAILABLE');
  perform public.ops_v1_dispatch(v_rfq,'submit',ver,wh);
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''approve'',%s)',v_rfq,ver+1),'SECOND_REVIEWER_REQUIRED');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''handover'',%s,%L)',v_rfq,ver+1,
    '{"note":"Premature handover"}'),'HANDOVER_REQUIRED');
  perform public.ops_v1_dispatch(v_rfq,'approve',ver+1);
  perform pg_temp.assert_true(public.ops_v1_dispatch(v_rfq,'read')->>'stage'='approved','booking not shipped');
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''handover'',%s,%L)',v_rfq,ver+2,
    '{"note":"  "}'),'HANDOVER_REQUIRED');
  execute 'reset role';
  update public.carriers set active=false where code=v_rate::text;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''handover'',%s,%L)',v_rfq,ver+2,
    '{"note":"Receipt fixture"}'),'RATE_UNAVAILABLE');
  execute 'reset role';
  perform pg_temp.assert_true(not exists(select from public.shipments where order_id=v_sent),'no shipment during blocked handover');
  update public.carriers set active=true where code=v_rate::text;
  execute 'set local role authenticated';
  perform public.ops_v1_dispatch(v_rfq,'handover',ver+2,'{"note":"Receipt fixture"}');
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''handover'',%s)',v_rfq,ver+2),'STALE_DISPATCH');
  execute 'reset role';
  perform pg_temp.assert_true((select count(*)=1 from public.shipments where order_id=v_sent),'single shipment');
  perform pg_temp.expect_error(format('update public.shipments set status=''delivered'' where order_id=%L',v_sent),'DELIVERY_EVENT_REQUIRED');
  perform public.system_record_tracking(grn,grn||'-1','exception','Fixture exception');
  perform pg_temp.assert_true(public.ops_v1_dispatch(v_rfq,'read')->>'stage'='exception','exception flagged');
  perform public.ops_v1_dispatch(v_rfq,'note',ver+4,'{"note":"Confirmed new attempt"}');
  perform public.system_record_tracking(grn,grn||'-2','in_transit','Fixture transit');
  perform public.system_record_tracking(grn,grn||'-3','delivered','Fixture delivery');
  perform pg_temp.assert_true(not public.system_record_tracking(grn,grn||'-3','delivered','Duplicate'),'duplicate event');
  perform pg_temp.assert_true(exists(select from public.orders where id=v_sent and status='delivered'),'delivered');
  perform pg_temp.assert_true(exists(select from ops_workflow.tasks where reference_id=v_rfq and kind='logistics.dispatch' and status='completed'),'dispatch closed');
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''read'')',v_rfq),'FORBIDDEN');
  insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department)
    values(v_actor,v_entity,v_branch,'support'),(v_other,v_entity,v_branch,'support');
  update ops_workflow.staff_scope set can_resolve=true where user_id in(v_actor,v_other) and department='support';
  perform pg_temp.expect_error(format('update public.orders set status=''closed'' where id=%L',v_sent),'AFTERCARE_REQUIRED');
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims',v_claims::text,true);
  wh:=public.ops_v1_aftercare(v_rfq,'read');
  ver:=(wh->>'version')::int;
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''close'',%s)',v_rfq,ver),'CLAIM_WINDOW_OPEN');
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''open'',%s,%L)',v_rfq,ver,
    '{"issue":"missing","liable":"internal","remedy":"refund","note":"Over limit","amount":999999999}'),'CLAIM_AMOUNT');
  wh:=public.ops_v1_aftercare(v_rfq,'open',ver,
    '{"issue":"damaged","liable":"internal","remedy":"refund","amount":3,"note":"Initial request"}');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_aftercare(v_rfq,'reject',ver+1,wh||'{"note":"Replacement requested instead"}'::jsonb);
  perform pg_temp.assert_true(exists(select from jsonb_array_elements(public.ops_v1_aftercare(v_rfq,'read')->'tickets') t
    where t->>'id'=wh->>'ticket' and t->>'status'='open'),'rejected remedy reopens the same ticket');
  perform set_config('request.jwt.claims',v_claims::text,true);
  ver:=ver+2;
  wh:=public.ops_v1_aftercare(v_rfq,'open',ver,jsonb_build_object('ticket',wh->>'ticket')||
    '{"issue":"damaged","liable":"carrier","external":"Fixture ref","remedy":"replacement","note":"Damaged box"}'::jsonb);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''approve'',%s,%L)',v_rfq,ver+1,wh),'SECOND_REVIEWER_REQUIRED');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_aftercare(v_rfq,'approve',ver+1,wh);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''close'',%s)',v_rfq,ver+2),'OPEN_CASES');
  perform public.ops_v1_aftercare(v_rfq,'resolve',ver+2,wh||'{"extra":10,"note":"Replacement receipt fixture"}'::jsonb);
  wh:=public.ops_v1_aftercare(v_rfq,'read');
  perform pg_temp.assert_true((wh->>'extras')::int=10,'resolution cost included');
  perform set_config('request.jwt.claims',v_claims::text,true);
  wh:=public.ops_v1_aftercare(v_rfq,'open',ver+3,'{"issue":"incorrect","liable":"supplier","external":"Claim fixture","remedy":"credit","amount":5,"note":"Credit fixture"}');
  perform public.ops_v1_aftercare(v_rfq,'dispute',ver+4);
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_aftercare(v_rfq,'approve',ver+5,wh);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''resolve'',%s,%L)',v_rfq,ver+6,wh||'{"extra":0,"note":"Waiting for credit"}'::jsonb),'CREDIT_REQUIRED');
  execute 'reset role';
  select id into v_key from public.documents where order_id=v_sent and doc_type='commercial_invoice';
  perform public.issue_payment_refund(v_org,v_key,5,'Fixture approved credit','wallet',v_key::text);
  execute 'set local role authenticated';
  perform public.ops_v1_aftercare(v_rfq,'resolve',ver+6,wh||'{"extra":0,"note":"Wallet credit confirmed"}'::jsonb);
  wh:=public.ops_v1_aftercare(v_rfq,'read');
  perform pg_temp.assert_true((wh->>'credits')::int=5,'credit included');
  -- Verify a physical return separately from the financial remedy.
  perform set_config('request.jwt.claims',v_claims::text,true);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''open'',%s,%L)',v_rfq,ver+7,
    '{"issue":"damaged","liable":"carrier","remedy":"return","note":"Missing reference"}'),'EXTERNAL_REFERENCE');
  wh:=public.ops_v1_aftercare(v_rfq,'open',ver+7,
    '{"issue":"damaged","liable":"carrier","external":"Return fixture","remedy":"return","note":"Damaged item"}');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  perform public.ops_v1_aftercare(v_rfq,'approve',ver+8,wh);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''resolve'',%s,%L)',v_rfq,ver+9,
    wh||'{"extra":2,"note":" "}'::jsonb),'CASE_DETAILS');
  perform public.ops_v1_aftercare(v_rfq,'resolve',ver+9,wh||'{"extra":2,"note":"Return received fixture"}'::jsonb);
  perform set_config('request.jwt.claims',v_claims::text,true);
  wh:=public.ops_v1_aftercare(v_rfq,'open',ver+10,
    '{"issue":"damaged","liable":"internal","remedy":"refund","amount":7,"note":"Refund fixture"}');
  perform set_config('request.jwt.claims',v_other_claims::text,true);
  execute 'reset role';
  update ops_workflow.staff_scope set can_review_bank=false where user_id=v_other and department='finance' and branch_id=v_branch;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''approve'',%s,%L)',v_rfq,ver+11,wh),'FINANCE_REVIEW_REQUIRED');
  execute 'reset role';
  update ops_workflow.staff_scope set can_review_bank=true where user_id=v_other and department='finance' and branch_id=v_branch;
  execute 'set local role authenticated';
  perform public.ops_v1_aftercare(v_rfq,'approve',ver+11,wh);
  execute 'reset role';
  perform pg_temp.expect_error(format('select public.issue_payment_refund(%L,%L,7,''Wrong destination'',''wallet'',%L)',
    v_org,v_key,gen_random_uuid()::text),'APPROVED_CLAIM_REQUIRED');
  perform pg_temp.expect_error(format('select public.issue_payment_refund(%L,%L,6,''Wrong amount'',''original_method'',%L)',
    v_org,v_key,gen_random_uuid()::text),'APPROVED_CLAIM_REQUIRED');
  perform public.issue_payment_refund(v_org,v_key,7,'Refund fixture','original_method',v_sent::text);
  perform pg_temp.assert_true((public.issue_payment_refund(v_org,v_key,7,'Refund fixture','original_method',v_sent::text)->>'repeated')::boolean,
    'refund replay recognized');
  perform pg_temp.assert_true((select count(*)=2 and sum(amount_cents)=12 from public.documents
    where order_id=v_sent and doc_type='credit_note' and status='issued'),'exactly one wallet credit and one refund');
  execute 'set local role authenticated';
  perform public.ops_v1_aftercare(v_rfq,'resolve',ver+12,wh||'{"extra":0,"note":"Refund recorded fixture"}'::jsonb);
  wh:=public.ops_v1_aftercare(v_rfq,'read');
  perform pg_temp.assert_true((wh->>'credits')::int=12 and (wh->>'extras')::int=12,'return costs and refund included once');
  execute 'reset role';
  update public.orders set claim_window_ends_at=now()-interval '1 day',claim_hidden_until=now()-interval '1 day',claim_visible_until=now()-interval '1 day' where id=v_sent;
  execute 'set local role authenticated';
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''close'',%s,%L)',v_rfq,ver+13,
    jsonb_build_object('margin',(wh->>'margin')::bigint+1)),'REVIEW_MARGIN');
  perform public.ops_v1_aftercare(v_rfq,'close',ver+13,wh);
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''close'',%s,%L)',v_rfq,ver+13,wh),'STALE_CASE');
  execute 'reset role';
  perform pg_temp.assert_true(exists(select from public.orders where id=v_sent and status='closed'),'aftercare closed');
  perform set_config('request.jwt.claims',v_claims::text,true);
  execute 'set local role authenticated';
  perform pg_temp.assert_true(jsonb_array_length(public.ops_v1_rfq_workspace(v_rfq)->'stages')=9,'scoped workspace history');
  wh:=public.ops_v1_access_review(v_rfq);
  perform pg_temp.assert_true(jsonb_array_length(wh->'events')>=10 and wh::text not like '%Fixture approved credit%','redacted audit');
  perform pg_temp.assert_true(jsonb_array_length(public.ops_v1_access_review()->'coverage')=7 and not exists(select from jsonb_array_elements(public.ops_v1_access_review()->'coverage') e where e->>'department'='catalog'),'coverage restricted to seven assigned departments');
  execute 'reset role';
  -- Rehearse each department in isolation. A subtransaction restores all
  -- fixture grants and audit rows before the next role is tested.
  for v_dept in select unnest(array['sales','catalog','logistics','finance','procurement','qc','warehouse','support']) loop
    begin
      insert into ops_workflow.staff_scope(user_id,legal_entity_id,branch_id,department,can_transition)
        values(v_actor,v_entity,v_branch,'catalog',true) on conflict do nothing;
      delete from ops_workflow.staff_scope where user_id=v_actor and department<>v_dept;
      select array_agg(id order by id) into strict v_expected from ops_workflow.tasks
        where reference_id=v_rfq and destination_department=v_dept;
      execute 'set local role authenticated';
      select array_agg((x->>'id')::uuid order by (x->>'id')::uuid) into v_actual
        from jsonb_array_elements(public.ops_v1_rfq_workspace(v_rfq)->'stages') x;
      perform pg_temp.assert_true(v_expected is not null and v_actual=v_expected,'isolated workspace '||v_dept);
      wh:=public.ops_v1_access_review(v_rfq);
      perform pg_temp.assert_true(jsonb_array_length(wh->'events')>0 and not exists(
        select from jsonb_array_elements(wh->'events') e where e->>'department' is distinct from v_dept
      ),'isolated audit '||v_dept);
      perform pg_temp.expect_error(format('select public.ops_v1_read_tasks(''get'',%L)',
        case when v_dept='sales' then v_catalog else v_task end),'NOT_FOUND');
      raise exception using errcode='Z7001',message='restore fixture';
    exception when sqlstate 'Z7001' then null;
    end;
  end loop;
  update public.profiles set active=false where id=v_actor;
  perform pg_temp.expect_error('select public.ops_v1_access_review()','FORBIDDEN');
  update public.profiles set active=true where id=v_actor;
  update auth.users set banned_until=now()+interval '1 day' where id=v_actor;
  perform pg_temp.expect_error('select public.ops_v1_access_review()','FORBIDDEN');
  update auth.users set banned_until=null where id=v_actor;
  update ops_workflow.staff_scope set can_resolve=false where user_id=v_actor and department='support';
  perform pg_temp.expect_error(format('select public.ops_v1_aftercare(%L,''read'')',v_rfq),'FORBIDDEN');
  perform pg_temp.assert_true(exists(select from public.audit_log where entity='operations_assignment'
    and entity_id=v_actor::text and action='operations_access.update' and after->>'can_resolve'='false'),'scope change recorded');
  update ops_workflow.staff_scope set can_dispatch=false where user_id=v_actor and department='logistics';
  perform pg_temp.expect_error(format('select public.ops_v1_dispatch(%L,''read'')',v_rfq),'FORBIDDEN');
  delete from ops_workflow.staff_scope where user_id=v_actor and department='finance';
  perform pg_temp.assert_true(not exists(select from jsonb_array_elements(public.ops_v1_access_review(v_rfq)->'events') e
    where e->>'department'='finance'),'history scoped');


  perform pg_temp.assert_true((select count(*)=1 from ops_workflow.tasks where reference_id=v_rfq and kind='procurement.review'),'no duplicate');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_buyer,'role','authenticated')::text,true);
  -- Simulate a Hong Kong operations route without changing the billing entity.
  delete from ops_workflow.branch_network;
  insert into ops_workflow.branch_network(branch_id,legal_entity_id,receives_src_from)
    select b.id,le.id,now() from public.branches b cross join public.legal_entities le
    where b.city='Foshan' and b.active and le.code='HK-SANFORD';
  insert into public.organizations(name) values ('Sourcing routing fixture') returning id into v_org;
  insert into public.rfqs(org_id,division_id,title,quantity,created_at)
    values(v_org,v_division,'Historical request fixture',1,now()-interval '1 day') returning id into v_rfq;
  insert into public.outbox_events(event_type,aggregate_type,aggregate_id,payload)
    values('rfq.submitted','rfq',v_rfq,jsonb_build_object('org_id',v_org)) returning id into v_event;
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event)='unrouted','no historical backfill');
  insert into public.rfqs(org_id,division_id,title,quantity)
    values(v_org,v_division,'New request fixture',1) returning id into v_rfq;
  insert into public.outbox_events(event_type,aggregate_type,aggregate_id,payload)
    values('rfq.submitted','rfq',v_rfq,jsonb_build_object('org_id',v_org)) returning id into v_event;
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event)='created','new sourcing request');
  perform pg_temp.assert_true(public.ops_v1_ingest_rfq(v_event)='duplicate','no duplicate');
  perform pg_temp.assert_true(exists(select from ops_workflow.tasks t
    join public.legal_entities l on l.id=t.legal_entity_id join public.branches b on b.id=t.branch_id
    where t.reference_id=v_rfq and t.kind='sales.rfq_review' and l.code='HK-SANFORD' and b.city='Foshan'),'mapped to Hong Kong and Foshan');
  perform pg_temp.expect_error('select public.ops_v1_branch_directory()','FORBIDDEN');
end;
$$;

select 'PASS: departmental workflow database contract' as result;
rollback;
