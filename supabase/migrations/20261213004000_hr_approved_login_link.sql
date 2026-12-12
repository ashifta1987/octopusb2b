-- One-time activation for employees originally onboarded offline.
create table ops_workflow.hr_links(
 id uuid primary key default gen_random_uuid(),
 employee uuid not null, effective date not null,
 target uuid not null references public.profiles,
 maker uuid not null references public.profiles,
 reason text not null check(length(trim(reason)) between 5 and 300),
 requested timestamptz not null default now(),
 checker uuid references public.profiles, decided timestamptz, accepted boolean,
 foreign key(employee,effective) references ops_workflow.jobs(employee,effective),
 check(target<>maker and checker<>maker and checker<>target),
 check((checker is null)=(decided is null) and (checker is null)=(accepted is null))
);
create unique index hr_one_pending on ops_workflow.hr_links(employee,effective) where accepted is null;
alter table ops_workflow.hr_links enable row level security;
revoke all on ops_workflow.hr_links from public,anon,authenticated,service_role;

create function ops_workflow.guard_employee_link() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and old.login is null and new.login is not null
 and (to_jsonb(old)-'login')=(to_jsonb(new)-'login')
 and exists(select from ops_workflow.hr_links r join ops_workflow.current_jobs j using(employee,effective)
 where r.employee=old.id and r.target=new.login and r.accepted and r.checker=auth.uid()
 and j.status='active' and r.decided=now()) then return new; end if;
 raise exception 'HR_HISTORY_IMMUTABLE';
end $$;
revoke all on function ops_workflow.guard_employee_link() from public,anon,authenticated,service_role;
drop trigger immutable_employee on ops_workflow.employees;
create trigger immutable_employee before update or delete on ops_workflow.employees
 for each row execute function ops_workflow.guard_employee_link();

create function public.hr_login_link(op text default 'list',args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); e ops_workflow.employees; j ops_workflow.jobs; r ops_workflow.hr_links;
 target_id uuid;
begin
 perform public.hr_v1_work();
 if public.mfa_fresh() is not true then raise exception 'FORBIDDEN'; end if;
 if op='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',m.code,'employee',m.full_name,
    'profile',p.full_name,'target',a.target,'reason',a.reason,'review',a.maker<>u and a.target<>u) order by a.requested)
    from ops_workflow.hr_links a join ops_workflow.current_jobs b using(employee,effective)
    join ops_workflow.employees m on m.id=b.employee join public.profiles p on p.id=a.target
    join ops_workflow.hr_access h on h.employer=b.employer and h.branch=b.branch and h.actor=u
    where a.accepted is null and b.status='active' and m.login is null and public.in_division(b.division)),'[]'::jsonb);
 end if;
 if op='request' then
  select * into e from ops_workflow.employees where code=upper(trim(args->>'code'));
 elsif op in ('approve','reject') then
  select * into r from ops_workflow.hr_links where id=(args->>'id')::uuid and accepted is null for update;
  if r.id is null or u in (r.maker,r.target) then raise exception 'FORBIDDEN';end if;
  select * into e from ops_workflow.employees where id=r.employee;
 else raise exception 'INVALID_ACTION';end if;
 perform 1 from public.legal_entities where id=e.employer and status='active' for update;
 if not found then raise exception 'FORBIDDEN';end if;
 select * into j from ops_workflow.current_jobs where employee=e.id and status='active';
 if e.login is not null or public.in_division(j.division) is not true or not exists(
   select from ops_workflow.hr_access h join public.branches b on b.id=h.branch and b.active
   join ops_workflow.branch_network n on n.branch_id=b.id and n.legal_entity_id=h.employer
   where h.actor=u and h.branch=j.branch and h.employer=e.employer)
 then raise exception 'FORBIDDEN'; end if;
 if op='request' then
  target_id:=(args->>'target')::uuid;
  if target_id=u or ops_workflow.active_staff(target_id) is not true or exists(select from ops_workflow.employees where login=target_id)
  then raise exception 'INVALID_LOGIN';end if;
  insert into ops_workflow.hr_links(employee,effective,target,maker,reason)
  values(e.id,j.effective,target_id,u,args->>'reason') returning * into r;
 else
  if r.effective is distinct from j.effective then raise exception 'STALE_REQUEST';end if;
  if op='approve' and (ops_workflow.active_staff(r.target) is not true or ops_workflow.active_staff(r.maker) is not true
    or not exists(select from ops_workflow.hr_access where actor=r.maker and employer=e.employer and branch=j.branch))
  then raise exception 'FORBIDDEN';end if;
  update ops_workflow.hr_links set accepted=(op='approve'),checker=u,decided=now() where id=r.id;
  if op='approve' then
   update ops_workflow.employees set login=r.target where id=e.id and login is null;
   if not found then raise exception 'CONFLICT';end if;
  end if;
 end if;
 perform public.write_audit('hr.link.'||op,'employees',e.id::text,jsonb_build_object('request',r.id));
 return jsonb_build_object('id',r.id);
end $$;
revoke all on function public.hr_login_link(text,jsonb) from public,anon,service_role;
grant execute on function public.hr_login_link(text,jsonb) to authenticated;
