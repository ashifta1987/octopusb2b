-- Staging only. All fixture data is rolled back.
begin;
do $$
declare uid uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); j uuid; p uuid;
 ent uuid:=current_legal_entity_id(now()); m date:=date_trunc('month',now() at time zone 'UTC')::date;
 bank uuid:=(select id from ledger_accounts where code='cash:bank');
 equipment uuid:=(select id from ledger_accounts where code='fixed:equipment');
 lines jsonb:=jsonb_build_array(jsonb_build_object('account',equipment,'debit',10001),jsonb_build_object('account',bank,'credit',10001));
 b bigint; e bigint; r jsonb;
begin
 begin
 perform finance_controls('read');
 raise exception 'anonymous accepted';
 exception when others then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 insert into auth.users(id,email) values(uid,uid||'@example.invalid');
 insert into profiles(id,full_name,active) values(uid,'Temporary finance fixture',true) on conflict(id) do update set active=true;
 insert into auth.sessions(id,user_id) values(sid,uid);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',uid,'session_id',sid,'role','authenticated','aal','aal2')::text,true);
 begin
 perform finance_controls('read');
 raise exception 'non-admin accepted';
 exception when others then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 insert into user_roles(user_id,role_code) values(uid,'admin');
 r:=finance_controls('read');
 perform finance_controls('account',jsonb_build_object('code','fixture','name','Fixture','kind','asset','currency','USD','parent',equipment));
 perform finance_controls('budget',jsonb_build_object('account',(select id from ledger_accounts where code='exp:depreciation'),'month',m,'cents',5000));
 p:=open_accounting_period(ent,'Fixture',m,(m+interval '1 month - 1 day')::date);
 j:=office_post_manual_journal('Equipment fixture',lines);
 select id into strict b from ledger_entries where journal_id=j and account_id=bank;
 select id into strict e from ledger_entries where journal_id=j and account_id=equipment;
 perform finance_controls('activity',jsonb_build_object('journal',j,'activity','Investing'));
 begin
 perform finance_controls('match',jsonb_build_object('line',b,'date',current_date,'cents',10001,'reference','bad'));
 raise exception 'bad match accepted';
 exception when others then if sqlerrm<>'STATEMENT_MISMATCH' then raise; end if;end;
 perform finance_controls('match',jsonb_build_object('line',b,'date',current_date,'cents',-10001,'reference','fixture'));
 perform finance_controls('asset',jsonb_build_object('line',e,'month',m,'residual',0,'months',3,'name','Fixture'));
 perform finance_controls('depreciate',jsonb_build_object('line',e));
 if (select cents from finance_depreciation where asset=e) is distinct from 3333 then raise exception 'bad depreciation';end if;
 begin
 perform finance_controls('depreciate',jsonb_build_object('line',e));
 raise exception 'duplicate posted';
 exception when others then if sqlerrm<>'CHECK_DEPRECIATION_PERIOD' then raise;end if;end;
 perform close_accounting_period(p);
 begin
 perform office_post_manual_journal('Closed fixture',lines);
 raise exception 'closed posting accepted';
 exception when others then if sqlerrm not like 'PERIOD_CLOSED%' then raise;end if;end;
 perform reopen_accounting_period(p,'Staging verification');
 j:=office_post_manual_journal('Reverse fixture',lines);
 perform finance_controls('reverse',jsonb_build_object('journal',j,'reason','Fixture reversal'));
 if not exists(select from journals where reversal_of=j) then raise exception 'missing reversal';end if;
 r:=finance_controls('read');
 if r->'payables'='null'::jsonb or jsonb_array_length(r->'group_balances') is null then raise exception 'missing group or AP';end if;
 perform finance_controls('unmatch',jsonb_build_object('line',b,'reason','Fixture correction'));
 if exists(select from finance_matches where entry_id=b) then raise exception 'unmatch failed';end if;
 if jsonb_array_length(r->'assets') is null then raise exception 'asset missing';end if;
end $$;
select 'passed' as finance_staging;
rollback;
