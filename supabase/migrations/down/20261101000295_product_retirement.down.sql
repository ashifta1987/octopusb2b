-- Undo 295: retirement guards, pause, disposal removed. DATA LOST: disposal records (their adjust_out movements stay —
-- the ledger is never rolled back) and archive reasons. Paused products would violate the old status CHECK: they are
-- set back to active first (the publish gate does not run for this system update).
update public.dropship_products set status = 'active' where status = 'paused';

create or replace function public.ds_variant_sellable_qty(p_variant_id uuid, p_warehouse_id text default public.default_warehouse_code())
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_wh text := coalesce(nullif(btrim(coalesce(p_warehouse_id, '')), ''), public.default_warehouse_code());
  v_ws public.warehouse_stock;
  v_sp public.supplier_products;
begin
  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return null; end if;
  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.fulfilment_type = 'fast_ship' then
    if exists (select 1 from public.wh_stock_counts c where c.warehouse_code = v_wh and c.item_id = v_var.item_id and c.status = 'pending') then
      return 0;  -- a correction is waiting for approval: sell nothing until it is decided
    end if;
    select * into v_ws from public.warehouse_stock where warehouse_id = v_wh and item_id = v_var.item_id;
    return greatest(coalesce(v_ws.on_hand_qty, 0) - coalesce(v_ws.reserved_qty, 0) - v_var.buffer_qty, 0);
  end if;
  if v_var.supplier_product_id is not null then
    select * into v_sp from public.supplier_products where id = v_var.supplier_product_id;
  end if;
  if v_sp.id is null or v_sp.stock_qty is null then return null; end if;  -- NULL = supplier doesn't track stock (NOT 0)
  return greatest(v_sp.stock_qty - v_var.buffer_qty, 0);
end $$;

drop function if exists public.wh_decide_disposal(uuid, boolean);
drop function if exists public.wh_raise_disposal(text, text, uuid, integer, text, text, text, uuid, text, text);
drop function if exists public.wh_execute_disposal(uuid);
drop table if exists public.wh_stock_disposals;
drop sequence if exists public.seq_wh_disposal;
drop function if exists public.ds_unarchive_product(uuid);
drop function if exists public.ds_set_product_paused(uuid, boolean);
drop function if exists public.ds_archive_products(uuid[], text);
drop function if exists public.ds_retirement_status(uuid[]);
drop trigger if exists trg_guard_dropship_product_delete on public.dropship_products;
drop function if exists public.guard_dropship_product_delete();
drop function if exists public.ds_product_delete_blockers(uuid);
drop trigger if exists trg_guard_dropship_lifecycle on public.dropship_products;
drop function if exists public.guard_dropship_retirement();
drop function if exists public.ds_product_open_orders(uuid);
drop function if exists public.ds_product_stock(uuid);
alter table public.dropship_products drop column if exists paused_by, drop column if exists paused_at, drop column if exists archived_by,
  drop column if exists archived_at, drop column if exists archive_reason;
alter table public.dropship_products drop constraint dropship_products_status_check;
alter table public.dropship_products add constraint dropship_products_status_check check (status = any (array['draft'::text, 'active'::text, 'archived'::text]));
