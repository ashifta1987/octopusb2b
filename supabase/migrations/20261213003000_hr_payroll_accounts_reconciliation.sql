-- Additive only. No defaults for employer policy, accounts, payroll authority or banking.
create table ops_workflow.pay_access(
 actor uuid references public.profiles,employer uuid references public.legal_entities,
 branch uuid references public.branches,division uuid references public.divisions,
 capability text check(capability in ('prepare','approve','finance','reconcile','bank','documents','export')),
 approval_ref text not null check(length(trim(approval_ref))>=3),
 primary key(actor,employer,branch,division,capability)
);
create table ops_workflow.pay_config(
 id uuid primary key default gen_random_uuid(),employer uuid not null references public.legal_entities,
 branch uuid not null references public.branches,division uuid not null references public.divisions,
 employee uuid,kind text not null check(kind in ('policy','terms','bank','documents')),
 effective date not null,pay_group text not null check(length(trim(pay_group)) between 1 and 60),
 fields jsonb not null,reason text not null check(length(trim(reason)) between 3 and 300),
 creator uuid not null references public.profiles,created_at timestamptz not null default now(),
 reviewer uuid references public.profiles,approved_at timestamptz,
 foreign key(employee,employer) references ops_workflow.employees(id,employer),
 check((kind='policy')=(employee is null)),check(reviewer<>creator),
 check((reviewer is null)=(approved_at is null))
);
create unique index pay_policy_version on ops_workflow.pay_config(employer,branch,division,pay_group,effective)
 where kind='policy' and reviewer is not null;
create unique index pay_employee_version on ops_workflow.pay_config(employee,kind,effective)
 where kind in ('terms','bank') and reviewer is not null;
create table ops_workflow.pay_batches(
 id uuid primary key default gen_random_uuid(),policy uuid not null references ops_workflow.pay_config,
 employer uuid not null references public.legal_entities,branch uuid not null references public.branches,
 division uuid not null references public.divisions,pay_group text not null,
 first_day date not null,last_day date not null check(last_day>=first_day and last_day-first_day<=61),
 status text not null default 'draft' check(status in ('draft','review','approved','posted')),
 creator uuid not null references public.profiles,reviewed_at timestamptz,reviewer uuid references public.profiles,approved_at timestamptz,
 journal uuid unique references public.journals,check(reviewer<>creator),
 unique(employer,branch,division,pay_group,first_day,last_day)
);
create table ops_workflow.pay_lines(
 id uuid primary key default gen_random_uuid(),batch uuid not null references ops_workflow.pay_batches,
 employee uuid not null references ops_workflow.employees,sheet uuid unique not null references ops_workflow.hr_sheets,
 snapshot jsonb not null,allocation jsonb not null,
 gross bigint not null check(gross>=0),deductions bigint not null check(deductions>=0),net bigint not null check(net>0),
 created_by uuid not null references public.profiles,unique(batch,employee)
);
create table ops_workflow.pay_receipts(
 id uuid primary key default gen_random_uuid(),line uuid not null references ops_workflow.pay_lines,
 external_ref text not null unique check(length(trim(external_ref)) between 4 and 120),
 amount bigint not null check(amount>0),confirmed boolean not null,paid_on date not null check(paid_on<=current_date),
 actor uuid not null references public.profiles,recorded_at timestamptz not null default now(),journal uuid unique references public.journals,
 check(confirmed=(journal is not null))
);
create table ops_workflow.pay_issues(
 id uuid primary key default gen_random_uuid(),employer uuid not null,branch uuid not null,division uuid not null,
 source text not null,kind text not null,severity text not null,owner_id uuid not null references public.profiles,
 status text not null default 'open',history jsonb not null default '[]',
 unique(employer,branch,division,source,kind)
);
do $private$
declare t text;
begin
 foreach t in array array['pay_access','pay_config','pay_batches','pay_lines','pay_receipts','pay_issues'] loop
   execute format('alter table ops_workflow.%I enable row level security',t);
   execute format('revoke all on ops_workflow.%I from public,anon,authenticated,service_role',t);
 end loop;
end $private$;
create trigger pay_receipt_fixed before update or delete on ops_workflow.pay_receipts for each row execute function ops_workflow.hr_immutable();
create function ops_workflow.pay_sheet_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from ops_workflow.pay_lines where sheet=old.review) then raise exception 'PAYROLL_SNAPSHOT: use a subsequent approved adjustment';end if;
 return new;
end $$;
create trigger pay_sheet_guard before update on ops_workflow.hr_sheets for each row execute function ops_workflow.pay_sheet_guard();

-- Set the existing division before trg_set_division. No changes to post_journal.
create function ops_workflow.pay_division() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.ref_type='hr_pay_batch' then
   select division into strict new.division_id from ops_workflow.pay_batches where id=new.ref_id;
 end if;
 return new;
end $$;
create trigger hr_batch_dimension before insert on public.journals for each row when (new.ref_type='hr_pay_batch') execute function ops_workflow.pay_division();

create function ops_workflow.pay_amount(j jsonb,k text) returns bigint language plpgsql immutable set search_path='' as $$
begin
 if not j?k then return 0;end if;
 if coalesce(j->>k,'') !~ '^[0-9]{1,12}$' then raise exception 'INVALID_AMOUNT';end if;
 return (j->>k)::bigint;
end $$;
create function ops_workflow.pay_issue(e uuid,b uuid,d uuid,s text,k text,sev text) returns void language sql security definer set search_path='' as $$
 insert into ops_workflow.pay_issues(employer,branch,division,source,kind,severity,owner_id,history)
 values(e,b,d,s,k,sev,auth.uid(),jsonb_build_array(jsonb_build_object('at',clock_timestamp(),'actor',auth.uid(),'status','open')))
 on conflict(employer,branch,division,source,kind) do update set status='open',
 history=pay_issues.history||excluded.history where pay_issues.status='resolved';
$$;
create view ops_workflow.pay_register with(security_invoker=true) as
 select l.*,coalesce(p.paid,0)::bigint paid,p.last_payment,p.failed,
 case when p.paid=l.net then 'paid' when p.paid>0 then 'partial' when p.failed>0 then 'failed' else 'unpaid' end payout
 from ops_workflow.pay_lines l cross join lateral(
 select sum(amount) filter(where confirmed) paid,max(paid_on) filter(where confirmed) last_payment,
 count(*) filter(where not confirmed) failed from ops_workflow.pay_receipts where line=l.id)p;
revoke all on ops_workflow.pay_register from public,anon,authenticated,service_role;

create function ops_workflow.pay_calculate(b ops_workflow.pay_batches,e ops_workflow.employees,s ops_workflow.hr_sheets,v jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 pol jsonb; t ops_workflow.pay_config; j ops_workflow.jobs; r jsonb; dt date; rate numeric;
 base numeric:=0;allowance numeric:=0;ot numeric:=0;worked int:=0;unpaid int:=0;std int;
 gross bigint;ded bigint;net bigint;cost bigint;split jsonb;parts jsonb:='{}';history jsonb:='[]';
 mode text; total numeric; n numeric:=0; prev bigint:=0; amount bigint;k text;adjust bigint:=0;
begin
 select fields into strict pol from ops_workflow.pay_config where id=b.policy and reviewer is not null;
 std:=ops_workflow.pay_amount(pol,'period_minutes');
 if std<1 or jsonb_typeof(v) is distinct from 'object' or
 v-array['incentive','reimbursement','deduction','advance','recovery','employer_cost','final_settlement','adjust_plus','adjust_minus','prior_line','reason','mode','split','project']<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 if s.day<>b.first_day or s.until_day<>b.last_day or s.reopened_by_review is not null or s.employee<>e.id then raise exception 'LOCK_REQUIRED';end if;
 for r in select value from jsonb_array_elements(s.snapshot) loop
  dt:=(r->>'day')::date;
  select * into j from ops_workflow.jobs where employee=e.id and effective<=dt order by effective desc limit 1;
  if j.employee is null or j.branch<>b.branch or j.division<>b.division or j.status<>'active' then raise exception 'SPLIT_PERIOD_AT_TRANSFER';end if;
  select * into t from ops_workflow.pay_config where employee=e.id and kind='terms' and reviewer is not null and effective<=dt order by effective desc limit 1;
  if t.id is null or t.pay_group<>b.pay_group or t.branch<>b.branch or t.division<>b.division or t.fields->>'currency' is distinct from pol->>'currency' then raise exception 'APPROVED_TERMS_REQUIRED';end if;
  history:=history||jsonb_build_array(jsonb_build_object('day',dt,'terms',t.id,'rate',t.fields,'assignment',j.effective,'centre',j.centre));
  if r->>'kind'='work' then
    if r->>'absence'='unpaid' then unpaid:=unpaid+(r->>'scheduled')::int;continue; end if;
    rate:=(r->>'scheduled')::numeric/std;
    base:=base+ops_workflow.pay_amount(t.fields,'base')*rate;
    allowance:=allowance+ops_workflow.pay_amount(t.fields,'allowance')*rate;
    ot:=ot+(r->>'overtime')::numeric*ops_workflow.pay_amount(t.fields,'overtime_hour')/60;
    worked:=worked+coalesce((r->>'worked')::int,0);
  end if;
 end loop;
 if (select count(distinct x->>'centre') from jsonb_array_elements(history) x)>1 and not v?'split' then raise exception 'INVALID_ALLOCATION';end if;
 if jsonb_array_length(history)<>b.last_day-b.first_day+1 then raise exception 'INCOMPLETE_SHEET';end if;
 if ops_workflow.pay_amount(v,'adjust_plus')+ops_workflow.pay_amount(v,'adjust_minus')>0 then
   if length(trim(coalesce(v->>'reason','')))<3 or not exists(select from ops_workflow.pay_lines l join ops_workflow.pay_batches h on h.id=l.batch where l.employee=e.id and l.id=(v->>'prior_line')::uuid and h.status='posted' and h.last_day<b.first_day and h.employer=b.employer)
   then raise exception 'PRIOR_LINE_REQUIRED';end if;
 end if;
 gross:=round(base)+round(allowance)+round(ot)+ops_workflow.pay_amount(v,'incentive')+ops_workflow.pay_amount(v,'final_settlement')+ops_workflow.pay_amount(v,'adjust_plus');
 ded:=ops_workflow.pay_amount(v,'deduction')+ops_workflow.pay_amount(v,'recovery')+ops_workflow.pay_amount(v,'adjust_minus');
 net:=gross+ops_workflow.pay_amount(v,'reimbursement')+ops_workflow.pay_amount(v,'advance')-ded;
 if net<=0 then raise exception 'NONPOSITIVE_NET';end if;
 cost:=gross+ops_workflow.pay_amount(v,'reimbursement')+ops_workflow.pay_amount(v,'employer_cost');
 mode:=coalesce(v->>'mode','percent');
 split:=coalesce(v->'split',jsonb_build_object(j.centre,10000));
 if jsonb_typeof(split)<>'object' or mode not in ('percent','time','project') or (mode='project' and nullif(trim(v->>'project'),'') is null) then raise exception 'INVALID_ALLOCATION';end if;
 select sum(ops_workflow.pay_amount(split,key)) into total from jsonb_object_keys(split) key;
 if total is null or total<=0 or total<>(case when mode='time' then worked else 10000 end) then raise exception 'INVALID_ALLOCATION';end if;
 for k in select jsonb_object_keys(split) order by 1 loop
   if k not in ('shipping','warehousing','dropshipping') or ops_workflow.pay_amount(split,k)=0 then raise exception 'INVALID_ALLOCATION';end if;
   n:=n+ops_workflow.pay_amount(split,k);
   amount:=round(cost*n/total)-prev;prev:=prev+amount;
   parts:=parts||jsonb_build_object(k,amount);
 end loop;
 return jsonb_build_object('terms',history,'base',round(base),'allowance',round(allowance),'overtime',round(ot),
 'unpaid_minutes',unpaid,'worked_minutes',worked,'inputs',v,'gross',gross,'deductions',ded,'net',net,'cost',cost,
 'allocation',parts,'sheet',s.review,'attendance',s.snapshot,'currency',pol->>'currency','policy',b.policy);
end $$;

create function ops_workflow.pay_post(b ops_workflow.pay_batches,receipt uuid default null,amount bigint default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare f jsonb; entries jsonb:='[]'; row_data record; post_id uuid; idem text;
begin
 select fields into strict f from ops_workflow.pay_config where id=b.policy and reviewer is not null;
 if receipt is null then
  if b.status<>'approved' then raise exception 'NOT_APPROVED';end if;
  idem:='hr-accrue:'||b.id;
  for row_data in
    with lines as (select net,snapshot->'inputs' v,allocation from ops_workflow.pay_lines where batch=b.id),
    amounts as (
      select x.key k,sum(x.value::bigint) dr,0 cr from lines cross join lateral jsonb_each_text(allocation) x group by x.key
      union all select 'payable',0,sum(net) from lines
      union all select 'deductions',0,sum(ops_workflow.pay_amount(v,'deduction')+ops_workflow.pay_amount(v,'adjust_minus')) from lines
      union all select 'employer',0,sum(ops_workflow.pay_amount(v,'employer_cost')) from lines
      union all select 'advances',sum(ops_workflow.pay_amount(v,'advance')),0 from lines
      union all select 'advances',0,sum(ops_workflow.pay_amount(v,'recovery')) from lines)
    select * from amounts where dr>0 or cr>0
  loop
    entries:=entries||jsonb_build_array(jsonb_build_object('account',f->'accounts'->>row_data.k,'debit',row_data.dr,'credit',row_data.cr));
  end loop;
 else
  if b.status<>'posted' or amount<=0 then raise exception 'NOT_POSTED'; end if;
  idem:='hr-confirm:'||receipt;
  entries:=jsonb_build_array(jsonb_build_object('account',f#>>'{accounts,payable}','debit',amount),
    jsonb_build_object('account',f#>>'{accounts,cash}','credit',amount));
 end if;
 post_id:=public.post_journal(case when receipt is null then 'Payroll accrual' else 'Payroll settlement' end,
  entries,idem,'payroll','hr_pay_batch',b.id);
 if not exists(select from public.journals where id=post_id and ref_id=b.id and division_id=b.division)
 or (select count(*) from public.ledger_entries where journal_id=post_id)<>jsonb_array_length(entries)
 or exists(select from public.ledger_entries where journal_id=post_id and (currency<>f->>'currency' or division_id is distinct from b.division))
 then raise exception 'POSTING_MISMATCH';end if;
 return post_id;
end $$;

create view ops_workflow.pay_summary with(security_invoker=true) as
select b.id,b.employer,b.division,b.branch,b.pay_group,b.first_day,b.last_day,b.status,b.journal,
 p.fields->>'currency' currency,reg.net,reg.paid,reg.net-reg.paid outstanding,reg.failures,
 alloc.totals,posted.totals ledger_totals,gl.payable,reg.gross,reg.deductions,
 (b.status='posted' and (gl.payable is distinct from reg.net-reg.paid or alloc.totals is distinct from posted.totals
 or reg.receipts_bad or reg.slip_bad or gl.unbalanced)) mismatch
from ops_workflow.pay_batches b join ops_workflow.pay_config p on p.id=b.policy
cross join lateral(select sum(net) net,sum(paid) paid,sum(failed) failures,sum(gross) gross,sum(deductions) deductions,
 bool_or(l.net<>(l.snapshot->>'net')::bigint or l.gross<>(l.snapshot->>'gross')::bigint or l.deductions<>(l.snapshot->>'deductions')::bigint) slip_bad,
 bool_or(exists(select from ops_workflow.pay_receipts r where r.line=l.id and r.confirmed and
   (select sum(debit_cents) from public.ledger_entries where journal_id=r.journal and account_id=(p.fields#>>'{accounts,payable}')::uuid) is distinct from r.amount::numeric)) receipts_bad
 from ops_workflow.pay_register l where l.batch=b.id) reg
cross join lateral(select jsonb_object_agg(k,v) totals from (select x.key k,sum(x.value::bigint) v from ops_workflow.pay_lines l cross join lateral jsonb_each_text(l.allocation) x where l.batch=b.id group by x.key having sum(x.value::bigint)>0) a) alloc
cross join lateral(select jsonb_object_agg(k,v) totals from (select cost_centre k,sum(debit_cents-credit_cents) v from public.ledger_entries where journal_id=b.journal and cost_centre is not null group by cost_centre) a) posted
cross join lateral(select sum(le.credit_cents-le.debit_cents) filter(where le.account_id=(p.fields#>>'{accounts,payable}')::uuid) payable,
 sum(le.credit_cents-le.debit_cents)<>0 unbalanced from public.journals h join public.ledger_entries le on le.journal_id=h.id where h.ref_type='hr_pay_batch' and h.ref_id=b.id) gl;
revoke all on ops_workflow.pay_summary from public,anon,authenticated,service_role;

create function public.hr_v3_pay(action_name text default 'home',payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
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
   on conflict(batch,employee) do update set snapshot=excluded.snapshot,allocation=excluded.allocation,gross=excluded.gross,deductions=excluded.deductions,net=excluded.net;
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

revoke all on function ops_workflow.pay_amount(jsonb,text),ops_workflow.pay_issue(uuid,uuid,uuid,text,text,text),ops_workflow.pay_calculate(ops_workflow.pay_batches,ops_workflow.employees,ops_workflow.hr_sheets,jsonb),ops_workflow.pay_post(ops_workflow.pay_batches,uuid,bigint),ops_workflow.pay_sheet_guard(),ops_workflow.pay_division() from public,anon,authenticated,service_role;
revoke all on function public.hr_v3_pay(text,jsonb) from public,anon;
grant execute on function public.hr_v3_pay(text,jsonb) to authenticated;
