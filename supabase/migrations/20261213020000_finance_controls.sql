-- Extend the existing ledger. No opening balances or historical classifications inferred.
alter table public.journals add column cash_activity text check(cash_activity in ('Operating','Investing','Financing','Transfer'));
grant select(cash_activity) on public.journals to authenticated;
alter table public.ledger_accounts add column parent_id uuid references public.ledger_accounts(id);
grant select(parent_id) on public.ledger_accounts to authenticated;
insert into public.ledger_accounts(code,name,kind,currency)
select code||case when cur='USD' then '' else ':cny' end,label,kind,cur
from (values
('equity:capital','Contributed capital','equity'),
('equity:opening','Prior retained earnings','equity'),
('cash:petty','Petty cash','asset'),
('fixed:equipment','Equipment','asset'),
('fixed:accumulated','Accumulated depreciation','asset'),
('exp:depreciation','Depreciation expense','expense'),
('rev:fx','Foreign exchange gains','revenue'),('exp:fx','Foreign exchange losses','expense'),
('exp:warehouse:salary','Warehouse payroll','expense'),
('exp:shipping:salary','Shipping payroll','expense'),
('exp:dropship:salary','Dropship payroll','expense'),
('payroll:payable','Net wages payable','liability'),
('payroll:deductions','Payroll deductions','liability'),
('payroll:employer','Employer contributions due','liability'),
('payroll:advances','Staff advances','asset')
) a(code,label,kind) cross join (values ('USD'),('CNY')) c(cur)
on conflict(code) do nothing;

create table public.finance_budget(
 entity uuid references public.legal_entities not null,
 account uuid references public.ledger_accounts not null,
 month date not null check(extract(day from month)=1),
 cents bigint not null check(cents>=0), primary key(entity,account,month));
create table public.finance_matches(
 entry_id bigint primary key references public.ledger_entries,
 account uuid not null references public.ledger_accounts,
 reference text not null check(length(reference) between 1 and 120),
 cleared date not null, cents bigint not null check(cents<>0),
 unique(account,reference));
create table public.finance_assets(
 entry_id bigint primary key references public.ledger_entries,
 name text not null check(length(name) between 1 and 100),
 start_month date not null check(extract(day from start_month)=1),
 months int not null check(months between 1 and 600),
 residual bigint not null check(residual>=0));
create table public.finance_depreciation(
 asset bigint references public.finance_assets, month date not null,
 journal uuid unique not null references public.journals,
 cents bigint not null check(cents>0), primary key(asset,month));
alter table public.finance_budget enable row level security;
alter table public.finance_matches enable row level security;
alter table public.finance_assets enable row level security;
alter table public.finance_depreciation enable row level security;
revoke all on public.finance_budget,public.finance_matches,public.finance_assets,public.finance_depreciation from public,anon,authenticated;

create or replace function public.finance_controls(op text, f jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 ent uuid:=public.current_legal_entity_id(now());
 today date:=(now() at time zone 'UTC')::date;
 m date:=date_trunc('month',today)::date;
 a public.ledger_accounts; l public.ledger_entries; asset public.finance_assets;
 j uuid; n int; amt bigint; suffix text; ap jsonb; result jsonb; parent uuid;
begin
 if (public.is_admin() and public.can('finance','approve') and auth.jwt()->>'aal'='aal2'
 and exists(select from auth.sessions where user_id=auth.uid() and id::text=auth.jwt()->>'session_id'
 and (not_after is null or not_after>now()))) is not true then raise exception 'FORBIDDEN'; end if;
 if op='read' then
 m:=coalesce((f->>'month')::date,m);
 if extract(day from m)<>1 then raise exception 'INVALID_MONTH'; end if;
 if to_regclass('public.supplier_invoices') is not null then
 execute $q$select coalesce(jsonb_agg(r),'[]') from (select number,currency,due_date,
 greatest($1-due_date,0) overdue_days,(total_cents-settled_cents)/100.0 outstanding
 from public.supplier_invoices where status in ('open','part_paid') order by due_date) r$q$ into ap using today;
 end if;
 select jsonb_build_object(
 'accounts',(select jsonb_agg(r) from (select x.id,x.code,x.name,x.kind,x.currency,p.code parent
 from public.ledger_accounts x left join public.ledger_accounts p on x.parent_id=p.id where x.org_id is null order by x.kind,x.code) r),
 'journals',(select jsonb_agg(r) from (select x.id,x.number,x.memo,x.cash_activity,x.ref_type,
 exists(select from public.ledger_entries e join public.ledger_accounts k on e.account_id=k.id where e.journal_id=x.id and k.code like 'cash:%') cash
 from public.journals x where x.legal_entity_id=ent and x.created_at>=m::timestamp at time zone 'UTC' and x.created_at<(m+interval '1 month') at time zone 'UTC'
 order by x.created_at desc) r),
 'entries',(select jsonb_agg(r) from (select e.id::text line,x.number,k.code,k.currency,(e.debit_cents-e.credit_cents)/100.0 amount,
 z.reference,z.cleared from public.ledger_entries e join public.journals x on e.journal_id=x.id join public.ledger_accounts k on k.id=e.account_id
 left join public.finance_matches z on z.entry_id=e.id where x.legal_entity_id=ent and (k.code like 'cash:%' or k.code in ('fixed:equipment','fixed:equipment:cny'))
 and e.created_at>=m::timestamp at time zone 'UTC' and e.created_at<(m+interval '1 month') at time zone 'UTC' order by e.id desc) r),
 'assets',(select jsonb_agg(r) from (select b.entry_id::text line,b.name,k.currency,b.start_month,b.months,e.debit_cents/100.0 cost,b.residual/100.0 residual,
 (e.debit_cents-coalesce((select sum(d.cents) from public.finance_depreciation d where d.asset=b.entry_id),0))/100.0 book_value
 from public.finance_assets b join public.ledger_entries e on e.id=b.entry_id join public.ledger_accounts k on k.id=e.account_id join public.journals x on x.id=e.journal_id where x.legal_entity_id=ent) r),
 'budget',(select jsonb_agg(r) from (select k.code,k.currency,b.cents/100.0 budget,
 coalesce(sum((e.credit_cents-e.debit_cents)*case k.kind when 'expense' then -1 else 1 end),0)/100.0 actual
 from public.ledger_accounts k left join public.finance_budget b on b.account=k.id and b.entity=ent and b.month=m
 left join (select y.* from public.ledger_entries y join public.journals x on x.id=y.journal_id where x.legal_entity_id=ent and y.created_at>=m::timestamp at time zone 'UTC' and y.created_at<(m+interval '1 month') at time zone 'UTC') e on e.account_id=k.id
 where k.kind in ('revenue','expense') group by k.id,b.cents having b.cents is not null or count(e.id)>0 order by k.code) r),
 'profit',(select jsonb_agg(r) from (select le.code company,v.code division,e.cost_centre,e.currency,
 sum(e.credit_cents-e.debit_cents)/100.0 profit from public.ledger_entries e join public.journals x on x.id=e.journal_id
 join public.ledger_accounts k on k.id=e.account_id left join public.divisions v on e.division_id=v.id left join public.legal_entities le on le.id=x.legal_entity_id
 where k.kind in ('expense','revenue') and e.created_at>=m::timestamp at time zone 'UTC' and e.created_at<(m+interval '1 month') at time zone 'UTC'
 group by le.code,v.code,e.cost_centre,e.currency) r),
 'payables',ap,
 'receivables',(select jsonb_agg(r) from (select o.code,o.currency,o.balance_due_at::date due_date,
 case when o.balance_due_at is not null then greatest(today-o.balance_due_at::date,0) end overdue_days,(o.total_cents-o.paid_cents)/100.0 outstanding
 from public.orders o where o.total_cents>o.paid_cents and o.status::text not in ('cancelled','void','refunded') and not o.is_seed order by o.balance_due_at) r)
 ) into result;
 return result;
 end if;
 if op='account' then
 parent:=nullif(f->>'parent','')::uuid;
 if (f->>'code' ~ '^[a-z][a-z0-9_]{0,24}$' and length(trim(f->>'name')) between 1 and 100) is not true then raise exception 'INVALID_ACCOUNT'; end if;
 if parent is not null and not exists(select from public.ledger_accounts where id=parent and kind=f->>'kind' and currency=f->>'currency' and org_id is null) then raise exception 'INVALID_PARENT'; end if;
 insert into public.ledger_accounts(code,name,kind,currency,parent_id) values ('custom:'||(f->>'code')||':'||lower(f->>'currency'),trim(f->>'name'),f->>'kind',f->>'currency',parent);
 elsif op='budget' then
 select * into strict a from public.ledger_accounts where id=(f->>'account')::uuid and kind in ('expense','revenue') and org_id is null;
 m:=(f->>'month')::date;
 perform public.assert_period_open(ent,m);
 insert into public.finance_budget values(ent,a.id,m,(f->>'cents')::bigint)
 on conflict(entity,account,month) do update set cents=excluded.cents;
 elsif op='reverse' then
 select id into strict j from public.journals where id=(f->>'journal')::uuid and legal_entity_id=ent and ref_type='manual_journal' for update;
 if exists(select from public.ledger_entries e where e.journal_id=j and (exists(select from public.finance_assets where entry_id=e.id) or exists(select from public.finance_matches where entry_id=e.id))) then raise exception 'LINKED_ENTRY';end if;
 perform public.reverse_journal(j,f->>'reason');
 elsif op='activity' then
 select id into strict j from public.journals where id=(f->>'journal')::uuid and legal_entity_id=ent for update;
 perform public.assert_period_open(ent,(select (created_at at time zone 'UTC')::date from public.journals where id=j));
 select sum(e.debit_cents-e.credit_cents) into amt from public.ledger_entries e join public.ledger_accounts k on e.account_id=k.id where e.journal_id=j and k.kind='asset' and k.code like 'cash:%';
 if amt is null or (amt=0) is distinct from (f->>'activity'='Transfer') then raise exception 'INVALID_CASH_ACTIVITY'; end if;
 update public.journals set cash_activity=f->>'activity' where id=j;
 elsif op in ('match','asset','depreciate') then
 select e.* into strict l from public.ledger_entries e join public.journals x on e.journal_id=x.id where e.id=(f->>'line')::bigint and x.legal_entity_id=ent for update of x;
 select * into strict a from public.ledger_accounts where id=l.account_id;
 if op='match' then
 if a.code not like 'cash:%' or l.debit_cents-l.credit_cents<>(f->>'cents')::bigint or (f->>'date')::date>today then raise exception 'STATEMENT_MISMATCH'; end if;
 insert into public.finance_matches values(l.id,a.id,trim(f->>'reference'),(f->>'date')::date,(f->>'cents')::bigint);
 elsif op='asset' then
 if a.code not in ('fixed:equipment','fixed:equipment:cny') or l.debit_cents-(f->>'residual')::bigint<(f->>'months')::int or (f->>'month')::date<date_trunc('month',l.created_at at time zone 'UTC')::date
 or exists(select from public.journals where reversal_of=l.journal_id or (id=l.journal_id and reversal_of is not null)) then raise exception 'INVALID_ASSET';end if;
 insert into public.finance_assets values(l.id,trim(f->>'name'),(f->>'month')::date,(f->>'months')::int,(f->>'residual')::bigint);
 else
 select * into strict asset from public.finance_assets where entry_id=l.id for update;
 n:=(extract(year from m)-extract(year from asset.start_month))*12+extract(month from m)-extract(month from asset.start_month)+1;
 if n not between 1 and asset.months or n<>(select count(*)+1 from public.finance_depreciation dep where dep.asset=l.id) then raise exception 'CHECK_DEPRECIATION_PERIOD'; end if;
 amt:=floor((l.debit_cents-asset.residual)::numeric*n/asset.months)-floor((l.debit_cents-asset.residual)::numeric*(n-1)/asset.months);
 suffix:=case when a.currency='USD' then '' else ':cny' end;
 j:=public.post_journal('Depreciation · '||asset.name,jsonb_build_array(
 jsonb_build_object('account',(select id from public.ledger_accounts where code='exp:depreciation'||suffix),'debit',amt),
 jsonb_build_object('account',(select id from public.ledger_accounts where code='fixed:accumulated'||suffix),'credit',amt)),
 'depreciation:'||l.id||':'||m,'manual','depreciation',null);
 insert into public.finance_depreciation values(l.id,m,j,amt);
 end if;
 else raise exception 'UNKNOWN_ACTION'; end if;
 perform public.audit('finance.'||op,null,'finance','controls',ent::text,null,f);
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.finance_controls(text,jsonb) from public,anon;
grant execute on function public.finance_controls(text,jsonb) to authenticated;
-- Restrict reversal to the checked manual-journal workflow.
revoke execute on function public.reverse_journal(uuid,text) from authenticated;
