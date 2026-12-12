-- Staging only. All fixture data is rolled back.
begin;
do $$
declare uid uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); j uuid; p uuid;
 ent uuid:=current_legal_entity_id(now()); m date:=date_trunc('month',now() at time zone 'UTC')::date;
 bank uuid:=(select id from ledger_accounts where code='cash:bank');
 equipment uuid:=(select id from ledger_accounts where code='fixed:equipment');
 lines jsonb:=jsonb_build_array(jsonb_build_object('division','SRC','account',equipment,'debit',10001),jsonb_build_object('account',bank,'credit',10001));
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
 declare
 maker uuid:=gen_random_uuid(); session2 uuid:=gen_random_uuid(); req_id uuid;
 owner_claims text:=current_setting('request.jwt.claims'); offset_j uuid; line2 bigint; another uuid;
 args jsonb:=jsonb_build_object('month',m);
 begin
 insert into auth.users(id,email) values(maker,maker||'@example.invalid');
 insert into auth.sessions(id,user_id) values(session2,maker);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',maker,'session_id',session2,'role','authenticated','aal','aal2')::text,true);
 begin perform finance_submit('fixture','Fixture',lines);raise exception 'unassigned submitter';exception when others then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 insert into finance_submitters values(maker,ent);
 req_id:=finance_submit('fixture','Fixture',lines);
 if finance_submit('fixture','Fixture',lines)<>req_id then raise exception 'duplicate request';end if;
 begin perform office_post_manual_journal('Fixture',lines);raise exception 'maker posted';exception when others then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 begin perform finance_review('approve',args||jsonb_build_object('request',req_id));raise exception 'maker approved';exception when others then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 perform set_config('request.jwt.claims',owner_claims,true);
 r:=finance_review('review',args);
 if jsonb_array_length(r->'pending') is null then raise exception 'missing approval';end if;
 perform finance_review('approve',args||jsonb_build_object('request',req_id));
 select journal into strict j from finance_requests where id=req_id and reviewer=uid;
 if j is null then raise exception 'not posted';end if;
 select id into strict e from ledger_entries where journal_id=j and account_id=equipment;
 select id into strict another from legal_entities where id<>ent limit 1;
 offset_j:=office_post_manual_journal('Intercompany fixture',jsonb_build_array(jsonb_build_object('division','SRC','account',bank,'debit',10001),
 jsonb_build_object('account',(select id from ledger_accounts where code='payroll:payable'),'credit',10001)));
 update journals set legal_entity_id=another where id=offset_j;
 select id into strict line2 from ledger_entries where journal_id=offset_j and credit_cents>0;
 perform finance_review('eliminate',args||jsonb_build_object('dr',e,'cr',line2,'reason','Intercompany test'));
 r:=finance_review('review',args);
 if not exists(select from jsonb_array_elements(r->'statement') s where s->>'code'='fixed:equipment' and (s->>'elimination')::numeric=-100.01) then raise exception 'elimination missing';end if;
 j:=office_post_manual_journal('CNY fixture',jsonb_build_array(jsonb_build_object('division','SRC','account',(select id from ledger_accounts where code='cash:petty:cny'),'debit',70000),
 jsonb_build_object('account',(select id from ledger_accounts where code='equity:capital:cny'),'credit',70000)));
 update ledger_entries set created_at=now()-interval '2 hours' where journal_id=j;
 insert into fx_rates(rate,source,set_by,effective_from) values(7,'manual',uid,now()-interval '3 hours'),(8,'manual',uid,now()-interval '1 hour');
 perform finance_review('revalue',args);
 if not exists(select from finance_fx_runs where entity=ent and month=m and delta=-1250) then raise exception 'wrong FX';end if;
 begin perform finance_review('revalue',args);raise exception 'FX twice';exception when others then if sqlerrm<>'NO_ADJUSTMENT' then raise;end if;end;
 end;
end $$;
set constraints all immediate;
select 'passed' as finance_staging;
rollback;
