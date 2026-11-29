-- Product & supplier divisions + moderation tab counts (29 Nov 2026).
--  1. Add suppliers.division_id (default Product Sourcing 'SRC'), backfill existing suppliers, NOT NULL + trigger on null.
--  2. Add products.division_id, backfill from each product's supplier (trigger keeps updated_at intact), NOT NULL, and keep
--     it synced via trigger on INSERT, on UPDATE when supplier_id/division_id changes, and when suppliers.division_id changes.
--  3. Audit-log the backfill (one audit_log row per table with counts). Delete nothing.
--  4. Grant SELECT(division_id) on public.products (non-supplier-identifying, non-cost column; matches shipments in 194),
--     refresh portal_products() so its SETOF public.products descriptor includes division_id, and add moderation_tab_counts().
-- Down: supabase/migrations/down/20261101000268_product_divisions.down.sql

-- ───────── 1. Columns, FKs, indexes & default ─────────
alter table public.suppliers add column if not exists division_id uuid;
alter table public.suppliers alter column division_id set default public.division_id_of('SRC');

alter table public.suppliers drop constraint if exists suppliers_division_fk;
alter table public.suppliers
  add constraint suppliers_division_fk foreign key (division_id) references public.divisions(id) on delete restrict;
create index if not exists suppliers_division_idx on public.suppliers (division_id);

alter table public.products add column if not exists division_id uuid;

alter table public.products drop constraint if exists products_division_fk;
alter table public.products
  add constraint products_division_fk foreign key (division_id) references public.divisions(id) on delete restrict;
create index if not exists products_division_idx on public.products (division_id);
create index if not exists products_div_status_idx on public.products (division_id, status) where archived_at is null;

-- ───────── 2. Triggers: supplier defaults 'SRC'; products always inherit from their supplier ─────────
create or replace function public.suppliers_set_division()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.division_id is null then
    new.division_id := public.division_id_of('SRC');
  end if;
  return new;
end $$;

drop trigger if exists trg_suppliers_set_division on public.suppliers;
create trigger trg_suppliers_set_division
  before insert or update of division_id on public.suppliers
  for each row execute function public.suppliers_set_division();

create or replace function public.products_set_division()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_div uuid;
begin
  select s.division_id into v_div from public.suppliers s where s.id = new.supplier_id;
  new.division_id := coalesce(v_div, public.division_id_of('SRC'));
  return new;
end $$;

drop trigger if exists trg_products_set_division on public.products;
create trigger trg_products_set_division
  before insert or update of supplier_id, division_id on public.products
  for each row execute function public.products_set_division();

-- ───────── 3. Backfill + audit + NOT NULL (preserve product updated_at timestamps) ─────────
do $$
declare
  v_src uuid := public.division_id_of('SRC');
  v_sup_updated bigint := 0;
  v_sup_total bigint := 0;
  v_prod_updated bigint := 0;
  v_prod_non_arch bigint := 0;
  v_prod_arch bigint := 0;
  v_has_trg boolean := false;
begin
  if v_src is null then
    raise exception 'DIVISION_SRC_MISSING: SRC division not found';
  end if;

  update public.suppliers
     set division_id = v_src
   where division_id is null;
  get diagnostics v_sup_updated = row_count;
  select count(*) into v_sup_total from public.suppliers;

  if v_sup_updated > 0 then
    perform public.write_audit(
      'division.backfill',
      'suppliers',
      'backfill_src',
      jsonb_build_object('division', 'SRC', 'updated', v_sup_updated, 'total', v_sup_total)
    );
  end if;

  select exists (
    select 1 from pg_trigger
     where tgrelid = 'public.products'::regclass and tgname = 'trg_products_updated'
  ) into v_has_trg;

  if v_has_trg then
    execute 'alter table public.products disable trigger trg_products_updated';
  end if;

  begin
    update public.products p
       set division_id = coalesce(
         (select s.division_id from public.suppliers s where s.id = p.supplier_id),
         v_src
       )
     where p.division_id is null;
    get diagnostics v_prod_updated = row_count;
  exception when others then
    if v_has_trg then
      execute 'alter table public.products enable trigger trg_products_updated';
    end if;
    raise;
  end;

  if v_has_trg then
    execute 'alter table public.products enable trigger trg_products_updated';
  end if;

  select
    count(*) filter (where status <> 'archived' and archived_at is null),
    count(*) filter (where status = 'archived' or archived_at is not null)
    into v_prod_non_arch, v_prod_arch
    from public.products;

  if v_prod_updated > 0 then
    perform public.write_audit(
      'division.backfill',
      'products',
      'backfill_src',
      jsonb_build_object(
        'division', 'SRC',
        'updated', v_prod_updated,
        'non_archived', v_prod_non_arch,
        'archived', v_prod_arch
      )
    );
  end if;
end $$;

alter table public.suppliers alter column division_id set not null;
alter table public.products alter column division_id set not null;

-- Keep existing products aligned if a supplier's division ever changes (registered after backfill)
create or replace function public.suppliers_sync_products_division()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.products
     set division_id = new.division_id
   where supplier_id = new.id
     and division_id is distinct from new.division_id;
  return new;
end $$;

drop trigger if exists trg_suppliers_sync_products_division on public.suppliers;
create trigger trg_suppliers_sync_products_division
  after update of division_id on public.suppliers
  for each row
  when (old.division_id is distinct from new.division_id)
  execute function public.suppliers_sync_products_division();

-- ───────── 4. Column grants + portal_products() + moderation tab counts ─────────
grant select (division_id) on public.products to anon, authenticated;

create or replace function public.portal_products() returns setof public.products
language sql stable security definer set search_path = public as $$
  select p.* from public.products p where can('products', 'view') or is_my_supplier(p.supplier_id)
$$;
revoke all on function public.portal_products() from public, anon;
grant execute on function public.portal_products() to authenticated, service_role;

create or replace function public.moderation_tab_counts(
  p_division uuid default null,
  p_supplier uuid default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
begin
  if v_role <> 'service_role' then
    if auth.uid() is null
       or distributor_restricted()
       or not (can('products', 'view') or can('products', 'approve')) then
      raise exception 'FORBIDDEN';
    end if;
  end if;

  return (
    select jsonb_build_object(
      'all', count(*) filter (where p.status <> 'archived' and p.archived_at is null),
      'submitted', count(*) filter (where p.status = 'submitted' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'in_review', count(*) filter (where p.status = 'in_review' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'hold', count(*) filter (where coalesce(p.moderation_hold, false) and p.status <> 'archived' and p.archived_at is null),
      'live', count(*) filter (where p.status = 'live' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'draft', count(*) filter (where p.status = 'draft' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'rejected', count(*) filter (where p.status = 'rejected' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'paused', count(*) filter (where p.status = 'paused' and not coalesce(p.moderation_hold, false) and p.archived_at is null),
      'archived', count(*) filter (where p.status = 'archived' or p.archived_at is not null)
    )
    from public.products p
    where (p_division is null or p.division_id = p_division)
      and (p_supplier is null or p.supplier_id = p_supplier)
  );
end $$;
revoke all on function public.moderation_tab_counts(uuid, uuid) from public, anon;
grant execute on function public.moderation_tab_counts(uuid, uuid) to authenticated, service_role;
