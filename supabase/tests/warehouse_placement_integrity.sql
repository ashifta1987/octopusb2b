-- Staging only. Transactional two-site test.
begin;
do $test$
declare a uuid; b uuid; i uuid; j uuid; l uuid; p uuid; n int; k text;
begin
 insert into warehouses(code,name,city,country,status) values ('QA-97','Test A','Foshan','CN','active'),('QA-98','Test B','Ningbo','CN','active');
 insert into item_master default values returning id into i;
 insert into item_master default values returning id into j;
 perform record_warehouse_stock_movement(i,'inbound',10,'Staging warehouse isolation','QA-97');
 insert into wh_bins(warehouse_code,code) values('QA-97','A-01-01') returning id into a;
 insert into wh_bins(warehouse_code,code) values('QA-98','A-01-01') returning id into b;
 insert into wh_pallets(warehouse_code) values('QA-98') returning id into p;
 insert into wh_lots(warehouse_code,item_id,qty,status,owner_id) values('QA-97',i,10,'released',(select id from stock_owners where kind='octopus')) returning id into l;
 perform wh_add_to_bin('QA-97',a,i,l,null,2);
 perform wh_add_to_bin('QA-97',a,i,l,null,1);
 for n in 1..4 loop
   begin
     if n=3 then
       update wh_bin_stock set item_id=j where bin_id=a;
     else
     insert into wh_bin_stock(warehouse_code,bin_id,item_id,lot_id,pallet_id,qty)
     values(case when n=2 then 'QA-98' else 'QA-97' end,case when n in(1,2) then b else a end,i,l,case when n=4 then p end,1);
     end if;
     raise exception 'Invalid placement accepted %',n;
   exception when foreign_key_violation then
     get stacked diagnostics k=constraint_name;
     if k<>(array['placement_bin_site','placement_lot_site_item','placement_lot_site_item','placement_pallet_site'])[n] then raise; end if;
   end;
 end loop;
 begin
   perform wh_add_to_bin('QA-98',a,i,l,null,1);
   raise exception 'Invalid increment accepted';
 exception when raise_exception then if sqlerrm not like 'PLACEMENT_MISMATCH:%' then raise; end if; end;
 if (select sum(qty) from wh_bin_stock where item_id=i) is distinct from 3::bigint then raise exception 'Incorrect stock'; end if;
end $test$;
set constraints all immediate;
select true passed;
rollback;
