-- Staging rollback fixtures for warehouse scanning.
begin;
do $$
declare v_actor uuid:=gen_random_uuid(); v_session uuid:=gen_random_uuid(); v_claims jsonb; a uuid;b uuid;i uuid;j uuid;k uuid;l uuid;m uuid;x uuid;y uuid;o uuid;r jsonb;
begin
  insert into auth.users (id, email, aud, role, instance_id)
    select id, id || '@workflow-fixture.example', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'::uuid
    from unnest(array[v_actor]) id;
  insert into public.profiles (id, full_name) values (v_actor, 'Workflow fixture one')
    on conflict (id) do nothing;
  insert into public.user_roles (user_id, role_code) values (v_actor, 'admin');

insert into auth.sessions(id,user_id,aal,not_after) values(v_session,v_actor,'aal2',now()+interval '1 hour');
insert into warehouse_staff(user_id,warehouse_code,role) values(v_actor,'FS-01','receiver');
  v_claims := jsonb_build_object('sub', v_actor, 'session_id', v_session, 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)));

perform set_config('request.jwt.claims',v_claims::text,true);

insert into organizations(name) values('Test A') returning id into a;
insert into organizations(name) values('Test B') returning id into b;
insert into wh_clients(org_id,plan_code) select a,code from wh_rate_plans limit 1;
insert into item_master default values returning id into i;
insert into item_master default values returning id into j;
insert into item_master default values returning id into k;
insert into wh_client_skus(org_id,sku,name,item_id,barcode) values(a,'SKU1','Test',i,'scan1'),(b,'SKU1','Test',k,'scan1');
begin
 insert into wh_client_skus(org_id,sku,name,item_id,barcode) values(a,'SCAN1','Test',j,'test2');
 raise exception 'accepted overlap';
exception when raise_exception then if sqlerrm not like 'DUPLICATE_SCAN_CODE%' then raise; end if; end;
insert into wh_client_skus(org_id,sku,name,item_id,barcode) values(a,'SKU2','Test',j,'test2');
begin
 update wh_client_skus set barcode='SCAN1' where item_id=j;
 raise exception 'duplicate barcode';
exception when raise_exception then if sqlerrm not like 'DUPLICATE_SCAN_CODE%' then raise;end if;end;
insert into warehouses(code,name,city,country,status) values('QA-94','Test','Foshan','CN','active');
insert into wh_bins(warehouse_code,code,zone) values('QA-94','A-01-01','North') returning id into x;
insert into wh_bins(warehouse_code,code,status,block_reason) values('QA-94','A-01-02','blocked','Test') returning id into y;
perform wh_post_inbound(i,10,'Test receipt','QA-94');
insert into wh_lots(warehouse_code,item_id,org_id,qty,status,created_at) values('QA-94',i,a,3,'released',now()-interval '2 days') returning id into l;
insert into wh_lots(warehouse_code,item_id,org_id,qty,status) values('QA-94',i,a,7,'released') returning id into m;
begin
 perform wh_putaway(l,y,1);raise exception 'blocked placement';
exception when raise_exception then if sqlerrm not like 'BIN_BLOCKED%' then raise;end if;end;
perform wh_putaway(l,x,3);
perform wh_putaway(m,x,7);
begin
 perform wh_putaway(m,x,1);raise exception 'excess';
exception when raise_exception then if sqlerrm not like 'NOT_ENOUGH_UNPLACED%' then raise;end if;end;
insert into wh_orders(warehouse_code,source,org_id,ship_name,ship_address,ship_country,status) values('QA-94','client_portal',a,'Test','{}','CN','allocated') returning id into o;
insert into wh_order_lines(order_id,item_id,sku,name,qty,barcode) values(o,i,'SKU1','First',5,'scan1'),(o,j,'SCAN1','Second',1,'test2');
update wh_lots set original_received_at=now()-interval '4 days' where id=m;
if wh_order_detail(o::text)#>>'{lines,1,suggest,0,lot}' is distinct from (select lot_code from wh_lots where id=m) then raise exception 'Transferred lot priority';end if;
update wh_lots set original_received_at=null where id=m;
update wh_bins set status='blocked',block_reason='Fixture' where id=x;
if wh_order_detail(o::text)#>'{lines,1,suggest}' is distinct from '[]'::jsonb then raise exception 'Blocked bin suggested';end if;
update wh_bins set status='active',block_reason=null where id=x;
begin
 perform wh_pick_scan(o,'QA-94-A-01-01','scan1',1);raise exception 'ambiguous pick';
exception when raise_exception then if sqlerrm not like 'AMBIGUOUS_SCAN%' then raise;end if;end;
begin
 update wh_orders set status='picked' where id=o;
 perform wh_pack_scan(o,'SCAN1');raise exception 'ambiguous pack';
exception when raise_exception then if sqlerrm not like 'AMBIGUOUS_SCAN%' then raise;end if;end;
begin
 perform wh_pick_scan(o,'A-01-02','SKU1',1);raise exception 'blocked pick';
exception when raise_exception then if sqlerrm not like 'BIN_BLOCKED%' then raise;end if;end;
begin
 update warehouses set status='paused' where code='QA-94';
 perform wh_pick_scan(o,'A-01-01','SKU1',1);raise exception 'paused pick';
exception when raise_exception then if sqlerrm not like 'WAREHOUSE_NOT_ACTIVE%' then raise;end if;end;
r:=wh_pick_scan(o,'FS-01-A-01-01','SKU1',1);
if r->>'result' is distinct from 'unknown_bin' then raise exception 'wrong site %',r;end if;
r:=wh_pick_scan(o,'QA-94-A-01-01','SKU1',4);
if r->>'result' is distinct from 'not_fifo' then raise exception 'FIFO %',r; end if;
perform wh_post_order_movement(o,i,'reserve',5,'Test reserve','QA-94');
r:=wh_pick_scan(o,'QA-94-A-01-01','SKU1',3);
if r->>'result' is distinct from 'ok' or exists(select 1 from wh_bin_stock where lot_id=l) then raise exception 'Pick %',r;end if;
r:=wh_pick_scan(o,'A-01-01','SKU1',2);
if r->>'result' is distinct from 'ok' or (select sum(qty) from wh_bin_stock where lot_id=m) is distinct from 5::bigint then raise exception 'legacy label %',r;end if;
end $$;
set constraints all immediate;
select true passed;rollback;
