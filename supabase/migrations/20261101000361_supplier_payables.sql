-- 351: supplier payables — buy stock on credit without misstating cash.
-- (Renumbered from 351 on 11 Dec 2026: 351 is already used by the 9 Nov security migration of the same number, applied on live
--  and staging. This file was applied nowhere under 351; the body is unchanged.)
--
-- Before this migration ds_record_stock_purchase posted Dr inv:dropship:stock / Cr cash:bank
-- unconditionally, so a purchase on credit was recorded as money leaving the bank. There was no
-- trade payable account for suppliers (only ap:shipping:carriers) and nowhere to hold a supplier's
-- invoice number, date, terms or settlement state.
--
-- Numbering note: 343-346 belong to open unmerged branches and 347-350 are already on live, so
-- this migration starts at 351. Check public._migrations before adding the next one.

-- ───────── 1. a trade payable account per supplier, mirroring receivable_account(org) ─────────

create or replace function public.payable_account(p_supplier uuid, p_currency text default 'USD')
returns uuid
language sql
security definer
set search_path = public
as $$
  select public.ledger_account(
    public.acct_code('ap:suppliers:' || p_supplier::text, p_currency),
    'Accounts payable · supplier · ' || coalesce(p_currency, 'USD'),
    'liability',
    null,
    p_currency);
$$;

revoke all on function public.payable_account(uuid, text) from public, anon;
grant execute on function public.payable_account(uuid, text) to authenticated, service_role;

-- ───────── 2. supplier invoices ─────────

create table if not exists public.supplier_invoices (
  id              uuid primary key default gen_random_uuid(),
  supplier_id     uuid not null references public.suppliers(id),
  number          text not null,
  invoice_date    date not null,
  due_date        date not null,
  net_days        integer check (net_days is null or (net_days >= 0 and net_days <= 365)),
  currency        char(3) not null default 'USD',
  total_cents     bigint not null check (total_cents > 0),
  settled_cents   bigint not null default 0 check (settled_cents >= 0),
  status          text not null default 'open' check (status in ('open', 'part_paid', 'paid', 'void')),
  note            text check (note is null or length(note) <= 1000),
  journal_id      uuid references public.journals(id),
  division_id     uuid references public.divisions(id),
  recorded_by     uuid,
  recorded_at     timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  void_reason     text check (void_reason is null or length(void_reason) <= 500),
  constraint supplier_invoices_number_not_blank check (btrim(number) <> ''),
  constraint supplier_invoices_settled_within_total check (settled_cents <= total_cents),
  constraint supplier_invoices_due_on_or_after_invoice check (due_date >= invoice_date)
);

-- the supplier's own number is the natural key; one bill cannot be entered twice
create unique index if not exists supplier_invoices_supplier_number_key
  on public.supplier_invoices (supplier_id, upper(btrim(number)));
create index if not exists supplier_invoices_open_due_idx
  on public.supplier_invoices (due_date) where status in ('open', 'part_paid');

create table if not exists public.supplier_invoice_lines (
  id               uuid primary key default gen_random_uuid(),
  invoice_id       uuid not null references public.supplier_invoices(id) on delete cascade,
  item_id          uuid references public.item_master(id),
  description      text check (description is null or length(description) <= 500),
  qty              integer not null check (qty > 0 and qty <= 1000000),
  unit_cost_cents  bigint not null check (unit_cost_cents >= 0 and unit_cost_cents <= 100000000),
  line_total_cents bigint not null check (line_total_cents >= 0),
  asn_line_id      uuid references public.wh_asn_lines(id),
  created_at       timestamptz not null default now(),
  constraint supplier_invoice_lines_item_or_description check (item_id is not null or description is not null)
);

create index if not exists supplier_invoice_lines_invoice_idx on public.supplier_invoice_lines (invoice_id);
create index if not exists supplier_invoice_lines_item_idx on public.supplier_invoice_lines (item_id);

-- ───────── 3. tie a stock purchase to the invoice that pays for it ─────────

alter table public.ds_stock_purchases
  add column if not exists supplier_invoice_id uuid references public.supplier_invoices(id),
  add column if not exists paid_from text not null default 'bank',
  -- where the goods landed, and the movement that put them there: the money row and the stock row now point at
  -- each other. Rows recorded before this migration have neither, because nothing posted the stock for them.
  add column if not exists warehouse_id text,
  add column if not exists stock_movement_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.ds_stock_purchases'::regclass
       and conname = 'ds_stock_purchases_paid_from_check'
  ) then
    alter table public.ds_stock_purchases
      add constraint ds_stock_purchases_paid_from_check check (paid_from in ('bank', 'credit'));
  end if;
end $$;

-- every row that existed before this migration was posted Dr stock / Cr bank, so 'bank' is true of them
comment on column public.ds_stock_purchases.paid_from is
  'bank: posted Cr cash:bank. credit: posted Cr ap:suppliers:<id> and supplier_invoice_id is set.';

-- ───────── 4. RLS and grants (a new table is private until a policy says otherwise) ─────────

alter table public.supplier_invoices enable row level security;
alter table public.supplier_invoice_lines enable row level security;

create policy supplier_invoices_finance_read on public.supplier_invoices
  for select to authenticated using (public.can('finance', 'view'));
create policy supplier_invoice_lines_finance_read on public.supplier_invoice_lines
  for select to authenticated using (public.can('finance', 'view'));

revoke all on public.supplier_invoices, public.supplier_invoice_lines from public, anon, authenticated;
grant select on public.supplier_invoices, public.supplier_invoice_lines to authenticated;
grant all on public.supplier_invoices, public.supplier_invoice_lines to service_role;

-- ───────── 5. record a supplier invoice ─────────

create or replace function public.record_supplier_invoice(
  p_supplier uuid,
  p_number text,
  p_invoice_date date,
  p_lines jsonb,
  p_net_days integer default null,
  p_due_date date default null,
  p_currency text default 'USD',
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_total bigint := 0;
  v_due date;
  v_cur text := upper(coalesce(nullif(btrim(p_currency), ''), 'USD'));
  v_num text := btrim(coalesce(p_number, ''));
  l jsonb;
  v_qty integer;
  v_unit bigint;
  v_item uuid;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then
    raise exception 'FORBIDDEN: finance staff record supplier invoices';
  end if;
  if p_supplier is null or not exists (select 1 from public.suppliers where id = p_supplier) then
    raise exception 'NOT_FOUND: supplier not found';
  end if;
  if v_num = '' then
    raise exception 'INVALID_INPUT: the supplier''s invoice number is required';
  end if;
  if p_invoice_date is null then
    raise exception 'INVALID_INPUT: invoice date is required';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'INVALID_INPUT: at least one invoice line is required';
  end if;

  v_due := coalesce(p_due_date, p_invoice_date + coalesce(p_net_days, 0));
  if v_due < p_invoice_date then
    raise exception 'INVALID_INPUT: due date cannot precede the invoice date';
  end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    v_qty  := (l ->> 'qty')::integer;
    v_unit := (l ->> 'unit_cost_cents')::bigint;
    v_item := nullif(l ->> 'item_id', '')::uuid;
    if v_qty is null or v_qty <= 0 then
      raise exception 'INVALID_QTY: every line needs a quantity of 1 or more';
    end if;
    if v_unit is null or v_unit < 0 then
      raise exception 'INVALID_COST: every line needs a unit cost in cents';
    end if;
    if v_item is not null and not exists (select 1 from public.item_master where id = v_item) then
      raise exception 'NOT_FOUND: item % not found', v_item;
    end if;
    if v_item is null and nullif(btrim(coalesce(l ->> 'description', '')), '') is null then
      raise exception 'INVALID_INPUT: a line needs either an item_id or a description';
    end if;
    v_total := v_total + (v_qty::bigint * v_unit);
  end loop;

  if v_total <= 0 then
    raise exception 'INVALID_INPUT: invoice total must be above zero';
  end if;

  insert into public.supplier_invoices (
    id, supplier_id, number, invoice_date, due_date, net_days, currency,
    total_cents, note, recorded_by)
  values (
    v_id, p_supplier, v_num, p_invoice_date, v_due, p_net_days, v_cur,
    v_total, left(nullif(btrim(coalesce(p_note, '')), ''), 1000), auth.uid());

  insert into public.supplier_invoice_lines (
    invoice_id, item_id, description, qty, unit_cost_cents, line_total_cents, asn_line_id)
  select v_id,
         nullif(ln.value ->> 'item_id', '')::uuid,
         nullif(btrim(coalesce(ln.value ->> 'description', '')), ''),
         (ln.value ->> 'qty')::integer,
         (ln.value ->> 'unit_cost_cents')::bigint,
         (ln.value ->> 'qty')::bigint * (ln.value ->> 'unit_cost_cents')::bigint,
         nullif(ln.value ->> 'asn_line_id', '')::uuid
    from jsonb_array_elements(p_lines) as ln(value);

  perform public.write_audit('supplier_invoice.recorded', 'supplier_invoices', v_id::text,
    jsonb_build_object('supplier_id', p_supplier, 'number', v_num, 'total_cents', v_total,
                       'currency', v_cur, 'due_date', v_due));

  return jsonb_build_object('ok', true, 'id', v_id, 'total_cents', v_total, 'due_date', v_due);
end $$;

revoke all on function public.record_supplier_invoice(uuid, text, date, jsonb, integer, date, text, text) from public, anon;
grant execute on function public.record_supplier_invoice(uuid, text, date, jsonb, integer, date, text, text) to authenticated, service_role;

-- ───────── 6. record a stock purchase, paid from the bank or taken on credit ─────────
-- The 4-argument form is dropped and recreated with two optional arguments, so existing
-- 4-argument callers keep working. Grants are reapplied because a drop takes them with it.

drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text);
drop function if exists public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid);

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

  insert into public.ds_stock_purchases (
    id, item_id, qty, unit_cost_cents, total_cents, note, journal_id, recorded_by,
    paid_from, supplier_invoice_id, warehouse_id, stock_movement_id)
  values (
    v_id, p_item, p_qty, p_unit_cost_cents, v_total,
    left(nullif(btrim(coalesce(p_note, '')), ''), 300), v_j, auth.uid(),
    v_mode, p_supplier_invoice, v_wh, v_movement);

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
                       'warehouse_id', v_wh, 'stock_movement_id', v_movement));

  return jsonb_build_object('ok', true, 'id', v_id, 'total_cents', v_total, 'paid_from', v_mode,
    'warehouse_id', v_wh, 'stock_movement_id', v_movement,
    'on_hand_qty', (select on_hand_qty from public.warehouse_stock
                     where warehouse_id = v_wh and item_id = p_item),
    'avg_unit_cost_cents', (select round(avg_unit_cost_cents) from public.ds_stock_cost where item_id = p_item));
end $$;

revoke all on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) from public, anon;
grant execute on function public.ds_record_stock_purchase(uuid, integer, bigint, text, text, uuid, text) to authenticated, service_role;

-- ───────── 7. settle a supplier invoice ─────────

create or replace function public.pay_supplier_invoice(
  p_invoice uuid,
  p_amount_cents bigint,
  p_paid_from text default 'bank',
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.supplier_invoices;
  v_outstanding bigint;
  v_ap_balance bigint;
  v_j uuid;
  v_status text;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then
    raise exception 'FORBIDDEN: finance staff settle supplier invoices';
  end if;
  select * into v_inv from public.supplier_invoices where id = p_invoice for update;
  if v_inv.id is null then
    raise exception 'NOT_FOUND: supplier invoice not found';
  end if;
  if v_inv.status = 'void' then
    raise exception 'INVALID_STATE: that supplier invoice is void';
  end if;
  if v_inv.status = 'paid' then
    raise exception 'INVALID_STATE: that supplier invoice is already settled';
  end if;
  if lower(coalesce(nullif(btrim(p_paid_from), ''), 'bank')) <> 'bank' then
    raise exception 'INVALID_INPUT: only a bank settlement is supported';
  end if;

  v_outstanding := v_inv.total_cents - v_inv.settled_cents;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'INVALID_INPUT: amount in cents, above zero';
  end if;
  if p_amount_cents > v_outstanding then
    raise exception 'INVALID_INPUT: % cents is more than the % cents outstanding', p_amount_cents, v_outstanding;
  end if;

  -- The purchases create the payable; the invoice is the document that evidences it. So a payment
  -- can only draw down what was actually posted to this supplier's payable account. Without this,
  -- an invoice total that does not match the credit purchases behind it would leave the payable
  -- drifting away from the ledger with nothing to show which figure is wrong.
  select coalesce(sum(le.credit_cents - le.debit_cents), 0)
    into v_ap_balance
    from public.ledger_entries le
   where le.account_id = public.payable_account(v_inv.supplier_id, v_inv.currency);
  if p_amount_cents > v_ap_balance then
    raise exception 'INVALID_STATE: only % cents sits on this supplier''s payable, so % cents cannot be paid. Record the stock purchases against invoice % first.',
      v_ap_balance, p_amount_cents, v_inv.number;
  end if;

  v_j := public.post_journal('Supplier invoice settled · ' || v_inv.number,
    jsonb_build_array(
      jsonb_build_object('account', public.payable_account(v_inv.supplier_id, v_inv.currency),
        'debit', p_amount_cents, 'credit', 0),
      jsonb_build_object('account', public.cash_account(v_inv.currency),
        'debit', 0, 'credit', p_amount_cents)),
    'ap-pay:' || p_invoice || ':' || v_inv.settled_cents, 'payables', 'supplier_invoice', p_invoice);

  v_status := case when v_inv.settled_cents + p_amount_cents >= v_inv.total_cents then 'paid' else 'part_paid' end;

  update public.supplier_invoices
     set settled_cents = v_inv.settled_cents + p_amount_cents,
         status = v_status,
         journal_id = coalesce(journal_id, v_j),
         updated_at = now()
   where id = p_invoice;

  perform public.write_audit('supplier_invoice.settled', 'supplier_invoices', p_invoice::text,
    jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'note',
                       left(nullif(btrim(coalesce(p_note, '')), ''), 300)));

  return jsonb_build_object('ok', true, 'id', p_invoice, 'settled_cents', v_inv.settled_cents + p_amount_cents,
    'outstanding_cents', v_inv.total_cents - v_inv.settled_cents - p_amount_cents, 'status', v_status);
end $$;

revoke all on function public.pay_supplier_invoice(uuid, bigint, text, text) from public, anon;
grant execute on function public.pay_supplier_invoice(uuid, bigint, text, text) to authenticated, service_role;

-- ───────── 8. what we owe, and when ─────────

create or replace view public.supplier_payables with (security_invoker = true) as
  select si.id,
         si.supplier_id,
         s.code as supplier_code,
         s.legal_name as supplier_name,
         si.number,
         si.invoice_date,
         si.due_date,
         si.currency,
         si.total_cents,
         si.settled_cents,
         si.total_cents - si.settled_cents as outstanding_cents,
         si.status,
         greatest(0, current_date - si.due_date) as days_overdue
    from public.supplier_invoices si
    join public.suppliers s on s.id = si.supplier_id
   where si.status in ('open', 'part_paid');

grant select on public.supplier_payables to authenticated;
