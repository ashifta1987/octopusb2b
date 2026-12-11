-- down for 351: supplier payables.
-- Ledger accounts and any journals already posted are left alone: reversing posted entries is a
-- finance decision, not a migration's. Check supplier_payables is empty before running this.

drop view if exists public.supplier_payables;

drop function if exists public.pay_supplier_invoice(uuid, bigint, text, text);
drop function if exists public.record_supplier_invoice(uuid, text, date, jsonb, integer, date, text, text);
drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text);
drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid);

-- restore the bank-only form exactly as migration 305 left it
create or replace function public.ds_record_stock_purchase(
  p_item uuid, p_qty integer, p_unit_cost_cents bigint, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_total bigint;
  v_j uuid;
  c public.ds_stock_cost;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then raise exception 'FORBIDDEN: finance staff record stock purchases'; end if;
  if p_item is null or not exists (select 1 from public.item_master where id = p_item) then raise exception 'NOT_FOUND: item not found'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 1000000 then raise exception 'INVALID_QTY: quantity is 1 to 1,000,000'; end if;
  if p_unit_cost_cents is null or p_unit_cost_cents < 0 or p_unit_cost_cents > 100000000 then raise exception 'INVALID_COST: unit cost in cents, 0 to 100,000,000'; end if;
  v_total := p_qty * p_unit_cost_cents;
  if v_total > 0 then
    v_j := public.post_journal('Octopus stock purchase (public pool)',
      jsonb_build_array(
        jsonb_build_object('account', public.ledger_account('inv:dropship:stock', 'Stock at cost · Octopus public pool · USD', 'asset'), 'debit', v_total, 'credit', 0),
        jsonb_build_object('account', public.cash_account('USD'), 'debit', 0, 'credit', v_total)),
      'ds-stock-buy:' || v_id, 'dropship', 'ds_stock_purchase', v_id);
    update public.journals set division_id = public.division_id_of('DS') where id = v_j;
    update public.ledger_entries set division_id = public.division_id_of('DS') where journal_id = v_j;
  end if;
  insert into public.ds_stock_purchases (id, item_id, qty, unit_cost_cents, total_cents, note, journal_id, recorded_by)
  values (v_id, p_item, p_qty, p_unit_cost_cents, v_total, left(nullif(btrim(coalesce(p_note, '')), ''), 300), v_j, auth.uid());
  select * into c from public.ds_stock_cost where item_id = p_item for update;
  if c.item_id is null then
    insert into public.ds_stock_cost (item_id, avg_unit_cost_cents, qty_basis) values (p_item, p_unit_cost_cents, p_qty);
  else
    update public.ds_stock_cost
       set avg_unit_cost_cents = (c.avg_unit_cost_cents * c.qty_basis + p_unit_cost_cents::numeric * p_qty) / (c.qty_basis + p_qty),
           qty_basis = c.qty_basis + p_qty, updated_at = now()
     where item_id = p_item;
  end if;
  perform write_audit('ds_stock.purchase_recorded', 'ds_stock_purchases', v_id::text,
    jsonb_build_object('item_id', p_item, 'qty', p_qty, 'unit_cost_cents', p_unit_cost_cents, 'total_cents', v_total));
  return jsonb_build_object('ok', true, 'id', v_id, 'total_cents', v_total,
    'avg_unit_cost_cents', (select round(avg_unit_cost_cents) from public.ds_stock_cost where item_id = p_item));
end $$;

revoke all on function public.ds_record_stock_purchase(uuid, integer, bigint, text) from public, anon;
grant execute on function public.ds_record_stock_purchase(uuid, integer, bigint, text) to authenticated, service_role;

drop function if exists public.payable_account(uuid, text);

alter table public.ds_stock_purchases
  drop constraint if exists ds_stock_purchases_paid_from_check;
alter table public.ds_stock_purchases
  drop column if exists supplier_invoice_id,
  drop column if exists paid_from,
  -- the stock these rows posted stays in warehouse_stock: it is real goods on a shelf, and the movement rows in
  -- warehouse_stock_movements remain the record of how it got there. Only the pointers go.
  drop column if exists warehouse_id,
  drop column if exists stock_movement_id;

drop table if exists public.supplier_invoice_lines;
drop table if exists public.supplier_invoices;
