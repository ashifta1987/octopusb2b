-- A placement must match the site and item even on direct writes.
alter table public.wh_bins add constraint wh_bins_site_key unique(id,warehouse_code);
alter table public.wh_lots add constraint wh_lots_site_item_key unique(id,warehouse_code,item_id);
alter table public.wh_pallets add constraint wh_pallets_site_key unique(id,warehouse_code);
alter table public.wh_bin_stock
 add constraint placement_bin_site foreign key(bin_id,warehouse_code) references public.wh_bins(id,warehouse_code) deferrable initially immediate,
 add constraint placement_lot_site_item foreign key(lot_id,warehouse_code,item_id) references public.wh_lots(id,warehouse_code,item_id) deferrable initially immediate,
 add constraint placement_pallet_site foreign key(pallet_id,warehouse_code) references public.wh_pallets(id,warehouse_code) deferrable initially immediate;

-- Reject conflicting input on the increment path too.
CREATE OR REPLACE FUNCTION public.wh_add_to_bin(p_wh text, p_bin uuid, p_item uuid, p_lot uuid, p_pallet uuid, p_qty integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
begin
  select id into v_id from public.wh_bin_stock
   where bin_id = p_bin and lot_id = p_lot and pallet_id is not distinct from p_pallet for update;
  if v_id is not null and not exists (
    select 1 from public.wh_bin_stock where id=v_id and warehouse_code=p_wh and item_id=p_item
  ) then
    raise exception 'PLACEMENT_MISMATCH: Check warehouse and item before adding stock.';
  end if;
  if v_id is null then
    insert into public.wh_bin_stock (warehouse_code, bin_id, item_id, lot_id, pallet_id, qty) values (p_wh, p_bin, p_item, p_lot, p_pallet, p_qty);
  else
    update public.wh_bin_stock set qty = qty + p_qty, updated_at = now() where id = v_id;
  end if;
end $function$
;
