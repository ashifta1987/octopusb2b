-- Run only on octopus-b2b-staging. This is an operator script, never a migration.
-- One transaction, no backfill, no identity grants, no live carrier or payment configuration.
begin;
do $setup$
declare
  hk uuid;
  previous uuid;
  office uuid;
  pickup text;
  schedule jsonb;
  cutover timestamptz := transaction_timestamp();
begin
  if (select value #>> '{}' from public.site_settings where key='app_environment') is distinct from 'staging'
    then raise exception 'Staging only'; end if;
  perform pg_advisory_xact_lock(hashtext('phase8_staging_setup'));
  select id,address into strict office,pickup from public.branches where active and city='Foshan' for share;
  select id into strict hk from public.legal_entities where code='HK-SANFORD'
    and default_currency='USD' and status in ('upcoming','active') for update;
  select value into strict schedule from public.site_settings where key='legal_entity.switch_schedule' for update;
  previous:=public.current_legal_entity_id(cutover);
  if previous<>hk then
    if (schedule is not null and schedule<>'null'::jsonb) or not exists(
      select from public.legal_entities where id=previous and code='AE-SANFORD' and status='active')
      then raise exception 'Unexpected billing schedule'; end if;
    update public.legal_entities set status='active',active_from=least(active_from,cutover) where id=hk;
    update public.site_settings set value=jsonb_build_object('entity_id',hk,'previous_entity_id',previous,'effective_at',cutover)
      where key='legal_entity.switch_schedule';
    if public.current_legal_entity_id(cutover-interval '1 second') is distinct from previous
      then raise exception 'Previous issuer changed'; end if;
  end if;
  if public.current_legal_entity_id(cutover) is distinct from hk then raise exception 'Issuer mismatch'; end if;
  if exists(select from ops_workflow.branch_network where receives_src_from is not null
      and (branch_id<>office or legal_entity_id<>hk)) then raise exception 'Conflicting route'; end if;
  insert into ops_workflow.branch_network(branch_id,legal_entity_id,receives_src_from)
    values(office,hk,cutover) on conflict(branch_id) do nothing;
  if not exists(select from ops_workflow.branch_network where branch_id=office and legal_entity_id=hk
    and receives_src_from<=cutover) then raise exception 'Route paused or mismatched'; end if;
  perform 1 from public.warehouses where code='FS-01' and city='Foshan' and country='CN' and status='active' for update;
  if not found or nullif(trim(pickup),'') is null then raise exception 'Missing warehouse or pickup address'; end if;
  update public.warehouses set address=pickup where code='FS-01' and nullif(trim(address),'') is null;
  insert into public.wh_bins(warehouse_code,code,zone)
    select 'FS-01','A-'||lpad(i::text,2,'0')||'-'||lpad(j::text,2,'0'),'Dropship fast movers'
    from generate_series(1,5) i cross join generate_series(1,10) j
    on conflict(warehouse_code,code) do nothing;
  if (select count(*) from public.wh_bins where warehouse_code='FS-01' and status='active'
    and code~'^A-0[1-5]-(0[1-9]|10)$')<>50 then raise exception 'Check existing bins'; end if;
  update public.site_settings set value='true'::jsonb where key='operations_workflow_enabled'
    and value='false'::jsonb and not is_public;
  if public.setting_bool('operations_workflow_enabled') is not true then raise exception 'Workflow inactive'; end if;
end;
$setup$;
select public.setting_bool('operations_workflow_enabled') as workflow_enabled,
 (select code from public.legal_entities where id=public.current_legal_entity_id(now())) as issuer,
 (select count(*) from public.wh_bins where warehouse_code='FS-01' and status='active') as active_bins;
commit;
