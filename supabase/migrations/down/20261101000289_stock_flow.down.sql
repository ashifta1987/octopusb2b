-- Undo 289 (stock flow). Puts every replaced function back exactly as it was before 289 (sources copied from staging),
-- drops what 289 added, and gives service_role back its write grants on the three ledgers.
-- DATA LOST on undo: wh_stock_counts (corrections already approved stay in warehouse_stock_movements as adjust_in /
-- adjust_out rows — the ledger is never rolled back), buffer_qty values, supplier_ref, line cartons, lot counter columns.
-- Prefer a fix-forward over running this.

-- 8. merchant figure
CREATE OR REPLACE FUNCTION public.get_dropship_variant_stock(p_variant_id uuid, p_warehouse_id text DEFAULT default_warehouse_code())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_ws public.warehouse_stock;
  v_sp public.supplier_products;
  v_avail integer;
  v_status text;
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (auth.uid() is not null and is_staff() and not distributor_restricted());
begin
  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then
    return null;
  end if;
  select * into v_prod from public.dropship_products where id = v_var.product_id;

  if v_prod.fulfilment_type = 'fast_ship' then
    select * into v_ws
      from public.warehouse_stock
     where warehouse_id = coalesce(nullif(btrim(p_warehouse_id), ''), public.default_warehouse_code())
       and item_id = v_var.item_id;
    v_avail := greatest(0, coalesce(v_ws.on_hand_qty, 0) - coalesce(v_ws.reserved_qty, 0));
    v_status := case
      when v_avail <= 0 then 'out'
      when v_avail <= 10 then 'low'
      else 'in_stock'
    end;
    if v_is_staff then
      return jsonb_build_object(
        'fulfilment_type', 'fast_ship',
        'stock_tracked', true,
        'stock_status', v_status,
        'available_qty', v_avail,
        'on_hand_qty', coalesce(v_ws.on_hand_qty, 0),
        'reserved_qty', coalesce(v_ws.reserved_qty, 0)
      );
    end if;
    return jsonb_build_object(
      'fulfilment_type', 'fast_ship',
      'stock_tracked', true,
      'stock_status', v_status
    );
  else
    if v_var.supplier_product_id is not null then
      select * into v_sp from public.supplier_products where id = v_var.supplier_product_id;
    end if;
    if v_sp.id is null or v_sp.stock_qty is null then
      -- Item 15: NULL = supplier stock not tracked (NOT 0!)
      v_status := 'in_stock';
      if v_is_staff then
        return jsonb_build_object(
          'fulfilment_type', 'extended_catalog',
          'stock_tracked', false,
          'stock_status', v_status,
          'stock_qty', null,
          'stock_updated_at', v_sp.stock_updated_at
        );
      end if;
      return jsonb_build_object(
        'fulfilment_type', 'extended_catalog',
        'stock_tracked', false,
        'stock_status', v_status
      );
    else
      v_status := case
        when v_sp.stock_qty <= 0 then 'out'
        when v_sp.stock_qty <= 10 then 'low'
        else 'in_stock'
      end;
      if v_is_staff then
        return jsonb_build_object(
          'fulfilment_type', 'extended_catalog',
          'stock_tracked', true,
          'stock_status', v_status,
          'stock_qty', v_sp.stock_qty,
          'stock_updated_at', v_sp.stock_updated_at
        );
      end if;
      return jsonb_build_object(
        'fulfilment_type', 'extended_catalog',
        'stock_tracked', true,
        'stock_status', v_status
      );
    end if;
  end if;
end $function$
;
drop function if exists public.ds_variant_sellable_qty(uuid, text);

-- 7. view + buffer
drop view if exists public.variant_stock;
alter table public.dropship_variants drop column if exists buffer_qty;

-- 6. staff notices
drop function if exists public.wh_staff_create_asn(text, uuid, text, date, jsonb);
alter table public.wh_asn_lines drop column if exists cartons;
alter table public.wh_asns drop column if exists supplier_ref;

-- 5. blind count sheet
drop function if exists public.wh_count_sheet(text);

-- 4. stock counts
drop function if exists public.wh_approve_stock_count(uuid, boolean, text);
drop function if exists public.wh_submit_stock_count(text, uuid, integer, text, text);
drop table if exists public.wh_stock_counts;
drop sequence if exists public.seq_wh_stock_count;

-- 3. blocked bins
drop trigger if exists trg_wh_bin_stock_refuse_blocked on public.wh_bin_stock;
drop trigger if exists trg_wh_location_moves_refuse_blocked on public.wh_location_moves;
drop function if exists public.wh_refuse_blocked_bin();

-- 2. counts on the lot (functions first: they write the columns)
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

  if p_good = v_line.expected_qty and p_damaged = 0 then
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'released', auth.uid())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'accepted', received_good = p_good, received_damaged = 0, updated_at = now() where id = p_line;
    perform public.wh_post_inbound(v_line.item_id, p_good, v_asn.code || ' received · ' || v_lot.lot_code, v_asn.warehouse_code);
    v_result := 'accepted';
  elsif v_pass = 1 then
    update public.wh_asn_lines set status = 'counted', updated_at = now() where id = p_line;
    v_result := 'recount';
  else
    insert into public.wh_lots (warehouse_code, item_id, org_id, asn_line_id, qty, status, created_by)
    values (v_asn.warehouse_code, v_line.item_id, v_asn.org_id, p_line, p_good, 'blocked', auth.uid())
    returning * into v_lot;
    update public.wh_asn_lines set status = 'blocked', updated_at = now() where id = p_line;
    v_result := 'blocked';
  end if;
  perform write_audit('wh_count.recorded', 'wh_asn_lines', p_line::text,
    jsonb_build_object('asn', v_asn.code, 'pass', v_pass, 'good', p_good, 'damaged', p_damaged, 'expected', v_line.expected_qty,
                       'result', v_result, 'lot', v_lot.lot_code));
  perform public.wh_asn_check_received(v_asn.id);
  return jsonb_build_object('result', v_result, 'pass', v_pass, 'lot', v_lot.lot_code);
end $function$
;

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
  select counted_by, qty_damaged into v_second, v_damaged from public.wh_counts where line_id = v_line.id and pass = 2;
  if v_second = auth.uid() then raise exception 'TWO_PERSON_REQUIRED: you counted this lot; another supervisor approves it'; end if;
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
end $function$
;

alter table public.wh_lots drop constraint if exists wh_lots_approver_independent;
alter table public.wh_lots drop constraint if exists wh_lots_recount_independent;
alter table public.wh_lots drop column if exists counted_at, drop column if exists recounted_by, drop column if exists counted_by;

-- 1. ledgers
drop trigger if exists trg_wh_location_moves_append_only on public.wh_location_moves;
drop function if exists public.wh_location_moves_append_only();
drop trigger if exists trg_no_truncate_warehouse_stock_movements on public.warehouse_stock_movements;
drop trigger if exists trg_no_truncate_warehouse_stock on public.warehouse_stock;
drop trigger if exists trg_no_truncate_wh_location_moves on public.wh_location_moves;
drop function if exists public.stock_ledger_no_truncate();
grant insert, update, delete, truncate on public.warehouse_stock_movements to service_role;
grant insert, update, delete, truncate on public.warehouse_stock to service_role;
grant insert, update, delete, truncate on public.wh_location_moves to service_role;
