-- Down for 353. Restores the 351/352 shape of ds_record_stock_purchase: stock still posts, no lot is created.
-- The lots themselves are left alone. They record real units standing in a real warehouse, some of them may already
-- be in bins, and wh_lots rows are referenced by wh_bin_stock and wh_location_moves; deleting them would lose where
-- the goods are. Only the pointer from the purchase row goes.
drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text);

create or replace function public.ds_record_stock_purchase(
  p_item uuid, p_qty integer, p_unit_cost_cents bigint, p_note text default null,
  p_paid_from text default 'bank', p_supplier_invoice uuid default null, p_warehouse text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := gen_random_uuid(); v_total bigint; v_j uuid; v_credit_account uuid;
  v_mode text := lower(coalesce(nullif(btrim(p_paid_from), ''), 'bank'));
  v_inv public.supplier_invoices;
  v_wh text := coalesce(nullif(btrim(coalesce(p_warehouse, '')), ''), public.default_warehouse_code());
  v_movement uuid; c public.ds_stock_cost;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then
    raise exception 'FORBIDDEN: finance staff record stock purchases'; end if;
  if p_item is null or not exists (select 1 from public.item_master where id = p_item) then
    raise exception 'NOT_FOUND: item not found'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 1000000 then raise exception 'INVALID_QTY: quantity is 1 to 1,000,000'; end if;
  if p_unit_cost_cents is null or p_unit_cost_cents < 0 or p_unit_cost_cents > 100000000 then
    raise exception 'INVALID_COST: unit cost in cents, 0 to 100,000,000'; end if;
  if v_mode not in ('bank', 'credit') then raise exception 'INVALID_INPUT: paid_from is bank or credit'; end if;
  if v_wh is null then raise exception 'INVALID_INPUT: say which warehouse the goods arrived at'; end if;
  if not exists (select 1 from public.warehouses w where w.code = v_wh and w.status = 'active') then
    raise exception 'NOT_FOUND: no open warehouse with code %', v_wh; end if;
  v_total := p_qty * p_unit_cost_cents;
  if v_mode = 'credit' then
    if p_supplier_invoice is null then raise exception 'INVALID_INPUT: a credit purchase needs the supplier invoice it sits under'; end if;
    select * into v_inv from public.supplier_invoices where id = p_supplier_invoice;
    if v_inv.id is null then raise exception 'NOT_FOUND: supplier invoice not found'; end if;
    if v_inv.status = 'void' then raise exception 'INVALID_STATE: that supplier invoice is void'; end if;
    v_credit_account := public.payable_account(v_inv.supplier_id, v_inv.currency);
  else
    if p_supplier_invoice is not null then raise exception 'INVALID_INPUT: a supplier invoice belongs to a credit purchase, not a bank payment'; end if;
    v_credit_account := public.cash_account('USD');
  end if;
  if v_total > 0 then
    v_j := public.post_journal(
      case when v_mode = 'credit' then 'Octopus stock purchase on credit (public pool)' else 'Octopus stock purchase (public pool)' end,
      jsonb_build_array(
        jsonb_build_object('account', public.ledger_account('inv:dropship:stock', 'Stock at cost · Octopus public pool · USD', 'asset'), 'debit', v_total, 'credit', 0),
        jsonb_build_object('account', v_credit_account, 'debit', 0, 'credit', v_total)),
      'ds-stock-buy:' || v_id, 'dropship', 'ds_stock_purchase', v_id);
    update public.journals set division_id = public.division_id_of('DS') where id = v_j;
    update public.ledger_entries set division_id = public.division_id_of('DS') where journal_id = v_j;
  end if;
  v_movement := public.wh_post_inbound(p_item, p_qty,
    'Octopus stock purchase ' || case when v_mode = 'credit' then 'on credit' else 'paid from bank' end, v_wh);
  insert into public.ds_stock_purchases (
    id, item_id, qty, unit_cost_cents, total_cents, note, journal_id, recorded_by,
    paid_from, supplier_invoice_id, warehouse_id, stock_movement_id)
  values (v_id, p_item, p_qty, p_unit_cost_cents, v_total,
    left(nullif(btrim(coalesce(p_note, '')), ''), 300), v_j, auth.uid(),
    v_mode, p_supplier_invoice, v_wh, v_movement);
  select * into c from public.ds_stock_cost where item_id = p_item for update;
  if c.item_id is null then
    insert into public.ds_stock_cost (item_id, avg_unit_cost_cents, qty_basis) values (p_item, p_unit_cost_cents, p_qty);
  else
    update public.ds_stock_cost
       set avg_unit_cost_cents = (c.avg_unit_cost_cents * c.qty_basis + p_unit_cost_cents::numeric * p_qty) / (c.qty_basis + p_qty),
           qty_basis = c.qty_basis + p_qty, updated_at = now()
     where item_id = p_item;
  end if;
  perform public.write_audit('ds_stock.purchase_recorded', 'ds_stock_purchases', v_id::text,
    jsonb_build_object('item_id', p_item, 'qty', p_qty, 'unit_cost_cents', p_unit_cost_cents,
                       'total_cents', v_total, 'paid_from', v_mode, 'supplier_invoice_id', p_supplier_invoice,
                       'warehouse_id', v_wh, 'stock_movement_id', v_movement));
  return jsonb_build_object('ok', true, 'id', v_id, 'total_cents', v_total, 'paid_from', v_mode,
    'warehouse_id', v_wh, 'stock_movement_id', v_movement,
    'on_hand_qty', (select on_hand_qty from public.warehouse_stock where warehouse_id = v_wh and item_id = p_item),
    'avg_unit_cost_cents', (select round(avg_unit_cost_cents) from public.ds_stock_cost where item_id = p_item));
end $$;

revoke all on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) from public, anon;
grant execute on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) to authenticated, service_role;

alter table public.ds_stock_purchases drop column if exists stock_lot_id;
