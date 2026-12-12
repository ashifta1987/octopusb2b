-- Staging only. Synthetic staff and employees. Sequence values are intentionally consumed.
begin;
do $test$
declare
 uid uuid; sid uuid; claims jsonb[]:='{}'; n int; emp uuid; br uuid; div_id uuid; data jsonb;
 boss text; worker text; self_card jsonb; r jsonb;
begin
 select legal_entity_id,branch_id into strict emp,br from ops_workflow.branch_network order by branch_id limit 1;
 select id into strict div_id from public.divisions where code='SRC';
 for n in 1..4 loop
  uid:=gen_random_uuid();sid:=gen_random_uuid();
  insert into auth.users(id,email,aud,role,instance_id) values(uid,uid||'@hr.example','authenticated','authenticated','00000000-0000-0000-0000-000000000000');
  insert into public.profiles(id,full_name) values(uid,'HR test') on conflict(id) do nothing;
  insert into public.user_roles(user_id,role_code) values(uid,'operations');
  insert into public.division_members(user_id,division_id,role) values(uid,div_id,'manager');
  insert into auth.sessions(id,user_id,aal,not_after) values(sid,uid,'aal2',now()+interval '1 hour');
  claims:=array_append(claims,jsonb_build_object('sub',uid,'session_id',sid,'role','authenticated','aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',extract(epoch from now())::bigint))));
 end loop;
 insert into ops_workflow.hr_access values((claims[1]->>'sub')::uuid,emp,br,'Synthetic approval');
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
 perform set_config('request.jwt.claims',claims[2]::text,true);
 r:=hr_v1_work();
 if jsonb_array_length(r->'team')<>1 or r#>>'{team,0,code}' is distinct from worker or r->'directory'<>'[]'::jsonb then raise exception 'manager';end if;
 perform set_config('request.jwt.claims',claims[3]::text,true);
 self_card:=hr_v1_work()->'self';
 if self_card->>'position' is distinct from 'Senior receiver' or self_card->>'code' is distinct from worker then raise exception 'self';end if;
 perform hr_v1_work('complete',self_card);
 perform hr_v1_work('complete',self_card);
 begin perform hr_v1_work('create',data);raise exception 'staff write';exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 perform set_config('request.jwt.claims',claims[4]::text,true);
 r:=hr_v1_work();
 if r->'self'<>'null'::jsonb or r->'directory'<>'[]'::jsonb or r->'team'<>'[]'::jsonb then raise exception 'unlinked';end if;
 begin perform 1 from ops_workflow.employees;raise exception 'direct read';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claims',(claims[4]-'session_id')::text,true);
 begin perform hr_v1_work();raise exception 'session';exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise;end if;end;
 reset role;
 if (select count(*) from ops_workflow.duty_done where actor=(claims[3]->>'sub')::uuid)<>1 then raise exception 'duplicate completion';end if;
 if (select count(*) from ops_workflow.jobs a join ops_workflow.employees e on e.id=a.employee where e.code=worker)<>2 then raise exception 'history';end if;
end $test$;
select true passed;
rollback;
