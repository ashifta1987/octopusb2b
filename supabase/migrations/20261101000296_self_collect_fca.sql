-- 296 · Self-collect (buyer-arranged carriage, FCA Octopus warehouse).
-- A merchant may choose, per unpaid order, "Buyer collects": their own courier collects from the Octopus warehouse and they pay
-- product + processing only (plus VAT where it applies). Only own-warehouse ('fast_ship') products whose editor switched on
-- "Buyer may collect" qualify; supplier ('extended_catalog') products never do. The only address ever revealed is the Octopus
-- warehouse's — never a supplier or factory.
--   · dropship_products.self_collect_enabled (guarded: fast_ship only; switched off automatically on a move to the supplier catalogue)
--   · store_orders.fulfilment_mode; incoterm gains FCA (EXW is never added); shipping_cents / shipping_method become nullable, and a
--     shape CHECK keeps them required for every Octopus-ships order and absent (NULL, not zero) for every collection order
--   · ds_collections (one per collection order): awaiting_payment → ready (packed) → booked (merchant) → collected (warehouse
--     hand-over with the collector's name and a proof file). No label, no tracking row.
--   · labels and freight pallets are refused by the database for collection orders
--   · the invoice of a collection order has no shipping or duty line (those values do not exist on the order) and carries the FCA notes
-- Additive except the two NOT NULL relaxations above (owner-approved recommendation 4 of the self-collect plan).

-- ───────── 1. product switch ─────────
alter table public.dropship_products add column if not exists self_collect_enabled boolean not null default false;
comment on column public.dropship_products.self_collect_enabled is
  'Buyer may collect (FCA Octopus warehouse). Only for own-warehouse (fast_ship) products; the database refuses it otherwise and switches it off when a product moves to the supplier catalogue.';

-- dropship_products uses column-level SELECT grants; the flag is not internal (staff editor + merchant-safe)
grant select (self_collect_enabled) on public.dropship_products to authenticated;

create or replace function public.ds_guard_self_collect_flag()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.fulfilment_type is distinct from 'fast_ship' then
    if tg_op = 'UPDATE' and old.fulfilment_type = 'fast_ship' and new.self_collect_enabled and old.self_collect_enabled then
      new.self_collect_enabled := false;   -- moved to the supplier catalogue: nothing in our warehouse to collect
    elsif new.self_collect_enabled then
      raise exception 'SELF_COLLECT_OWN_STOCK_ONLY: Buyer collection is only possible for products stocked in an Octopus warehouse.';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ds_guard_self_collect_flag() from public, anon, authenticated;
drop trigger if exists trg_guard_dropship_self_collect on public.dropship_products;
create trigger trg_guard_dropship_self_collect before insert or update of self_collect_enabled, fulfilment_type on public.dropship_products
  for each row execute function public.ds_guard_self_collect_flag();

-- ───────── 2. order shape ─────────
alter table public.store_orders add column if not exists fulfilment_mode text not null default 'octopus_ships';
alter table public.store_orders drop constraint if exists store_orders_fulfilment_mode_check;
alter table public.store_orders add constraint store_orders_fulfilment_mode_check check (fulfilment_mode in ('octopus_ships', 'buyer_collects'));
alter table public.store_orders drop constraint if exists store_orders_incoterm_check;
alter table public.store_orders add constraint store_orders_incoterm_check check (incoterm in ('DDP', 'DAP', 'FCA'));
alter table public.store_orders alter column shipping_cents drop not null;
alter table public.store_orders alter column shipping_method drop not null;
alter table public.store_orders drop constraint if exists store_orders_fulfilment_shape;
alter table public.store_orders add constraint store_orders_fulfilment_shape check (
     (fulfilment_mode = 'octopus_ships' and incoterm in ('DDP', 'DAP') and shipping_cents is not null and shipping_method is not null)
  or (fulfilment_mode = 'buyer_collects' and incoterm = 'FCA' and shipping_cents is null and duties_cents is null
      and shipping_method is null and shipping_rate_card_id is null));
comment on column public.store_orders.fulfilment_mode is
  'octopus_ships (landed: product + processing + shipping + duties) or buyer_collects (FCA Octopus warehouse: product + processing only; no shipping or duty values exist on the order).';

-- items that keep an order from being collected (named by product, never by supplier)
create or replace function public.ds_order_collect_blockers(p_so uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct coalesce(dp.title, i.title_snapshot) order by coalesce(dp.title, i.title_snapshot)), '{}')
    from public.store_order_items i
    left join public.dropship_products dp on dp.id = i.product_id
   where i.store_order_id = p_so
     and (dp.id is null or dp.fulfilment_type is distinct from 'fast_ship' or not dp.self_collect_enabled)
$$;
revoke all on function public.ds_order_collect_blockers(uuid) from public, anon, authenticated;
grant execute on function public.ds_order_collect_blockers(uuid) to service_role;

create or replace function public.ds_guard_store_order_fulfilment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_bad text[];
begin
  if new.fulfilment_mode = 'buyer_collects' and (tg_op = 'INSERT' or old.fulfilment_mode is distinct from 'buyer_collects') then
    if coalesce(new.kind, 'store') = 'sample' then raise exception 'SELF_COLLECT_NOT_FOR_SAMPLES: Samples are shipped by Octopus.'; end if;
    v_bad := public.ds_order_collect_blockers(new.id);
    if tg_op = 'UPDATE' and cardinality(v_bad) > 0 then
      raise exception 'SELF_COLLECT_INELIGIBLE: % % not stocked in our warehouse for collection, so this order can only be shipped by Octopus.',
        array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end;
    end if;
  end if;
  if tg_op = 'UPDATE' and new.fulfilment_mode is distinct from old.fulfilment_mode and old.payment_state <> 'unpaid' then
    raise exception 'DELIVERY_LOCKED: The delivery choice is fixed once the order is paid.';
  end if;
  return new;
end $$;
revoke all on function public.ds_guard_store_order_fulfilment() from public, anon, authenticated;
drop trigger if exists trg_guard_store_order_fulfilment on public.store_orders;
create trigger trg_guard_store_order_fulfilment before insert or update of fulfilment_mode on public.store_orders
  for each row execute function public.ds_guard_store_order_fulfilment();

-- order timeline gains the collection steps
alter table public.dropship_order_events drop constraint if exists dropship_order_events_kind_check;
alter table public.dropship_order_events add constraint dropship_order_events_kind_check check (kind in (
  'received', 'held', 'hold_cleared', 'charged', 'awaiting_funds', 'charge_failed', 'expired', 'cancel_accepted', 'cancel_rejected',
  'address_updated', 'address_problem', 'refunded', 'handed_to_warehouse', 'protection_released', 'shipped',
  'delivery_changed', 'collection_ready', 'collection_booked', 'collected'));

-- ───────── 3. collections ─────────
create table if not exists public.ds_collections (
  id uuid primary key default gen_random_uuid(),
  store_order_id uuid not null unique references public.store_orders(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  warehouse_code text not null references public.warehouses(code) on delete restrict,
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'ready', 'booked', 'collected', 'cancelled')),
  -- the Octopus-ships pricing the order had before "Buyer collects" was chosen; restored if the merchant switches back. Staff only.
  ship_snapshot jsonb not null,
  ready_at timestamptz,
  collection_date date,
  carrier_name text check (carrier_name is null or length(btrim(carrier_name)) between 2 and 80),
  carrier_ref text check (carrier_ref is null or length(btrim(carrier_ref)) between 2 and 80),
  booked_at timestamptz,
  booked_by uuid references auth.users(id) on delete set null,
  collected_by_name text check (collected_by_name is null or length(btrim(collected_by_name)) between 2 and 120),
  proof_path text,
  released_at timestamptz,
  released_by uuid references auth.users(id) on delete set null,
  release_note text check (release_note is null or length(release_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ds_collections_ready check (status in ('awaiting_payment', 'cancelled') or ready_at is not null),
  constraint ds_collections_booked check (status not in ('booked') or (collection_date is not null and carrier_name is not null and booked_at is not null)),
  -- user ids are ON DELETE SET NULL, so completeness is checked on the timestamps and texts (lesson of 294)
  constraint ds_collections_collected check (status <> 'collected'
    or (collected_by_name is not null and proof_path is not null and released_at is not null and carrier_name is not null))
);
create index if not exists ds_collections_org_idx on public.ds_collections (org_id, status);
create index if not exists ds_collections_wh_idx on public.ds_collections (warehouse_code, status);
create index if not exists ds_collections_booked_by_idx on public.ds_collections (booked_by);
create index if not exists ds_collections_released_by_idx on public.ds_collections (released_by);
comment on table public.ds_collections is
  'Self-collect: one row per buyer_collects store order. Collection is only ever at the Octopus warehouse (warehouse_code). Merchants read their own rows without ship_snapshot; every write goes through functions.';

alter table public.ds_collections enable row level security;
drop policy if exists ds_collections_read on public.ds_collections;
create policy ds_collections_read on public.ds_collections for select to authenticated
  using (org_id in (select public.my_org_ids()) or (public.is_staff() and not public.distributor_restricted()));
revoke all on public.ds_collections from public, anon, authenticated;
grant select (id, store_order_id, org_id, warehouse_code, status, ready_at, collection_date, carrier_name, carrier_ref, booked_at,
              collected_by_name, released_at, created_at, updated_at) on public.ds_collections to authenticated;
grant all on public.ds_collections to service_role;

-- the collection point: the Octopus warehouse only (name, address, hours, phone) — never a supplier or factory
create or replace function public.ds_collection_point(p_warehouse text default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('warehouse_code', w.code, 'name', 'Octopus warehouse · ' || w.name, 'city', w.city, 'province', w.province,
                            'country', w.country, 'address', nullif(btrim(coalesce(w.address, '')), ''),
                            'hours', nullif(btrim(coalesce(w.hours, '')), ''), 'phone', nullif(btrim(coalesce(w.phone, '')), ''),
                            'address_set', nullif(btrim(coalesce(w.address, '')), '') is not null)
    from public.warehouses w
   where w.code = coalesce(p_warehouse, public.default_warehouse_code(), 'FS-01')
$$;
revoke all on function public.ds_collection_point(text) from public, anon;
grant execute on function public.ds_collection_point(text) to authenticated, service_role;

-- ───────── 4. choosing the delivery (merchant, per unpaid order) ─────────
create or replace function public.ds_order_set_fulfilment(p_so uuid, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
  so public.store_orders;
  c public.ds_collections;
  v_bad text[];
  v_sub bigint;
  v_vat record;
  v_entity uuid := public.current_legal_entity_id(now());
  v_wh text;
  x public.dropship_order_intake;
begin
  if p_mode is null or p_mode not in ('octopus_ships', 'buyer_collects') then raise exception 'INVALID_INPUT: Choose how the order is delivered.'; end if;
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if not (public.is_staff() and not public.distributor_restricted() and public.in_division(division_id_of('DS'))) then
    v_org := public.ds_org_read();
    if so.org_id is distinct from v_org then raise exception 'NOT_FOUND: This order was not found.'; end if;
    perform public.ds_feature_guard('orders');
  end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SELF_COLLECT_NOT_FOR_SAMPLES: Samples are shipped by Octopus.'; end if;
  if so.payment_state <> 'unpaid' then raise exception 'DELIVERY_LOCKED: The delivery choice is fixed once the order is paid.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  if so.fulfilment_mode = p_mode then
    return jsonb_build_object('ok', true, 'unchanged', true, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents);
  end if;

  if p_mode = 'buyer_collects' then
    v_bad := public.ds_order_collect_blockers(so.id);
    if cardinality(v_bad) > 0 then
      return jsonb_build_object('ok', false, 'code', 'SELF_COLLECT_INELIGIBLE', 'items', to_jsonb(v_bad),
        'message', format('%s %s not stocked in our warehouse for collection, so this order can only be shipped by Octopus.',
                          array_to_string(v_bad, ', '), case when cardinality(v_bad) = 1 then 'is' else 'are' end));
    end if;
    v_sub := so.product_cents + so.processing_cents;
    select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
    v_wh := (public.ds_collection_point(null) ->> 'warehouse_code');
    insert into public.ds_collections (store_order_id, org_id, warehouse_code, status, ship_snapshot)
    values (so.id, so.org_id, v_wh, 'awaiting_payment', jsonb_build_object(
      'shipping_method', so.shipping_method, 'incoterm', so.incoterm, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
      'subtotal_cents', so.subtotal_cents, 'vat_rate_bp', so.vat_rate_bp, 'vat_cents', so.vat_cents, 'vat_label', so.vat_label,
      'total_cents', so.total_cents, 'shipping_rate_card_id', so.shipping_rate_card_id, 'duty_rate_version_id', so.duty_rate_version_id))
    on conflict (store_order_id) do update set status = 'awaiting_payment', ship_snapshot = excluded.ship_snapshot, warehouse_code = excluded.warehouse_code,
      ready_at = null, collection_date = null, carrier_name = null, carrier_ref = null, booked_at = null, booked_by = null, updated_at = now();
    update public.store_orders
       set fulfilment_mode = 'buyer_collects', incoterm = 'FCA', shipping_method = null, shipping_cents = null, duties_cents = null,
           shipping_rate_card_id = null, duty_rate_version_id = null,
           subtotal_cents = v_sub, vat_rate_bp = coalesce(v_vat.vat_rate_bp, 0), vat_cents = coalesce(v_vat.vat_cents, 0), vat_label = v_vat.vat_label,
           total_cents = v_vat.total_cents, updated_at = now()
     where id = so.id;
    -- duties do not apply to a collection order: an "unknown duty" hold no longer stands in the way
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    if x.hold_code = 'duty_unknown' then perform public.ds_order_set_hold(so.id, null, 'Buyer collects: duties are the buyer''s at destination.'); end if;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Buyer collects',
      format('Your carrier collects from the Octopus warehouse (FCA). You pay product and processing only: %s. Liability passes to your carrier at hand-over.',
             public.ds_order_usd(v_vat.total_cents)), v_vat.total_cents);
  else
    select * into c from public.ds_collections where store_order_id = so.id for update;
    if c.id is null then raise exception 'NO_SNAPSHOT: This order has no earlier shipping price to restore.'; end if;
    update public.store_orders
       set fulfilment_mode = 'octopus_ships', incoterm = c.ship_snapshot ->> 'incoterm', shipping_method = c.ship_snapshot ->> 'shipping_method',
           shipping_cents = (c.ship_snapshot ->> 'shipping_cents')::bigint, duties_cents = (c.ship_snapshot ->> 'duties_cents')::bigint,
           shipping_rate_card_id = (c.ship_snapshot ->> 'shipping_rate_card_id')::uuid, duty_rate_version_id = (c.ship_snapshot ->> 'duty_rate_version_id')::uuid,
           subtotal_cents = (c.ship_snapshot ->> 'subtotal_cents')::bigint, vat_rate_bp = coalesce((c.ship_snapshot ->> 'vat_rate_bp')::int, 0),
           vat_cents = coalesce((c.ship_snapshot ->> 'vat_cents')::bigint, 0), vat_label = c.ship_snapshot ->> 'vat_label',
           total_cents = (c.ship_snapshot ->> 'total_cents')::bigint, updated_at = now()
     where id = so.id;
    delete from public.ds_collections where id = c.id;
    perform public.ds_order_event(so.id, so.org_id, 'delivery_changed', 'Octopus ships', 'Octopus ships this order to the buyer again.',
      (c.ship_snapshot ->> 'total_cents')::bigint);
  end if;
  select * into so from public.store_orders where id = so.id;
  perform write_audit('ds_order.fulfilment_set', 'store_orders', so.id::text,
    jsonb_build_object('order_number', so.order_number, 'fulfilment_mode', so.fulfilment_mode, 'total_cents', so.total_cents));
  return jsonb_build_object('ok', true, 'fulfilment_mode', so.fulfilment_mode, 'incoterm', so.incoterm, 'product_cents', so.product_cents,
    'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents, 'duties_cents', so.duties_cents,
    'subtotal_cents', so.subtotal_cents, 'vat_cents', so.vat_cents, 'total_cents', so.total_cents);
end $$;
revoke all on function public.ds_order_set_fulfilment(uuid, text) from public, anon;
grant execute on function public.ds_order_set_fulfilment(uuid, text) to authenticated, service_role;

-- which of these unpaid orders may be collected, and why not (merchant orders list)
create or replace function public.ds_order_collect_options(p_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public.ds_org_read();
begin
  if p_ids is null or cardinality(p_ids) > 200 then raise exception 'INVALID_INPUT: Choose up to 200 orders.'; end if;
  return jsonb_build_object(
    'point', public.ds_collection_point(null),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('store_order_id', so.id, 'fulfilment_mode', so.fulfilment_mode,
               'blockers', to_jsonb(public.ds_order_collect_blockers(so.id)),
               'eligible', coalesce(so.kind, 'store') <> 'sample' and cardinality(public.ds_order_collect_blockers(so.id)) = 0))
        from public.store_orders so where so.id = any(p_ids) and so.org_id = v_org), '[]'::jsonb));
end $$;
revoke all on function public.ds_order_collect_options(uuid[]) from public, anon;
grant execute on function public.ds_order_collect_options(uuid[]) to authenticated, service_role;

-- ───────── 5. ready on packing; merchant books; warehouse releases ─────────
create or replace function public.ds_collection_on_wh_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
begin
  if new.store_order_id is not null and new.status is distinct from old.status then
    if new.status = 'packed' then
      update public.ds_collections set status = 'ready', ready_at = coalesce(ready_at, now()), warehouse_code = new.warehouse_code, updated_at = now()
       where store_order_id = new.store_order_id and status = 'awaiting_payment'
      returning org_id into v_org;
      if v_org is not null then
        perform public.ds_order_event(new.store_order_id, v_org, 'collection_ready', 'Ready for collection',
          'Packed and waiting at the Octopus warehouse. Book the collection with your carrier''s name and reference.', null);
      end if;
    elsif new.status = 'cancelled' then
      update public.ds_collections set status = 'cancelled', updated_at = now()
       where store_order_id = new.store_order_id and status in ('awaiting_payment', 'ready', 'booked');
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ds_collection_on_wh_status() from public, anon, authenticated;
drop trigger if exists trg_ds_collection_on_wh_status on public.wh_orders;
create trigger trg_ds_collection_on_wh_status after update of status on public.wh_orders
  for each row execute function public.ds_collection_on_wh_status();

create or replace function public.ds_collection_book(p_so uuid, p_date date, p_carrier text, p_ref text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.ds_org_read();
  c public.ds_collections;
  v_carrier text := nullif(btrim(coalesce(p_carrier, '')), '');
  v_ref text := nullif(btrim(coalesce(p_ref, '')), '');
begin
  perform public.ds_feature_guard('orders');
  select * into c from public.ds_collections where store_order_id = p_so and org_id = v_org for update;
  if c.id is null then raise exception 'NOT_FOUND: This order is not a collection order.'; end if;
  if c.status not in ('ready', 'booked') then
    raise exception 'NOT_READY: You can book once the order is packed and ready for collection (it is %).', replace(c.status, '_', ' ');
  end if;
  if p_date is null or p_date < (now() at time zone 'Asia/Shanghai')::date then raise exception 'INVALID_DATE: Choose today or a later date.'; end if;
  if v_carrier is null or length(v_carrier) not between 2 and 80 then raise exception 'CARRIER_REQUIRED: Enter your carrier''s name.'; end if;
  if v_ref is not null and length(v_ref) not between 2 and 80 then raise exception 'INVALID_REF: The carrier reference is 2 to 80 characters.'; end if;
  update public.ds_collections set status = 'booked', collection_date = p_date, carrier_name = v_carrier, carrier_ref = v_ref,
         booked_at = now(), booked_by = auth.uid(), updated_at = now() where id = c.id;
  perform public.ds_order_event(p_so, v_org, 'collection_booked', 'Collection booked',
    format('%s collects on %s%s. Liability passes to your carrier at hand-over.', v_carrier, to_char(p_date, 'DD Mon YYYY'),
           coalesce(' · ref ' || v_ref, '')), null);
  perform write_audit('ds_collection.booked', 'ds_collections', c.id::text, jsonb_build_object('date', p_date, 'carrier', v_carrier, 'ref', v_ref));
  return jsonb_build_object('ok', true, 'status', 'booked', 'point', public.ds_collection_point(c.warehouse_code));
end $$;
revoke all on function public.ds_collection_book(uuid, date, text, text) from public, anon;
grant execute on function public.ds_collection_book(uuid, date, text, text) to authenticated, service_role;

-- private bucket for hand-over proof (photo or signed note). Path: <WH>/<WO-code>/<uuid>.<jpg|png|webp|pdf>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wh-collection-proofs', 'wh-collection-proofs', false, 8388608, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

create or replace function public.wh_collection_proof_can_upload(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_name ~ '^[A-Z]{2,4}-[0-9]{2}/WO-[0-9]{6,}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'
     and exists (select 1 from public.wh_orders o join public.ds_collections c on c.store_order_id = o.store_order_id
                  where o.warehouse_code = split_part(p_name, '/', 1) and o.code = split_part(p_name, '/', 2)
                    and o.status = 'packed' and c.status in ('ready', 'booked'))
     and public.wh_can('dispatch', split_part(p_name, '/', 1))
$$;
revoke all on function public.wh_collection_proof_can_upload(text) from public, anon;
grant execute on function public.wh_collection_proof_can_upload(text) to authenticated, service_role;
drop policy if exists "wh collection proof upload" on storage.objects;
create policy "wh collection proof upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'wh-collection-proofs' and public.wh_collection_proof_can_upload(name));
drop policy if exists "wh collection proof read" on storage.objects;
create policy "wh collection proof read" on storage.objects for select to authenticated
  using (bucket_id = 'wh-collection-proofs' and public.wh_sees(split_part(name, '/', 1)));

-- hand-over at the warehouse: collector's name + proof file + carrier (from the booking, or typed now). The stock was already picked
-- when the order was packed; this records the hand-over only. The order is "shipped" (handed over) with NO label and NO tracking row.
create or replace function public.wh_collection_release(p_order_code text, p_collected_by text, p_proof_path text, p_carrier text default null,
                                                        p_carrier_ref text default null, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.wh_orders;
  c public.ds_collections;
  so public.store_orders;
  v_name text := nullif(btrim(coalesce(p_collected_by, '')), '');
  v_path text := btrim(coalesce(p_proof_path, ''));
  v_carrier text;
  v_ref text;
begin
  select * into o from public.wh_orders where code = upper(btrim(coalesce(p_order_code, ''))) for update;
  if o.id is null or not public.wh_sees(o.warehouse_code) then raise exception 'ORDER_NOT_FOUND: no order % here', upper(btrim(coalesce(p_order_code, ''))); end if;
  if not public.wh_can('dispatch', o.warehouse_code) then raise exception 'FORBIDDEN: packers, supervisors and admins hand over collections'; end if;
  select * into c from public.ds_collections where store_order_id = o.store_order_id for update;
  if c.id is null then raise exception 'NOT_A_COLLECTION: % is shipped by Octopus; use labels and dispatch', o.code; end if;
  if o.status <> 'packed' then raise exception 'ORDER_NOT_PACKED: % is %; a collection is handed over once packed', o.code, o.status; end if;
  if c.status not in ('ready', 'booked') then raise exception 'COLLECTION_NOT_READY: the collection is %', c.status; end if;
  perform public.wh_assert_store_order_open(o.store_order_id);
  select * into so from public.store_orders where id = o.store_order_id;
  if so.payment_state not in ('paid', 'held') then raise exception 'NOT_PAID: this order is not paid; do not hand it over'; end if;
  if v_name is null or length(v_name) not between 2 and 120 then raise exception 'COLLECTOR_REQUIRED: enter the name of the person collecting'; end if;
  v_carrier := coalesce(nullif(btrim(coalesce(p_carrier, '')), ''), c.carrier_name);
  v_ref := coalesce(nullif(btrim(coalesce(p_carrier_ref, '')), ''), c.carrier_ref);
  if v_carrier is null or length(v_carrier) not between 2 and 80 then raise exception 'CARRIER_REQUIRED: enter the collecting carrier'; end if;
  if v_path !~ ('^' || o.warehouse_code || '/' || o.code || '/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$') then
    raise exception 'PROOF_REQUIRED: attach a photo or signed note of the hand-over';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'wh-collection-proofs' and name = v_path) then
    raise exception 'PROOF_NOT_UPLOADED: upload the proof first';
  end if;
  update public.ds_collections
     set status = 'collected', collected_by_name = v_name, proof_path = v_path, carrier_name = v_carrier, carrier_ref = v_ref,
         released_at = now(), released_by = auth.uid(), release_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500), updated_at = now()
   where id = c.id;
  update public.wh_orders set status = 'shipped', shipped_at = now(), updated_at = now() where id = o.id;
  update public.store_orders set staff_stage = 'handed_over', updated_at = now()
   where id = so.id and staff_stage in ('paid_to_assign', 'packing', 'sourcing');
  perform public.ds_order_event(so.id, so.org_id, 'collected', 'Collected by buyer''s carrier',
    format('%s collected it from the Octopus warehouse%s. Liability passed to your carrier at hand-over.', v_carrier, coalesce(' · ref ' || v_ref, '')), null);
  perform write_audit('wh_collection.released', 'wh_orders', o.id::text,
    jsonb_build_object('code', o.code, 'carrier', v_carrier, 'ref', v_ref, 'collected_by', v_name, 'proof', v_path));
  return jsonb_build_object('ok', true, 'order_code', o.code, 'status', 'collected', 'carrier', v_carrier, 'carrier_ref', v_ref);
end $$;
revoke all on function public.wh_collection_release(text, text, text, text, text, text) from public, anon;
grant execute on function public.wh_collection_release(text, text, text, text, text, text) to authenticated, service_role;

-- Warehouse OS list of collection orders (staff)
create or replace function public.wh_collections_board(p_warehouse text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', c.id, 'status', c.status, 'warehouse_code', c.warehouse_code, 'order_number', so.order_number,
             'wh_order_code', o.code, 'wh_status', o.status, 'ready_at', c.ready_at, 'collection_date', c.collection_date,
             'carrier_name', c.carrier_name, 'carrier_ref', c.carrier_ref, 'collected_by_name', c.collected_by_name, 'released_at', c.released_at,
             'overdue', c.status in ('ready', 'booked') and c.ready_at < now() - interval '14 days')
           order by (c.status in ('ready', 'booked')) desc, c.collection_date nulls last, c.ready_at nulls last, c.created_at)
      from public.ds_collections c
      join public.store_orders so on so.id = c.store_order_id
      left join public.wh_orders o on o.store_order_id = c.store_order_id and o.status <> 'cancelled'
     where c.status <> 'awaiting_payment' and public.wh_sees(c.warehouse_code)
       and (p_warehouse is null or c.warehouse_code = p_warehouse)), '[]'::jsonb);
end $$;
revoke all on function public.wh_collections_board(text) from public, anon;
grant execute on function public.wh_collections_board(text) to authenticated, service_role;

-- ───────── 6. no label, no freight pallet, no store tracking push for collection orders ─────────
create or replace function public.wh_guard_collection_no_label()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order uuid;
begin
  if tg_table_name = 'wh_shipments' then v_order := new.order_id;
  else select p.order_id into v_order from public.wh_parcels p where p.id = new.parcel_id; end if;
  if exists (select 1 from public.wh_orders o join public.store_orders so on so.id = o.store_order_id
              where o.id = v_order and so.fulfilment_mode = 'buyer_collects') then
    raise exception 'COLLECTION_NO_LABEL: this order is collected by the buyer''s carrier at the warehouse; it gets no label and no pallet';
  end if;
  return new;
end $$;
revoke all on function public.wh_guard_collection_no_label() from public, anon, authenticated;
drop trigger if exists trg_wh_shipments_collection_guard on public.wh_shipments;
create trigger trg_wh_shipments_collection_guard before insert on public.wh_shipments
  for each row execute function public.wh_guard_collection_no_label();
drop trigger if exists trg_wh_freight_parcels_collection_guard on public.wh_freight_parcels;
create trigger trg_wh_freight_parcels_collection_guard before insert on public.wh_freight_parcels
  for each row execute function public.wh_guard_collection_no_label();

-- the store hears "fulfilled" with the merchant's own carrier and reference, never an Octopus tracking link
create or replace function public.c1_wh_order_shipped()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  so public.store_orders;
  c public.ds_collections;
begin
  if new.status = 'shipped' and old.status is distinct from 'shipped' and new.store_order_id is not null then
    select * into so from public.store_orders where id = new.store_order_id;
    if so.id is not null and coalesce((select s.send_tracking from public.dropship_channel_settings s where s.org_id = so.org_id and s.channel = so.channel), true) then
      if so.fulfilment_mode = 'buyer_collects' then
        select * into c from public.ds_collections where store_order_id = so.id;
        if c.carrier_ref is not null then
          perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'send_tracking', jsonb_build_object(
            'wh_order_code', new.code, 'tracking_token', null, 'tracking_numbers', jsonb_build_array(c.carrier_ref),
            'carrier', c.carrier_name, 'collected', true, 'shipped_at', coalesce(new.shipped_at, now())));
        end if;
      else
        perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'send_tracking', jsonb_build_object(
          'wh_order_code', new.code,
          'tracking_token', new.tracking_token,
          'tracking_numbers', coalesce((select jsonb_agg(s.code order by s.created_at)  -- 281: our reference, never the carrier's number
                                        from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided'), '[]'::jsonb),
          'carrier', (select s.carrier from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided' order by s.created_at limit 1),
          'shipped_at', coalesce(new.shipped_at, now())));
      end if;
    end if;
  end if;
  return new;
end $$;

-- risk passed to the merchant's carrier at hand-over: no Octopus lost / damaged claim (and so no reship) on a collection order.
-- Returns stay possible (a manual Order-problems case; no return label).
create or replace function public.ds_guard_collection_claims()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.kind in ('lost', 'damaged') and exists (select 1 from public.store_orders so where so.id = new.store_order_id and so.fulfilment_mode = 'buyer_collects') then
    raise exception 'COLLECTION_NO_CLAIM: Your carrier took this order over at the Octopus warehouse, so loss or damage in transit is claimed from your carrier.';
  end if;
  return new;
end $$;
revoke all on function public.ds_guard_collection_claims() from public, anon, authenticated;
drop trigger if exists trg_ds_cases_collection_guard on public.dropship_cases;
create trigger trg_ds_cases_collection_guard before insert on public.dropship_cases
  for each row execute function public.ds_guard_collection_claims();

-- ───────── 7. invoice notes (FCA) ─────────
-- the invoice lines already skip what does not exist (shipping NULL; duties only under DDP). The document carries the terms.
create or replace function public.ds_invoice_fca_terms()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text;
  v_wh text;
begin
  if new.doc_type = 'commercial_invoice' and new.data ? 'store_order_id' then
    select so.fulfilment_mode, coalesce(c.warehouse_code, 'FS-01') into v_mode, v_wh
      from public.store_orders so left join public.ds_collections c on c.store_order_id = so.id
     where so.id = (new.data ->> 'store_order_id')::uuid;
    if v_mode = 'buyer_collects' then
      new.data := new.data || jsonb_build_object('fulfilment_mode', 'buyer_collects', 'terms_notes', jsonb_build_array(
        format('Shipping — arranged by buyer (FCA %s)', (public.ds_collection_point(v_wh) ->> 'name')),
        'Import duties and taxes at destination are the buyer''s responsibility.',
        'Risk passes to the buyer''s carrier at hand-over.'));
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ds_invoice_fca_terms() from public, anon, authenticated;
drop trigger if exists trg_ds_invoice_fca_terms on public.documents;
create trigger trg_ds_invoice_fca_terms before insert on public.documents
  for each row execute function public.ds_invoice_fca_terms();
