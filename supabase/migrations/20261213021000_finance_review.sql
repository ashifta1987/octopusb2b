-- No satellite is enrolled here. A future satellite needs a scoped human identity.
create table public.finance_submitters(
 actor uuid references auth.users, entity uuid references public.legal_entities,
 primary key(actor,entity));
create table public.finance_requests(
 id uuid primary key default gen_random_uuid(),actor uuid not null references auth.users,
 entity uuid not null references public.legal_entities,reference text not null,memo text not null,
 lines jsonb not null,created_at timestamptz not null default now(),reviewer uuid references auth.users,
 reviewed_at timestamptz,decision text check(decision in ('approve','reject')), reason text,
 journal uuid unique references public.journals, unique(actor,entity,reference),check(actor<>reviewer));
create table public.finance_eliminations(
 dr bigint primary key references public.ledger_entries,cr bigint unique not null references public.ledger_entries,
 reason text not null,actor uuid not null references auth.users,created_at timestamptz default now());
create table public.finance_fx_runs(
 entity uuid references public.legal_entities,month date,account uuid references public.ledger_accounts,
 journal uuid unique not null references public.journals,rate_id uuid not null references public.fx_rates,
 delta bigint not null,primary key(entity,month,account));
alter table public.finance_submitters enable row level security;
alter table public.finance_requests enable row level security;
alter table public.finance_eliminations enable row level security;
alter table public.finance_fx_runs enable row level security;
revoke all on public.finance_submitters,public.finance_requests,public.finance_eliminations,public.finance_fx_runs from public,anon,authenticated;
insert into public.ledger_accounts(code,name,kind,currency) values
 ('fx:adjustment','Foreign currency valuation adjustment','asset','USD')
 on conflict(code) do nothing;

create function public.finance_owner() returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce(public.is_admin() and public.can('finance','approve') and auth.jwt()->>'aal'='aal2'
 and exists(select from auth.sessions where user_id=auth.uid() and id::text=auth.jwt()->>'session_id'
 and (not_after is null or not_after>now())),false)
$$;
revoke all on function public.finance_owner() from public,anon,authenticated;
alter function public.office_post_manual_journal(text,jsonb,text) rename to finance_post_checked;
revoke all on function public.finance_post_checked(text,jsonb,text) from public,anon,authenticated,service_role;
create function public.office_post_manual_journal(p_memo text,p_entries jsonb,p_ref text default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare div_id uuid; new_id uuid;
begin
 if not public.finance_owner() then raise exception 'FORBIDDEN';end if;
 select id into div_id from public.divisions where code=p_entries->0->>'division' and status='active';
 if div_id is null then raise exception 'DIVISION_REQUIRED';end if;
 new_id:=public.finance_post_checked(p_memo,p_entries,p_ref);
 update public.journals set division_id=div_id where id=new_id;
 update public.ledger_entries set division_id=div_id where journal_id=new_id;
 return new_id;
end $$;
revoke all on function public.office_post_manual_journal(text,jsonb,text) from public,anon,service_role;
grant execute on function public.office_post_manual_journal(text,jsonb,text) to authenticated;

create function public.finance_submit(p_reference text,p_memo text,p_lines jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare ent uuid:=public.current_legal_entity_id(now()); rid uuid;
begin
 if not exists(select from public.finance_submitters s join auth.sessions z on z.user_id=s.actor
 where s.actor=auth.uid() and s.entity=ent and z.id::text=auth.jwt()->>'session_id'
 and (z.not_after is null or z.not_after>now()) and auth.jwt()->>'aal'='aal2')
 or public.is_admin() is true then raise exception 'FORBIDDEN';end if;
 if (length(trim(p_reference)) between 1 and 100 and length(trim(p_memo)) between 1 and 300
 and jsonb_array_length(p_lines) between 2 and 40) is not true then raise exception 'BAD_REQUEST';end if;
 if not exists(select from public.divisions where code=p_lines->0->>'division' and status='active') then raise exception 'DIVISION_REQUIRED';end if;
 if exists(select from jsonb_array_elements(p_lines) x left join public.ledger_accounts a on a.id=(x->>'account')::uuid
 where a.id is null or a.org_id is not null or (x-'debit'-'credit'-'account'-'division')<>'{}'::jsonb
 or not ((coalesce((x->>'debit')::bigint,0)>0 and coalesce((x->>'credit')::bigint,0)=0)
 or (coalesce((x->>'credit')::bigint,0)>0 and coalesce((x->>'debit')::bigint,0)=0))) then raise exception 'BAD_LINE';end if;
 if exists(select from jsonb_array_elements(p_lines) x join public.ledger_accounts a on a.id=(x->>'account')::uuid
 group by a.currency having sum(coalesce((x->>'debit')::bigint,0)-coalesce((x->>'credit')::bigint,0))<>0) then raise exception 'LEDGER_UNBALANCED'; end if;
 insert into public.finance_requests(actor,entity,reference,memo,lines) values(auth.uid(),ent,trim(p_reference),trim(p_memo),p_lines)
 on conflict do nothing returning id into rid;
 if rid is null then select id into strict rid from public.finance_requests where actor=auth.uid() and entity=ent and reference=trim(p_reference) and memo=trim(p_memo) and lines=p_lines;end if;
 return rid;
end $$;
revoke all on function public.finance_submit(text,text,jsonb) from public,anon,service_role;
grant execute on function public.finance_submit(text,text,jsonb) to authenticated;

-- Current entity only. Revalue each CNY monetary position against its historical
-- USD equivalents and deduct every prior booked adjustment, including on settlement.
create function public.finance_exposure(ent uuid, cutoff timestamptz)
returns table(account uuid,code text,rate_id uuid,rate numeric,cny numeric,delta bigint)
language sql stable security definer set search_path=pg_catalog,public as $$
 with last_rate as (
 select id,rate from public.fx_rates where base='USD' and quote='CNY' and source='manual' and set_by is not null
 and effective_from<cutoff order by effective_from desc,id limit 1)
 select k.id,k.code,r.id,r.rate,sum(e.debit_cents-e.credit_cents),
 case when count(h.rate)=count(*) then
 (round(sum(e.debit_cents-e.credit_cents)/r.rate)-round(sum((e.debit_cents-e.credit_cents)/h.rate))
 -coalesce((select sum(b.delta) from public.finance_fx_runs b join public.journals v on v.id=b.journal
 where b.entity=ent and b.account=k.id and v.created_at<=cutoff),0))::bigint end
 from public.ledger_entries e join public.journals x on x.id=e.journal_id join public.ledger_accounts k on k.id=e.account_id
 left join last_rate r on true left join lateral (select t.rate from public.fx_rates t
 where t.base='USD' and t.quote='CNY' and t.source='manual' and t.set_by is not null and t.effective_from<=e.created_at order by t.effective_from desc,t.id limit 1) h on true
 where x.legal_entity_id=ent and e.currency='CNY' and k.kind in ('asset','liability')
 and k.code ~ '^(cash|ap|ar|receivable|payroll):' and e.created_at<cutoff group by k.id,r.id,r.rate
$$;
revoke all on function public.finance_exposure(uuid,timestamptz) from public,anon,authenticated;

create function public.finance_review(op text,f jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare ent uuid:=public.current_legal_entity_id(now()); m date:=(f->>'month')::date;
 first_at timestamptz:=m::timestamp at time zone 'UTC'; last_at timestamptz:=(m+interval '1 month') at time zone 'UTC';
 req public.finance_requests; j uuid; x record; res jsonb; n int:=0;
begin
 if not public.finance_owner() then raise exception 'FORBIDDEN';end if;
 if m is null or extract(day from m)<>1 then raise exception 'MONTH_REQUIRED';end if;
 if op='review' then
 select jsonb_build_object(
 'pending',(select jsonb_agg(q) from (select r.id,r.reference code,r.memo name,r.actor,r.created_at,r.lines->0->>'division' division,
 (select string_agg(a.code||' '||a.currency||' DR '||coalesce(z->>'debit','0')||' CR '||coalesce(z->>'credit','0'),', ')
 from jsonb_array_elements(r.lines) z join public.ledger_accounts a on a.id=(z->>'account')::uuid) lines_minor
 from public.finance_requests r where entity=ent and decision is null order by created_at)q),
 'exposure',(select jsonb_agg(q) from (select a.code,a.cny/100 cny,a.rate::text cny_per_usd,a.delta/100.0 adjustment_usd
 from public.finance_exposure(ent,least(last_at,now())) a)q),
 'lines',(select jsonb_agg(q) from (select e.id::text line,l.code company,k.code,k.kind,e.currency,
 (e.debit_cents-e.credit_cents)/100.0 amount,z.reason from public.ledger_entries e join public.ledger_accounts k on k.id=e.account_id
 join public.journals b on b.id=e.journal_id join public.legal_entities l on l.id=b.legal_entity_id
 left join public.finance_eliminations z on z.dr=e.id or z.cr=e.id
 where e.created_at>=first_at and e.created_at<last_at and k.code not like 'cash:%' order by e.id)q),
 'statement',(select jsonb_agg(q) from (select e.currency,k.kind,k.code,
 sum(e.debit_cents-e.credit_cents)/100.0 combined,
 coalesce(sum(e.credit_cents-e.debit_cents) filter(where z.dr is not null),0)/100.0 elimination,
 coalesce(sum(e.debit_cents-e.credit_cents) filter(where z.dr is null),0)/100.0 consolidated
 from public.ledger_entries e join public.ledger_accounts k on k.id=e.account_id
 left join public.finance_eliminations z on z.dr=e.id or z.cr=e.id
 where e.created_at<last_at group by e.currency,k.kind,k.code order by e.currency,k.kind,k.code)q)
 ) into res;
 return res;
 end if;
 if op in ('approve','reject') then
 select * into strict req from public.finance_requests where id=(f->>'request')::uuid and entity=ent and decision is null and actor<>auth.uid() for update;
 if op='approve' then
 if not exists(select from public.finance_submitters where actor=req.actor and entity=ent) then raise exception 'REVOKED';end if;
 j:=public.office_post_manual_journal(req.memo,req.lines,req.reference);
 elsif coalesce(length(trim(f->>'reason')),0)<5 then raise exception 'REASON_REQUIRED'; end if;
 update public.finance_requests set decision=op,reviewer=auth.uid(),reviewed_at=now(),reason=f->>'reason',journal=j where id=req.id;
 elsif op='eliminate' then
 if coalesce(length(trim(f->>'reason')),0)<5 then raise exception 'REASON_REQUIRED';end if;
 select a.id dr,b.id cr,u.legal_entity_id one_id,v.legal_entity_id two_id,a.created_at ad,b.created_at bd into strict x
 from public.ledger_entries a join public.journals u on u.id=a.journal_id join public.ledger_accounts ka on ka.id=a.account_id
 cross join public.ledger_entries b join public.journals v on v.id=b.journal_id join public.ledger_accounts kb on kb.id=b.account_id
 where a.id=(f->>'dr')::bigint and b.id=(f->>'cr')::bigint and u.legal_entity_id<>v.legal_entity_id
 and a.debit_cents=b.credit_cents and a.debit_cents>0 and a.currency=b.currency
 and a.created_at>=first_at and a.created_at<last_at and b.created_at>=first_at and b.created_at<last_at
 and ka.code not like 'cash:%' and kb.code not like 'cash:%'
 and ((ka.kind='asset' and kb.kind='liability') or (ka.kind='expense' and kb.kind='revenue'))
 and not exists(select from public.journals where reversal_of in (u.id,v.id)) for update of u,v;
 perform public.assert_period_open(x.one_id,(x.ad at time zone 'UTC')::date);
 perform public.assert_period_open(x.two_id,(x.bd at time zone 'UTC')::date);
 insert into public.finance_eliminations values(x.dr,x.cr,trim(f->>'reason'),auth.uid(),now());
 elsif op='revalue' then
 if now()<first_at or now()>=last_at or not exists(select from public.legal_entities where id=ent and default_currency='USD') then raise exception 'CURRENT_USD_PERIOD_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended(ent::text,2110));
 for x in select * from public.finance_exposure(ent,now()) loop
 if x.delta is null then raise exception 'APPROVED_RATE_REQUIRED';end if;
 if x.delta=0 then continue;end if;
 if exists(select from public.finance_fx_runs where entity=ent and month=m and account=x.account) then raise exception 'ALREADY_REVALUED';end if;
 j:=public.post_journal('FX remeasurement · '||x.code,jsonb_build_array(
 jsonb_build_object('account',(select id from public.ledger_accounts where code='fx:adjustment'),'debit',greatest(x.delta,0),'credit',greatest(-x.delta,0)),
 jsonb_build_object('account',(select id from public.ledger_accounts where code=case when x.delta>0 then 'rev:fx' else 'exp:fx' end),'debit',greatest(-x.delta,0),'credit',greatest(x.delta,0))),
 'fx:review:'||ent||':'||m||':'||x.account,'adjustment','fx_remeasurement',x.account);
 insert into public.finance_fx_runs values(ent,m,x.account,j,x.rate_id,x.delta);
 n:=n+1;
 end loop;
 if n=0 then raise exception 'NO_ADJUSTMENT';end if;
 else raise exception 'UNKNOWN_ACTION';end if;
 perform public.audit('finance.'||op,null,'finance','review',ent::text,null,f||jsonb_build_object('journal',j,'posted',n));
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.finance_review(text,jsonb) from public,anon,service_role;
grant execute on function public.finance_review(text,jsonb) to authenticated;

create function public.protect_eliminated_journal() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.reversal_of is not null and exists(select from public.ledger_entries e join public.finance_eliminations z
 on z.dr=e.id or z.cr=e.id where e.journal_id=new.reversal_of) then raise exception 'LINKED_ENTRY';end if;
 return new;
end $$;
revoke all on function public.protect_eliminated_journal() from public,anon,authenticated;
create trigger protect_eliminated before insert or update of reversal_of on public.journals
 for each row execute function public.protect_eliminated_journal();

-- Stamp child postings before their lines inherit the division.
create function public.finance_inherit_division() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.ref_type='journal_reversal' then
 select division_id into new.division_id from public.journals where id=new.ref_id;
 elsif new.ref_type='depreciation' and new.idempotency_key like 'depreciation:%' then
 select division_id into new.division_id from public.ledger_entries where id=split_part(new.idempotency_key,':',2)::bigint;
 end if;
 return new;
end $$;
revoke all on function public.finance_inherit_division() from public,anon,authenticated;
create trigger finance_inherit_division before insert on public.journals for each row execute function public.finance_inherit_division();
