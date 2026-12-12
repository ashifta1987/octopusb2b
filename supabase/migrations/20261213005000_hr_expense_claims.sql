create table ops_workflow.expenses (
 like ops_workflow.hr_reviews including defaults,
 primary key(id), unique(employee,code),
 foreign key(employee) references ops_workflow.employees,
 branch uuid not null references public.branches, division uuid not null references public.divisions,
 check(kind='expense' and amount_minor between 1 and 999999999 and amount_minor is not null),
 check(currency in ('USD','CNY') and currency is not null),
 check(length(code) between 1 and 80 and length(trim(reason)) between 3 and 300),
 check(requested_by is not null and requested_by is distinct from approved_by)
);
create trigger expense_guard before update or delete on ops_workflow.expenses
 for each row execute function public.staff_approvals_guard();
create table ops_workflow.expense_lines(
 expense uuid primary key references ops_workflow.expenses,
 line uuid not null references ops_workflow.pay_lines
);
alter table ops_workflow.expenses enable row level security;
alter table ops_workflow.expense_lines enable row level security;
revoke all on ops_workflow.expenses,ops_workflow.expense_lines from public,anon,authenticated,service_role;

create function public.hr_expense(op text default 'list',args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); me ops_workflow.current_jobs; r ops_workflow.expenses; d date; k text;
begin
 if public.hr_v1_work()->'self' is not distinct from 'null'::jsonb then raise exception 'FORBIDDEN'; end if;
 select j.* into strict me from ops_workflow.current_jobs j join ops_workflow.employees e on e.id=j.employee
 where e.login=u and j.status='active';
 if op='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',e.full_name,'employee',e.code,
    'ref',a.code,'day',a.day,'amount',a.amount_minor,'currency',a.currency,'reason',a.reason,'note',a.decision_note,
    'status',case when e.login=u and b.status in ('approved','posted') then p.payout::text else a.status::text end,
    'review',a.status='waiting' and a.requested_by<>u and e.login<>u) order by a.requested_at desc)
   from ops_workflow.expenses a join ops_workflow.employees e on e.id=a.employee
   join ops_workflow.current_jobs j on j.employee=e.id
   left join ops_workflow.expense_lines x on x.expense=a.id
   left join ops_workflow.pay_register p on p.id=x.line left join ops_workflow.pay_batches b on b.id=p.batch
   where e.id=me.employee or (j.manager=me.employee and j.status='active' and j.employer=me.employer
    and j.branch=a.branch and j.division=a.division and public.in_division(j.division) and a.status='waiting')),'[]'::jsonb);
 end if;
 perform public.require_step_up();
 perform 1 from public.legal_entities where id=me.employer and status='active' for update;
 if not found or not exists(select from ops_workflow.current_jobs where employee=me.employee and effective=me.effective) then raise exception 'FORBIDDEN';end if;
 if op='submit' then
  d:=(args->>'day')::date;k:=upper(trim(args->>'ref'));
  if d>current_date or me.manager is null or not exists(select from ops_workflow.jobs j where j.employee=me.employee
   and j.effective=(select max(effective) from ops_workflow.jobs where employee=me.employee and effective<=d)
   and j.status='active' and j.branch=me.branch and j.division=me.division) then raise exception 'INVALID_DATE_OR_MANAGER';end if;
  insert into ops_workflow.expenses(employee,day,until_day,kind,code,ref_type,ref_id,details,requested_by,reason,amount_minor,currency,branch,division)
  values(me.employee,d,d,'expense',k,'employee',me.employee::text,'{}',u,trim(args->>'reason'),ops_workflow.pay_amount(args,'amount'),args->>'currency',me.branch,me.division)
  on conflict(employee,code) do nothing returning * into r;
  if not found then
   select * into strict r from ops_workflow.expenses where employee=me.employee and code=k;
   if (r.day,r.amount_minor,r.currency,r.reason) is distinct from (d,ops_workflow.pay_amount(args,'amount'),args->>'currency',trim(args->>'reason')) then raise exception 'REFERENCE_CONFLICT';end if;
   return jsonb_build_object('id',r.id);
  end if;
 elsif op in ('approve','reject') then
  select a.* into r from ops_workflow.expenses a join ops_workflow.current_jobs j on j.employee=a.employee
  where a.id=(args->>'id')::uuid and j.manager=me.employee and j.employer=me.employer and j.status='active'
   and j.branch=a.branch and j.division=a.division and public.in_division(j.division)
   and a.requested_by<>u and a.status='waiting' for update of a;
  if not found or coalesce(length(trim(args->>'note')),0) not between 3 and 300 then raise exception 'FORBIDDEN';end if;
  update ops_workflow.expenses set status=(case when op='approve' then 'approved' else 'rejected' end)::public.staff_approval_status,
   approved_by=u,decided_at=clock_timestamp(),decision_note=trim(args->>'note') where id=r.id;
 else raise exception 'INVALID_ACTION';end if;
 perform public.write_audit('hr.expense.'||op,'expenses',r.id::text,'{}');
 return jsonb_build_object('id',r.id);
end $$;
revoke all on function public.hr_expense(text,jsonb) from public,anon,service_role;
grant execute on function public.hr_expense(text,jsonb) to authenticated;

-- Fail closed if a different payroll revision has been deployed.
do $$ begin
 if (select md5(prosrc) from pg_proc where oid='public.hr_v3_pay(text,jsonb)'::regprocedure)
 is distinct from '7fa05d7895918fdd93e339d8a5b344d8' then raise exception 'CHECK_PAYROLL_REVISION';end if;
end $$;
create or replace function public.hr_v3_pay(action_name text default 'home',payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 expense_ids uuid[]; reimbursement bigint;
 u uuid:=auth.uid(); em uuid; br uuid; dv uuid; caps text[]; act text:=action_name; kind_name text:=payload->>'kind';
 cfg ops_workflow.pay_config; pol ops_workflow.pay_config; b ops_workflow.pay_batches; e ops_workflow.employees;
 s ops_workflow.hr_sheets; l ops_workflow.pay_register; rec ops_workflow.pay_receipts;
 f jsonb:=payload->'fields'; k text; data jsonb; grp text:=trim(payload->>'group'); start_d date; end_d date;
 v_id uuid; amount bigint; ref text; item record; ok boolean; acct public.ledger_accounts; role_needed text;
begin
 if u is null or not coalesce(public.is_staff() and ops_workflow.active_staff(u),false)
 or auth.jwt()->>'aal' is distinct from 'aal2' or not exists(select from auth.sessions where user_id=u and id::text=auth.jwt()->>'session_id' and (not_after is null or not_after>now()))
 then raise exception 'FORBIDDEN';end if;
 if act='home' then
   return jsonb_build_object('scopes',coalesce((select jsonb_agg(to_jsonb(x)) from (
    select a.employer,a.branch,a.division,le.legal_name||' / '||p.name||' / '||d.name label,array_agg(capability) roles
    from ops_workflow.pay_access a join public.legal_entities le on le.id=a.employer join public.branches p on p.id=a.branch
    join public.divisions d on d.id=a.division where a.actor=u and le.status='active' and public.in_division(a.division)
    group by a.employer,a.branch,a.division,le.legal_name,p.name,d.name)x),'[]'),
    'slips',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'code',m.code,'employer',le.legal_name,'from',h.first_day,'until',h.last_day,
    'gross',x.gross,'deductions',x.deductions,'net',x.net,'currency',x.snapshot->>'currency','base',x.snapshot->'base',
    'allowance',x.snapshot->'allowance','overtime',x.snapshot->'overtime','inputs',(x.snapshot->'inputs')-array['split','reason','project','prior_line','employer_cost','mode'],
    'paid',x.paid,'payment_date',x.last_payment,'status',x.payout) order by h.last_day desc)
    from ops_workflow.pay_register x join ops_workflow.employees m on m.id=x.employee join ops_workflow.pay_batches h on h.id=x.batch
    join public.legal_entities le on le.id=m.employer where m.login=u and h.status in ('approved','posted')),'[]'));
 end if;
 perform public.require_step_up();
 em:=(payload->>'employer')::uuid;br:=(payload->>'branch')::uuid;dv:=(payload->>'division')::uuid;
 select array_agg(capability) into caps from ops_workflow.pay_access where actor=u and employer=em and branch=br and division=dv;
 if caps is null or public.in_division(dv) is not true or not exists(select from public.legal_entities where id=em and status='active') then raise exception 'FORBIDDEN';end if;
 if act='desk' then
   return jsonb_build_object(
    'batches',coalesce((select jsonb_agg(to_jsonb(h) order by last_day desc) from ops_workflow.pay_summary h where employer=em and branch=br and division=dv
      and (caps&&array['prepare','approve'] or (caps&&array['finance','reconcile'] and status in ('approved','posted')))),'[]'),
    'configs',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,'effective',c.effective,'group',c.pay_group,'code',m.code,'approved',c.reviewer is not null,'mine',c.creator=u) order by c.created_at desc)
      from ops_workflow.pay_config c left join ops_workflow.employees m on m.id=c.employee where c.employer=em and c.branch=br and c.division=dv
      and (case when c.kind in ('policy','terms') then caps&&array['prepare','approve'] else c.kind=any(caps) end)),'[]'),
    'accounts',case when caps&&array['prepare','approve'] then coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',code,'kind',kind,'currency',currency,'centre',public.cc_of_account_code(code)) order by code)
     from public.ledger_accounts where org_id is null and (kind in ('asset','liability') or (kind='expense' and public.cc_of_account_code(code) is not null))),'[]') else '[]'::jsonb end,
    'issues',case when caps&&array['approve','prepare','finance'] then coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from ops_workflow.pay_issues i
     where i.employer=em and i.branch=br and i.division=dv and ('approve'=any(caps) or 'prepare'=any(caps) or i.kind='ledger mismatch')),'[]') else '[]'::jsonb end);
 end if;
 if act in ('config','accept','inspect') then
   if act<>'config' then
    select * into cfg from ops_workflow.pay_config where id=(payload->>'id')::uuid and employer=em and branch=br and division=dv for update;
    if cfg.id is null then raise exception 'FORBIDDEN';end if;
    kind_name:=cfg.kind;f:=cfg.fields;
   end if;
   if kind_name is null or kind_name not in ('policy','terms','bank','documents') then raise exception 'INVALID_KIND';end if;
   role_needed:=case when kind_name in ('bank','documents') then kind_name when act='config' then 'prepare' else 'approve' end;
   if not (role_needed=any(caps) or (act='inspect' and kind_name in ('terms','policy') and 'prepare'=any(caps))) then raise exception 'FORBIDDEN';end if;
   if act='inspect' then
     perform public.write_audit('hr.restricted.read','pay_config',cfg.id::text,jsonb_build_object('kind',kind_name));
     return jsonb_build_object('fields',f,'reason',cfg.reason);
   end if;
   if jsonb_typeof(f) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
   if kind_name='policy' then
     if coalesce(f->>'currency','') not in ('USD','CNY') or coalesce(length(trim(f->>'jurisdiction')),0)<2 or ops_workflow.pay_amount(f,'period_minutes') not between 1 and 89280
     or f->>'basis' is distinct from 'scheduled_minutes' then raise exception 'INVALID_POLICY';end if;
     foreach k in array array['warehousing','shipping','dropshipping','payable','deductions','advances','employer','cash'] loop
       select * into acct from public.ledger_accounts where id=(f->'accounts'->>k)::uuid and org_id is null and currency=f->>'currency';
       if acct.id is null or acct.kind<>(case when k in ('cash','advances') then 'asset' when k in ('payable','deductions','employer') then 'liability' else 'expense' end)
       or public.cc_of_account_code(acct.code) is distinct from (case when acct.kind='expense' then k end) then raise exception 'INVALID_MAPPING: %',k;end if;
     end loop;
     if (select count(distinct value::uuid) from jsonb_each_text(f->'accounts'))<>8 or (select count(*) from jsonb_each_text(f->'accounts'))<>8 then raise exception 'INVALID_MAPPING';end if;
   elsif kind_name='terms' then
     if coalesce(f->>'currency','') not in ('USD','CNY') or ops_workflow.pay_amount(f,'base')<1 or not f?'overtime_hour' then raise exception 'INVALID_TERMS';end if;
     perform ops_workflow.pay_amount(f,'allowance'),ops_workflow.pay_amount(f,'overtime_hour');
   elsif kind_name='bank' then
     if length(trim(coalesce(f->>'account',''))) not between 4 and 128 or nullif(trim(f->>'bank'),'') is null then raise exception 'INVALID_BANK';end if;
   else
     if f->>'mime' is distinct from 'application/pdf' or coalesce(f->>'content','') not like 'JVBERi%' or length(decode(f->>'content','base64'))>524288 then raise exception 'INVALID_DOCUMENT';end if;
   end if;
   if act='config' then
     if kind_name<>'policy' then
      select m.* into e from ops_workflow.employees m join ops_workflow.current_jobs j on j.employee=m.id where m.employer=em and m.code=payload->>'code' and j.branch=br and j.division=dv;
      if e.id is null then raise exception 'FORBIDDEN';end if;
     end if;
     insert into ops_workflow.pay_config(employer,branch,division,employee,kind,effective,pay_group,fields,reason,creator)
     values(em,br,dv,e.id,kind_name,(payload->>'effective')::date,grp,f,payload->>'reason',u) returning id into v_id;
   else
     if cfg.creator=u or exists(select from ops_workflow.employees where id=cfg.employee and login=u) then raise exception 'INDEPENDENT_REVIEW';end if;
     if cfg.reviewer is not null then return jsonb_build_object('id',cfg.id);end if;
     update ops_workflow.pay_config set reviewer=u,approved_at=now() where id=cfg.id returning id into v_id;
     if kind_name='terms' and exists(select from ops_workflow.pay_config c where c.employee=cfg.employee and c.kind='terms' and c.reviewer is not null and c.fields<>f)
       then perform ops_workflow.pay_issue(em,br,dv,v_id::text,'pay change','review');end if;
   end if;
   perform public.write_audit('hr.'||act||'.'||kind_name,'pay_config',v_id::text,'{}');
   return jsonb_build_object('id',v_id);
 end if;
 if act='batch' then
   if not 'prepare'=any(caps) then raise exception 'FORBIDDEN';end if;
   start_d:=(payload->>'from')::date;end_d:=(payload->>'until')::date;
   perform 1 from public.legal_entities where id=em for update;
   if exists(select from ops_workflow.pay_config where employer=em and branch=br and division=dv and pay_group=grp and kind='policy' and effective>start_d and effective<=end_d and reviewer is not null) then raise exception 'SPLIT_PERIOD_AT_POLICY';end if;
   select * into pol from ops_workflow.pay_config where employer=em and branch=br and division=dv and pay_group=grp and kind='policy' and effective<=start_d and reviewer is not null order by effective desc limit 1;
   if pol.id is null then raise exception 'NO_APPROVED_POLICY';end if;
   select * into b from ops_workflow.pay_batches where employer=em and branch=br and division=dv and pay_group=grp and first_day<=end_d and last_day>=start_d;
   if found then
    if b.first_day=start_d and b.last_day=end_d then return jsonb_build_object('id',b.id);end if;
    raise exception 'OVERLAP';
   end if;
   insert into ops_workflow.pay_batches(policy,employer,branch,division,pay_group,first_day,last_day,creator) values(pol.id,em,br,dv,grp,start_d,end_d,u) returning id into v_id;
   perform public.write_audit('hr.batch','pay_batches',v_id::text,'{}');return jsonb_build_object('id',v_id);
 end if;
 if act='audit' then
   if not caps&&array['finance','approve','prepare'] then raise exception 'FORBIDDEN';end if;
   for item in select id from ops_workflow.pay_summary where employer=em and branch=br and division=dv and mismatch loop
    perform ops_workflow.pay_issue(em,br,dv,item.id::text,'ledger mismatch','critical');
   end loop;
   if caps&&array['approve','prepare'] then
    for item in select m.code,t.day,t.exception from ops_workflow.hr_daily t join ops_workflow.employees m on m.id=t.employee
     join ops_workflow.current_jobs j on j.employee=m.id where j.employer=em and j.branch=br and j.division=dv and t.exception is not null and t.exception<>'scheduled' loop
      perform ops_workflow.pay_issue(em,br,dv,item.code||'/'||item.day,item.exception,'review');
    end loop;
    for item in select m.code,dt.day from ops_workflow.hr_days dt join ops_workflow.employees m on m.id=dt.employee
     join ops_workflow.current_jobs j on j.employee=m.id where j.employer=em and j.branch=br and j.division=dv and exists(select from ops_workflow.hr_days x where x.employee=dt.employee and x.day<>dt.day and x.starts<dt.ends and x.ends>dt.starts) loop
     perform ops_workflow.pay_issue(em,br,dv,item.code||'/'||item.day,'overlapping shifts','critical');
    end loop;
    for item in select m.code from ops_workflow.employees m join ops_workflow.current_jobs j on j.employee=m.id where j.employer=em and j.branch=br and j.division=dv group by m.code having count(*)>1 loop
     perform ops_workflow.pay_issue(em,br,dv,item.code,'duplicate employee code','critical');
    end loop;
   end if;
   return jsonb_build_object('ok',true);
 end if;
 if act='resolve' then
   if not 'approve'=any(caps) or coalesce(length(trim(payload->>'note')),0)<3 then raise exception 'FORBIDDEN';end if;
   update ops_workflow.pay_issues set status='resolved',history=history||jsonb_build_array(jsonb_build_object('actor',u,'at',now(),'note',payload->>'note','status','resolved'))
   where id=(payload->>'id')::uuid and employer=em and branch=br and division=dv and status='open' returning id into v_id;
   if not found then raise exception 'NOT_FOUND';end if;
   return jsonb_build_object('id',v_id);
 end if;
 select * into b from ops_workflow.pay_batches where id=(payload->>'batch')::uuid and employer=em and branch=br and division=dv for update;
 if b.id is null then raise exception 'FORBIDDEN';end if;
 select * into strict pol from ops_workflow.pay_config where id=b.policy;
 if act='register' then
   if not caps&&array['prepare','approve'] then raise exception 'FORBIDDEN';end if;
   perform public.write_audit('hr.register.read','pay_batches',b.id::text,'{}');
   return jsonb_build_object('lines',coalesce((select jsonb_agg(jsonb_build_object('code',m.code,'line',x.id,'gross',x.gross,'net',x.net,'deductions',x.deductions,'paid',x.paid,'status',x.payout,'allocation',x.allocation,'calculation',x.snapshot-'attendance'))
    from ops_workflow.pay_register x join ops_workflow.employees m on m.id=x.employee where x.batch=b.id),'[]'));
 elsif act='export' then
   if b.status<>'posted' or not ('export'=any(caps) and 'bank'=any(caps)) then raise exception 'FORBIDDEN';end if;
   select jsonb_agg(jsonb_build_object('line',x.id,'name',m.full_name,'due',x.net-x.paid,'currency',pol.fields->>'currency','bank',a.fields))
   into data from ops_workflow.pay_register x join ops_workflow.employees m on m.id=x.employee
   left join lateral(select c.fields from ops_workflow.pay_config c where c.employee=x.employee and c.kind='bank' and c.reviewer is not null and c.branch=br and c.division=dv and c.effective<=current_date order by c.effective desc limit 1)a on true
   where x.batch=b.id and x.paid<x.net;
   if exists(select from jsonb_array_elements(data) x where x->'bank'='null'::jsonb) then raise exception 'MISSING_BANK';end if;
   perform public.write_audit('hr.payout.export','pay_batches',b.id::text,'{}');
   return jsonb_build_object('rows',coalesce(data,'[]'));
 elsif act='line' then
   if not 'prepare'=any(caps) or b.status<>'draft' or b.creator<>u then raise exception 'FORBIDDEN';end if;
   select * into e from ops_workflow.employees where employer=em and code=payload->>'code';
   select * into s from ops_workflow.hr_sheets where employee=e.id and day=b.first_day and until_day=b.last_day and reopened_by_review is null for update;
   if s.review is null or exists(select from ops_workflow.hr_reviews where employee=e.id and kind='reopen' and status='waiting' and day<=b.last_day and until_day>=b.first_day) then raise exception 'LOCK_REQUIRED';end if;
   perform 1 from ops_workflow.employees where id=e.id for update;
   select array_agg(a.id order by a.id),coalesce(sum(a.amount_minor),0)
   into expense_ids,reimbursement from ops_workflow.expenses a
   left join ops_workflow.expense_lines x on x.expense=a.id
   left join ops_workflow.pay_lines y on y.id=x.line
   where a.employee=e.id and a.status='approved' and a.day<=b.last_day
    and a.currency=pol.fields->>'currency' and a.branch=br and a.division=dv
    and (x.line is null or y.batch=b.id);
   if f?'reimbursement' and ops_workflow.pay_amount(f,'reimbursement')<>reimbursement then raise exception 'CLAIM_MISMATCH';end if;
   f:=f||jsonb_build_object('reimbursement',reimbursement);
   if exists(select from ops_workflow.pay_lines where batch=b.id and employee=e.id and snapshot->'inputs'=f) then return jsonb_build_object('id',b.id);end if;
   begin
    data:=ops_workflow.pay_calculate(b,e,s,f);
   exception when raise_exception then
    if sqlerrm<>'INVALID_ALLOCATION' then raise;end if;
    perform ops_workflow.pay_issue(em,br,dv,b.id||'/'||e.code,'incomplete allocation','critical');
    return jsonb_build_object('blocked','INVALID_ALLOCATION');
   end;
   insert into ops_workflow.pay_lines(batch,employee,sheet,snapshot,allocation,gross,deductions,net,created_by)
   values(b.id,e.id,s.review,data,data->'allocation',(data->>'gross')::bigint,(data->>'deductions')::bigint,(data->>'net')::bigint,u)
   on conflict(batch,employee) do update set snapshot=excluded.snapshot,allocation=excluded.allocation,gross=excluded.gross,deductions=excluded.deductions,net=excluded.net returning id into v_id;
   insert into ops_workflow.expense_lines(expense,line)
    select id,v_id from unnest(expense_ids) id on conflict(expense) do nothing;
   if exists(select from ops_workflow.expense_lines where expense=any(expense_ids) and line<>v_id) then raise exception 'CLAIM_CONFLICT';end if;
 elsif act='submit' then
   if not 'prepare'=any(caps) or b.creator<>u or b.status<>'draft' or not exists(select from ops_workflow.pay_lines where batch=b.id) then raise exception 'NOT_READY';end if;
   update ops_workflow.pay_batches set status='review',reviewed_at=now() where id=b.id;
 elsif act in ('approve','return') then
   if not 'approve'=any(caps) or b.creator=u or exists(select from ops_workflow.pay_lines x join ops_workflow.employees m on m.id=x.employee where x.batch=b.id and m.login=u) then raise exception 'INDEPENDENT_REVIEW';end if;
   if act='approve' and b.status in ('approved','posted') then return jsonb_build_object('id',b.id);end if;
   if b.status<>'review' then raise exception 'NOT_READY';end if;
   if act='return' then
     update ops_workflow.pay_batches set status='draft' where id=b.id;
   else
     if exists(select from ops_workflow.pay_config where employer=em and branch=br and division=dv and pay_group=b.pay_group and kind='policy' and effective>pol.effective and effective<=b.last_day and reviewer is not null) then raise exception 'STALE_POLICY';end if;
     for item in select * from ops_workflow.pay_lines where batch=b.id loop
       select * into strict e from ops_workflow.employees where id=item.employee;
       select * into strict s from ops_workflow.hr_sheets where review=item.sheet;
       if item.snapshot is distinct from ops_workflow.pay_calculate(b,e,s,item.snapshot->'inputs') then raise exception 'STALE_INPUTS';end if;
     end loop;
     update ops_workflow.pay_batches set status='approved',reviewer=u,approved_at=now() where id=b.id;
   end if;
 elsif act='post' then
   if not 'finance'=any(caps) then raise exception 'FORBIDDEN';end if;
   if b.journal is not null then
     perform ops_workflow.pay_issue(em,br,dv,b.id::text,'duplicate posting attempt','review');
     return jsonb_build_object('journal',b.journal);
   end if;
   v_id:=ops_workflow.pay_post(b);
   update ops_workflow.pay_batches set status='posted',journal=v_id where id=b.id;
   if exists(select from ops_workflow.pay_summary where id=b.id and mismatch) then raise exception 'LEDGER_MISMATCH';end if;
 elsif act='reconcile' then
   if not 'reconcile'=any(caps) or b.status<>'posted' or b.creator=u then raise exception 'FORBIDDEN';end if;
   select * into l from ops_workflow.pay_register where batch=b.id and id=(payload->>'line')::uuid;
   if l.id is null or exists(select from ops_workflow.employees where id=l.employee and login=u) then raise exception 'FORBIDDEN';end if;
   ref:=upper(trim(payload->>'reference'));amount:=ops_workflow.pay_amount(payload,'amount');ok:=(payload->>'confirmed')::boolean;
   select * into rec from ops_workflow.pay_receipts where external_ref=ref;
   if found then
     perform ops_workflow.pay_issue(em,br,dv,b.id::text,'duplicate payout attempt','critical');
     if (rec.line,rec.amount,rec.confirmed,rec.paid_on) is distinct from (l.id,amount,ok,(payload->>'date')::date) then return jsonb_build_object('blocked','REFERENCE_CONFLICT');end if;
     return jsonb_build_object('id',rec.id);
   end if;
   if amount<=0 or amount>l.net-l.paid then
     perform ops_workflow.pay_issue(em,br,dv,b.id::text,'excess payout attempt','critical');return jsonb_build_object('blocked','EXCESS_PAYMENT');
   end if;
   v_id:=gen_random_uuid();
   insert into ops_workflow.pay_receipts(id,line,external_ref,amount,confirmed,paid_on,actor,journal)
    values(v_id,l.id,ref,amount,ok,(payload->>'date')::date,u,case when ok then ops_workflow.pay_post(b,v_id,amount) end);
   if not ok then perform ops_workflow.pay_issue(em,br,dv,v_id::text,'payment failed','critical');end if;
   if exists(select from ops_workflow.pay_summary where id=b.id and mismatch) then raise exception 'LEDGER_MISMATCH';end if;
 else raise exception 'INVALID_ACTION';end if;
 perform public.write_audit('hr.pay.'||act,'pay_batches',b.id::text,jsonb_build_object('ref',v_id));
 return jsonb_build_object('id',b.id,'ref',v_id);
end $$;
