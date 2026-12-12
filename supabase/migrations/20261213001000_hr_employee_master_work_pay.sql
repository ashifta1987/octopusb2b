-- HR phase 1. No staff privileges are seeded. Codes are permanent, including after departure.
create sequence ops_workflow.employee_no as bigint no cycle;
create table ops_workflow.employees(
 id uuid primary key default gen_random_uuid(),
 code text not null unique default ('EMP-'||to_char(nextval('ops_workflow.employee_no'),'FM9999999999999000000')),
 employer uuid not null references public.legal_entities,
 login uuid unique references public.profiles,
 full_name text not null check(length(trim(full_name)) between 1 and 160),
 started date not null, created_by uuid not null references public.profiles,
 request_key uuid unique not null, created_at timestamptz not null default now(),
 unique(id,employer)
);
create table ops_workflow.jobs(
 employee uuid not null, employer uuid not null, effective date not null,
 division uuid not null references public.divisions, branch uuid not null references public.branches,
 department text not null check(length(trim(department)) between 1 and 80),
 location text not null check(length(trim(location)) between 1 and 150),
 site text references public.warehouses(code), position text not null check(length(trim(position)) between 1 and 120),
 employment_type text not null check(length(trim(employment_type)) between 1 and 60),
 status text not null check(status in ('active','suspended','ended')),
 manager uuid, centre text not null check(centre in ('shipping','warehousing','dropshipping')),
 responsibilities text not null check(length(trim(responsibilities)) between 1 and 3000),
 sop text check(length(sop)<=3000), duty text check(length(trim(duty)) between 1 and 300),
 cadence text not null check(cadence in ('daily','weekly')),
 zone text not null, reason text not null check(length(trim(reason)) between 1 and 400),
 actor uuid not null references public.profiles, recorded_at timestamptz not null default now(),
 primary key(employee,effective), foreign key(employee,employer) references ops_workflow.employees(id,employer),
 foreign key(manager,employer) references ops_workflow.employees(id,employer), check(manager<>employee)
);
create table ops_workflow.hr_access(
 actor uuid not null references public.profiles, employer uuid not null references public.legal_entities,
 branch uuid not null references public.branches, approval_ref text not null check(trim(approval_ref)<>''),
 primary key(actor,employer,branch)
);
create table ops_workflow.duty_done(
 employee uuid not null,effective date not null,period date not null,actor uuid not null references public.profiles,
 completed_at timestamptz not null default now(),primary key(employee,effective,period),
 foreign key(employee,effective) references ops_workflow.jobs(employee,effective)
);
alter table ops_workflow.employees enable row level security;
alter table ops_workflow.jobs enable row level security;
alter table ops_workflow.hr_access enable row level security;
alter table ops_workflow.duty_done enable row level security;
revoke all on ops_workflow.employees,ops_workflow.jobs,ops_workflow.hr_access,ops_workflow.duty_done from public,anon,authenticated,service_role;
revoke all on sequence ops_workflow.employee_no from public,anon,authenticated,service_role;
create function ops_workflow.hr_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'HR_HISTORY_IMMUTABLE'; end $$;
create trigger immutable_employee before update or delete on ops_workflow.employees for each row execute function ops_workflow.hr_immutable();
create trigger immutable_job before update or delete on ops_workflow.jobs for each row execute function ops_workflow.hr_immutable();
create trigger immutable_completion before update or delete on ops_workflow.duty_done for each row execute function ops_workflow.hr_immutable();
create table ops_workflow.hr_checklist(
 employee uuid not null,effective date not null,label text not null,
 completed_by uuid references public.profiles,completed_at timestamptz,
 primary key(employee,effective,label),foreign key(employee,effective) references ops_workflow.jobs(employee,effective)
);
alter table ops_workflow.hr_checklist enable row level security;
revoke all on ops_workflow.hr_checklist from public,anon,authenticated,service_role;
create view ops_workflow.current_jobs with(security_invoker=true) as
 select distinct on (employee) * from ops_workflow.jobs where effective<=current_date order by employee,effective desc;
revoke all on ops_workflow.current_jobs from public,anon,authenticated,service_role;

create function public.hr_v1_work(p_action text default 'read',p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); me ops_workflow.employees; j ops_workflow.jobs; prev ops_workflow.jobs;
 e ops_workflow.employees; mgr uuid; emp uuid; br uuid; div_id uuid; dt date; per date; k uuid;
 result jsonb; old_id uuid; self_card jsonb;
begin
 if u is null or public.is_staff() is not true or ops_workflow.active_staff(u) is not true
 or auth.jwt()->>'aal' is distinct from 'aal2' or not exists(
 select from auth.sessions s where s.user_id=u and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now()))
 then raise exception 'FORBIDDEN'; end if;
 select * into me from ops_workflow.employees where login=u;
 select * into j from ops_workflow.current_jobs where employee=me.id and status='active' and exists(select from public.legal_entities le where le.id=me.employer and le.status='active');
 if j.employee is not null then
   per:=(now() at time zone j.zone)::date;
   if j.cadence='weekly' then per:=date_trunc('week',per::timestamp)::date; end if;
 end if;
 if p_action='complete' then
   if j.employee is null or j.duty is null or (p_data->>'period')::date is distinct from per or (p_data->>'effective')::date is distinct from j.effective then raise exception 'STALE_DUTY'; end if;
   insert into ops_workflow.duty_done(employee,effective,period,actor) values(me.id,j.effective,per,u) on conflict do nothing;
   if found then perform public.write_audit('hr.duty_done','employees',me.id::text,jsonb_build_object('period',per)); end if;
 elsif p_action='check' then
   if public.mfa_fresh() is not true then raise exception 'FORBIDDEN';end if;
   update ops_workflow.hr_checklist c set completed_by=u,completed_at=now()
   from ops_workflow.jobs a join ops_workflow.employees m on m.id=a.employee
   join ops_workflow.hr_access h on h.employer=a.employer and h.branch=a.branch and h.actor=u
   where m.code=p_data->>'code' and public.in_division(a.division)
   and c.employee=a.employee and c.effective=a.effective and c.effective=(p_data->>'effective')::date
   and c.label=p_data->>'label' and c.completed_at is null returning c.employee into old_id;
   if not found then raise exception 'CONFLICT'; end if;
   perform public.write_audit('hr.check','employees',old_id::text,jsonb_build_object('label',p_data->>'label','effective',p_data->>'effective'));
 elsif p_action in ('create','assign') then
   emp:=(p_data->>'employer')::uuid; br:=(p_data->>'branch')::uuid; div_id:=(p_data->>'division')::uuid;
   dt:=(p_data->>'effective')::date;
   if public.mfa_fresh() is not true or not exists(select from ops_workflow.hr_access h where h.actor=u and h.employer=emp and h.branch=br)
   then raise exception 'FORBIDDEN'; end if;
   perform 1 from public.legal_entities where id=emp and status='active' for update;
   if not found or not exists(select from public.branches b join ops_workflow.branch_network n on n.branch_id=b.id where b.active and b.id=br and n.legal_entity_id=emp)
     or not exists(select from public.divisions where id=div_id and status='active' and public.in_division(id))
     or not exists(select from pg_catalog.pg_timezone_names where name=p_data->>'zone')
     or (nullif(p_data->>'site','') is not null and not exists(select from public.warehouses where code=p_data->>'site' and status='active'))
     or dt is null or dt>current_date then raise exception 'INVALID_ASSIGNMENT'; end if;
   if p_action='create' then
     k:=(p_data->>'key')::uuid;
     select * into e from ops_workflow.employees where request_key=k;
     if found then
       if e.created_by<>u or e.employer<>emp or e.full_name is distinct from trim(p_data->>'name') or e.started is distinct from dt or e.login is distinct from nullif(p_data->>'login','')::uuid or not exists(select from ops_workflow.current_jobs where employee=e.id and branch=br) then raise exception 'CONFLICT';end if;
       return jsonb_build_object('code',e.code);
     end if;
     if nullif(p_data->>'login','') is not null and not ops_workflow.active_staff((p_data->>'login')::uuid) then raise exception 'INVALID_LOGIN';end if;
     insert into ops_workflow.employees(employer,login,full_name,started,created_by,request_key)
     values(emp,nullif(p_data->>'login','')::uuid,trim(p_data->>'name'),dt,u,k) returning * into e;
   else
     select * into e from ops_workflow.employees where code=p_data->>'code' and employer=emp;
     select * into prev from ops_workflow.current_jobs where employee=e.id;
     if not exists(select from ops_workflow.hr_access where actor=u and employer=emp and branch=prev.branch)
       or not public.in_division(prev.division) then raise exception 'FORBIDDEN'; end if;
     if prev.status='ended' or dt<=prev.effective or prev.effective is distinct from (p_data->>'previous')::date then raise exception 'CONFLICT'; end if;
   end if;
   if nullif(trim(p_data->>'manager'),'') is not null then
     select m.id into mgr from ops_workflow.employees m join ops_workflow.current_jobs a on a.employee=m.id
      where m.employer=emp and m.code=upper(trim(p_data->>'manager')) and a.status='active' and a.effective<=dt and public.in_division(a.division)
       and exists(select from ops_workflow.hr_access h where h.actor=u and h.employer=emp and h.branch=a.branch);
     if mgr is null or exists(with recursive chain(id) as (select mgr union select a.manager from chain c join ops_workflow.current_jobs a on a.employee=c.id) select from chain where id=e.id)
       then raise exception 'INVALID_MANAGER'; end if;
   end if;
   if p_data->>'status' in ('ended','suspended') and exists(select from ops_workflow.current_jobs where manager=e.id and status='active') then raise exception 'REASSIGN_REPORTS'; end if;
   insert into ops_workflow.jobs(employee,employer,effective,division,branch,department,location,site,position,employment_type,status,manager,centre,responsibilities,sop,duty,cadence,zone,reason,actor)
   values(e.id,emp,dt,div_id,br,p_data->>'department',p_data->>'location',nullif(p_data->>'site',''),p_data->>'position',p_data->>'type',
   case when p_action='create' then 'active' else p_data->>'status' end,mgr,p_data->>'centre',p_data->>'responsibilities',p_data->>'sop',nullif(p_data->>'duty',''),p_data->>'cadence',p_data->>'zone',p_data->>'reason',u);
   insert into ops_workflow.hr_checklist(employee,effective,label)
   select e.id,dt,unnest(case when p_action='create' then array['Verify employment documents','Review access approval','Confirm induction']
     when p_data->>'status'='ended' then array['Review account revocation','Return equipment','Review final settlement']
     else array['Confirm handover','Review access change','Verify cost centre'] end);
   perform public.write_audit('hr.'||p_action,'employees',e.id::text,jsonb_build_object('effective',dt,'branch',br,'employer',emp));
   return jsonb_build_object('code',e.code);
 elsif p_action is distinct from 'read' then raise exception 'INVALID_ACTION';end if;
 if j.employee is not null then
   select jsonb_build_object('code',me.code,'name',me.full_name,'position',j.position,'department',j.department,'manager',m.full_name,
    'location',j.location,'responsibilities',j.responsibilities,'sop',j.sop,'duty',j.duty,'cadence',j.cadence,'period',per,'effective',j.effective,
    'done',exists(select from ops_workflow.duty_done where employee=me.id and effective=j.effective and period=per))
   into self_card from (select 1) z left join ops_workflow.employees m on m.id=j.manager;
 end if;
 select jsonb_build_object('self',self_card,
 'team',coalesce((select jsonb_agg(jsonb_build_object('name',m.full_name,'code',m.code,'position',a.position,'location',a.location,'responsibilities',a.responsibilities) order by m.code)
 from ops_workflow.current_jobs a join ops_workflow.employees m on m.id=a.employee where a.manager=j.employee and a.employer=j.employer and a.status='active'),'[]'),
 'scopes',coalesce((select jsonb_agg(jsonb_build_object('employer',h.employer,'branch',h.branch,'label',le.legal_name||' / '||b.name))
 from ops_workflow.hr_access h join public.legal_entities le on le.id=h.employer join public.branches b on b.id=h.branch join ops_workflow.branch_network n on n.branch_id=h.branch and n.legal_entity_id=h.employer where h.actor=u and le.status='active' and b.active),'[]'),
 'checks',coalesce((select jsonb_agg(jsonb_build_object('code',m.code,'effective',c.effective,'label',c.label) order by c.effective,m.code,c.label)
 from ops_workflow.hr_checklist c join ops_workflow.jobs a on a.employee=c.employee and a.effective=c.effective
 join ops_workflow.employees m on m.id=a.employee join ops_workflow.hr_access h on h.employer=a.employer and h.branch=a.branch and h.actor=u
 where c.completed_at is null and public.in_division(a.division)),'[]'),
 'directory',coalesce((select jsonb_agg((to_jsonb(a)-'actor'-'reason'-'employee'-'manager')||jsonb_build_object('name',m.full_name,'code',m.code,'manager',boss.code) order by m.code)
 from ops_workflow.current_jobs a join ops_workflow.employees m on m.id=a.employee left join ops_workflow.employees boss on boss.id=a.manager
 join ops_workflow.hr_access h on h.employer=a.employer and h.branch=a.branch and h.actor=u where public.in_division(a.division)),'[]'),
 'divisions',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name)) from public.divisions where status='active' and public.in_division(id) and exists(select from ops_workflow.hr_access where actor=u)),'[]')
 ) into result;
 return result;
end $$;
revoke all on function public.hr_v1_work(text,jsonb),ops_workflow.hr_immutable() from public,anon;
grant execute on function public.hr_v1_work(text,jsonb) to authenticated;
