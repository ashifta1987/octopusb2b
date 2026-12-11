-- 353 · A stock purchase now creates a lot, so the goods can be put away on a shelf.
-- (Renumbered from 353 on 11 Dec 2026: 353 is already used by the 9 Nov security migration of the same number, applied on live
--  and staging. This file was applied nowhere under 353; the body is unchanged.)
--
-- 351 made the purchase post the stock: warehouse_stock goes up and the dropship catalogue can sell it. That is only
-- half of what a warehouse needs. Octopus keeps two records of the same goods and they answer different questions:
--
--   warehouse_stock   how many are at this warehouse, in total. Authoritative. What the catalogue sells from.
--   wh_lots           a batch of units that arrived together and can be put away.
--   wh_bin_stock      which shelf each unit of a lot is actually on.
--
-- A picker works from the bin layer: wh_pick_scan looks up the oldest lot of this item in any bin, and with no lot it
-- rejects with "No <sku> is in a bin at <warehouse>; it must be put away first". Stock bought through the purchase
-- screen had no lot, so it was sellable and unpickable at the same time.
--
-- The purchase now creates a released lot alongside the inbound. Nothing is double counted: wh_putaway reads
-- warehouse_stock and refuses to place more than is on hand (PLACEMENT_EXCEEDS_ON_HAND), so the lot locates units
-- that already exist rather than adding any. org_id stays null, which is what marks a lot as Octopus's own rather
-- than a 3PL client's, and owner_id is set by trg_wh_lot_owner from the item. The lot has no asn_line_id because it
-- did not come from a delivery notice; wh_putaway_board left-joins that, so the lot still appears, as "Octopus stock"
-- with no source.
--
-- Additive: one new column, one function replaced, and a one-time backfill for stock already on hand.

alter table public.ds_stock_purchases
  add column if not exists stock_lot_id uuid references public.wh_lots(id);

comment on column public.ds_stock_purchases.stock_lot_id is
  'The lot created for these units, so they can be put away. Null on rows recorded before migration 353.';

drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text);

create or replace function public.ds_record_stock_purchase(
  p_item uuid,
  p_qty integer,
  p_unit_cost_cents bigint,
  p_note text default null,
  p_paid_from text default 'bank',
  p_supplier_invoice uuid default null,
  p_warehouse text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_total bigint;
  v_j uuid;
  v_credit_account uuid;
  v_mode text := lower(coalesce(nullif(btrim(p_paid_from), ''), 'bank'));
  v_inv public.supplier_invoices;
  v_wh text := coalesce(nullif(btrim(coalesce(p_warehouse, '')), ''), public.default_warehouse_code());
  v_movement uuid;
  v_lot uuid;
  v_lot_code text;
  c public.ds_stock_cost;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then
    raise exception 'FORBIDDEN: finance staff record stock purchases';
  end if;
  if p_item is null or not exists (select 1 from public.item_master where id = p_item) then
    raise exception 'NOT_FOUND: item not found';
  end if;
  if p_qty is null or p_qty <= 0 or p_qty > 1000000 then
    raise exception 'INVALID_QTY: quantity is 1 to 1,000,000';
  end if;
  if p_unit_cost_cents is null or p_unit_cost_cents < 0 or p_unit_cost_cents > 100000000 then
    raise exception 'INVALID_COST: unit cost in cents, 0 to 100,000,000';
  end if;
  if v_mode not in ('bank', 'credit') then
    raise exception 'INVALID_INPUT: paid_from is bank or credit';
  end if;
  -- Buying stock and receiving it are one act on this screen, so the warehouse is not optional. Goods that have
  -- been paid for but have NOT arrived are a stock notice (wh_staff_create_asn), not a purchase: recording them
  -- here would show them as on hand and the dropship catalogue would offer to sell them.
  if v_wh is null then
    raise exception 'INVALID_INPUT: say which warehouse the goods arrived at';
  end if;
  if not exists (select 1 from public.warehouses w where w.code = v_wh and w.status = 'active') then
    raise exception 'NOT_FOUND: no open warehouse with code %', v_wh;
  end if;

  v_total := p_qty * p_unit_cost_cents;

  if v_mode = 'credit' then
    if p_supplier_invoice is null then
      raise exception 'INVALID_INPUT: a credit purchase needs the supplier invoice it sits under';
    end if;
    select * into v_inv from public.supplier_invoices where id = p_supplier_invoice;
    if v_inv.id is null then
      raise exception 'NOT_FOUND: supplier invoice not found';
    end if;
    if v_inv.status = 'void' then
      raise exception 'INVALID_STATE: that supplier invoice is void';
    end if;
    v_credit_account := public.payable_account(v_inv.supplier_id, v_inv.currency);
  else
    if p_supplier_invoice is not null then
      raise exception 'INVALID_INPUT: a supplier invoice belongs to a credit purchase, not a bank payment';
    end if;
    v_credit_account := public.cash_account('USD');
  end if;

  if v_total > 0 then
    v_j := public.post_journal(
      case when v_mode = 'credit'
        then 'Octopus stock purchase on credit (public pool)'
        else 'Octopus stock purchase (public pool)' end,
      jsonb_build_array(
        jsonb_build_object('account', public.ledger_account('inv:dropship:stock',
          'Stock at cost · Octopus public pool · USD', 'asset'), 'debit', v_total, 'credit', 0),
        jsonb_build_object('account', v_credit_account, 'debit', 0, 'credit', v_total)),
      'ds-stock-buy:' || v_id, 'dropship', 'ds_stock_purchase', v_id);
    update public.journals set division_id = public.division_id_of('DS') where id = v_j;
    update public.ledger_entries set division_id = public.division_id_of('DS') where journal_id = v_j;
  end if;

  -- The goods themselves. wh_post_inbound is the only sanctioned way into warehouse_stock
  -- (block_direct_warehouse_stock_write refuses anything else); it sets the internal flag and
  -- record_warehouse_stock_movement then re-checks that the caller is staff, writes the movement row and the
  -- audit entry. Same transaction as the journal above, so the money and the goods cannot part company.
  v_movement := public.wh_post_inbound(
    p_item, p_qty,
    'Octopus stock purchase ' || case when v_mode = 'credit' then 'on credit' else 'paid from bank' end,
    v_wh);

  -- And the lot, so a person can put these units on a shelf. Released, because a purchase recorded by finance has
  -- no count to dispute — unlike a delivery, where a lot stays blocked until the counts agree.
  insert into public.wh_lots (warehouse_code, item_id, org_id, qty, status, created_by, counted_by, counted_at)
  values (v_wh, p_item, null, p_qty, 'released', auth.uid(), auth.uid(), now())
  returning id, lot_code into v_lot, v_lot_code;

  insert into public.ds_stock_purchases (
    id, item_id, qty, unit_cost_cents, total_cents, note, journal_id, recorded_by,
    paid_from, supplier_invoice_id, warehouse_id, stock_movement_id, stock_lot_id)
  values (
    v_id, p_item, p_qty, p_unit_cost_cents, v_total,
    left(nullif(btrim(coalesce(p_note, '')), ''), 300), v_j, auth.uid(),
    v_mode, p_supplier_invoice, v_wh, v_movement, v_lot);

  select * into c from public.ds_stock_cost where item_id = p_item for update;
  if c.item_id is null then
    insert into public.ds_stock_cost (item_id, avg_unit_cost_cents, qty_basis)
    values (p_item, p_unit_cost_cents, p_qty);
  else
    update public.ds_stock_cost
       set avg_unit_cost_cents = (c.avg_unit_cost_cents * c.qty_basis + p_unit_cost_cents::numeric * p_qty)
                                 / (c.qty_basis + p_qty),
           qty_basis = c.qty_basis + p_qty,
           updated_at = now()
     where item_id = p_item;
  end if;

  perform public.write_audit('ds_stock.purchase_recorded', 'ds_stock_purchases', v_id::text,
    jsonb_build_object('item_id', p_item, 'qty', p_qty, 'unit_cost_cents', p_unit_cost_cents,
                       'total_cents', v_total, 'paid_from', v_mode,
                       'supplier_invoice_id', p_supplier_invoice,
                       'warehouse_id', v_wh, 'stock_movement_id', v_movement, 'stock_lot_id', v_lot));

  return jsonb_build_object('ok', true, 'id', v_id, 'total_cents', v_total, 'paid_from', v_mode,
    'warehouse_id', v_wh, 'stock_movement_id', v_movement, 'lot_id', v_lot, 'lot_code', v_lot_code,
    'on_hand_qty', (select on_hand_qty from public.warehouse_stock
                     where warehouse_id = v_wh and item_id = p_item),
    'avg_unit_cost_cents', (select round(avg_unit_cost_cents) from public.ds_stock_cost where item_id = p_item));
end $$;

revoke all on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) from public, anon;
grant execute on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) to authenticated, service_role;

-- ───────── one-time backfill ─────────
-- Units bought before this migration are on hand with no lot, so they cannot be put away. Give each
-- (warehouse, item) one lot for whatever is on hand and not already covered by a released lot. Idempotent: run it
-- again and the shortfall is zero, so nothing is inserted. created_by is null because no person is running this.
insert into public.wh_lots (warehouse_code, item_id, org_id, qty, status, created_by, counted_at)
select s.warehouse_id, s.item_id, null, s.on_hand_qty - coalesce(l.lotted, 0), 'released', null, now()
  from public.warehouse_stock s
  left join (
    select warehouse_code, item_id, sum(qty) as lotted
      from public.wh_lots where status = 'released' group by warehouse_code, item_id
  ) l on l.warehouse_code = s.warehouse_id and l.item_id = s.item_id
 where s.on_hand_qty - coalesce(l.lotted, 0) > 0;
