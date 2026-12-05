-- down 297 · stock pools pass 1. Refuses (FK / NOT NULL) if private pools, purchases or merchant owners exist — close them first.
drop function if exists public.ds_variant_pool_stock(uuid, text) cascade;
drop view if exists public.variant_stock;
create view public.variant_stock with (security_invoker = true) as
  select v.id as variant_id, v.product_id, v.model_no, v.item_id, p.fulfilment_type as stock_mode,
         s.warehouse_id as warehouse_code, s.on_hand_qty as on_hand, s.reserved_qty as reserved,
         s.on_hand_qty - s.reserved_qty as available, v.buffer_qty, s.updated_at
    from public.dropship_variants v
    join public.dropship_products p on p.id = v.product_id
    join public.warehouse_stock s on s.item_id = v.item_id;
comment on view public.variant_stock is
  'Staff read of on hand / reserved / available per dropship variant and warehouse. security_invoker: warehouse_stock RLS (staff only) applies. Read-only; nothing writes through it.';
revoke all on public.variant_stock from anon, authenticated, service_role;
grant select on public.variant_stock to authenticated, service_role;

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
  if v_prod.status <> 'active' then return 0; end if;  -- 295: paused / archived / draft take no orders (stock itself untouched)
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
revoke all on function public.ds_variant_sellable_qty(uuid, text) from public, anon, authenticated;

create or replace function public.ds_order_stock_short(p_so uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from (select i.item_id, sum(i.qty)::int as qty from public.store_order_items i
             where i.store_order_id = p_so and i.fulfilment_type = 'fast_ship' group by i.item_id) need
      left join public.warehouse_stock s on s.warehouse_id = public.default_warehouse_code() and s.item_id = need.item_id
     where greatest(0, coalesce(s.on_hand_qty, 0) - coalesce(s.reserved_qty, 0)) < need.qty
       and not exists (select 1 from public.warehouse_stock_movements m where m.store_order_id = p_so and m.item_id = need.item_id and m.kind = 'reserve'))
$$;

drop trigger if exists trg_wh_movement_owner_balance on public.warehouse_stock_movements;
drop function if exists public.wh_movement_owner_balance();
drop table if exists public.warehouse_stock_owners;
drop trigger if exists trg_wh_movement_owner on public.warehouse_stock_movements;
drop function if exists public.wh_movement_owner_guard();
drop index if exists public.warehouse_stock_movements_owner_idx;
drop index if exists public.warehouse_stock_movements_lot_idx;
alter table public.warehouse_stock_movements drop column if exists lot_id;
alter table public.warehouse_stock_movements drop column if exists owner_id;
drop trigger if exists trg_wh_lot_owner on public.wh_lots;
drop function if exists public.wh_lot_owner_guard();
drop index if exists public.wh_lots_owner_idx;
alter table public.wh_lots drop column if exists owner_id;

drop trigger if exists trg_ds_product_private_visibility on public.dropship_products;
drop function if exists public.ds_product_private_visibility_guard();
drop trigger if exists trg_ds_variant_pool_guard on public.dropship_variants;
drop function if exists public.ds_variant_pool_guard();
drop function if exists public.stock_item_owner(uuid);
revoke select (pool_kind, private_owner_id) on public.dropship_variants from authenticated;
drop index if exists public.dropship_variants_private_owner_idx;
alter table public.dropship_variants drop constraint if exists dropship_variants_pool_shape;
alter table public.dropship_variants drop column if exists private_owner_id;
alter table public.dropship_variants drop column if exists pool_kind;

drop function if exists public.stock_owner_for_client(uuid);
drop trigger if exists trg_stock_owner_guard on public.stock_owners;
drop function if exists public.stock_owner_guard();
drop trigger if exists trg_stock_purchase_guard on public.stock_purchases;
drop function if exists public.stock_purchase_guard();
drop table if exists public.stock_purchases;
drop table if exists public.private_pools;
drop sequence if exists public.private_pools_code_seq;
drop function if exists public.stock_owner_octopus();
drop table if exists public.stock_owners;
