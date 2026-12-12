-- Staging rollback fixtures for packing and dispatch with synthetic evidence and carrier labels.
begin;
do $$
declare v_actor uuid:=gen_random_uuid(); v_session uuid:=gen_random_uuid(); v_claims jsonb; a uuid;b uuid;i uuid;j uuid;k uuid;l uuid;m uuid;x uuid;y uuid;o uuid;r jsonb; p uuid; box uuid; acc uuid; svc uuid; batch uuid; oc text; otherorder uuid;otherp uuid;acc2 uuid;svc2 uuid;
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
insert into wh_order_lines(order_id,item_id,sku,name,qty,barcode,unit_weight_g) values(o,i,'SKU1','First',2,'scan1',100);
perform wh_post_order_movement(o,i,'reserve',2,'Test reserve','QA-94');
r:=wh_pick_scan(o,'QA-94-A-01-01','WRONG',1);
if r->>'result' is distinct from 'wrong_item' then raise exception 'wrong pick';end if;
r:=wh_pick_scan(o,'QA-94-A-01-01','SKU1',2);
if r->>'status' is distinct from 'picked' then raise exception 'pick failed %',r;end if;
p:=(wh_parcel_add(o)->>'parcel_id')::uuid;
begin
 insert into wh_order_lines(order_id,item_id,sku,name,qty,barcode) values(o,j,'SCAN1','Second',1,'test2');
 perform wh_parcel_scan(p,'scan1');raise exception 'ambiguous accepted';
exception when raise_exception then if sqlerrm not like 'AMBIGUOUS_SCAN%' then raise;end if;end;
r:=wh_parcel_scan(p,'NOITEM');
if r->>'result' is distinct from 'wrong_item' then raise exception 'wrong pack %',r;end if;
perform wh_parcel_scan(p,'SKU1');
perform wh_parcel_scan(p,'SCAN1');
r:=wh_parcel_scan(p,'SKU1');
if r->>'result' is distinct from 'too_many' then raise exception 'extra pack %',r;end if;
insert into wh_boxes(warehouse_code,code,name,tare_g) values('QA-94','BOX1','Test',50) returning id into box;
perform wh_parcel_set_box(p,box);
r:=wh_parcel_weigh(p,null,5000);
if r->>'within' is distinct from 'false' then raise exception 'bad weight %',r;end if;
r:=wh_parcel_weigh(p,null,250);
if r->>'within' is distinct from 'true' then raise exception 'correct weight %',r;end if;
begin perform wh_parcel_close(p);raise exception 'missing evidence allowed';
exception when raise_exception then if sqlerrm not like 'EVIDENCE_REQUIRED%' then raise;end if;end;
insert into wh_pack_evidence(order_id,warehouse_code,kind,storage_path,uploaded_by,retention_until,parcel_id)
select o,'QA-94',kind,'QA-94/'||(select code from wh_orders where id=o)||'/'||kind||'-'||gen_random_uuid()||'.jpg',v_actor,now()+interval '30 days',p from unnest(array['contents','sealed','scale']) kind;
perform wh_parcel_weigh(p,null,5000);
begin perform wh_parcel_close(p);raise exception 'weight mismatch allowed';
exception when raise_exception then if sqlerrm not like 'WEIGHT_OUT_OF_TOLERANCE%' then raise;end if;end;
perform wh_parcel_weigh(p,null,250);
perform wh_parcel_close(p);
perform wh_parcels_close_order(o);
insert into wh_carrier_accounts(warehouse_code,carrier,name,mode,active) values('QA-94','4px','Test','sandbox',true) returning id into acc;
insert into wh_carrier_services(account_id,warehouse_code,code,name) values(acc,'QA-94','TEST','Test') returning id into svc;
batch:=(wh_dispatch_open(acc)->>'id')::uuid;
begin perform wh_dispatch_close(batch,'Fixture');raise exception 'empty batch accepted';
exception when raise_exception then if sqlerrm not like 'EMPTY_DISPATCH%' then raise;end if;end;
select code into oc from wh_orders where id=o;
insert into wh_shipments(order_id,parcel_id,warehouse_code,account_id,service_id,carrier,service_code,service_name,tracking_no,label_path,sandbox)
values(o,p,'QA-94',acc,svc,'4px','TEST','Test','SBXTEST3599','test.pdf',true);
-- Another carrier can legitimately issue the same tracking number.
insert into wh_orders(warehouse_code,source,org_id,ship_name,ship_address,ship_country,status) values('QA-94','client_portal',a,'Second','{}','CN','picked') returning id into otherorder;
otherp:=(wh_parcel_add(otherorder)->>'parcel_id')::uuid;
insert into wh_carrier_accounts(warehouse_code,carrier,name,mode,active) values('QA-94','yunexpress','Other','sandbox',true) returning id into acc2;
insert into wh_carrier_services(account_id,warehouse_code,code,name) values(acc2,'QA-94','OTHER','Other') returning id into svc2;
insert into wh_shipments(order_id,parcel_id,warehouse_code,account_id,service_id,carrier,service_code,service_name,tracking_no,label_path,sandbox,created_at)
values(otherorder,otherp,'QA-94',acc2,svc2,'yunexpress','OTHER','Other','SBXTEST3599','other.pdf',true,now()+interval '1 second');
r:=wh_dispatch_scan(batch,'SBXTEST3599');
if r->>'ok' is distinct from 'false' then raise exception 'unconfirmed accepted';end if;
r:=wh_label_confirm(oc,'SBXTEST3599',1::smallint);
if r->>'ok' is distinct from 'true' then raise exception 'label check %',r;end if;
r:=wh_dispatch_scan(batch,'SBXTEST3599');
if r->>'ok' is distinct from 'true' then raise exception 'scan %',r;end if;
r:=wh_dispatch_scan(batch,'SBXTEST3599');
if r->>'already' is distinct from 'true' then raise exception 'duplicate scan %',r;end if;
begin update wh_carrier_accounts set active=false where id=acc;
 perform wh_dispatch_close(batch,'Fixture');raise exception 'disabled account accepted';
exception when raise_exception then if sqlerrm not like 'ACCOUNT_OFF%' then raise;end if;end;
begin update warehouses set status='paused' where code='QA-94';
 perform wh_dispatch_close(batch,'Fixture');raise exception 'paused dispatch accepted';
exception when raise_exception then if sqlerrm not like 'WAREHOUSE_NOT_ACTIVE%' then raise;end if;end;
begin update wh_parcels set status='open' where id=p;
 perform wh_dispatch_close(batch,'Fixture');raise exception 'open parcel accepted';
exception when raise_exception then if sqlerrm not like 'NOT_READY%' then raise;end if;end;
r:=wh_dispatch_close(batch,'Fixture');
if r->>'parcels' is distinct from '1' or r->>'orders_shipped' is distinct from '1' then raise exception 'handover %',r;end if;
begin perform wh_dispatch_close(batch,'Fixture');raise exception 'repeat accepted';
exception when raise_exception then if sqlerrm not like 'DISPATCH_CLOSED%' then raise;end if;end;
end $$;
select true passed;rollback;
