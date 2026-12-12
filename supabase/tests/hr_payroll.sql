-- Staging only. Synthetic staff and employees. Sequence values are intentionally consumed.
begin;
do $test$
declare
 uid uuid; sid uuid; claims jsonb[]:='{}'; n int; emp uuid; br uuid; div_id uuid; data jsonb;
 boss text; worker text; day1 date:=current_date-3;day2 date:=current_date-2;day3 date:=current_date-1;req uuid; payload jsonb; self_card jsonb; scope jsonb;cfg jsonb;acc jsonb:='{}'; k text; aid uuid; batch_id uuid; line_id uuid; bank_id uuid;doc_id uuid; pay jsonb; r jsonb;
begin
 select legal_entity_id,branch_id into strict emp,br from ops_workflow.branch_network order by branch_id limit 1;
 select id into strict div_id from public.divisions where code='SRC';
 for n in 1..6 loop
  uid:=gen_random_uuid();sid:=gen_random_uuid();
  insert into auth.users(id,email,aud,role,instance_id) values(uid,uid||'@hr.example','authenticated','authenticated','00000000-0000-0000-0000-000000000000');
  insert into public.profiles(id,full_name) values(uid,'HR test') on conflict(id) do nothing;
  insert into public.user_roles(user_id,role_code) values(uid,'operations');
  insert into public.division_members(user_id,division_id,role) values(uid,div_id,'manager');
  insert into auth.sessions(id,user_id,aal,not_after) values(sid,uid,'aal2',now()+interval '1 hour');
  claims:=array_append(claims,jsonb_build_object('sub',uid,'session_id',sid,'role','authenticated','aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',extract(epoch from now())::bigint))));
 end loop;
 insert into ops_workflow.hr_access values((claims[1]->>'sub')::uuid,emp,br,'Synthetic approval');
 insert into ops_workflow.hr_access values((claims[4]->>'sub')::uuid,emp,br,'Second HR');
 perform set_config('request.jwt.claims',claims[1]::text,true);
 execute 'set local role authenticated';
 data:=jsonb_build_object('employer',emp,'branch',br,'division',div_id,'department','Warehouse','position','Lead','name','Example lead','type','Permanent','effective',current_date-3,'location','Foshan','site','FS-01','zone','Asia/Shanghai','centre','warehousing','reason','Onboarding','responsibilities','Check bins','sop','Count twice','duty','Inspect dock','cadence','daily','login',claims[2]->>'sub','key',gen_random_uuid());
 boss:=hr_v1_work('create',data)->>'code';
 if boss is null or boss is distinct from (hr_v1_work('create',data)->>'code') then raise exception 'retry';end if;
 data:=data||jsonb_build_object('key',gen_random_uuid(),'name','Example employee','position','Receiver','manager',boss,'login',claims[3]->>'sub');
 perform hr_v1_work('check',hr_v1_work()#>'{checks,0}');
 if jsonb_array_length(hr_v1_work()->'checks')<>2 then raise exception 'checklist'; end if;
 worker:=hr_v1_work('create',data)->>'code';
 if worker=boss then raise exception 'code';end if;
 perform hr_v1_work('create',(data-'login'-'manager')||jsonb_build_object('name','Offline','key',gen_random_uuid()));
 if jsonb_array_length(hr_v1_work()->'directory')<>3 then raise exception 'directory';end if;
 data:=data||jsonb_build_object('code',worker,'effective',current_date,'previous',current_date-3,'status','active','position','Senior receiver');
 if hr_v1_work('assign',data)->>'code' is distinct from worker then raise exception 'changed code';end if;
 begin perform hr_v1_work('assign',data);raise exception 'stale';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform hr_v1_work('create',data||jsonb_build_object('employer',gen_random_uuid()));raise exception 'scope';exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 begin perform hr_v1_work('assign',data||jsonb_build_object('code',boss,'manager',worker,'previous',current_date-3));raise exception 'cycle';exception when raise_exception then if sqlerrm<>'INVALID_MANAGER' then raise;end if;end;

 perform hr_v2_time('schedule',worker,jsonb_build_object('kind','work','label','Night','day',day1,'start','22:00','end','06:00','break',30));
 begin
  perform hr_v2_time('schedule',worker,jsonb_build_object('kind','work','label','Overlap','day',day2,'start','05:00','end','12:00'));
  raise exception 'overlap accepted';
 exception when raise_exception then if sqlerrm<>'OVERLAP' then raise;end if;end;
 perform hr_v2_time('schedule',worker,jsonb_build_object('kind','work','label','Day','day',day2,'start','09:00','end','17:00'));
 perform hr_v2_time('schedule',worker,jsonb_build_object('kind','holiday','label','Holiday','day',day3));
 r:=hr_v2_time('read',worker,'{}');
 if r#>>'{days,0,exception}' is distinct from 'missing punch' or r#>>'{days,0,scheduled}' is distinct from '450' then raise exception 'missing punch';end if;
 payload:=jsonb_build_object('rows',jsonb_build_array(jsonb_build_object('day',day1,'reason','Verified file','key','file-1','start',day1||'T22:00:00+08:00','end',day2||'T07:00:00+08:00')));
 r:=hr_v2_time('import',worker,payload);
 if r is distinct from hr_v2_time('import',worker,payload) then raise exception 'duplicate import';end if;
 begin perform hr_v2_time('import',worker,jsonb_set(payload,'{rows,0,reason}','"Changed"'::jsonb));raise exception 'changed import accepted';
 exception when raise_exception then if sqlerrm<>'KEY_CONFLICT' then raise;end if;end;
 req:=(r#>>'{0,id}')::uuid;
 begin perform hr_v2_time('decide',worker,jsonb_build_object('id',req,'approve',true,'note','Test'));raise exception 'self review';
 exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 perform set_config('request.jwt.claims',claims[2]::text,true);
 perform hr_v2_time('decide',worker,jsonb_build_object('id',req,'approve',true,'note','Checked'));
 if hr_v2_time('read',worker,'{}')#>>'{days,0,exception}' is distinct from 'unapproved overtime' then raise exception 'extra hour';end if;
 perform set_config('request.jwt.claims',claims[1]::text,true);
 r:=hr_v2_time('request',worker,jsonb_build_object('kind','entitlement','days',5,'key','grant','reason','Test grant','day',day2));
 perform set_config('request.jwt.claims',claims[4]::text,true);
 perform hr_v2_time('decide',worker,jsonb_build_object('id',r->>'id','approve',true,'note','Verified'));
 perform set_config('request.jwt.claims',claims[3]::text,true);
 begin perform hr_v2_time('read',boss,'{}');raise exception 'worker saw manager';
 exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 r:=hr_v2_time('request',worker,jsonb_build_object('kind','paid','day',day2,'reason','Annual leave','key','leave'));
 payload:=hr_v2_time('request',worker,jsonb_build_object('kind','overtime','day',day1,'minutes',60,'reason','Extra hour','key','ot'));
 perform set_config('request.jwt.claims',claims[2]::text,true);
 perform hr_v2_time('decide',worker,jsonb_build_object('id',r->>'id','approve',true,'note','Approved'));
 perform hr_v2_time('decide',worker,jsonb_build_object('id',payload->>'id','approve',true,'note','Verified'));
 perform set_config('request.jwt.claims',claims[3]::text,true);
 r:=hr_v2_time('read',worker,jsonb_build_object('from',day2));
 if r->>'balance' is distinct from '4' then raise exception 'balance';end if;
 r:=hr_v2_time('request',worker,jsonb_build_object('kind','lock','day',day1,'until',day3,'reason','Submit timesheet','key','lock'));
 perform set_config('request.jwt.claims',claims[2]::text,true);
 perform hr_v2_time('decide',worker,jsonb_build_object('id',r->>'id','approve',true,'note','Close'));
 reset role;
 foreach k in array array['warehousing','shipping','dropshipping','payable','deductions','employer','advances','cash'] loop
   insert into public.ledger_accounts(code,name,kind,currency)
   values((case k when 'warehousing' then 'exp:warehouse:' when 'shipping' then 'exp:shipping:' when 'dropshipping' then 'exp:dropship:' else 'qa:' end)||gen_random_uuid(),'Test only',
   case when k in ('warehousing','shipping','dropshipping') then 'expense' when k in ('advances','cash') then 'asset' else 'liability' end,'USD') returning id into aid;
   acc:=acc||jsonb_build_object(k,aid);
 end loop;
 insert into ops_workflow.pay_access select (claims[idx]->>'sub')::uuid,emp,br,div_id,cap,'Fixture' from (values(1,'prepare'),(1,'bank'),(1,'documents'),(4,'approve'),(4,'bank'),(4,'documents'),(4,'export'),(5,'finance'),(6,'reconcile')) x(idx,cap);
 scope:=jsonb_build_object('employer',emp,'branch',br,'division',div_id);
 execute 'set local role authenticated';
 foreach k in array array['policy','terms','bank','documents'] loop
   perform set_config('request.jwt.claims',claims[1]::text,true);
   cfg:=scope||jsonb_build_object('kind',k,'effective',day1,'group','TEST','reason','Synthetic setup','code',worker,'fields',
    case k when 'policy' then jsonb_build_object('basis','scheduled_minutes','currency','USD','period_minutes',930,'jurisdiction','TEST','accounts',acc)
    when 'terms' then '{"currency":"USD","base":100000,"allowance":10000,"overtime_hour":2000}'::jsonb
    when 'bank' then '{"bank":"Fixture only","account":"TEST-NO-PAY"}'::jsonb
    else '{"mime":"application/pdf","content":"JVBERi0xLjQK"}'::jsonb end);
   r:=hr_v3_pay('config',cfg);
   if k='documents' then doc_id:=(r->>'id')::uuid;end if;
   if k='bank' then bank_id:=(r->>'id')::uuid;end if;
   perform set_config('request.jwt.claims',claims[4]::text,true);
   perform hr_v3_pay('accept',scope||r);
 end loop;
 perform set_config('request.jwt.claims',claims[1]::text,true);
 data:=scope||jsonb_build_object('group','TEST','from',day1,'until',day3);
 batch_id:=(hr_v3_pay('batch',data)->>'id')::uuid;
 if batch_id is distinct from (hr_v3_pay('batch',data)->>'id')::uuid then raise exception 'batch replay';end if;
 scope:=scope||jsonb_build_object('batch',batch_id);
 data:=scope||jsonb_build_object('code',worker,'fields','{"incentive":1000,"reimbursement":500,"deduction":3000,"advance":200,"recovery":100,"employer_cost":1500,"split":{"shipping":4000,"warehousing":6000}}'::jsonb);
 r:=hr_v3_pay('line',jsonb_set(data,'{fields,split,shipping}','3999'));
 if r->>'blocked' is distinct from 'INVALID_ALLOCATION' then raise exception 'bad split';end if;
 perform hr_v3_pay('line',jsonb_set(data,'{fields}',(data->'fields')||'{"mode":"time","split":{"shipping":255,"warehousing":255}}'::jsonb));
 if hr_v3_pay('register',scope)#>>'{lines,0,allocation,shipping}' is distinct from '57500' then raise exception 'time split';end if;
 perform hr_v3_pay('line',jsonb_set(data,'{fields}',(data->'fields')||'{"mode":"project","project":"Fixture","split":{"shipping":3333,"warehousing":6667}}'::jsonb));
 if hr_v3_pay('register',scope)#>>'{lines,0,allocation,shipping}' is distinct from '38330' then raise exception 'rounding';end if;
 perform hr_v3_pay('line',data);
 perform hr_v3_pay('submit',scope);
 begin perform hr_v3_pay('approve',scope);raise exception 'self approval';
 exception when raise_exception then if sqlerrm<>'INDEPENDENT_REVIEW' then raise;end if;end;
 perform set_config('request.jwt.claims',claims[4]::text,true);
 r:=hr_v3_pay('register',scope);
 line_id:=(r#>>'{lines,0,line}')::uuid;
 if r#>>'{lines,0,net}' is distinct from '110600' then raise exception 'net %',r#>>'{lines,0,net}';end if;
 perform hr_v3_pay('approve',scope);
 perform hr_v3_pay('approve',scope);
 perform set_config('request.jwt.claims',claims[5]::text,true);
 perform hr_v3_pay('post',scope);
 perform hr_v3_pay('post',scope);
 r:=hr_v3_pay('desk',scope);
 if r#>>'{batches,0,ledger_totals,shipping}' is distinct from '46000' or r#>>'{batches,0,ledger_totals,warehousing}' is distinct from '69000' then raise exception 'centres %',r;end if;
 perform set_config('request.jwt.claims',claims[4]::text,true);
 if hr_v3_pay('export',scope)#>>'{rows,0,bank,account}' is distinct from 'TEST-NO-PAY' then raise exception 'export';end if;
 for n in 2..6 loop
   if n=4 then continue;end if;
   perform set_config('request.jwt.claims',claims[n]::text,true);
   begin perform hr_v3_pay('inspect',scope||jsonb_build_object('id',bank_id));raise exception 'bank leak';
   exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
   begin perform hr_v3_pay('inspect',scope||jsonb_build_object('id',doc_id));raise exception 'document leak';
   exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
   begin perform hr_v3_pay('export',scope);raise exception 'export leak';
   exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
   begin perform hr_v3_pay('register',scope);raise exception 'salary leak';
   exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
   if n<>3 and hr_v3_pay() ->'slips'<>'[]'::jsonb then raise exception 'slip leak';end if;
 end loop;
 perform set_config('request.jwt.claims',claims[6]::text,true);
 pay:=scope||jsonb_build_object('line',line_id,'amount',60000,'reference','QA-'||gen_random_uuid(),'date',current_date,'confirmed',false);
 perform hr_v3_pay('reconcile',pay);
 pay:=pay||jsonb_build_object('confirmed',true,'reference','QA-'||gen_random_uuid());
 perform hr_v3_pay('reconcile',pay);perform hr_v3_pay('reconcile',pay);
 perform set_config('request.jwt.claims',claims[3]::text,true);
 if hr_v3_pay()#>>'{slips,0,status}' is distinct from 'partial' then raise exception 'partial';end if;
 perform set_config('request.jwt.claims',claims[6]::text,true);
 pay:=pay||jsonb_build_object('amount',50600,'reference','QA-'||gen_random_uuid());
 perform hr_v3_pay('reconcile',pay);
 perform hr_v3_pay('reconcile',pay);
 perform set_config('request.jwt.claims',claims[3]::text,true);
 r:=hr_v3_pay();
 if r#>>'{slips,0,status}' is distinct from 'paid' or r#>>'{slips,0,paid}' is distinct from '110600' or r#>>'{slips,0,gross}' is distinct from '113000' then raise exception 'slip';end if;
 perform set_config('request.jwt.claims',claims[5]::text,true);
 perform hr_v3_pay('audit',scope);
 begin perform hr_v3_pay('desk',scope||jsonb_build_object('employer',gen_random_uuid()));raise exception 'entity leak';
 exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 reset role;
 begin update ops_workflow.hr_sheets set reopened_by_review=null where employee=(select id from ops_workflow.employees where code=worker);
 raise exception 'sheet changed';exception when raise_exception then if sqlerrm not like 'PAYROLL_SNAPSHOT%' then raise;end if;end;
 if (select count(*) from public.journals where ref_id=batch_id)<>3 or not exists(select from ops_workflow.pay_summary where id=batch_id and not mismatch and outstanding=0 and payable=0) then raise exception 'reconciliation';end if;
end $test$;
set constraints all immediate;
select true passed;
rollback;
