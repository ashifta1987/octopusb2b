-- Run as a database owner. Configuration and schema only. No record-level output.
-- A clean result still requires the manual checks in docs/SOURCING-LAUNCH.md.
with route as (
 select n.branch_id,n.legal_entity_id from ops_workflow.branch_network n
 join public.branches b on b.id=n.branch_id and b.active and b.city='Foshan'
 join public.legal_entities l on l.id=n.legal_entity_id and l.code='HK-SANFORD' and l.status='active'
 where n.receives_src_from<=now() and l.id=public.current_legal_entity_id(now())
), staff as (
 select s.department,s.user_id from ops_workflow.staff_scope s join route using(branch_id,legal_entity_id)
 join public.user_roles u on u.user_id=s.user_id and u.role_code='admin'
 join public.profiles p on p.id=s.user_id and p.totp_required
 where ops_workflow.active_staff(s.user_id)
 and exists(select from auth.mfa_factors f where f.user_id=p.id and f.status='verified')
 and public.has_permission(s.user_id,'requests','edit')
 and case s.department when 'finance' then s.can_review_bank and public.has_permission(s.user_id,'finance','approve')
 when 'qc' then s.can_inspect when 'warehouse' then s.receiving_site='FS-01'
 when 'procurement' then s.can_purchase when 'support' then s.can_resolve and public.has_permission(s.user_id,'support','edit')
 when 'logistics' then s.can_dispatch and s.can_transition else s.can_transition end
), required(rel,names) as (values
 ('ops_workflow.staff_scope','assignment_audit'),
 ('ops_workflow.tasks','dispatch_handoff,finance_handoff,inspection_handoff,purchase_handoff,rfq_handoff,warehouse_handoff'),
 ('public.audit_log','trg_audit_log_append_only,trg_audit_log_no_truncate'),
 ('public.documents','ops_aftercare_credit,ops_quality_report'),
 ('public.orders','ops_accept_sale,ops_aftercare_close,ops_check_release,ops_purchase_gate,ops_quality_gate,ops_warehouse_gate,ops_z_delivery'),
 ('public.payments','ops_bank_match'),('public.quotes','ops_guard_offer'),
 ('public.shipments','ops_dispatch_tracking,ops_quality_dispatch,ops_warehouse_dispatch,ops_z_dispatch'),
 ('public.tickets','ops_aftercare_ticket')
), routines as (
 select oid,proname,pronamespace from pg_proc where pronamespace='ops_workflow'::regnamespace
 or (pronamespace='public'::regnamespace and left(proname,7)='ops_v1_')
), checks(label,ok) as (values
 ('Workflow enabled',public.setting_bool('operations_workflow_enabled')),
 ('Hong Kong issuer and Foshan routing',(select count(*)=1 from route) and
   (select count(*)=1 from ops_workflow.branch_network where receives_src_from<=now())),
 ('Two MFA administrators per department',not exists(
   select from unnest(array['sales','catalog','finance','procurement','qc','warehouse','logistics','support']) d
   where (select count(distinct user_id) from staff where department=d)<2)),
 ('Active Foshan storage',exists(select from public.wh_bins b join public.warehouses w on w.code=b.warehouse_code
   where w.code='FS-01' and w.status='active' and b.status='active')),
 ('Warehouse carrier account check',exists(select from public.wh_carrier_accounts where warehouse_code='FS-01'
   and active and mode='live' and carrier='yunexpress' and last_check_ok)),
 ('Shipping test recorded',public.setting_bool('shipping.carrier_test_passed')),
 ('HK bank for platform currency',exists(select from public.company_bank_accounts a join route r using(legal_entity_id)
   where a.active and a.currency=public.current_platform_currency())),
 ('Foshan eligible sourcing destination',exists(select from public.shipping_rate_versions r
   cross join lateral ops_workflow.parcel_options(r.country,r.currency) opt
   where r.id=opt.id and coalesce(r.warehouse_code,'FS-01')='FS-01' and r.currency=public.current_platform_currency())),
 ('Required workflow and audit triggers',not exists(select from required r cross join lateral unnest(string_to_array(r.names,',')) n
   where not exists(select from pg_trigger t where t.tgrelid=to_regclass(r.rel) and t.tgname=n and t.tgenabled in ('O','A')))),
 ('Private tables protected',(select count(*)>=15 and bool_and(relrowsecurity and
   not has_table_privilege('authenticated',oid,'select,insert,update,delete') and
   not has_table_privilege('anon',oid,'select,insert,update,delete')) from pg_class where relkind='r' and relnamespace='ops_workflow'::regnamespace)),
 ('Workflow RPC grants',(select count(*) filter(where pronamespace='public'::regnamespace)>=18
    and bool_and(not has_function_privilege('anon',oid,'execute'))
    and bool_and(has_function_privilege('authenticated',oid,'execute')=(proname<>'ops_v1_ingest_rfq'))
        filter(where pronamespace='public'::regnamespace) from routines))
), origins as (
 select 'China origin '||w.code||' · bins, sourcing rate and staff' label,
   exists(select from public.wh_bins b where b.warehouse_code=w.code and b.status='active')
   and exists(select from public.shipping_rate_versions r cross join lateral ops_workflow.parcel_options(r.country,r.currency) a
     where a.id=r.id and coalesce(a.warehouse_code,'FS-01')=w.code and r.currency=public.current_platform_currency())
   and exists(select from staff s where s.department='warehouse' and ops_workflow.site_allowed(s.user_id,w.code))
   and (select count(distinct s.user_id) from staff s where s.department='logistics' and ops_workflow.site_allowed(s.user_id,w.code))>=2 as ok
 from public.warehouses w where w.country='CN' and w.status='active' and w.code<>'FS-01'
), jobs as (
 select jn label,(select d.status='succeeded' from cron.job j join cron.job_run_details d using(jobid)
  where j.jobname=jn and j.active and d.end_time is not null order by d.start_time desc limit 1) ok
 from unnest(array['octopus-claim-windows','octopus-outbox-dispatch','octopus-carrier-tracking-poll','octopus-order-inspection-windows']) jn
)
select label,case when ok then 'PASS' else 'HOLD' end as result from (select * from checks union all select * from jobs union all select * from origins) x order by result,label;
