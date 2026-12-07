-- Stock quantity flow (Warehouse OS + Dropshipping), 5 Dec 2026. PR 1 of 5: database only. Additive.
-- The rule this enforces: quantity is created once, at count-in (wh_count_line / wh_approve_lot → inbound movement).
-- Putaway moves it (wh_bin_stock + wh_location_moves, never on hand). The product page reads it. A stock count corrects
-- it (wh_stock_counts → adjust_in / adjust_out after a second person approves). Nothing else writes on hand: every
-- change is a row appended to warehouse_stock_movements by record_warehouse_stock_movement(), the only writer.
--
--  1. Ledgers truly append-only. warehouse_stock_movements already had a row trigger, but service_role still held
--     INSERT / UPDATE / DELETE / TRUNCATE, and TRUNCATE skips row triggers. wh_location_moves was described as
--     append-only but had no guard at all. warehouse_stock (the balance) had a row trigger; service_role kept its write
--     grants. Now: write grants revoked from anon, authenticated and service_role on all three (the postgres-owned
--     security-definer functions keep writing); a BEFORE TRUNCATE statement trigger on all three; a BEFORE UPDATE OR
--     DELETE row trigger on wh_location_moves. One exception, on purpose: wipe_demo_data() deletes the placement history
--     of demo / test companies (organizations.is_seed) before their lots — those rows stay deletable, nothing else.
--  2. Two-person counts recorded on the lot: wh_lots.counted_by / recounted_by / counted_at, filled by wh_count_line().
--     CHECKs: recounted_by <> counted_by; approved_by is neither counter. wh_approve_lot() now also refuses the PASS-1
--     counter (before, only the pass-2 counter was refused).
--  3. No stock into a blocked bin, at the database: BEFORE INSERT/UPDATE on wh_bin_stock (only when units go in: a new
--     row, a bigger qty or a different bin) and BEFORE INSERT on wh_location_moves (to_bin). Taking stock OUT of a
--     blocked bin stays allowed. The functions already refused this; this is the guard behind them.
--  4. Stock counts (corrections): wh_stock_counts (reason_code NOT NULL) + wh_submit_stock_count() (system qty is read
--     server-side, never supplied) + wh_approve_stock_count() (supervisor, not the submitter; refuses a stale count;
--     posts adjust_in / adjust_out through record_warehouse_stock_movement). While a count is pending, merchants see 0.
--  5. Blind count sheet: wh_count_sheet(asn) — the lines WITHOUT the expected quantity (or any earlier count's figure).
--     wh_count_line() still compares server-side. (wh_asn_detail / wh_counts_board still send expected; that changes
--     with the screen in PR 2, because the current receive screen needs the field.)
--  6. Staff stock notices: wh_asns.supplier_ref (staff-only — wh_asns has column-level grants, so clients can't read it),
--     wh_asn_lines.cartons, and wh_staff_create_asn(), a wrapper over wh_create_asn(). Octopus stock uses the EXISTING
--     source 'sourcing' (already labelled "Octopus B2B stock" in lib/warehouse-inbound.ts); a client org gets 'client'.
--     No CHECK is widened. Creating a notice writes no movement.
--  7. dropship_variants.buffer_qty (policy: units at or below it show as out of stock to merchants) + staff-only view
--     variant_stock (security_invoker: the caller's RLS on warehouse_stock applies).
--  8. Merchant figure: ds_variant_sellable_qty() (private) — own stock (fast_ship): greatest(on_hand − reserved −
--     buffer, 0), 0 while a stock count is pending; partner stock (extended_catalog): greatest(supplier stock − buffer, 0),
--     NULL when the supplier doesn't track stock (NULL = not tracked, never 0 — unchanged rule).
--     get_dropship_variant_stock(): non-staff now get only {stock_tracked, stock_status, sellable_qty} — fulfilment_type
--     is removed (nothing in the app reads it from this function). stock_status is now derived from sellable_qty for
--     everyone, so the buffer and pending counts reach the catalogue, store pushes and c2b stock sync automatically.
--     With buffer 0 and no pending count the result is exactly what it was.
-- Grants: every new function is granted explicitly (migration 278 baseline). ds_variant_sellable_qty is PRIVATE BY DESIGN.
-- Down: supabase/migrations/down/20261101000289_stock_flow.down.sql

-- ───────────────────────── 1. ledgers append-only ─────────────────────────
revoke insert, update, delete, truncate on public.warehouse_stock_movements from anon, authenticated, service_role;
revoke insert, update, delete, truncate on public.warehouse_stock from anon, authenticated, service_role;
revoke insert, update, delete, truncate on public.wh_location_moves from anon, authenticated, service_role;

create or replace function public.stock_ledger_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'STOCK_LEDGER_APPEND_ONLY: % cannot be truncated', tg_table_name;
end $$;
revoke all on function public.stock_ledger_no_truncate() from public, anon, authenticated, service_role;

create trigger trg_no_truncate_warehouse_stock_movements before truncate on public.warehouse_stock_movements
  for each statement execute function public.stock_ledger_no_truncate();
create trigger trg_no_truncate_warehouse_stock before truncate on public.warehouse_stock
  for each statement execute function public.stock_ledger_no_truncate();
create trigger trg_no_truncate_wh_location_moves before truncate on public.wh_location_moves
  for each statement execute function public.stock_ledger_no_truncate();

create or replace function public.wh_location_moves_append_only()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- wipe_demo_data(): placement history of demo / test companies goes before their lots. Nothing else is deletable.
  if tg_op = 'DELETE' and (
       exists (select 1 from public.wh_lots t join public.organizations o on o.id = t.org_id where t.id = old.lot_id and o.is_seed)
    or exists (select 1 from public.wh_pallets p join public.organizations o on o.id = p.org_id where p.id = old.pallet_id and o.is_seed)) then
    return old;
  end if;
  raise exception 'LOCATION_MOVE_APPEND_ONLY: wh_location_moves is append-only and cannot be updated or deleted';
end $$;
revoke all on function public.wh_location_moves_append_only() from public, anon, authenticated, service_role;

create trigger trg_wh_location_moves_append_only before update or delete on public.wh_location_moves
  for each row execute function public.wh_location_moves_append_only();

-- ───────────────────────── 2. two-person counts on the lot ─────────────────────────
alter table public.wh_lots
  add column counted_by uuid references auth.users(id) on delete set null,
  add column recounted_by uuid references auth.users(id) on delete set null,
  add column counted_at timestamptz;

update public.wh_lots t
   set counted_by = (select c.counted_by from public.wh_counts c where c.line_id = t.asn_line_id and c.pass = 1),
       recounted_by = (select c.counted_by from public.wh_counts c where c.line_id = t.asn_line_id and c.pass = 2),
       counted_at = (select max(c.created_at) from public.wh_counts c where c.line_id = t.asn_line_id)
 where t.asn_line_id is not null;

alter table public.wh_lots
  add constraint wh_lots_recount_independent check (recounted_by is null or recounted_by is distinct from counted_by),
  add constraint wh_lots_approver_independent check (approved_by is null or (approved_by is distinct from counted_by and approved_by is distinct from recounted_by));

-- wh_count_line: unchanged except that the lot records who counted (pass 1) and who recounted (pass 2)
CREATE OR REPLACE FUNCTION public.wh_count_line(p_line uuid, p_good integer, p_damaged integer, p_note text DEFAULT NULL::text, p_photos text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_line public.wh_asn_lines;
  v_asn public.wh_asns;
  v_pass smallint;
  v_first public.wh_counts;
  v_lot public.wh_lots;
  v_result text;
  v_counter uuid;
  v_recounter uuid;
begin
  select * into v_line from public.wh_asn_lines where id = p_line for update;
  if v_line.id is null then raise exception 'NOT_FOUND'; end if;
  select * into v_asn from public.wh_asns where id = v_line.asn_id for update;
  if not public.wh_can('receive', v_asn.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  if v_asn.status not in ('arrived', 'receiving') then raise exception 'NOT_ARRIVED: check the delivery in at the dock first'; end if;
  if p_good is null or p_damaged is null or p_good < 0 or p_damaged < 0 or p_good > 1000000 or p_damaged > 1000000 then
    raise exception 'INVALID_COUNT: enter the good and damaged quantities (0 or more)';
  end if;
  if v_line.status = 'pending' then
    v_pass := 1;
  elsif v_line.status = 'counted' then
    v_pass := 2;
    select * into v_first from public.wh_counts where line_id = p_line and pass = 1;
    if v_first.counted_by = auth.uid() then raise exception 'SECOND_COUNTER_REQUIRED: a different person must do the recount'; end if;
  else
    raise exception 'ALREADY_COUNTED: this line is %', v_line.status;
  end if;
  insert into public.wh_counts (line_id, pass, qty_good, qty_damaged, counted_by, photo_paths, note)
  values (p_line, v_pass, p_good, p_damaged, auth.uid(), p_photos, nullif(btrim(coalesce(p_note, '')), ''));
  if v_asn.status = 'arrived' then
    update public.wh_asns set status = 'receiving', updated_at = now() where id = v_asn.id;
  end if;
  if v_pass = 1 then
    v_counter := auth.uid();
  else
    v_counter := v_first.counted_by;
    v_recounter := auth.uid();
  end if;

  if p_good = v_line.expected_qty and p_damaged = 0 then
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by, counted_by, recounted_by, counted_at)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'released', auth.uid(), v_counter, v_recounter, now())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'accepted', received_good = p_good, received_damaged = 0, updated_at = now() where id = p_line;
    perform public.wh_post_inbound(v_line.item_id, p_good, v_asn.code || ' received · ' || v_lot.lot_code, v_asn.warehouse_code);
    v_result := 'accepted';
  elsif v_pass = 1 then
    update public.wh_asn_lines set status = 'counted', updated_at = now() where id = p_line;
    v_result := 'recount';
  else
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by, counted_by, recounted_by, counted_at)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'blocked', auth.uid(), v_counter, v_recounter, now())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'blocked', updated_at = now() where id = p_line;
    v_result := 'blocked';
  end if;
  perform write_audit('wh_count.recorded', 'wh_asn_lines', p_line::text,
    jsonb_build_object('asn', v_asn.code, 'pass', v_pass, 'good', p_good, 'damaged', p_damaged, 'expected', v_line.expected_qty,
                       'result', v_result, 'lot', v_lot.lot_code));
  perform public.wh_asn_check_received(v_asn.id);
  return jsonb_build_object('result', v_result, 'pass', v_pass, 'lot', v_lot.lot_code);
end $function$;

-- wh_approve_lot: unchanged except that the pass-1 counter is refused too (before: only the pass-2 counter)
CREATE OR REPLACE FUNCTION public.wh_approve_lot(p_lot uuid, p_qty integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lot public.wh_lots;
  v_line public.wh_asn_lines;
  v_asn public.wh_asns;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_first uuid;
  v_second uuid;
  v_damaged integer;
  v_max integer;
begin
  select * into v_lot from public.wh_lots where id = p_lot for update;
  if v_lot.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('approve_count', v_lot.warehouse_code) then raise exception 'FORBIDDEN: only a supervisor approves counts'; end if;
  if v_lot.status <> 'blocked' then raise exception 'NOT_BLOCKED: this lot is already released'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why this quantity is approved'; end if;
  select * into v_line from public.wh_asn_lines where id = v_lot.asn_line_id for update;
  select * into v_asn from public.wh_asns where id = v_line.asn_id for update;
  select counted_by into v_first from public.wh_counts where line_id = v_line.id and pass = 1;
  select counted_by, qty_damaged into v_second, v_damaged from public.wh_counts where line_id = v_line.id and pass = 2;
  if v_second = auth.uid() or v_first = auth.uid() or v_lot.counted_by = auth.uid() or v_lot.recounted_by = auth.uid() then
    raise exception 'TWO_PERSON_REQUIRED: you counted this lot; another supervisor approves it';
  end if;
  select greatest(v_line.expected_qty, coalesce(max(qty_good), 0)) into v_max from public.wh_counts where line_id = v_line.id;
  if p_qty is null or p_qty < 0 or p_qty > v_max then raise exception 'INVALID_QTY: approve between 0 and %', v_max; end if;
  update public.wh_lots set status = 'released', qty = p_qty, approved_by = auth.uid(), approved_at = now(), approve_reason = v_reason, updated_at = now()
   where id = p_lot;
  update public.wh_asn_lines set status = 'accepted', received_good = p_qty, received_damaged = coalesce(v_damaged, 0), updated_at = now()
   where id = v_line.id;
  if p_qty > 0 then
    perform public.wh_post_inbound(v_lot.item_id, p_qty, v_asn.code || ' approved · ' || v_lot.lot_code || ' · ' || v_reason, v_lot.warehouse_code);
  end if;
  perform write_audit('wh_lot.approved', 'wh_lots', p_lot::text,
    jsonb_build_object('lot', v_lot.lot_code, 'asn', v_asn.code, 'counted', v_lot.qty, 'approved', p_qty, 'expected', v_line.expected_qty, 'reason', v_reason));
  perform public.wh_asn_check_received(v_asn.id);
  return jsonb_build_object('lot', v_lot.lot_code, 'qty', p_qty);
end $function$;

-- ───────────────────────── 3. no stock into a blocked bin ─────────────────────────
create or replace function public.wh_refuse_blocked_bin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bin uuid;
  v_code text;
  v_status text;
  v_reason text;
begin
  if tg_table_name = 'wh_bin_stock' then
    -- units leaving or staying put are fine; only units going IN are checked
    if tg_op = 'UPDATE' and new.bin_id = old.bin_id and new.qty <= old.qty then return new; end if;
    v_bin := new.bin_id;
  else
    v_bin := new.to_bin;
  end if;
  if v_bin is null then return new; end if;
  select code, status, block_reason into v_code, v_status, v_reason from public.wh_bins where id = v_bin;
  if v_status = 'blocked' then
    raise exception 'BIN_BLOCKED: % is blocked (%); no stock can go into it', v_code, coalesce(v_reason, 'no reason given');
  end if;
  return new;
end $$;
revoke all on function public.wh_refuse_blocked_bin() from public, anon, authenticated, service_role;

create trigger trg_wh_bin_stock_refuse_blocked before insert or update on public.wh_bin_stock
  for each row execute function public.wh_refuse_blocked_bin();
create trigger trg_wh_location_moves_refuse_blocked before insert on public.wh_location_moves
  for each row execute function public.wh_refuse_blocked_bin();

-- ───────────────────────── 4. stock counts (corrections) ─────────────────────────
create sequence public.seq_wh_stock_count;
revoke all on sequence public.seq_wh_stock_count from anon, authenticated;

create table public.wh_stock_counts (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('SC-' || lpad(nextval('public.seq_wh_stock_count')::text, 5, '0')),
  warehouse_code text not null references public.warehouses(code) on update cascade on delete restrict,
  item_id uuid not null references public.item_master(id) on delete restrict,
  system_qty integer not null check (system_qty >= 0),
  counted_qty integer not null check (counted_qty >= 0 and counted_qty <= 10000000),
  reason_code text not null check (reason_code in ('damaged', 'lost', 'found', 'miscount', 'expired', 'other')),
  note text check (note is null or length(note) <= 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  counted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  rejected_by uuid references auth.users(id) on delete set null,
  rejected_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  movement_id uuid references public.warehouse_stock_movements(id) on delete restrict,
  constraint wh_stock_counts_differs check (counted_qty <> system_qty),
  constraint wh_stock_counts_approver_independent check (approved_by is null or approved_by is distinct from counted_by),
  constraint wh_stock_counts_rejecter_independent check (rejected_by is null or rejected_by is distinct from counted_by),
  constraint wh_stock_counts_decided check (
       (status = 'pending' and approved_by is null and approved_at is null and rejected_by is null and rejected_at is null and movement_id is null)
    or (status = 'approved' and approved_by is not null and approved_at is not null and movement_id is not null and rejected_by is null)
    or (status = 'rejected' and rejected_by is not null and rejected_at is not null and approved_by is null and movement_id is null))
);
comment on table public.wh_stock_counts is
  'Stock corrections: a counted quantity that differs from on hand, with a mandatory reason. Written only by wh_submit_stock_count / wh_approve_stock_count; the stock changes only on approval, by a different person, as an adjust_in / adjust_out movement.';
create unique index wh_stock_counts_one_pending on public.wh_stock_counts (warehouse_code, item_id) where status = 'pending';
create index wh_stock_counts_item_idx on public.wh_stock_counts (item_id);
create index wh_stock_counts_movement_idx on public.wh_stock_counts (movement_id) where movement_id is not null;

alter table public.wh_stock_counts enable row level security;
create policy wh_stock_counts_read on public.wh_stock_counts for select to authenticated using (public.wh_sees(warehouse_code));
revoke all on public.wh_stock_counts from anon, authenticated, service_role;
grant select on public.wh_stock_counts to authenticated, service_role;

create or replace function public.wh_submit_stock_count(p_warehouse text, p_item uuid, p_counted integer, p_reason text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wh text := coalesce(nullif(btrim(coalesce(p_warehouse, '')), ''), public.default_warehouse_code());
  v_reason text := nullif(lower(btrim(coalesce(p_reason, ''))), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_sys integer;
  v_pending text;
  v_row public.wh_stock_counts;
begin
  if not public.wh_can('receive', v_wh) then raise exception 'FORBIDDEN'; end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: choose why the count is different'; end if;
  if v_reason not in ('damaged', 'lost', 'found', 'miscount', 'expired', 'other') then raise exception 'INVALID_REASON: %', v_reason; end if;
  if p_counted is null or p_counted < 0 or p_counted > 10000000 then raise exception 'INVALID_COUNT: enter the units counted (0 or more)'; end if;
  if p_item is null or not exists (select 1 from public.item_master where id = p_item) then raise exception 'NOT_FOUND: item not found'; end if;
  select code into v_pending from public.wh_stock_counts where warehouse_code = v_wh and item_id = p_item and status = 'pending';
  if v_pending is not null then raise exception 'COUNT_PENDING: % is already waiting for approval for this item', v_pending; end if;
  -- the system quantity is read here, never taken from the caller
  select on_hand_qty into v_sys from public.warehouse_stock where warehouse_id = v_wh and item_id = p_item;
  v_sys := coalesce(v_sys, 0);
  if p_counted = v_sys then raise exception 'NO_DIFFERENCE: the count matches on hand (%); nothing to correct', v_sys; end if;
  insert into public.wh_stock_counts (warehouse_code, item_id, system_qty, counted_qty, reason_code, note, counted_by)
  values (v_wh, p_item, v_sys, p_counted, v_reason, v_note, auth.uid())
  returning * into v_row;
  perform write_audit('wh_stock_count.submitted', 'wh_stock_counts', v_row.id::text,
    jsonb_build_object('code', v_row.code, 'warehouse', v_wh, 'item_id', p_item, 'system', v_sys, 'counted', p_counted, 'reason', v_reason));
  return jsonb_build_object('id', v_row.id, 'code', v_row.code, 'system_qty', v_sys, 'counted_qty', p_counted, 'difference', p_counted - v_sys);
end $$;

create or replace function public.wh_approve_stock_count(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.wh_stock_counts;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_on_hand integer;
  v_placed bigint;
  v_delta integer;
  v_mov jsonb;
begin
  select * into v from public.wh_stock_counts where id = p_id for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('approve_count', v.warehouse_code) then raise exception 'FORBIDDEN: only a supervisor approves stock counts'; end if;
  if v.status <> 'pending' then raise exception 'ALREADY_DECIDED: % is %', v.code, v.status; end if;
  if v.counted_by = auth.uid() then raise exception 'TWO_PERSON_REQUIRED: you submitted this count; another supervisor approves it'; end if;
  if p_approve is null then raise exception 'INVALID_DECISION: approve or reject'; end if;

  if not p_approve then
    update public.wh_stock_counts set status = 'rejected', rejected_by = auth.uid(), rejected_at = now(), decision_note = v_note where id = p_id;
    perform write_audit('wh_stock_count.rejected', 'wh_stock_counts', p_id::text, jsonb_build_object('code', v.code, 'note', v_note));
    return jsonb_build_object('code', v.code, 'status', 'rejected');
  end if;

  -- lock the balance so the comparison and the movement are one step
  select on_hand_qty into v_on_hand from public.warehouse_stock where warehouse_id = v.warehouse_code and item_id = v.item_id for update;
  v_on_hand := coalesce(v_on_hand, 0);
  if v_on_hand <> v.system_qty then
    raise exception 'STALE_COUNT: on hand changed from % to % since % was counted; reject it and count again', v.system_qty, v_on_hand, v.code;
  end if;
  v_delta := v.counted_qty - v.system_qty;
  if v_delta < 0 then
    select coalesce(sum(qty), 0) into v_placed from public.wh_bin_stock where warehouse_code = v.warehouse_code and item_id = v.item_id;
    if v_placed > v.counted_qty then
      raise exception 'PLACEMENT_EXCEEDS_ON_HAND: % unit(s) are recorded in bins but only % were counted; take the missing units out of their bins first', v_placed, v.counted_qty;
    end if;
  end if;
  perform set_config('octopus.wh_internal', 'true', true);
  begin
    v_mov := public.record_warehouse_stock_movement(v.item_id, case when v_delta > 0 then 'adjust_in' else 'adjust_out' end, abs(v_delta),
      v.code || ' stock count · ' || v.reason_code || coalesce(' · ' || v.note, ''), v.warehouse_code, null);
  exception when others then
    perform set_config('octopus.wh_internal', '', true);
    raise;
  end;
  perform set_config('octopus.wh_internal', '', true);
  update public.wh_stock_counts
     set status = 'approved', approved_by = auth.uid(), approved_at = now(), decision_note = v_note, movement_id = (v_mov ->> 'movement_id')::uuid
   where id = p_id;
  perform write_audit('wh_stock_count.approved', 'wh_stock_counts', p_id::text,
    jsonb_build_object('code', v.code, 'delta', v_delta, 'movement_id', v_mov ->> 'movement_id', 'note', v_note));
  return jsonb_build_object('code', v.code, 'status', 'approved', 'delta', v_delta, 'movement_id', v_mov ->> 'movement_id',
                            'on_hand_qty', (v_mov ->> 'on_hand_qty')::integer);
end $$;

revoke all on function public.wh_submit_stock_count(text, uuid, integer, text, text) from public, anon;
revoke all on function public.wh_approve_stock_count(uuid, boolean, text) from public, anon;
grant execute on function public.wh_submit_stock_count(text, uuid, integer, text, text) to authenticated, service_role;
grant execute on function public.wh_approve_stock_count(uuid, boolean, text) to authenticated, service_role;

-- ───────────────────────── 5. blind count sheet ─────────────────────────
create or replace function public.wh_count_sheet(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.wh_asns;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('receive', v.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  -- BLIND: no expected quantity and no earlier count's figure leave the database — only who counted and when
  return jsonb_build_object(
    'me', auth.uid(),
    'asn', jsonb_build_object('id', v.id, 'code', v.code, 'warehouse_code', v.warehouse_code, 'status', v.status,
             'supplier_ref', v.supplier_ref, 'expected_date', v.expected_date, 'cartons', v.cartons, 'pallets', v.pallets,
             'owner', case when v.org_id is null then 'Octopus stock' else (select name from public.organizations where id = v.org_id) end),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item', public.wh_item_label(l.item_id), 'cartons', l.cartons, 'status', l.status,
               'needs', case l.status when 'pending' then 'count' when 'counted' then 'recount' end,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('code', t.lot_code, 'status', t.status) from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $$;
revoke all on function public.wh_count_sheet(text) from public, anon;
grant execute on function public.wh_count_sheet(text) to authenticated, service_role;

-- ───────────────────────── 6. staff stock notices ─────────────────────────
alter table public.wh_asns add column supplier_ref text constraint wh_asns_supplier_ref_check check (supplier_ref is null or length(supplier_ref) <= 120);
alter table public.wh_asn_lines add column cartons integer constraint wh_asn_lines_cartons_check check (cartons is null or (cartons >= 0 and cartons <= 100000));

create or replace function public.wh_staff_create_asn(p_warehouse text, p_org uuid, p_supplier_ref text, p_expected_date date, p_lines jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref text := nullif(btrim(coalesce(p_supplier_ref, '')), '');
  v_line jsonb;
  v_c text;
  v_cartons integer := 0;
  v jsonb;
  v_id uuid;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  if v_ref is not null and length(v_ref) > 120 then raise exception 'INVALID_SUPPLIER_REF: up to 120 characters'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'NO_LINES: add at least one product';
  end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_c := v_line ->> 'cartons';
    if v_c is not null and v_c !~ '^[0-9]{1,6}$' then raise exception 'INVALID_CARTONS: cartons must be a whole number (0 or more)'; end if;
    v_cartons := v_cartons + coalesce(v_c::integer, 0);
  end loop;
  -- wh_create_asn checks the warehouse, the date, the lines and the permission (staff: wh_can('receive')).
  -- Octopus stock (no company) is source 'sourcing' = "Octopus B2B stock"; a 3PL client's stock is source 'client'.
  v := public.wh_create_asn(p_org, p_warehouse, p_expected_date, v_cartons, 0, p_lines, null,
                            case when p_org is null then 'sourcing' else 'client' end);
  if not public.wh_can('receive', v ->> 'warehouse') then raise exception 'FORBIDDEN'; end if;
  v_id := (v ->> 'id')::uuid;
  update public.wh_asns set supplier_ref = v_ref where id = v_id;
  update public.wh_asn_lines l
     set cartons = nullif(x.cartons, 0)
    from (select coalesce(k.item_id, case when p_org is null then (e ->> 'item_id')::uuid end) as item_id,
                 coalesce((e ->> 'cartons')::integer, 0) as cartons
            from jsonb_array_elements(p_lines) e
            left join public.wh_client_skus k on p_org is not null and k.org_id = p_org and k.id::text = (e ->> 'sku_id')) x
   where l.asn_id = v_id and l.item_id = x.item_id;
  return v || jsonb_build_object('supplier_ref', v_ref, 'status', 'submitted');
end $$;
revoke all on function public.wh_staff_create_asn(text, uuid, text, date, jsonb) from public, anon;
grant execute on function public.wh_staff_create_asn(text, uuid, text, date, jsonb) to authenticated, service_role;

-- ───────────────────────── 7. buffer + staff stock view ─────────────────────────
alter table public.dropship_variants add column buffer_qty integer not null default 0
  constraint dropship_variants_buffer_qty_check check (buffer_qty >= 0 and buffer_qty <= 1000000);
comment on column public.dropship_variants.buffer_qty is
  'Policy: merchants see greatest(available − buffer_qty, 0). Units at or below the buffer show as out of stock to merchants. Not a stock figure.';
-- dropship_variants has column-level SELECT for authenticated (rows: staff only, by RLS); INSERT / UPDATE are table-level
grant select (buffer_qty) on public.dropship_variants to authenticated;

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

-- ───────────────────────── 8. merchant figure ─────────────────────────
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
-- PRIVATE BY DESIGN: read through get_dropship_variant_stock(). Do NOT grant to authenticated.
revoke all on function public.ds_variant_sellable_qty(uuid, text) from public, anon, authenticated;
grant execute on function public.ds_variant_sellable_qty(uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.get_dropship_variant_stock(p_variant_id uuid, p_warehouse_id text DEFAULT default_warehouse_code())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_wh text := coalesce(nullif(btrim(p_warehouse_id), ''), public.default_warehouse_code());
  v_ws public.warehouse_stock;
  v_sp public.supplier_products;
  v_avail integer;
  v_sell integer;
  v_status text;
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (auth.uid() is not null and is_staff() and not distributor_restricted());
begin
  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then
    return null;
  end if;
  select * into v_prod from public.dropship_products where id = v_var.product_id;
  v_sell := public.ds_variant_sellable_qty(p_variant_id, v_wh);
  -- the label merchants (catalogue, store pushes, stock sync) see comes from the sellable figure, for everyone
  v_status := case
    when v_sell is null then 'in_stock'
    when v_sell <= 0 then 'out'
    when v_sell <= 10 then 'low'
    else 'in_stock'
  end;

  if v_prod.fulfilment_type = 'fast_ship' then
    if v_is_staff then
      select * into v_ws from public.warehouse_stock where warehouse_id = v_wh and item_id = v_var.item_id;
      v_avail := greatest(0, coalesce(v_ws.on_hand_qty, 0) - coalesce(v_ws.reserved_qty, 0));
      return jsonb_build_object(
        'fulfilment_type', 'fast_ship',
        'stock_tracked', true,
        'stock_status', v_status,
        'available_qty', v_avail,
        'on_hand_qty', coalesce(v_ws.on_hand_qty, 0),
        'reserved_qty', coalesce(v_ws.reserved_qty, 0),
        'buffer_qty', v_var.buffer_qty,
        'sellable_qty', v_sell,
        'count_pending', exists (select 1 from public.wh_stock_counts c where c.warehouse_code = v_wh and c.item_id = v_var.item_id and c.status = 'pending')
      );
    end if;
    -- merchants: the sellable number and its label — never the mode, supplier, warehouse, bin, lot or location
    return jsonb_build_object('stock_tracked', true, 'stock_status', v_status, 'sellable_qty', v_sell);
  else
    if v_var.supplier_product_id is not null then
      select * into v_sp from public.supplier_products where id = v_var.supplier_product_id;
    end if;
    if v_is_staff then
      return jsonb_build_object(
        'fulfilment_type', 'extended_catalog',
        'stock_tracked', v_sp.stock_qty is not null,
        'stock_status', v_status,
        'stock_qty', v_sp.stock_qty,
        'stock_updated_at', v_sp.stock_updated_at,
        'buffer_qty', v_var.buffer_qty,
        'sellable_qty', v_sell
      );
    end if;
    return jsonb_build_object('stock_tracked', v_sp.stock_qty is not null, 'stock_status', v_status, 'sellable_qty', v_sell);
  end if;
end $function$;
