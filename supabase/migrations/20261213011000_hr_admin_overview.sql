-- Admin reporting only. No pay_access or hr_access grants.
create function public.hr_admin_overview(section text, page_no integer default 1)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if public.is_admin() is not true or ops_workflow.active_staff(auth.uid()) is not true
 or auth.jwt()->>'aal' is distinct from 'aal2' or not exists(
   select from auth.sessions where id::text=auth.jwt()->>'session_id' and user_id=auth.uid()
   and (not_after is null or not_after>now()))
 then raise exception 'FORBIDDEN'; end if;
 if page_no is null or page_no not between 1 and 100000 then raise exception 'INVALID_PAGE';end if;
 with staff as (
  select e.id,e.code,e.full_name,e.login is not null linked,j.status,j.department,j.position,j.location,
   j.centre,j.employment_type,m.code manager,l.legal_name employer,b.name branch,d.name division
  from ops_workflow.employees e join ops_workflow.current_jobs j on j.employee=e.id
  join public.legal_entities l on l.id=e.employer join public.branches b on b.id=j.branch
  join public.divisions d on d.id=j.division left join ops_workflow.employees m on m.id=j.manager
  where public.in_division(j.division)
 ), batches as (
  select p.*,l.legal_name employer_name,b.name branch_name,d.name division_name
  from ops_workflow.pay_summary p join public.legal_entities l on l.id=p.employer
  join public.branches b on b.id=p.branch join public.divisions d on d.id=p.division
  where public.in_division(p.division)
 ), report as (
  select '1' sort_key,jsonb_build_object('active employees',count(*) filter(where status='active'),
   'without login',count(*) filter(where not linked),'waiting reviews',(select count(*) from ops_workflow.hr_reviews where status='waiting'),
   'waiting claims',(select count(*) from ops_workflow.expenses where status='waiting'),
   'payroll batches',(select count(*) from batches),'open exceptions',(select count(*) from ops_workflow.pay_issues where status='open')) item
   from staff having section='overview'
  union all select code,to_jsonb(s)-'id' from staff s where section='employees'
  union all select concat(employer,division,department,position),jsonb_build_object('employer',employer,'division',division,
    'department',department,'position',position,'active staff',count(*)) from staff where section='jobs' and status='active'
    group by employer,division,department,position
  union all select a.day::text||s.code,jsonb_build_object('code',s.code,'date',a.day,'kind',a.kind,'zone',a.zone,
    'start',a.starts at time zone a.zone,'end',a.ends at time zone a.zone,'worked minutes',a.worked,'exception',a.exception,'locked',a.locked)
    from ops_workflow.hr_daily a join staff s on s.id=a.employee where section='attendance'
  union all select a.day::text||a.id,jsonb_build_object('code',s.code,'from',a.day,'until',a.until_day,'type',a.kind,'status',a.status)
    from ops_workflow.hr_reviews a join staff s on s.id=a.employee where section='reviews'
  union all select a.day::text||a.id,jsonb_build_object('code',s.code,'date',a.day,'currency',a.currency,'amount',a.amount_minor/100.0,'status',a.status)
    from ops_workflow.expenses a join staff s on s.id=a.employee where section='expenses'
  union all select first_day::text||id,jsonb_build_object('employer',employer_name,'branch',branch_name,'division',division_name,
    'group',pay_group,'from',first_day,'until',last_day,'status',status,'batch',id) ||
    case when status in ('approved','posted') then jsonb_build_object('currency',currency,'net',net/100.0,
     'paid',paid/100.0,'outstanding',outstanding/100.0,'failed payments',failures,'journal',journal)
    else jsonb_build_object('currency',currency,'net',null,'paid',null,'outstanding',null,'failed payments',null,'journal',null) end
    from batches where section='payroll'
  union all select first_day::text||id||c.key,jsonb_build_object('batch',id,'from',first_day,'until',last_day,
    'employer',employer_name,'centre',c.key,'currency',currency,'allocated',c.value::numeric/100,
    'posted',(ledger_totals->>c.key)::numeric/100) from batches cross join lateral jsonb_each_text(totals) c
    where section='allocation' and status in ('approved','posted')
  union all select i.id::text,jsonb_build_object('type',i.kind,'severity',i.severity,'status',i.status,'source',i.source)
    from ops_workflow.pay_issues i where section='audit' and public.in_division(i.division)
  union all select s.code||a.label,jsonb_build_object('type',a.label,'severity','checklist','status',
    case when completed_at is null then 'open' else 'completed' end,'source',s.code||' / '||a.effective)
    from ops_workflow.hr_checklist a join staff s on s.id=a.employee where section='audit'
  union all select 'access',jsonb_build_object('HR assignments',(select count(*) from ops_workflow.hr_access),
    'payroll assignments',(select count(*) from ops_workflow.pay_access),'approved policies',
    (select count(*) from ops_workflow.pay_config where kind='policy' and reviewer is not null),
    'pending login reviews',(select count(*) from ops_workflow.hr_links where accepted is null)) where section='access'
 )
 select coalesce(jsonb_agg(item order by sort_key desc,item),'[]'::jsonb) into result
 from (select * from report order by sort_key desc,item limit 51 offset (page_no-1)*50) z;
 return result;
end $$;
revoke all on function public.hr_admin_overview(text,integer) from public,anon,service_role;
grant execute on function public.hr_admin_overview(text,integer) to authenticated;
