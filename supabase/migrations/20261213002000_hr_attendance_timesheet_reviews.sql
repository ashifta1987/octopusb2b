-- HR phase 2: one explicit calendar entry per employee and local start date.
create table ops_workflow.hr_days(
 employee uuid references ops_workflow.employees not null, day date not null,
 kind text not null check(kind in ('work','holiday','rest')), zone text not null,
 starts timestamptz, ends timestamptz, break_minutes int not null default 0,
 label text not null check(length(trim(label)) between 1 and 120),
 actor uuid not null references public.profiles, recorded_at timestamptz not null default now(),
 primary key(employee,day),
 check(break_minutes>=0 and case when kind='work' then starts is not null and ends is not null
 and ends>starts+break_minutes*interval '1 minute' and ends<=starts+interval '25 hours'
 else starts is null and ends is null and break_minutes=0 end)
);
create table ops_workflow.hr_punches(
 employee uuid,day date,kind text check(kind in ('in','out')),at_time timestamptz not null,
 actor uuid not null references public.profiles,recorded_at timestamptz not null default now(),
 primary key(employee,day,kind),foreign key(employee,day) references ops_workflow.hr_days
);
-- Same staff approval lifecycle, private payloads. No fake finance amount or finance alerts.
create table ops_workflow.hr_reviews(
 like public.staff_approvals,
 employee uuid not null references ops_workflow.employees,day date not null,until_day date not null,
 primary key(id),unique(employee,code),
 check(kind in ('paid','unpaid','overtime','correction','import','lock','reopen','entitlement')),
 check(requested_by is not null and approved_by is distinct from requested_by),
 check((status='waiting' and approved_by is null and decided_at is null) or
 (status in ('approved','rejected') and approved_by is not null and decided_at is not null)),
 check(length(trim(reason)) between 3 and 500 and length(code) between 1 and 100),
 check(until_day>=day and until_day-day<=61)
);
alter table ops_workflow.hr_reviews alter id set default gen_random_uuid(),alter status set default 'waiting',
 alter requested_at set default now(),alter amount_minor drop not null,alter amount_usd_minor drop not null,
 alter limit_usd_minor drop not null,alter currency drop not null;
create trigger hr_review_guard before update or delete on ops_workflow.hr_reviews for each row execute function public.staff_approvals_guard();
create index hr_review_period on ops_workflow.hr_reviews(employee,day,kind,status);
create table ops_workflow.hr_sheets(
 review uuid primary key references ops_workflow.hr_reviews,employee uuid not null references ops_workflow.employees,
 day date not null,until_day date not null,snapshot jsonb not null,locked_at timestamptz not null default now(),
 reopened_by_review uuid unique references ops_workflow.hr_reviews
);
create index hr_open_locks on ops_workflow.hr_sheets(employee,day,until_day) where reopened_by_review is null;
alter table ops_workflow.hr_days enable row level security;
alter table ops_workflow.hr_punches enable row level security;
alter table ops_workflow.hr_reviews enable row level security;
alter table ops_workflow.hr_sheets enable row level security;
revoke all on ops_workflow.hr_days,ops_workflow.hr_punches,ops_workflow.hr_reviews,ops_workflow.hr_sheets from public,anon,authenticated,service_role;
create trigger original_punch before update or delete on ops_workflow.hr_punches for each row execute function ops_workflow.hr_immutable();

create view ops_workflow.hr_daily with(security_invoker=true) as
with facts as (
 select d.*,pi.at_time original_in,po.at_time original_out,
 coalesce((c.details->>'start')::timestamptz,pi.at_time) clock_in,
 coalesce((c.details->>'end')::timestamptz,po.at_time) clock_out,c.id adjustment,
 lv.kind absence,coalesce((ot.details->>'minutes')::int,0) overtime,
 floor(extract(epoch from (d.ends-d.starts))/60)::int-d.break_minutes scheduled,
 exists(select from ops_workflow.hr_sheets s where s.employee=d.employee and d.day between s.day and s.until_day and s.reopened_by_review is null) locked
 from ops_workflow.hr_days d
 left join ops_workflow.hr_punches pi on pi.employee=d.employee and pi.day=d.day and pi.kind='in'
 left join ops_workflow.hr_punches po on po.employee=d.employee and po.day=d.day and po.kind='out'
 left join lateral(select r.details,r.id from ops_workflow.hr_reviews r where r.employee=d.employee and r.day=d.day and r.kind in ('correction','import') and r.status='approved' order by r.decided_at desc,r.id limit 1)c on true
 left join ops_workflow.hr_reviews lv on lv.employee=d.employee and lv.day=d.day and lv.kind in ('paid','unpaid') and lv.status='approved'
 left join ops_workflow.hr_reviews ot on ot.employee=d.employee and ot.day=d.day and ot.kind='overtime' and ot.status='approved'
), totals as (
 select f.*,floor(extract(epoch from (clock_out-clock_in))/60)::int-break_minutes worked from facts f
)
select t.*,case
 when absence is not null and (clock_in is not null or clock_out is not null or overtime>0) then 'conflict'
 when absence is not null or kind<>'work' then null
 when worked<0 then 'conflict'
 when worked is null and ends<=now() then 'missing punch'
 when worked is null then 'scheduled'
 when worked>scheduled+overtime then 'unapproved overtime'
 when overtime>greatest(0,worked-scheduled) then 'overtime mismatch'
 end exception from totals t;
revoke all on ops_workflow.hr_daily from public,anon,authenticated,service_role;
create function public.hr_v2_time(p_action text,p_code text,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); e ops_workflow.employees; j ops_workflow.jobs; d ops_workflow.hr_days;
 r ops_workflow.hr_reviews; prior ops_workflow.hr_reviews;
 a date; b date; first_day date; last_day date; own boolean; manager boolean; hr boolean;
 k text; key_text text; reason_text text; payload jsonb; z text; x timestamptz; y timestamptz; mins int;
 approved boolean; snap jsonb; balance int; req uuid; item jsonb; output jsonb:='[]'; sheet uuid;
begin
 if coalesce(public.is_staff() and ops_workflow.active_staff(u),false) is false or auth.jwt()->>'aal' is distinct from 'aal2'
 or not exists(select from auth.sessions where user_id=u and id::text=auth.jwt()->>'session_id' and (not_after is null or not_after>now())) then raise exception 'FORBIDDEN';end if;
 select * into e from ops_workflow.employees where code=p_code;
 select * into j from ops_workflow.current_jobs where employee=e.id;
 if e.id is null or not exists(select from public.legal_entities where id=e.employer and status='active') then raise exception 'FORBIDDEN';end if;
 own:=coalesce(e.login=u,false);
 manager:=exists(select from ops_workflow.employees m join ops_workflow.current_jobs mj on mj.employee=m.id
 where m.id=j.manager and m.employer=e.employer and m.login=u and mj.status='active' and j.status='active');
 hr:=exists(select from ops_workflow.hr_access h where h.actor=u and h.employer=e.employer and h.branch=j.branch and public.in_division(j.division));
 if not (hr or manager or (own and j.status='active')) then raise exception 'FORBIDDEN';end if;
 if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'INVALID_INPUT'; end if;
 if p_action='read' then
   first_day:=coalesce((p_data->>'from')::date,(now() at time zone j.zone)::date-14);
   last_day:=first_day+30;
   return jsonb_build_object('zone',j.zone,'own',own,'hr',hr,'manager',manager,'from',first_day,
    'days',coalesce((select jsonb_agg(to_jsonb(t)-'actor'-'employee' order by day) from ops_workflow.hr_daily t where employee=e.id and day between first_day and last_day),'[]'),
    'reviews',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'day',day,'until',until_day,'reason',reason,'status',status,
      'note',decision_note,'details',details,'mine',requested_by=u,'can_decide',not own and requested_by<>u and (hr or (manager and kind not in ('entitlement','reopen')))) order by requested_at desc)
      from ops_workflow.hr_reviews where employee=e.id and (status='waiting' or (day<=last_day and until_day>=first_day))),'[]'),
    'year',extract(year from first_day),
    'balance',(select sum(case when kind='entitlement' then (details->>'days')::int else -1 end) from ops_workflow.hr_reviews where employee=e.id and status='approved' and kind in ('paid','entitlement') and extract(year from day)=extract(year from first_day)));
 end if;
 if p_action not in ('clock','request','decide','schedule','import') or p_action is null then raise exception 'INVALID_ACTION';end if;
 if p_action<>'clock' then perform public.require_step_up();end if;
 perform 1 from ops_workflow.employees where id=e.id for update;
 if not exists(select from ops_workflow.current_jobs where employee=e.id and effective=j.effective) then raise exception 'STALE_ASSIGNMENT';end if;
 if p_action='import' then
   if not hr or jsonb_typeof(p_data->'rows') is distinct from 'array' or jsonb_array_length(p_data->'rows') not between 1 and 62 then raise exception 'INVALID_IMPORT';end if;
   for item in select value from jsonb_array_elements(p_data->'rows') loop
     output:=output||jsonb_build_array(public.hr_v2_time('request',p_code,item||jsonb_build_object('kind','import')));
   end loop;
   return output;
 end if;
 if p_action='decide' then
    select * into r from ops_workflow.hr_reviews where id=(p_data->>'id')::uuid and employee=e.id for update;
    if r.id is null or own or r.requested_by=u or not (hr or (manager and r.kind not in ('entitlement','reopen'))) then raise exception 'FORBIDDEN';end if;
    approved:=(p_data->>'approve')::boolean;
    if approved is null or length(trim(coalesce(p_data->>'note',''))) not between 3 and 500 then raise exception 'REASON_REQUIRED';end if;
    if r.status<>'waiting' then
      if r.approved_by=u and (r.status='approved')=approved then return jsonb_build_object('id',r.id);end if;
      raise exception 'ALREADY_DECIDED';
    end if;
    k:=r.kind;a:=r.day;b:=r.until_day;payload:=r.details;
    if not approved then
      update ops_workflow.hr_reviews set status='rejected',approved_by=u,decided_at=clock_timestamp(),decision_note=p_data->>'note' where id=r.id;
      perform public.write_audit('hr.time.rejected','hr_reviews',r.id::text,jsonb_build_object('kind',k));
      return jsonb_build_object('id',r.id);
    end if;
 else
    k:=p_data->>'kind';a:=(p_data->>'day')::date;
    b:=case when k in ('lock','reopen') then (p_data->>'until')::date else a end;
    payload:=p_data-array['key','reason','kind','day','until'];
 end if;
 if a is null or b is null or b<a or b-a>61 or a<e.started or k is null or
   (j.status='ended' and b>=j.effective) then raise exception 'INVALID_PERIOD';end if;
 if p_action='request' then
    if jsonb_typeof(payload)<>'object' or octet_length(payload::text)>2048 or
     payload - (case when k in ('import','correction') then array['start','end'] when k='entitlement' then array['days'] when k='overtime' then array['minutes'] else array[]::text[] end) <> '{}'::jsonb then raise exception 'INVALID_INPUT';end if;
   if not (hr or own) or (k in ('import','entitlement','reopen') and not hr) then raise exception 'FORBIDDEN';end if;
    key_text:=nullif(trim(p_data->>'key'),'');reason_text:=trim(p_data->>'reason');
    if key_text is null or coalesce(length(reason_text),0) not between 3 and 500 then raise exception 'REASON_REQUIRED';end if;
    select * into prior from ops_workflow.hr_reviews where employee=e.id and code=key_text;
    if found then
       if (prior.kind,prior.day,prior.until_day,prior.details,prior.reason,prior.requested_by) is distinct from (k,a,b,payload,reason_text,u) then raise exception 'KEY_CONFLICT';end if;
       return jsonb_build_object('id',prior.id);
    end if;
 end if;
 select review into sheet from ops_workflow.hr_sheets where employee=e.id and day<=b and until_day>=a and reopened_by_review is null;
 if sheet is not null and k<>'reopen' then raise exception 'PERIOD_LOCKED'; end if;
 select * into d from ops_workflow.hr_days where employee=e.id and day=a;
 if p_action='schedule' then
    if not hr or k not in ('work','rest','holiday') then raise exception 'FORBIDDEN';end if;
    if exists(select from ops_workflow.hr_reviews where employee=e.id and a between day and until_day and kind='lock' and status='waiting') then raise exception 'DAY_IN_USE'; end if;
    if d.employee is not null and (exists(select from ops_workflow.hr_punches where employee=e.id and day=a)
       or exists(select from ops_workflow.hr_reviews where employee=e.id and a between day and until_day and status<>'rejected' and kind not in ('entitlement','reopen','lock'))) then raise exception 'DAY_IN_USE';end if;
    z:=j.zone;mins:=coalesce((payload->>'break')::int,0);
    if k='work' then
       if (payload->>'start')::time=(payload->>'end')::time then raise exception 'INVALID_INTERVAL';end if;
       x:=(a+(payload->>'start')::time) at time zone z;
       y:=((a+case when (payload->>'end')::time<=(payload->>'start')::time then 1 else 0 end)+(payload->>'end')::time) at time zone z;
       if exists(select from ops_workflow.hr_days where employee=e.id and day<>a and starts<y and ends>x) then raise exception 'OVERLAP'; end if;
    end if;
    insert into ops_workflow.hr_days(employee,day,kind,zone,starts,ends,break_minutes,label,actor)
    values(e.id,a,k,z,x,y,mins,payload->>'label',u) on conflict(employee,day) do update set
    kind=excluded.kind,zone=z,starts=x,ends=y,break_minutes=mins,label=excluded.label,actor=u,recorded_at=now();
    perform public.write_audit('hr.schedule','employees',e.id::text,jsonb_build_object('day',a,'before',to_jsonb(d),'after',payload,'kind',k));
    return jsonb_build_object('ok',true);
 end if;
 if p_action='clock' then
    if not own or j.status<>'active' or k not in ('in','out') or d.kind is distinct from 'work' or now() not between d.starts-interval '4 hours' and d.ends+interval '8 hours' then raise exception 'CLOCK_WINDOW';end if;
    if exists(select from ops_workflow.hr_reviews where employee=e.id and day=a and status in ('approved','waiting') and kind in ('paid','unpaid','correction','import')) then raise exception 'CONFLICT';end if;
    if k='out' and not exists(select from ops_workflow.hr_punches where employee=e.id and day=a and kind='in') then raise exception 'CLOCK_IN_FIRST';end if;
    if k='in' and exists(select from ops_workflow.hr_daily where employee=e.id and day<>a and clock_in<=now() and clock_out>=now()) then raise exception 'OVERLAP';end if;
    if k='in' and exists(select from ops_workflow.hr_daily where employee=e.id and day<>a and clock_in is not null and clock_out is null) then raise exception 'OPEN_SHIFT';end if;
    insert into ops_workflow.hr_punches values(e.id,a,k,clock_timestamp(),u,now()) on conflict do nothing;
    if found then perform public.write_audit('hr.clock.'||k,'employees',e.id::text,jsonb_build_object('day',a));end if;
    return jsonb_build_object('ok',true);
 end if;
 if k in ('paid','unpaid','import','correction','overtime') and d.kind is distinct from 'work' then raise exception 'SHIFT_REQUIRED';end if;
 if k in ('paid','unpaid','import','correction','overtime') and exists(
   select from ops_workflow.hr_reviews where employee=e.id and day=a and id is distinct from r.id and status<>'rejected'
    and (kind in ('paid','unpaid') or (k in ('paid','unpaid') and kind in ('import','correction','overtime'))
      or (k='overtime' and kind='overtime') or (k in ('import','correction') and kind in ('import','correction') and (status='waiting' or k='import'))))
 then raise exception 'CONFLICT'; end if;
 if k in ('paid','unpaid','import') and exists(select from ops_workflow.hr_punches where employee=e.id and day=a) then raise exception 'CONFLICT';end if;
 if k='paid' then
    select coalesce(sum(case when kind='entitlement' then (details->>'days')::int else -1 end),0) into balance
      from ops_workflow.hr_reviews where employee=e.id and status='approved' and kind in ('paid','entitlement') and extract(year from day)=extract(year from a);
    if balance<1 then raise exception 'NO_BALANCE'; end if;
 elsif k='entitlement' then
    if coalesce((payload->>'days')::int,0) not between 1 and 366 or exists(select from ops_workflow.hr_reviews where employee=e.id and kind=k and extract(year from day)=extract(year from a) and status<>'rejected' and id is distinct from r.id) then raise exception 'INVALID_ENTITLEMENT';end if;
 elsif k in ('import','correction') then
    if coalesce(payload->>'start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?(Z|[+-][0-9]{2}:[0-9]{2})$' or coalesce(payload->>'end','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'INVALID_INTERVAL';end if;
    x:=(payload->>'start')::timestamptz;y:=(payload->>'end')::timestamptz;
    if x is null or y is null or x<d.starts-interval '4 hours' or y>d.ends+interval '8 hours' or y>clock_timestamp() or y<=x+d.break_minutes*interval '1 minute'
    or exists(select from ops_workflow.hr_daily where employee=e.id and day<>a and clock_in<y and clock_out>x)
    then raise exception 'INVALID_INTERVAL';end if;
 elsif k='overtime' then
    if coalesce((payload->>'minutes')::int,0) not between 1 and 1440 then raise exception 'INVALID_MINUTES';end if;
 elsif k='lock' then
    if exists(select from ops_workflow.hr_reviews where employee=e.id and status='waiting' and day<=b and until_day>=a and id is distinct from r.id)
    or (select count(*) from ops_workflow.hr_daily where employee=e.id and day between a and b and exception is null and (ends is null or ends<=now()))<>b-a+1
    or b>(now() at time zone j.zone)::date then raise exception 'INCOMPLETE_PERIOD';end if;
    select jsonb_agg(to_jsonb(t) order by day) into snap from ops_workflow.hr_daily t where employee=e.id and day between a and b;
 elsif k='reopen' then
    if not exists(select from ops_workflow.hr_sheets where review=sheet and day=a and until_day=b) then raise exception 'LOCK_NOT_FOUND';end if;
 elsif k<>'unpaid' then raise exception 'INVALID_KIND';end if;
 if p_action='request' then
   insert into ops_workflow.hr_reviews(employee,day,until_day,kind,code,ref_type,ref_id,details,requested_by,reason)
    values(e.id,a,b,k,key_text,'attendance',e.id::text,payload,u,reason_text) returning id into req;
   perform public.write_audit('hr.time.request','hr_reviews',req::text,jsonb_build_object('kind',k));
   return jsonb_build_object('id',req);
 end if;
 update ops_workflow.hr_reviews set status='approved',approved_by=u,decided_at=clock_timestamp(),decision_note=p_data->>'note',executed_at=clock_timestamp(),executed_by=u where id=r.id;
 if k='lock' then insert into ops_workflow.hr_sheets(review,employee,day,until_day,snapshot) values(r.id,e.id,a,b,snap);
 elsif k='reopen' then update ops_workflow.hr_sheets set reopened_by_review=r.id where review=sheet;end if;
 perform public.write_audit('hr.time.approved','hr_reviews',r.id::text,jsonb_build_object('kind',k));
 return jsonb_build_object('id',r.id);
end $$;
revoke all on function public.hr_v2_time(text,text,jsonb) from public,anon;
grant execute on function public.hr_v2_time(text,text,jsonb) to authenticated;
