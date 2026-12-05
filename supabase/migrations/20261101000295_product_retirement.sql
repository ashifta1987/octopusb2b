-- Product retirement lifecycle (5 Dec 2026). Additive. Catalogue state and stock state are INDEPENDENT:
-- a catalogue transition never writes, zeroes, hides or deletes stock, and a stock movement never changes catalogue state.
--  1. dropship_products.status gains 'paused' (one click, reversible, no reason; hidden from merchants, no new orders,
--     store listings show out of stock). Columns archive_reason / archived_at / archived_by / paused_at / paused_by.
--  2. Archive guard (trigger, so the service role is held too):
--       reserved > 0  → ARCHIVE_BLOCKED (order count + quantity reserved) — no override;
--       on_hand  > 0  → ARCHIVE_REASON_REQUIRED unless archive_reason is set in the same write.
--     Archived → active directly is refused: unarchive goes to draft, and publishing re-runs the full checklist.
--  3. Delete guard (trigger): a product can be deleted only if it never had a stock movement, never appeared on an order,
--     has no linked documents and was never pushed to a merchant store. Otherwise: archive.
--  4. ds_retirement_status(ids[]) — per product: reserved + open orders, on hand per warehouse and bin, open inbound
--     notices, blocked lots, delete blockers, runbook steps. ds_archive_products(ids[], reason) — archives each product
--     that may be archived and reports per product which were skipped and why. ds_set_product_paused, ds_unarchive_product.
--  5. Stock disposal in Warehouse OS (wh_stock_disposals), each executed as an adjust_out movement through
--     record_warehouse_stock_movement (the ledger stays the only writer of on hand):
--       returned_to_supplier — RMA / reference + qty + the outbound shipment record (carrier, tracking, shipped at);
--       written_off          — reason code (damaged, lost, expired, shrinkage) + a SECOND approver ≠ the raiser.
--     Transfers to another warehouse already exist (wh_transfers: paired out / in). None of these touch catalogue state.
--  6. ds_variant_sellable_qty: a product that is not active sells 0 (paused / archived / draft never take orders).
-- Down: supabase/migrations/down/20261101000295_product_retirement.down.sql

-- ───────── 1. paused + retirement columns ─────────
alter table public.dropship_products drop constraint dropship_products_status_check;
alter table public.dropship_products add constraint dropship_products_status_check check (status in ('draft', 'active', 'paused', 'archived'));
alter table public.dropship_products
  add column archive_reason text check (archive_reason is null or length(archive_reason) <= 500),
  add column archived_at timestamptz,
  add column archived_by uuid references auth.users(id) on delete set null,
  add column paused_at timestamptz,
  add column paused_by uuid references auth.users(id) on delete set null;

-- stock of a product's variants, per warehouse (the same figures Warehouse OS shows)
create or replace function public.ds_product_stock(p_product_id uuid)
returns table (warehouse_code text, on_hand integer, reserved integer)
language sql
stable
security definer
set search_path = public
as $$
  select s.warehouse_id, sum(s.on_hand_qty)::integer, sum(s.reserved_qty)::integer
    from public.warehouse_stock s
   where s.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p_product_id)
   group by s.warehouse_id
$$;
revoke all on function public.ds_product_stock(uuid) from public, anon, authenticated;
grant execute on function public.ds_product_stock(uuid) to service_role;

create or replace function public.ds_product_open_orders(p_product_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  -- orders (store orders or warehouse orders) still holding a reservation on this product's items, from the ledger
  select count(*)::integer from (
    select coalesce(m.store_order_id, m.wh_order_id) as o
      from public.warehouse_stock_movements m
     where m.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p_product_id)
       and coalesce(m.store_order_id, m.wh_order_id) is not null
     group by 1
    having sum(m.reserved_delta) > 0) q
$$;
revoke all on function public.ds_product_open_orders(uuid) from public, anon, authenticated;
grant execute on function public.ds_product_open_orders(uuid) to service_role;

-- ───────── 2. archive guard ─────────
create or replace function public.guard_dropship_retirement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reserved integer;
  v_on_hand integer;
  v_orders integer;
begin
  if new.status is not distinct from old.status then return new; end if;
  if old.status = 'archived' and new.status = 'active' then
    raise exception 'UNARCHIVE_TO_DRAFT: an archived product goes back to draft first; publishing re-runs the full checklist';
  end if;
  if new.status = 'archived' then
    select coalesce(sum(reserved), 0), coalesce(sum(on_hand), 0) into v_reserved, v_on_hand from public.ds_product_stock(new.id);
    if v_reserved > 0 then
      v_orders := public.ds_product_open_orders(new.id);
      raise exception 'ARCHIVE_BLOCKED: % unit(s) are reserved for % open order(s) — those orders must ship (or be cancelled) before this product can be archived', v_reserved, v_orders;
    end if;
    if v_on_hand > 0 and nullif(btrim(coalesce(new.archive_reason, '')), '') is null then
      raise exception 'ARCHIVE_REASON_REQUIRED: % unit(s) are on hand — give a reason (the stock stays in Warehouse OS)', v_on_hand;
    end if;
    new.archived_at := now();
    new.archived_by := auth.uid();
  elsif old.status = 'archived' then
    new.archive_reason := null;
  end if;
  if new.status = 'paused' then
    new.paused_at := now();
    new.paused_by := auth.uid();
  end if;
  return new;
end $$;
revoke all on function public.guard_dropship_retirement() from public, anon, authenticated, service_role;
create trigger trg_guard_dropship_lifecycle before update of status on public.dropship_products
  for each row execute function public.guard_dropship_retirement();

-- ───────── 3. delete guard ─────────
create or replace function public.ds_product_delete_blockers(p_product_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select array_remove(array[
    case when exists (select 1 from public.warehouse_stock_movements m where m.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p_product_id))
         then 'it has stock movements in the warehouse ledger' end,
    case when exists (select 1 from public.store_order_items i where i.product_id = p_product_id)
         then 'it appears on orders' end,
    case when exists (select 1 from public.dropship_product_documents d where d.product_id = p_product_id)
         then 'it has linked documents' end,
    case when exists (select 1 from public.dropship_listings l where l.product_id = p_product_id)
         then 'it was pushed to a merchant store' end
  ], null)
$$;
revoke all on function public.ds_product_delete_blockers(uuid) from public, anon;
grant execute on function public.ds_product_delete_blockers(uuid) to authenticated, service_role;

create or replace function public.guard_dropship_product_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v text[] := public.ds_product_delete_blockers(old.id);
begin
  if cardinality(v) > 0 then
    raise exception 'DELETE_BLOCKED: % can only be archived — %', coalesce(old.model_no, 'this product'), array_to_string(v, '; ');
  end if;
  return old;
end $$;
revoke all on function public.guard_dropship_product_delete() from public, anon, authenticated, service_role;
create trigger trg_guard_dropship_product_delete before delete on public.dropship_products
  for each row execute function public.guard_dropship_product_delete();

-- ───────── 4. status, archive, pause, unarchive ─────────
create or replace function public.ds_retirement_status(p_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb := '[]'::jsonb;
  p public.dropship_products;
  v_res integer; v_oh integer;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and in_division(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  for p in select * from public.dropship_products where id = any(p_ids) order by model_no loop
    select coalesce(sum(reserved), 0), coalesce(sum(on_hand), 0) into v_res, v_oh from public.ds_product_stock(p.id);
    v_out := v_out || jsonb_build_object(
      'id', p.id, 'model_no', p.model_no, 'title', p.title, 'status', p.status, 'archive_reason', p.archive_reason,
      'reserved', v_res, 'on_hand', v_oh, 'open_orders', public.ds_product_open_orders(p.id),
      'bins', coalesce((select jsonb_agg(jsonb_build_object('warehouse', b.warehouse_code, 'bin', n.code, 'qty', b.qty) order by n.code)
                          from public.wh_bin_stock b join public.wh_bins n on n.id = b.bin_id
                         where b.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p.id)), '[]'::jsonb),
      'unplaced', greatest(v_oh - coalesce((select sum(b.qty) from public.wh_bin_stock b where b.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p.id)), 0)::integer, 0),
      'inbound', coalesce((select jsonb_agg(distinct jsonb_build_object('id', a.id, 'code', a.code, 'status', a.status))
                             from public.wh_asn_lines l join public.wh_asns a on a.id = l.asn_id
                            where l.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p.id)
                              and a.status in ('submitted', 'booked', 'arrived', 'receiving')), '[]'::jsonb),
      'blocked_lots', coalesce((select jsonb_agg(t.lot_code order by t.lot_code) from public.wh_lots t
                                 where t.status = 'blocked' and t.item_id in (select dv.item_id from public.dropship_variants dv where dv.product_id = p.id)), '[]'::jsonb),
      'delete_blockers', to_jsonb(public.ds_product_delete_blockers(p.id)),
      'runbook', jsonb_build_array(
        jsonb_build_object('step', 'Pause (stops new orders)', 'done', p.status in ('paused', 'archived')),
        jsonb_build_object('step', 'Clear outstanding orders until reserved = 0', 'done', v_res = 0),
        jsonb_build_object('step', 'Dispose of remaining on-hand stock (return / write off / transfer)', 'done', v_oh = 0),
        jsonb_build_object('step', 'Archive', 'done', p.status = 'archived')));
  end loop;
  return v_out;
end $$;
revoke all on function public.ds_retirement_status(uuid[]) from public, anon;
grant execute on function public.ds_retirement_status(uuid[]) to authenticated, service_role;

create or replace function public.ds_archive_products(p_ids uuid[], p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb := '[]'::jsonb;
  p public.dropship_products;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  for p in select * from public.dropship_products where id = any(p_ids) order by model_no loop
    if p.status = 'archived' then
      v_out := v_out || jsonb_build_object('id', p.id, 'model_no', p.model_no, 'result', 'already_archived');
      continue;
    end if;
    begin
      update public.dropship_products set status = 'archived', archive_reason = v_reason, updated_at = now() where id = p.id;
      perform write_audit('dropship.product_archived', 'dropship_products', p.id::text, jsonb_build_object('model_no', p.model_no, 'reason', v_reason, 'from', p.status));
      v_out := v_out || jsonb_build_object('id', p.id, 'model_no', p.model_no, 'result', 'archived');
    exception when others then
      v_out := v_out || jsonb_build_object('id', p.id, 'model_no', p.model_no, 'result', 'skipped', 'reason', regexp_replace(sqlerrm, '^[A-Z_]+:\s*', ''));
    end;
  end loop;
  return v_out;
end $$;
revoke all on function public.ds_archive_products(uuid[], text) from public, anon;
grant execute on function public.ds_archive_products(uuid[], text) to authenticated, service_role;

create or replace function public.ds_set_product_paused(p_id uuid, p_paused boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.dropship_products;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into p from public.dropship_products where id = p_id for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p_paused then
    if p.status <> 'active' then raise exception 'NOT_ACTIVE: only a live product can be paused (this one is %)', p.status; end if;
    update public.dropship_products set status = 'paused', updated_at = now() where id = p_id;
  else
    if p.status <> 'paused' then raise exception 'NOT_PAUSED: this product is %', p.status; end if;
    -- back to sale: the publish gate re-checks the product (it may have gone stale while paused)
    update public.dropship_products set status = 'active', updated_at = now() where id = p_id;
  end if;
  perform write_audit(case when p_paused then 'dropship.product_paused' else 'dropship.product_resumed' end, 'dropship_products', p_id::text, jsonb_build_object('model_no', p.model_no));
  return jsonb_build_object('ok', true, 'status', case when p_paused then 'paused' else 'active' end);
end $$;
revoke all on function public.ds_set_product_paused(uuid, boolean) from public, anon;
grant execute on function public.ds_set_product_paused(uuid, boolean) to authenticated, service_role;

create or replace function public.ds_unarchive_product(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.dropship_products;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into p from public.dropship_products where id = p_id for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'archived' then raise exception 'NOT_ARCHIVED: this product is %', p.status; end if;
  update public.dropship_products set status = 'draft', updated_at = now() where id = p_id;
  perform write_audit('dropship.product_unarchived', 'dropship_products', p_id::text, jsonb_build_object('model_no', p.model_no));
  -- the full publish checklist, re-run now; nothing is published automatically
  return jsonb_build_object('ok', true, 'status', 'draft', 'checklist', public.get_dropship_publish_checklist(p_id));
end $$;
revoke all on function public.ds_unarchive_product(uuid) from public, anon;
grant execute on function public.ds_unarchive_product(uuid) to authenticated, service_role;

-- ───────── 5. stock disposal ─────────
create sequence public.seq_wh_disposal;
revoke all on sequence public.seq_wh_disposal from anon, authenticated;
create table public.wh_stock_disposals (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('DSP-' || lpad(nextval('public.seq_wh_disposal')::text, 5, '0')),
  kind text not null check (kind in ('returned_to_supplier', 'written_off')),
  warehouse_code text not null references public.warehouses(code) on update cascade on delete restrict,
  item_id uuid not null references public.item_master(id) on delete restrict,
  bin_id uuid references public.wh_bins(id) on delete restrict,
  qty integer not null check (qty > 0 and qty <= 10000000),
  reason_code text check (reason_code is null or reason_code in ('damaged', 'lost', 'expired', 'shrinkage')),
  supplier_ref text check (supplier_ref is null or length(supplier_ref) <= 120),
  carrier_name text check (carrier_name is null or length(carrier_name) <= 120),
  tracking_ref text check (tracking_ref is null or length(tracking_ref) <= 120),
  shipped_at timestamptz,
  note text check (note is null or length(note) <= 500),
  status text not null default 'pending' check (status in ('pending', 'done', 'rejected')),
  raised_by uuid references auth.users(id) on delete set null,
  raised_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  movement_id uuid references public.warehouse_stock_movements(id) on delete restrict,
  constraint wh_disposals_rts_needs_ref check (kind <> 'returned_to_supplier' or nullif(btrim(coalesce(supplier_ref, '')), '') is not null),
  constraint wh_disposals_wo_needs_reason check (kind <> 'written_off' or reason_code is not null),
  constraint wh_disposals_two_person check (approved_by is null or approved_by is distinct from raised_by),
  constraint wh_disposals_done_has_movement check (status <> 'done' or (movement_id is not null and decided_at is not null))
);
comment on table public.wh_stock_disposals is
  'Getting rid of stock: returned to supplier (RMA + outbound shipment record) or written off (reason + second approver). Executed as adjust_out movements. Never changes catalogue state.';
create index wh_stock_disposals_item_idx on public.wh_stock_disposals (item_id);
alter table public.wh_stock_disposals enable row level security;
create policy wh_stock_disposals_read on public.wh_stock_disposals for select to authenticated using (public.wh_sees(warehouse_code));
revoke all on public.wh_stock_disposals from anon, authenticated, service_role;
grant select on public.wh_stock_disposals to authenticated, service_role;

-- executes a disposal as one adjust_out (takes the units out of the chosen bin first when bins would exceed on hand)
create or replace function public.wh_execute_disposal(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.wh_stock_disposals;
  v_on_hand integer;
  v_placed bigint;
  v_mov jsonb;
begin
  select * into d from public.wh_stock_disposals where id = p_id for update;
  select on_hand_qty into v_on_hand from public.warehouse_stock where warehouse_id = d.warehouse_code and item_id = d.item_id for update;
  if coalesce(v_on_hand, 0) < d.qty then raise exception 'NOT_ENOUGH_ON_HAND: % on hand, % to dispose', coalesce(v_on_hand, 0), d.qty; end if;
  select coalesce(sum(qty), 0) into v_placed from public.wh_bin_stock where warehouse_code = d.warehouse_code and item_id = d.item_id;
  if v_placed > v_on_hand - d.qty then
    if d.bin_id is null then
      raise exception 'CHOOSE_BIN: % unit(s) are in bins — choose the bin the units leave from', v_placed;
    end if;
    perform public.wh_take_from_bin(d.bin_id, d.item_id, null, least(d.qty, (v_placed - (v_on_hand - d.qty))::integer));
  end if;
  perform set_config('octopus.wh_internal', 'true', true);
  begin
    v_mov := public.record_warehouse_stock_movement(d.item_id, 'adjust_out', d.qty,
      d.code || case d.kind when 'returned_to_supplier' then ' returned to supplier · ' || d.supplier_ref else ' written off · ' || d.reason_code end
        || coalesce(' · ' || d.note, ''), d.warehouse_code, null);
  exception when others then
    perform set_config('octopus.wh_internal', '', true);
    raise;
  end;
  perform set_config('octopus.wh_internal', '', true);
  return (v_mov ->> 'movement_id')::uuid;
end $$;
revoke all on function public.wh_execute_disposal(uuid) from public, anon, authenticated, service_role;

create or replace function public.wh_raise_disposal(p_kind text, p_warehouse text, p_item uuid, p_qty integer, p_reason_code text default null,
  p_supplier_ref text default null, p_note text default null, p_bin uuid default null, p_carrier text default null, p_tracking text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wh text := coalesce(nullif(btrim(coalesce(p_warehouse, '')), ''), public.default_warehouse_code());
  v public.wh_stock_disposals;
  v_mov uuid;
begin
  if not public.wh_can('receive', v_wh) then raise exception 'FORBIDDEN'; end if;
  if p_kind not in ('returned_to_supplier', 'written_off') then raise exception 'INVALID_KIND'; end if;
  if p_kind = 'returned_to_supplier' and nullif(btrim(coalesce(p_supplier_ref, '')), '') is null then raise exception 'RMA_REQUIRED: enter the supplier RMA or reference'; end if;
  if p_kind = 'written_off' and p_reason_code is null then raise exception 'REASON_REQUIRED: choose damaged, lost, expired or shrinkage'; end if;
  insert into public.wh_stock_disposals (kind, warehouse_code, item_id, bin_id, qty, reason_code, supplier_ref, carrier_name, tracking_ref, note, raised_by,
                                         shipped_at)
  values (p_kind, v_wh, p_item, p_bin, p_qty, case when p_kind = 'written_off' then p_reason_code end, nullif(btrim(coalesce(p_supplier_ref, '')), ''),
          nullif(btrim(coalesce(p_carrier, '')), ''), nullif(btrim(coalesce(p_tracking, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), auth.uid(),
          case when p_kind = 'returned_to_supplier' then now() end)
  returning * into v;
  if p_kind = 'returned_to_supplier' then
    -- the goods leave now: the movement is the outbound record's stock side
    v_mov := public.wh_execute_disposal(v.id);
    update public.wh_stock_disposals set status = 'done', movement_id = v_mov, decided_at = now() where id = v.id;
  end if;
  perform write_audit('wh_disposal.raised', 'wh_stock_disposals', v.id::text,
    jsonb_build_object('code', v.code, 'kind', p_kind, 'item_id', p_item, 'qty', p_qty, 'reason', p_reason_code, 'supplier_ref', p_supplier_ref));
  return jsonb_build_object('id', v.id, 'code', v.code, 'status', case when p_kind = 'returned_to_supplier' then 'done' else 'pending' end, 'movement_id', v_mov);
end $$;
revoke all on function public.wh_raise_disposal(text, text, uuid, integer, text, text, text, uuid, text, text) from public, anon;
grant execute on function public.wh_raise_disposal(text, text, uuid, integer, text, text, text, uuid, text, text) to authenticated, service_role;

create or replace function public.wh_decide_disposal(p_id uuid, p_approve boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.wh_stock_disposals;
  v_mov uuid;
begin
  select * into v from public.wh_stock_disposals where id = p_id for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('approve_count', v.warehouse_code) then raise exception 'FORBIDDEN: only a supervisor approves a write-off'; end if;
  if v.status <> 'pending' then raise exception 'ALREADY_DECIDED: % is %', v.code, v.status; end if;
  if v.raised_by = auth.uid() then raise exception 'TWO_PERSON_REQUIRED: you raised this write-off; another supervisor approves it'; end if;
  if not p_approve then
    update public.wh_stock_disposals set status = 'rejected', approved_by = null, decided_at = now() where id = p_id;
    perform write_audit('wh_disposal.rejected', 'wh_stock_disposals', p_id::text, jsonb_build_object('code', v.code));
    return jsonb_build_object('code', v.code, 'status', 'rejected');
  end if;
  v_mov := public.wh_execute_disposal(p_id);
  update public.wh_stock_disposals set status = 'done', approved_by = auth.uid(), decided_at = now(), movement_id = v_mov where id = p_id;
  perform write_audit('wh_disposal.approved', 'wh_stock_disposals', p_id::text, jsonb_build_object('code', v.code, 'movement_id', v_mov));
  return jsonb_build_object('code', v.code, 'status', 'done', 'movement_id', v_mov);
end $$;
revoke all on function public.wh_decide_disposal(uuid, boolean) from public, anon;
grant execute on function public.wh_decide_disposal(uuid, boolean) to authenticated, service_role;

-- ───────── 6. a product that is not active sells nothing ─────────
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
