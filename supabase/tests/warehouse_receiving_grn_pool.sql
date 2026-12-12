-- Staging only. Synthetic pool, staff and inventory fixtures rolled back.
begin;
do $$
declare v_actor uuid; v_session uuid; v_claims jsonb; actors jsonb[]:='{}'; n int;
 d uuid:=division_id_of('POOL'); sup uuid; prod uuid; pc text; res jsonb; a uuid; l uuid; i uuid; slot uuid; lot uuid; dt date:=current_date+2;
begin
for n in 1..3 loop
 v_actor:=gen_random_uuid();v_session:=gen_random_uuid();
  insert into auth.users (id, email, aud, role, instance_id)
    select id, id || '@workflow-fixture.example', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'::uuid
    from unnest(array[v_actor]) id;
  insert into public.profiles (id, full_name) values (v_actor, 'Workflow fixture one')
    on conflict (id) do nothing;
  insert into public.user_roles (user_id, role_code) values (v_actor, 'admin');

insert into auth.sessions(id,user_id,aal,not_after) values(v_session,v_actor,'aal2',now()+interval '1 hour');
insert into warehouse_staff(user_id,warehouse_code,role) values(v_actor,'FS-01','supervisor');
  v_claims := jsonb_build_object('sub', v_actor, 'session_id', v_session, 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)));


 actors:=array_append(actors,v_claims);
end loop;
insert into suppliers(code,legal_name,country,division_id,verified,identity_status) values('QA-'||left(v_actor::text,8),'Test supplier','CN',d,true,'ok') returning id into sup;
insert into products(supplier_id,external_id,division_id,slug,title) values(sup,v_actor::text,d,'qa-'||v_actor,'Test pool product') returning id into prod;
perform set_config('request.jwt.claims',actors[1]::text,true);
for n in 1..3 loop
 insert into pools(product_id,supplier_id,target_qty,filled_qty,min_pledge,deadline_at,currency,division_id,status) values(prod,sup,10,10,1,now()+interval '7 days','USD',d,'locked') returning code into pc;
 if n=1 then
   res:=wh_pool_receiving(pc,'direct');
   if res->>'asn' is not null or res->>'route' is distinct from 'direct' then raise exception 'direct failure'; end if;
   continue;
 end if;
 res:=wh_pool_receiving(pc,'warehouse','FS-01',dt,2);
 begin
   perform wh_pool_receiving(pc,'warehouse','FS-01',dt,2);
   raise exception 'duplicate allowed';
 exception when raise_exception then if sqlerrm<>'ROUTE_ALREADY_SET' then raise; end if; end;
 select id into strict a from wh_asns where code=res->>'asn';
 select id,item_id into strict l,i from wh_asn_lines where asn_id=a;
 begin
   perform wh_goods_receipt(res->>'asn'); raise exception 'early GRN';
 exception when raise_exception then if sqlerrm<>'NOT_RECEIVED' then raise; end if; end;
 slot:=wh_book_slot('FS-01','QA'||left(v_actor::text,5)||n,dt,'10:00','11:00',a);
 perform wh_check_in(slot);
 if n=2 then
   perform wh_count_line(l,10,0);
 else
   perform wh_count_line(l,8,1);
   begin
     perform wh_count_line(l,7,2); raise exception 'self recount';
   exception when raise_exception then if sqlerrm not like 'SECOND_COUNTER_REQUIRED%' then raise; end if; end;
   perform set_config('request.jwt.claims',actors[2]::text,true);
   perform wh_count_line(l,7,2);
   select id into strict lot from wh_lots where asn_line_id=l;
   if exists(select 1 from warehouse_stock where item_id=i and on_hand_qty>0) then raise exception 'blocked stock'; end if;
   begin
     perform wh_approve_lot(lot,7,'Test'); raise exception 'self approval';
   exception when raise_exception then if sqlerrm not like 'TWO_PERSON_REQUIRED%' then raise; end if; end;
   perform set_config('request.jwt.claims',actors[3]::text,true);
   begin
     perform wh_approve_lot(lot,10,'Test'); raise exception 'excess accepted';
   exception when raise_exception then if sqlerrm not like 'INVALID_QTY%' then raise; end if; end;
   perform wh_approve_lot(lot,7,'Verified recount');
 end if;
 begin
   perform wh_count_line(l,10,0); raise exception 'duplicate accepted';
 exception when raise_exception then if sqlerrm not like 'NOT_ARRIVED%' then raise; end if; end;
 res:=wh_goods_receipt(res->>'asn');
 if (res->'lines'->0->>'good')::int is distinct from (case when n=2 then 10 else 7 end)
 or (res->'lines'->0->>'damaged')::int is distinct from (case when n=2 then 0 else 2 end)
 or (select on_hand_qty from warehouse_stock where item_id=i and warehouse_id='FS-01') is distinct from (res->'lines'->0->>'good')::int then raise exception 'incorrect GRN %',res; end if;
end loop;
end $$;
set constraints all immediate;
select true passed;
rollback;
