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
), departments(department) as (
 values ('sales'),('catalog'),('logistics'),('finance'),('procurement'),('qc'),('warehouse'),('support')
)
select d.department,
  (select count(distinct a.user_id) from ops_workflow.staff_scope a where a.department=d.department) as assigned_any_branch,
  count(distinct s.user_id) as eligible_foshan_admins,
  case when count(distinct s.user_id)>=2 then 'PASS' else 'HOLD' end as coverage
from departments d left join staff s using(department)
group by d.department order by d.department;
