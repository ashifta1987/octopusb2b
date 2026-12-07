-- 297 · Stock pools, pass 1: every unit of stock has an OWNER; the pool is derived from it.
--   owner = Octopus  → public (any approved merchant may sell it)
--   owner = merchant → private to that merchant (only they can sell it, nobody else sees it)
--   owner = client   → 3PL client stock (exists today, separated by item; now named as an owner too)
-- Design (see pools_findings.md): a dropship variant has exactly one item (unique), and an item's stock belongs to exactly one
-- owner — the variant's pool owner (private_owner_id for a private variant, Octopus for a public one; the client for a 3PL SKU).
-- A merchant's private stock of a product that is also sold publicly is a separate private product/variant (own item), the same
-- way 3PL client SKUs are separated today. That makes "a public order allocates only Octopus stock" and "a private order never
-- falls through to Octopus stock" hold by construction, and the database refuses any movement or lot that disagrees.
--   · stock_owners (Octopus singleton, 3PL clients, merchants — a merchant row only after a stock purchase's title transferred)
--   · private_pools, stock_purchases (request → … → stocked; title transfer recorded on the purchase)
--   · dropship_variants.pool_kind / private_owner_id (private ⇒ owner set AND the product visible only to that merchant;
--     the pool can't change while any unit is on hand)
--   · warehouse_stock_movements.owner_id NOT NULL (+ lot_id), wh_lots.owner_id NOT NULL — derived and checked by triggers, so the
--     ~20 existing callers keep working unchanged
--   · warehouse_stock_owners: balance per (warehouse, item, owner), kept by the ledger; the total per (warehouse, item) stays in
--     warehouse_stock and must always equal the sum over owners
--   · variant_stock view regrained to (variant, location, owner); sellable / short-stock checks read the pool owner's balance

-- ───────── 1. owners ─────────
create table if not exists public.stock_owners (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('octopus', 'merchant', 'client')),
  -- SET NULL: a deleted (demo) organisation leaves its owner row as a named tombstone, so the ledger rows that point at it stay
  org_id uuid references public.organizations(id) on delete set null,
  display_name text not null check (length(btrim(display_name)) between 1 and 160),
  created_at timestamptz not null default now(),
  constraint stock_owners_org_shape check (kind <> 'octopus' or org_id is null)
);
create unique index if not exists stock_owners_octopus_uidx on public.stock_owners ((kind)) where kind = 'octopus';
create unique index if not exists stock_owners_kind_org_uidx on public.stock_owners (kind, org_id) where org_id is not null;
comment on table public.stock_owners is
  'Who owns a unit of stock. Pool is derived: octopus = public, merchant = private to that merchant, client = 3PL client. A merchant row exists only once a stock purchase has transferred title.';
insert into public.stock_owners (kind, display_name) values ('octopus', 'Octopus stock') on conflict do nothing;

create or replace function public.stock_owner_octopus()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.stock_owners where kind = 'octopus'
$$;
revoke all on function public.stock_owner_octopus() from public, anon;
grant execute on function public.stock_owner_octopus() to authenticated, service_role;

-- ───────── 2. private pools and stock purchases ─────────
create sequence if not exists public.private_pools_code_seq start 1001;
create table if not exists public.private_pools (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('PP-' || nextval('public.private_pools_code_seq')::text),
  merchant_id uuid not null references public.organizations(id) on delete restrict,
  variant_id uuid references public.dropship_variants(id) on delete restrict,
  sourcing_product_id uuid references public.products(id) on delete set null,
  status text not null default 'requested' check (status in ('requested', 'quoted', 'paid', 'in_production', 'stocked', 'closing', 'closed')),
  requested_qty integer check (requested_qty is null or requested_qty > 0),
  wants_branding boolean not null default false,
  target_market char(2) check (target_market is null or target_market ~ '^[A-Z]{2}$'),
  request_note text check (request_note is null or length(request_note) <= 2000),
  agreed_unit_cost_cents bigint check (agreed_unit_cost_cents is null or agreed_unit_cost_cents > 0),
  agreed_qty integer check (agreed_qty is null or agreed_qty > 0),
  brand_project_id uuid references public.brand_projects(id) on delete restrict,
  moq_pool_id uuid references public.pools(id) on delete restrict,
  exclusive boolean not null default true,
  storage_free_until date,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint private_pools_quoted check (status in ('requested', 'closed') or (agreed_unit_cost_cents is not null and agreed_qty is not null)),
  constraint private_pools_closed check ((status = 'closed') = (closed_at is not null))
);
create index if not exists private_pools_merchant_idx on public.private_pools (merchant_id, status);
create index if not exists private_pools_variant_idx on public.private_pools (variant_id);
create index if not exists private_pools_brand_idx on public.private_pools (brand_project_id);
create index if not exists private_pools_moq_idx on public.private_pools (moq_pool_id);
create index if not exists private_pools_sourcing_idx on public.private_pools (sourcing_product_id);
create index if not exists private_pools_created_by_idx on public.private_pools (created_by);
comment on table public.private_pools is 'A merchant''s private stock: requested → quoted → paid → in_production → stocked → closing → closed. The stock itself is identified by its owner, never by this row.';

create table if not exists public.stock_purchases (
  id uuid primary key default gen_random_uuid(),
  private_pool_id uuid not null references public.private_pools(id) on delete restrict,
  merchant_id uuid not null references public.organizations(id) on delete restrict,
  qty integer not null check (qty > 0),
  unit_cost_cents bigint not null check (unit_cost_cents > 0),
  total_cents bigint not null check (total_cents > 0),
  invoice_id uuid references public.documents(id) on delete restrict,
  paid_at timestamptz,
  title_transferred_at timestamptz,
  created_at timestamptz not null default now(),
  constraint stock_purchases_total check (total_cents = qty::bigint * unit_cost_cents),
  constraint stock_purchases_title_after_payment check (title_transferred_at is null or (paid_at is not null and title_transferred_at >= paid_at))
);
create index if not exists stock_purchases_pool_idx on public.stock_purchases (private_pool_id);
create index if not exists stock_purchases_merchant_idx on public.stock_purchases (merchant_id);
create index if not exists stock_purchases_invoice_idx on public.stock_purchases (invoice_id);
comment on table public.stock_purchases is 'Stock a merchant buys up front. Title transfers only after payment has cleared; only then may the merchant own stock.';

create or replace function public.stock_purchase_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.merchant_id is distinct from (select merchant_id from public.private_pools where id = new.private_pool_id) then
    raise exception 'POOL_MERCHANT_MISMATCH: a stock purchase belongs to the merchant of its private pool';
  end if;
  if tg_op = 'UPDATE' and old.title_transferred_at is not null and new.title_transferred_at is distinct from old.title_transferred_at then
    raise exception 'TITLE_FINAL: title transfer is recorded once and never changed';
  end if;
  return new;
end $$;
revoke all on function public.stock_purchase_guard() from public, anon, authenticated;
drop trigger if exists trg_stock_purchase_guard on public.stock_purchases;
create trigger trg_stock_purchase_guard before insert or update on public.stock_purchases for each row execute function public.stock_purchase_guard();

-- a merchant may own stock only once title has transferred on one of their stock purchases
create or replace function public.stock_owner_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.kind <> 'octopus' and new.org_id is null then raise exception 'OWNER_ORG_REQUIRED: a merchant or client owner names its organisation'; end if;
    if new.kind = 'merchant' and not exists (select 1 from public.stock_purchases sp where sp.merchant_id = new.org_id and sp.title_transferred_at is not null) then
      raise exception 'NO_TITLE: a merchant becomes a stock owner only after a stock purchase has been paid and title has transferred';
    end if;
    if new.kind = 'client' and not exists (select 1 from public.wh_clients c where c.org_id = new.org_id) then
      raise exception 'NOT_A_CLIENT: only a 3PL client can own client stock';
    end if;
  elsif new.kind is distinct from old.kind or (new.org_id is distinct from old.org_id and new.org_id is not null) then
    -- the only change allowed is the organisation going away (ON DELETE SET NULL); kind and organisation never change otherwise
    raise exception 'OWNER_FIXED: an owner''s kind and organisation never change';
  end if;
  return new;
end $$;
revoke all on function public.stock_owner_guard() from public, anon, authenticated;
drop trigger if exists trg_stock_owner_guard on public.stock_owners;
create trigger trg_stock_owner_guard before insert or update on public.stock_owners for each row execute function public.stock_owner_guard();

-- 3PL clients become named owners (their stock is already theirs, separated by item)
insert into public.stock_owners (kind, org_id, display_name)
select 'client', c.org_id, left(coalesce(o.name, 'Client'), 160) from public.wh_clients c join public.organizations o on o.id = c.org_id
on conflict do nothing;

create or replace function public.stock_owner_for_client(p_org uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from public.stock_owners where kind = 'client' and org_id = p_org;
  if v is null then
    insert into public.stock_owners (kind, org_id, display_name)
    select 'client', p_org, left(coalesce((select name from public.organizations where id = p_org), 'Client'), 160)
    on conflict do nothing returning id into v;
    if v is null then select id into v from public.stock_owners where kind = 'client' and org_id = p_org; end if;
  end if;
  return v;
end $$;
revoke all on function public.stock_owner_for_client(uuid) from public, anon, authenticated;
grant execute on function public.stock_owner_for_client(uuid) to service_role;

-- ───────── 3. variant pool ─────────
alter table public.dropship_variants add column if not exists pool_kind text not null default 'public';
alter table public.dropship_variants add column if not exists private_owner_id uuid references public.stock_owners(id) on delete restrict;
alter table public.dropship_variants drop constraint if exists dropship_variants_pool_shape;
alter table public.dropship_variants add constraint dropship_variants_pool_shape check (
  (pool_kind = 'public' and private_owner_id is null) or (pool_kind = 'private' and private_owner_id is not null));
create index if not exists dropship_variants_private_owner_idx on public.dropship_variants (private_owner_id);
grant select (pool_kind, private_owner_id) on public.dropship_variants to authenticated;
comment on column public.dropship_variants.pool_kind is
  'Which stock this variant sells: public = Octopus-owned units; private = only private_owner_id''s units, and the product is visible only to that merchant. Never falls through to Octopus stock.';

-- the one place the item → owner rule lives
create or replace function public.stock_item_owner(p_item uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_owner uuid;
begin
  select org_id into v_org from public.wh_client_skus where item_id = p_item;
  if v_org is not null then return public.stock_owner_for_client(v_org); end if;
  select private_owner_id into v_owner from public.dropship_variants where item_id = p_item and pool_kind = 'private';
  return coalesce(v_owner, public.stock_owner_octopus());
end $$;
revoke all on function public.stock_item_owner(uuid) from public, anon, authenticated;
grant execute on function public.stock_item_owner(uuid) to service_role;

create or replace function public.ds_variant_pool_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  o public.stock_owners;
  v_vis uuid;
begin
  if new.pool_kind = 'private' then
    select * into o from public.stock_owners where id = new.private_owner_id;
    if o.kind is distinct from 'merchant' then raise exception 'POOL_OWNER_NOT_MERCHANT: a private pool belongs to a merchant stock owner'; end if;
    select visible_to_org_id into v_vis from public.dropship_products where id = new.product_id;
    if v_vis is distinct from o.org_id then
      raise exception 'POOL_VISIBILITY_MISMATCH: a private variant''s product must be visible only to its owner (Visible to: that merchant)';
    end if;
  end if;
  if tg_op = 'UPDATE' and (new.pool_kind is distinct from old.pool_kind or new.private_owner_id is distinct from old.private_owner_id)
     and exists (select 1 from public.warehouse_stock s where s.item_id = new.item_id and s.on_hand_qty > 0) then
    raise exception 'POOL_HAS_STOCK: the pool can''t change while units are on hand — they belong to their current owner';
  end if;
  return new;
end $$;
revoke all on function public.ds_variant_pool_guard() from public, anon, authenticated;
drop trigger if exists trg_ds_variant_pool_guard on public.dropship_variants;
create trigger trg_ds_variant_pool_guard before insert or update of pool_kind, private_owner_id, product_id on public.dropship_variants
  for each row execute function public.ds_variant_pool_guard();

create or replace function public.ds_product_private_visibility_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.visible_to_org_id is distinct from old.visible_to_org_id and exists (
       select 1 from public.dropship_variants v join public.stock_owners o on o.id = v.private_owner_id
        where v.product_id = new.id and v.pool_kind = 'private' and o.org_id is distinct from new.visible_to_org_id) then
    raise exception 'POOL_VISIBILITY_MISMATCH: this product sells a merchant''s private stock, so it stays visible only to that merchant';
  end if;
  return new;
end $$;
revoke all on function public.ds_product_private_visibility_guard() from public, anon, authenticated;
drop trigger if exists trg_ds_product_private_visibility on public.dropship_products;
create trigger trg_ds_product_private_visibility before update of visible_to_org_id on public.dropship_products
  for each row execute function public.ds_product_private_visibility_guard();

-- ───────── 4. owner on lots and movements ─────────
-- backfill without rewriting every row: the column starts as Octopus (a constant default — no table rewrite, existing rows'
-- other CHECKs are not re-evaluated), then only rows of items with another owner (3PL client SKUs) are updated
do $$
declare v_octo uuid := public.stock_owner_octopus();
begin
  execute format('alter table public.wh_lots add column if not exists owner_id uuid not null default %L references public.stock_owners(id) on delete restrict', v_octo);
  execute format('alter table public.warehouse_stock_movements add column if not exists owner_id uuid not null default %L references public.stock_owners(id) on delete restrict', v_octo);
end $$;
alter table public.wh_lots alter column owner_id drop default;
alter table public.warehouse_stock_movements alter column owner_id drop default;
update public.wh_lots l set owner_id = public.stock_item_owner(l.item_id)
 where exists (select 1 from public.wh_client_skus cs where cs.item_id = l.item_id);
create index if not exists wh_lots_owner_idx on public.wh_lots (owner_id);

create or replace function public.wh_lot_owner_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.stock_item_owner(new.item_id);
begin
  if new.owner_id is null then new.owner_id := v_owner; end if;
  if new.owner_id is distinct from v_owner then
    raise exception 'LOT_OWNER_MISMATCH: these units belong to the item''s owner (%), not to the owner given', (select display_name from public.stock_owners where id = v_owner);
  end if;
  if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then raise exception 'LOT_OWNER_FIXED: a lot''s owner never changes'; end if;
  return new;
end $$;
revoke all on function public.wh_lot_owner_guard() from public, anon, authenticated;
drop trigger if exists trg_wh_lot_owner on public.wh_lots;
create trigger trg_wh_lot_owner before insert or update of owner_id, item_id on public.wh_lots for each row execute function public.wh_lot_owner_guard();

-- lot_id: no foreign key on purpose (like wh_order_id): ledger rows are immutable and demo wipes delete seed lots
alter table public.warehouse_stock_movements add column if not exists lot_id uuid;
-- the ledger is append-only; the one-time owner backfill is the only write it ever gets
alter table public.warehouse_stock_movements disable trigger trg_immutable_warehouse_stock_movements;
update public.warehouse_stock_movements m set owner_id = public.stock_item_owner(m.item_id)
 where exists (select 1 from public.wh_client_skus cs where cs.item_id = m.item_id);
alter table public.warehouse_stock_movements enable trigger trg_immutable_warehouse_stock_movements;
create index if not exists warehouse_stock_movements_owner_idx on public.warehouse_stock_movements (owner_id, item_id);
create index if not exists warehouse_stock_movements_lot_idx on public.warehouse_stock_movements (lot_id);

-- every movement gets its owner (and, for stock coming in, the lot it created in the same transaction); a movement that names a
-- different owner — e.g. a public order trying to allocate a merchant's units, or the reverse — is refused
create or replace function public.wh_movement_owner_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.stock_item_owner(new.item_id);
  v_guc uuid := nullif(current_setting('octopus.stock_owner_id', true), '')::uuid;
  l public.wh_lots;
begin
  if new.lot_id is null and new.kind in ('inbound', 'adjust_in') then
    select * into l from public.wh_lots x
     where x.item_id = new.item_id and x.warehouse_code = new.warehouse_id and x.created_at = now()
       and not exists (select 1 from public.warehouse_stock_movements m where m.lot_id = x.id)
     order by x.lot_code desc limit 1;
    new.lot_id := l.id;
  elsif new.lot_id is not null then
    select * into l from public.wh_lots where id = new.lot_id;
  end if;
  new.owner_id := coalesce(new.owner_id, v_guc, v_owner);
  if new.owner_id is distinct from v_owner then
    raise exception 'OWNER_MISMATCH: these units belong to %; a movement as % is refused (an order never allocates another owner''s stock)',
      (select display_name from public.stock_owners where id = v_owner), coalesce((select display_name from public.stock_owners where id = new.owner_id), 'another owner');
  end if;
  if l.id is not null and l.owner_id is distinct from new.owner_id then
    raise exception 'LOT_OWNER_MISMATCH: a movement''s owner must be its lot''s owner';
  end if;
  return new;
end $$;
revoke all on function public.wh_movement_owner_guard() from public, anon, authenticated;
drop trigger if exists trg_wh_movement_owner on public.warehouse_stock_movements;
create trigger trg_wh_movement_owner before insert on public.warehouse_stock_movements for each row execute function public.wh_movement_owner_guard();

-- ───────── 5. balance per owner ─────────
create table if not exists public.warehouse_stock_owners (
  warehouse_id text not null references public.warehouses(code) on delete restrict,
  item_id uuid not null references public.item_master(id) on delete restrict,
  owner_id uuid not null references public.stock_owners(id) on delete restrict,
  on_hand_qty integer not null default 0 check (on_hand_qty >= 0),
  reserved_qty integer not null default 0 check (reserved_qty >= 0),
  updated_at timestamptz not null default now(),
  primary key (warehouse_id, item_id, owner_id),
  constraint warehouse_stock_owners_reserved check (reserved_qty <= on_hand_qty)
);
create index if not exists warehouse_stock_owners_owner_idx on public.warehouse_stock_owners (owner_id);
create index if not exists warehouse_stock_owners_item_idx on public.warehouse_stock_owners (item_id);
comment on table public.warehouse_stock_owners is
  'Stock per (warehouse, item, owner), kept by the ledger trigger only. warehouse_stock is the total per (warehouse, item) and always equals the sum over owners.';
alter table public.warehouse_stock_owners enable row level security;
drop policy if exists warehouse_stock_owners_staff_read on public.warehouse_stock_owners;
create policy warehouse_stock_owners_staff_read on public.warehouse_stock_owners for select to authenticated
  using (public.is_staff() and not public.distributor_restricted());
revoke all on public.warehouse_stock_owners from public, anon, authenticated, service_role;
grant select on public.warehouse_stock_owners to authenticated, service_role;

insert into public.warehouse_stock_owners (warehouse_id, item_id, owner_id, on_hand_qty, reserved_qty)
select s.warehouse_id, s.item_id, public.stock_item_owner(s.item_id), s.on_hand_qty, s.reserved_qty from public.warehouse_stock s
on conflict do nothing;

create or replace function public.wh_movement_owner_balance()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r public.warehouse_stock_owners;
  v_on integer;
  v_res integer;
  ws public.warehouse_stock;
begin
  insert into public.warehouse_stock_owners as b (warehouse_id, item_id, owner_id, on_hand_qty, reserved_qty)
  values (new.warehouse_id, new.item_id, new.owner_id, 0, 0)
  on conflict (warehouse_id, item_id, owner_id) do nothing;
  select * into r from public.warehouse_stock_owners
   where warehouse_id = new.warehouse_id and item_id = new.item_id and owner_id = new.owner_id for update;
  v_on := r.on_hand_qty + new.on_hand_delta;
  v_res := r.reserved_qty + new.reserved_delta;
  if v_on < 0 or v_res < 0 or v_res > v_on then
    raise exception 'OWNER_STOCK_SHORT: % has % on hand and % reserved of this item here; this % of % would go below zero — other owners'' units are never used',
      (select display_name from public.stock_owners where id = new.owner_id), r.on_hand_qty, r.reserved_qty, new.kind, new.qty;
  end if;
  update public.warehouse_stock_owners set on_hand_qty = v_on, reserved_qty = v_res, updated_at = now()
   where warehouse_id = new.warehouse_id and item_id = new.item_id and owner_id = new.owner_id;
  -- the total must equal the sum over owners (nothing may drift)
  select * into ws from public.warehouse_stock where warehouse_id = new.warehouse_id and item_id = new.item_id;
  if (select coalesce(sum(on_hand_qty), 0) from public.warehouse_stock_owners where warehouse_id = new.warehouse_id and item_id = new.item_id) <> coalesce(ws.on_hand_qty, 0)
     or (select coalesce(sum(reserved_qty), 0) from public.warehouse_stock_owners where warehouse_id = new.warehouse_id and item_id = new.item_id) <> coalesce(ws.reserved_qty, 0) then
    raise exception 'OWNER_BALANCE_DRIFT: stock per owner no longer adds up to the warehouse total for this item';
  end if;
  return new;
end $$;
revoke all on function public.wh_movement_owner_balance() from public, anon, authenticated;
drop trigger if exists trg_wh_movement_owner_balance on public.warehouse_stock_movements;
create trigger trg_wh_movement_owner_balance after insert on public.warehouse_stock_movements for each row execute function public.wh_movement_owner_balance();

-- ───────── 6. readers: view regrained, sellable / short checks read the pool owner's units ─────────
drop view if exists public.variant_stock;
create view public.variant_stock with (security_invoker = true) as
  select v.id as variant_id, v.product_id, v.model_no, v.item_id, p.fulfilment_type as stock_mode,
         s.warehouse_id as warehouse_code, s.on_hand_qty as on_hand, s.reserved_qty as reserved,
         s.on_hand_qty - s.reserved_qty as available, v.buffer_qty, s.updated_at,
         s.owner_id, o.kind as owner_kind, case o.kind when 'octopus' then 'public' when 'merchant' then 'private' else 'client' end as pool,
         v.pool_kind
    from public.dropship_variants v
    join public.dropship_products p on p.id = v.product_id
    join public.warehouse_stock_owners s on s.item_id = v.item_id
    join public.stock_owners o on o.id = s.owner_id;
comment on view public.variant_stock is
  'Staff read of on hand / reserved / available per dropship variant, warehouse and OWNER (pool derived from the owner: Octopus = public, merchant = private). security_invoker: staff only.';
revoke all on public.variant_stock from anon, authenticated, service_role;
grant select on public.variant_stock to authenticated, service_role;

-- the units a variant may sell: its pool owner's, at that warehouse
create or replace function public.ds_variant_pool_stock(p_variant_id uuid, p_warehouse_id text default public.default_warehouse_code())
returns table (on_hand integer, reserved integer)
language sql stable security definer set search_path = public as $$
  select coalesce(b.on_hand_qty, 0), coalesce(b.reserved_qty, 0)
    from public.dropship_variants v
    left join public.warehouse_stock_owners b
      on b.item_id = v.item_id and b.warehouse_id = coalesce(nullif(btrim(coalesce(p_warehouse_id, '')), ''), public.default_warehouse_code())
     and b.owner_id = coalesce(v.private_owner_id, public.stock_owner_octopus())
   where v.id = p_variant_id
$$;
revoke all on function public.ds_variant_pool_stock(uuid, text) from public, anon, authenticated;
grant execute on function public.ds_variant_pool_stock(uuid, text) to service_role;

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
  v_on integer;
  v_res integer;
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
    -- 297: only the variant's pool owner's units (Octopus for public, the merchant for private) — never another owner's
    select s.on_hand, s.reserved into v_on, v_res from public.ds_variant_pool_stock(v_var.id, v_wh) s;
    return greatest(coalesce(v_on, 0) - coalesce(v_res, 0) - v_var.buffer_qty, 0);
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
  -- 297: measured against the units of each line's pool owner (a private order never counts Octopus units, and vice versa)
  select exists (
    select 1
      from (select i.item_id, sum(i.qty)::int as qty from public.store_order_items i
             where i.store_order_id = p_so and i.fulfilment_type = 'fast_ship' group by i.item_id) need
      left join public.warehouse_stock_owners s on s.warehouse_id = public.default_warehouse_code() and s.item_id = need.item_id
                                               and s.owner_id = public.stock_item_owner(need.item_id)
     where greatest(0, coalesce(s.on_hand_qty, 0) - coalesce(s.reserved_qty, 0)) < need.qty
       and not exists (select 1 from public.warehouse_stock_movements m where m.store_order_id = p_so and m.item_id = need.item_id and m.kind = 'reserve'))
$$;

-- ───────── 7. RLS on the new tables ─────────
alter table public.stock_owners enable row level security;
drop policy if exists stock_owners_read on public.stock_owners;
create policy stock_owners_read on public.stock_owners for select to authenticated
  using ((public.is_staff() and not public.distributor_restricted()) or org_id in (select public.my_org_ids()));
revoke all on public.stock_owners from public, anon, authenticated;
grant select on public.stock_owners to authenticated;
grant all on public.stock_owners to service_role;

alter table public.private_pools enable row level security;
drop policy if exists private_pools_read on public.private_pools;
create policy private_pools_read on public.private_pools for select to authenticated
  using ((public.is_staff() and not public.distributor_restricted()) or merchant_id in (select public.my_org_ids()));
revoke all on public.private_pools from public, anon, authenticated;
grant select on public.private_pools to authenticated;
grant all on public.private_pools to service_role;

alter table public.stock_purchases enable row level security;
drop policy if exists stock_purchases_read on public.stock_purchases;
create policy stock_purchases_read on public.stock_purchases for select to authenticated
  using ((public.is_staff() and not public.distributor_restricted()) or merchant_id in (select public.my_org_ids()));
revoke all on public.stock_purchases from public, anon, authenticated;
grant select on public.stock_purchases to authenticated;
grant all on public.stock_purchases to service_role;
