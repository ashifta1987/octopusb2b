-- Staging rollback fixtures for warehouse allocation.
begin;
do $$
declare v_actor uuid:=gen_random_uuid(); v_session uuid:=gen_random_uuid(); v_claims jsonb; a uuid;b uuid;i uuid;j uuid;k uuid;l uuid;m uuid;x uuid;y uuid;o uuid;o2 uuid;r jsonb;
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
insert into wh_clients(org_id,plan_code) select b,code from wh_rate_plans limit 1;
insert into wh_client_skus(org_id,sku,name,item_id) values(a,'A1','First',i),(b,'B1','Second',j);
insert into warehouses(code,name,city,country,status) values('QA-94','Test','Foshan','CN','active'),('QA-95','Test','Ningbo','CN','active');
update wh_clients set preferred_warehouse='QA-94' where org_id=a;
perform wh_post_inbound(i,3,'Fixture','QA-94');
perform wh_post_inbound(i,10,'Fixture','QA-95');
perform wh_post_inbound(j,12,'Fixture','QA-94');
insert into wh_orders(warehouse_code,source,org_id,ship_name,ship_address,ship_country,status) values('QA-94','client_portal',a,'Test','{}','CN','new') returning id into o;
begin
 insert into wh_order_lines(order_id,item_id,sku,name,qty) values(o,j,'B1','Second',7);
 perform wh_allocate(o);raise exception 'Wrong owner accepted';
exception when raise_exception then if sqlerrm not like 'OWNER_MISMATCH%' then raise;end if;end;

if wh_allocate(o) is not null then raise exception 'Empty order';end if;
insert into wh_order_lines(order_id,item_id,sku,name,qty) values(o,i,'A1','First',7);
if wh_allocate(o) is distinct from 'QA-95' then raise exception 'Fallback';end if;
perform wh_allocate(o);
insert into wh_orders(warehouse_code,source,org_id,ship_name,ship_address,ship_country,status) values('QA-94','client_portal',a,'Test','{}','CN','new') returning id into o2;
insert into wh_order_lines(order_id,item_id,sku,name,qty) values(o2,i,'A1','First',5);
if wh_allocate(o2) is not null then raise exception 'Split or overbooked';end if;
if (select sum(reserved_qty) from warehouse_stock where item_id=i) is distinct from 7::bigint then raise exception 'Duplicated';end if;
perform wh_cancel_order(o,'Test cancellation');
if wh_allocate(o2) is distinct from 'QA-95' then raise exception 'Release failed';end if;
if exists(select 1 from warehouse_stock where item_id=j and reserved_qty<>0) then raise exception 'Other owner touched';end if;
end $$;select true passed;rollback;
