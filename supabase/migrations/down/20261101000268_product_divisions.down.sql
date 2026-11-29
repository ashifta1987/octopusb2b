-- Roll back 20261101000268_product_divisions.sql cleanly (EMPTY up -> down schema diff)

drop function if exists public.moderation_tab_counts(uuid, uuid);

drop trigger if exists trg_suppliers_sync_products_division on public.suppliers;
drop function if exists public.suppliers_sync_products_division();

drop trigger if exists trg_products_set_division on public.products;
drop function if exists public.products_set_division();

drop trigger if exists trg_suppliers_set_division on public.suppliers;
drop function if exists public.suppliers_set_division();

-- Drop portal_products() temporarily so products.division_id can be dropped cleanly, then restore 210 definition
drop function if exists public.portal_products();

drop index if exists public.products_div_status_idx;
drop index if exists public.products_division_idx;
alter table public.products drop constraint if exists products_division_fk;
alter table public.products drop column if exists division_id;

drop index if exists public.suppliers_division_idx;
alter table public.suppliers drop constraint if exists suppliers_division_fk;
alter table public.suppliers drop column if exists division_id;

create or replace function public.portal_products() returns setof public.products
language sql stable security definer set search_path = public as $$
  select p.* from public.products p where can('products', 'view') or is_my_supplier(p.supplier_id)
$$;
revoke all on function public.portal_products() from public, anon;
grant execute on function public.portal_products() to authenticated, service_role;
