-- Mirror collection columns and the installed trigger without touching orders.
begin;
create temporary table pickup_test (like public.ds_collections);
do $$
declare t text; s text;
begin
 select pg_get_triggerdef(oid) into strict t from pg_trigger where tgrelid='public.ds_collections'::regclass and tgname='wh_collection_active_site';
 execute replace(t,' ON public.ds_collections ',' ON pg_temp.pickup_test ');
 insert into public.warehouses(code,name,country,city,status) values ('QA-96','Fixture','CN','Foshan','active');
 insert into pickup_test(id,store_order_id,org_id,warehouse_code,status,ship_snapshot,created_at,updated_at) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'QA-96','ready','{}',now(),now());
 update pickup_test set collection_date=current_date;
 foreach s in array array['paused','closed','legacy'] loop
   update public.warehouses set status=s where code='QA-96';
   begin
     update pickup_test set booked_at=now();
     raise exception 'Inactive booking accepted';
   exception when raise_exception then if sqlerrm not like 'NOT_READY: This pickup warehouse%' then raise; end if; end;
   update pickup_test set updated_at=now();
 end loop;
end $$;
select true passed;
rollback;
