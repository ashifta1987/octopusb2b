-- 305 · Three cost centres — Dropshipping (the goods), Warehousing (holding and handling), Shipping (moving it).
-- The owner must see which centre is running expensive, so costs are recorded beside revenue, per centre.
--   1. Duty is never Octopus money: get_dropship_order_quote no longer adds a separately computed duty on top of the rate card
--      (the card holds the carrier's DDP price, so duty was charged twice). No duty amount, no duty line, no duty account; the
--      duty item is gone from the publish checklist. duty_rate_versions / duty_rate_entries / lookup_duty_rate are kept.
--   2. Chart of accounts per centre (revenue AND cost), named in the existing rev:* style.
--   3. Costs are recordable: the carrier cost of each shipment (a rate card IS the carrier's cost — DS16 sells it at
--      cost × (1 + dropship.shipping_markup_pct)) and Octopus's own stock cost (moving average from recorded purchases) are
--      captured at the moment of sale in ds_order_costs (staff only). Private-pool goods carry no cost for Octopus.
--   4. Centres are separated at the ledger-account and invoice-line level — no division split, no RLS policy touched:
--      every revenue posting to rev:dropship / rev:dropship_samples for an order is reclassified, in its own journal
--      (idempotency 'cc:<entry>'), to the centre accounts in proportion to the order's goods / pick-pack / packaging / shipping,
--      and the matching costs (COGS, carrier) are posted in the same journal. Reversals (cancellations) mirror it.
--   5. ledger_entries.cost_centre and invoice_lines.cost_centre are stamped on insert; store-order invoice lines carry
--      service 'warehouse' (processing) and 'shipping' (shipping).
--   6. cc_report(from, to): revenue, cost and margin per centre.
-- No ledger, journal or invoice row is written directly: everything goes through post_journal.

-- ───────── 1. chart of accounts ─────────
select public.ledger_account('rev:dropship:goods', 'Revenue · Dropshipping · goods (public pool, ex-warehouse price) · USD', 'revenue');
select public.ledger_account('cogs:dropship:goods', 'Cost of goods sold · Dropshipping · public pool · USD', 'expense');
select public.ledger_account('inv:dropship:stock', 'Stock at cost · Octopus public pool · USD', 'asset');
select public.ledger_account('rev:warehouse:pickpack', 'Revenue · Warehousing · pick and pack · USD', 'revenue');
select public.ledger_account('rev:warehouse:packaging', 'Revenue · Warehousing · packaging · USD', 'revenue');
select public.ledger_account('rev:warehouse:storage', 'Revenue · Warehousing · storage · USD', 'revenue');
select public.ledger_account('rev:warehouse:returns', 'Revenue · Warehousing · return handling · USD', 'revenue');
select public.ledger_account('rev:warehouse:handling', 'Revenue · Warehousing · extra labels and special requirements · USD', 'revenue');
select public.ledger_account('exp:warehouse:pickpack', 'Cost · Warehousing · pick and pack (labour) · USD', 'expense');
select public.ledger_account('exp:warehouse:packaging', 'Cost · Warehousing · packaging materials · USD', 'expense');
select public.ledger_account('exp:warehouse:storage', 'Cost · Warehousing · space and storage · USD', 'expense');
select public.ledger_account('exp:warehouse:returns', 'Cost · Warehousing · return handling · USD', 'expense');
select public.ledger_account('exp:warehouse:handling', 'Cost · Warehousing · labels and special requirements · USD', 'expense');
select public.ledger_account('rev:shipping:partner', 'Revenue · Shipping · partner shipping (carrier charge + margin) · USD', 'revenue');
select public.ledger_account('exp:shipping:carrier', 'Cost · Shipping · carrier charges · USD', 'expense');
select public.ledger_account('ap:shipping:carriers', 'Payable to carriers · USD', 'liability');

-- the centre an account belongs to (null = not a cost centre: wallets, AR, VAT, refunds, SaaS fees, …)
create or replace function public.cc_of_account_code(p_code text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_code ~ '^(rev|cogs|exp|inv):dropship(:|$)' or p_code = 'rev:dropship_samples' then 'dropshipping'
    when p_code ~ '^(rev|exp):warehouse(:|$)' then 'warehousing'
    when p_code ~ '^(rev|exp|ap):shipping(:|$)' then 'shipping'
  end
$$;
revoke all on function public.cc_of_account_code(text) from public, anon;
grant execute on function public.cc_of_account_code(text) to authenticated, service_role;

-- ───────── 2. every ledger entry and invoice line carries its centre ─────────
alter table public.ledger_entries add column if not exists cost_centre text;
alter table public.ledger_entries drop constraint if exists ledger_entries_cost_centre_check;
alter table public.ledger_entries add constraint ledger_entries_cost_centre_check
  check (cost_centre is null or cost_centre in ('dropshipping', 'warehousing', 'shipping'));
create index if not exists ledger_entries_cost_centre_idx on public.ledger_entries (cost_centre) where cost_centre is not null;

create or replace function public.cc_stamp_ledger_entry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.cost_centre := public.cc_of_account_code((select code from public.ledger_accounts where id = new.account_id));
  return new;
end $$;
revoke all on function public.cc_stamp_ledger_entry() from public, anon, authenticated;
drop trigger if exists trg_cc_stamp_ledger_entry on public.ledger_entries;
create trigger trg_cc_stamp_ledger_entry before insert on public.ledger_entries
  for each row execute function public.cc_stamp_ledger_entry();

alter table public.invoice_lines drop constraint if exists invoice_lines_service_check;
alter table public.invoice_lines add constraint invoice_lines_service_check
  check (service in ('sourcing', 'dropship', 'warehouse', 'brand', 'wallet', 'turnkey', 'saas', 'advertising', 'shipping'));
alter table public.invoice_lines add column if not exists cost_centre text;
alter table public.invoice_lines drop constraint if exists invoice_lines_cost_centre_check;
alter table public.invoice_lines add constraint invoice_lines_cost_centre_check
  check (cost_centre is null or cost_centre in ('dropshipping', 'warehousing', 'shipping'));

-- store-order lines: products → Dropshipping; processing → Warehousing; shipping → Shipping; VAT → none.
-- proforma lines: stock purchase → Dropshipping; private storage → Warehousing. 3PL client invoices → Warehousing.
create or replace function public.cc_stamp_invoice_line()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref text;
begin
  if new.ref_type = 'vat' or new.description ~* '^(vat|uae vat)' then
    new.cost_centre := null;
    return new;
  end if;
  if new.ref_type = 'store_order' then
    if new.description ilike 'Processing%' then new.service := 'warehouse'; new.cost_centre := 'warehousing';
    elsif new.description ilike 'Shipping%' then new.service := 'shipping'; new.cost_centre := 'shipping';
    elsif new.description ilike 'Products:%' then new.cost_centre := 'dropshipping';
    end if;
    return new;
  end if;
  select d.data ->> 'ref_type' into v_ref from public.documents d where d.id = new.document_id;
  if v_ref = 'stock_purchase' then new.cost_centre := 'dropshipping';
  elsif v_ref = 'private_storage' then new.service := 'warehouse'; new.cost_centre := 'warehousing';
  elsif new.service = 'warehouse' then new.cost_centre := 'warehousing';
  elsif new.service = 'shipping' then new.cost_centre := 'shipping';
  end if;
  return new;
end $$;
revoke all on function public.cc_stamp_invoice_line() from public, anon, authenticated;
drop trigger if exists trg_cc_stamp_invoice_line on public.invoice_lines;
create trigger trg_cc_stamp_invoice_line before insert on public.invoice_lines
  for each row execute function public.cc_stamp_invoice_line();

-- ───────── 3. Octopus's own stock cost (public pool) ─────────
create table if not exists public.ds_stock_purchases (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.item_master(id) on delete restrict,
  qty integer not null check (qty > 0),
  unit_cost_cents bigint not null check (unit_cost_cents >= 0),
  total_cents bigint not null check (total_cents = qty * unit_cost_cents),
  note text check (note is null or length(note) <= 300),
  journal_id uuid references public.journals(id) on delete restrict,
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index if not exists ds_stock_purchases_item_idx on public.ds_stock_purchases (item_id, recorded_at desc);
create index if not exists ds_stock_purchases_journal_idx on public.ds_stock_purchases (journal_id);
create index if not exists ds_stock_purchases_recorded_by_idx on public.ds_stock_purchases (recorded_by);
comment on table public.ds_stock_purchases is
  'What Octopus paid for its own (public-pool) stock. Feeds the moving-average cost in ds_stock_cost. Staff (finance) only.';

create table if not exists public.ds_stock_cost (
  item_id uuid primary key references public.item_master(id) on delete restrict,
  avg_unit_cost_cents numeric(14, 4) not null check (avg_unit_cost_cents >= 0),
  qty_basis integer not null default 0 check (qty_basis >= 0),
  updated_at timestamptz not null default now()
);
comment on table public.ds_stock_cost is 'Moving-average cost of Octopus public-pool stock per item (staff only).';

-- the cost carried at the moment of sale, per order (staff only — never shown to a merchant or a customer)
create table if not exists public.ds_order_costs (
  store_order_id uuid primary key references public.store_orders(id) on delete restrict,
  goods_cost_cents bigint not null default 0 check (goods_cost_cents >= 0),
  goods_cost_basis text not null check (goods_cost_basis in ('stock_purchases', 'supplier_cost', 'mixed', 'none', 'private_pool', 'no_goods')),
  shipping_cost_cents bigint not null default 0 check (shipping_cost_cents >= 0),
  shipping_rate_card_id uuid references public.shipping_rate_cards(id) on delete restrict,
  captured_at timestamptz not null default now()
);
create index if not exists ds_order_costs_rate_card_idx on public.ds_order_costs (shipping_rate_card_id);
comment on table public.ds_order_costs is
  'Goods and carrier cost captured when an order''s revenue is first recognised. Buy rates live here only; staff (finance) only.';

alter table public.ds_stock_purchases enable row level security;
alter table public.ds_stock_cost enable row level security;
alter table public.ds_order_costs enable row level security;
drop policy if exists ds_stock_purchases_finance_read on public.ds_stock_purchases;
create policy ds_stock_purchases_finance_read on public.ds_stock_purchases for select to authenticated using (public.can('finance', 'view'));
drop policy if exists ds_stock_cost_finance_read on public.ds_stock_cost;
create policy ds_stock_cost_finance_read on public.ds_stock_cost for select to authenticated using (public.can('finance', 'view'));
drop policy if exists ds_order_costs_finance_read on public.ds_order_costs;
create policy ds_order_costs_finance_read on public.ds_order_costs for select to authenticated using (public.can('finance', 'view'));
revoke all on public.ds_stock_purchases, public.ds_stock_cost, public.ds_order_costs from public, anon, authenticated;
grant select on public.ds_stock_purchases, public.ds_stock_cost, public.ds_order_costs to authenticated;
grant all on public.ds_stock_purchases, public.ds_stock_cost, public.ds_order_costs to service_role;

-- record a purchase of Octopus's own stock: Dr stock at cost / Cr bank; the item's moving average absorbs it
create or replace function public.ds_record_stock_purchase(p_item uuid, p_qty integer, p_unit_cost_cents bigint, p_note text default null)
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

-- record a centre cost that has no automatic source (warehouse labour, materials, rent; a carrier bill paid)
create or replace function public.cc_record_cost(p_account text, p_amount_cents bigint, p_memo text, p_paid_from text default 'bank')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_memo text := nullif(btrim(coalesce(p_memo, '')), '');
  v_dr uuid;
  v_cr uuid;
  v_j uuid;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'create')) then raise exception 'FORBIDDEN: finance staff record costs'; end if;
  if p_account is null or p_account not in ('exp:warehouse:pickpack', 'exp:warehouse:packaging', 'exp:warehouse:storage', 'exp:warehouse:returns',
                                             'exp:warehouse:handling', 'exp:shipping:carrier', 'ap:shipping:carriers') then
    raise exception 'INVALID_ACCOUNT: choose a warehousing or shipping cost (or a carrier bill paid)';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > 10000000000 then raise exception 'INVALID_AMOUNT: amount in cents, more than 0'; end if;
  if v_memo is null or length(v_memo) > 200 then raise exception 'MEMO_REQUIRED: say what the cost is (up to 200 characters)'; end if;
  if p_paid_from not in ('bank', 'payable') then raise exception 'INVALID_INPUT: paid from the bank or owed (payable)'; end if;
  if p_account = 'ap:shipping:carriers' and p_paid_from <> 'bank' then raise exception 'INVALID_INPUT: a carrier bill is paid from the bank'; end if;
  if p_paid_from = 'payable' and p_account <> 'exp:shipping:carrier' then raise exception 'INVALID_INPUT: only a carrier charge can be left owing; other costs are paid from the bank'; end if;
  v_dr := (select id from public.ledger_accounts where code = p_account);
  v_cr := case when p_paid_from = 'bank' then public.cash_account('USD')
               else public.ledger_account('ap:shipping:carriers', 'Payable to carriers · USD', 'liability') end;
  v_j := public.post_journal('Cost · ' || v_memo,
    jsonb_build_array(jsonb_build_object('account', v_dr, 'debit', p_amount_cents, 'credit', 0),
                      jsonb_build_object('account', v_cr, 'debit', 0, 'credit', p_amount_cents)),
    'cc-cost:' || v_id, case when p_account like '%shipping%' then 'shipping' else 'warehouse' end, 'cc_cost', v_id);
  perform write_audit('cc.cost_recorded', 'journals', v_j::text, jsonb_build_object('account', p_account, 'amount_cents', p_amount_cents, 'memo', v_memo, 'paid_from', p_paid_from));
  return jsonb_build_object('ok', true, 'journal_id', v_j);
end $$;
revoke all on function public.cc_record_cost(text, bigint, text, text) from public, anon;
grant execute on function public.cc_record_cost(text, bigint, text, text) to authenticated, service_role;

-- ───────── 4. splitting order revenue into the centres, with its costs ─────────
-- the order's parts: goods (public pool only — a private-pool line is 0), pick and pack, packaging, shipping. Duty on orders
-- priced before 305 goes with the carrier (it was never Octopus revenue).
create or replace function public.cc_order_parts(p_so uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'goods', coalesce(so.product_cents, 0),
    'packaging', least(coalesce(so.processing_cents, 0), coalesce(fv.packaging_cents, 0)),
    'pickpack', coalesce(so.processing_cents, 0) - least(coalesce(so.processing_cents, 0), coalesce(fv.packaging_cents, 0)),
    'shipping', coalesce(so.shipping_cents, 0) + coalesce(so.duties_cents, 0))
    from public.store_orders so
    left join public.fee_versions fv on fv.id = so.fee_version_id
   where so.id = p_so
$$;
revoke all on function public.cc_order_parts(uuid) from public, anon, authenticated;
grant execute on function public.cc_order_parts(uuid) to service_role;

-- split an amount over weighted parts; the rounding remainder goes to the largest part (sum is exact)
create or replace function public.cc_allocate(p_amount bigint, p_parts jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_total numeric := 0;
  v_out jsonb := '{}'::jsonb;
  v_used bigint := 0;
  v_big text;
  v_bigv numeric := -1;
  k text;
  v numeric;
  a bigint;
begin
  for k, v in select key, value::numeric from jsonb_each_text(p_parts) loop
    if v > 0 then v_total := v_total + v; if v > v_bigv then v_bigv := v; v_big := k; end if; end if;
  end loop;
  if v_total = 0 or p_amount = 0 then return '{}'::jsonb; end if;
  for k, v in select key, value::numeric from jsonb_each_text(p_parts) loop
    if v > 0 then
      a := trunc(p_amount::numeric * v / v_total);
      v_out := v_out || jsonb_build_object(k, a);
      v_used := v_used + a;
    end if;
  end loop;
  return v_out || jsonb_build_object(v_big, (v_out ->> v_big)::bigint + (p_amount - v_used));
end $$;
revoke all on function public.cc_allocate(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.cc_allocate(bigint, jsonb) to service_role;

-- the carrier cost of an order: the rate card it was priced on, at its billed weight (the same arithmetic as the quote,
-- before the shipping markup)
create or replace function public.cc_order_shipping_cost(p_so uuid)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select case when rc.id is null or so.billed_weight_g is null then 0::bigint else
           (rc.base_cents + (so.billed_weight_g / rc.step_g)::bigint * rc.per_100g_cents)
           + round((rc.base_cents + (so.billed_weight_g / rc.step_g)::bigint * rc.per_100g_cents)::numeric * coalesce(rc.fuel_surcharge_bp, 0) / 10000.0)::bigint
         end
    from public.store_orders so
    left join public.shipping_rate_cards rc on rc.id = so.shipping_rate_card_id
   where so.id = p_so and so.shipping_cents is not null
$$;
revoke all on function public.cc_order_shipping_cost(uuid) from public, anon, authenticated;
grant execute on function public.cc_order_shipping_cost(uuid) to service_role;

-- capture the cost carried at the moment of sale (once per order)
create or replace function public.cc_capture_costs(p_so uuid)
returns public.ds_order_costs
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.ds_order_costs;
  v_goods bigint := 0;
  v_bases text[] := '{}';
  it record;
  v_unit numeric;
begin
  select * into r from public.ds_order_costs where store_order_id = p_so;
  if r.store_order_id is not null then return r; end if;
  for it in
    select i.item_id, i.qty, i.product_id, v.pool_kind
      from public.store_order_items i join public.dropship_variants v on v.id = i.variant_id
     where i.store_order_id = p_so
  loop
    if it.pool_kind = 'private' then v_bases := array_append(v_bases, 'private_pool'); continue; end if;
    select avg_unit_cost_cents into v_unit from public.ds_stock_cost where item_id = it.item_id and qty_basis > 0;
    if v_unit is not null then
      v_bases := array_append(v_bases, 'stock_purchases');
      update public.ds_stock_cost set qty_basis = greatest(0, qty_basis - it.qty), updated_at = now() where item_id = it.item_id;
    else
      select pc.supplier_cost_cents into v_unit from public.product_costs pc where pc.product_id = it.product_id;
      v_bases := array_append(v_bases, case when v_unit is null then 'none' else 'supplier_cost' end);
    end if;
    v_goods := v_goods + round(coalesce(v_unit, 0) * it.qty)::bigint;
  end loop;
  insert into public.ds_order_costs (store_order_id, goods_cost_cents, goods_cost_basis, shipping_cost_cents, shipping_rate_card_id)
  values (p_so, v_goods,
          case when cardinality(v_bases) = 0 then 'no_goods'
               when 'none' = any(v_bases) then 'none'
               when (select count(distinct b) from unnest(v_bases) b where b <> 'private_pool') > 1 then 'mixed'
               when (select count(*) from unnest(v_bases) b where b <> 'private_pool') = 0 then 'private_pool'
               else (select b from unnest(v_bases) b where b <> 'private_pool' limit 1) end,
          coalesce(public.cc_order_shipping_cost(p_so), 0),
          (select shipping_rate_card_id from public.store_orders where id = p_so))
  on conflict (store_order_id) do nothing
  returning * into r;
  if r.store_order_id is null then select * into r from public.ds_order_costs where store_order_id = p_so; end if;
  return r;
end $$;
revoke all on function public.cc_capture_costs(uuid) from public, anon, authenticated;
grant execute on function public.cc_capture_costs(uuid) to service_role;

-- after any revenue posting to rev:dropship / rev:dropship_samples: reclassify it to the centres and post its costs
create or replace function public.cc_split_revenue_entry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  j public.journals;
  v_amt bigint;
  v_abs bigint;
  v_sign integer;
  v_so uuid;
  v_parts jsonb;
  v_alloc jsonb;
  v_entries jsonb := '[]'::jsonb;
  v_doc_ref text;
  v_doc_refid text;
  v_sub numeric;
  v_cost public.ds_order_costs;
  v_cogs bigint;
  v_carrier bigint;
  v_with_costs boolean := true;
  k text;
  a bigint;
  v_acct jsonb := jsonb_build_object(
    'goods', 'rev:dropship:goods', 'pickpack', 'rev:warehouse:pickpack', 'packaging', 'rev:warehouse:packaging',
    'shipping', 'rev:shipping:partner', 'storage', 'rev:warehouse:storage');
  v_jid uuid;
begin
  select code into v_code from public.ledger_accounts where id = new.account_id;
  if v_code is null or v_code not in ('rev:dropship', 'rev:dropship_samples') then return null; end if;
  select * into j from public.journals where id = new.journal_id;
  if coalesce(j.idempotency_key, '') like 'cc:%' then return null; end if;
  v_amt := new.credit_cents - new.debit_cents;
  if v_amt = 0 then return null; end if;

  if coalesce(j.idempotency_key, '') ~ '^ds10-reweigh' then
    v_parts := jsonb_build_object('shipping', 1);   -- a re-weigh charge (or its refund) is shipping
    v_with_costs := false;
  elsif j.ref_type = 'store_order' then
    v_so := j.ref_id;
  elsif j.ref_type = 'wallet_hold' then
    select coalesce(h.store_order_id, case when h.target_type = 'dropship_order' then h.target_id end) into v_so
      from public.escrow_holds h where h.id = j.ref_id;
  elsif j.ref_type = 'document' then
    select d.data ->> 'ref_type', d.data ->> 'ref' into v_doc_ref, v_doc_refid from public.documents d where d.id = j.ref_id;
    if v_doc_ref = 'private_storage' then v_parts := jsonb_build_object('storage', 1); v_with_costs := false;
    elsif v_doc_ref = 'stock_purchase' then v_parts := jsonb_build_object('goods', 1); v_with_costs := false;
    elsif v_doc_ref in ('dropship_order', 'store_order') and v_doc_refid ~ '^[0-9a-f-]{36}$' then v_so := v_doc_refid::uuid;
    end if;
  end if;
  if v_parts is null and v_so is not null then v_parts := public.cc_order_parts(v_so); end if;
  if v_parts is null then return null; end if;   -- not an order or a known proforma: stays in rev:dropship (Dropshipping)

  v_sign := sign(v_amt);
  v_abs := abs(v_amt);
  v_alloc := public.cc_allocate(v_abs, v_parts);
  if v_alloc = '{}'::jsonb then return null; end if;
  -- move the revenue out of the lump account …
  v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', new.account_id,
                 'debit', case when v_sign > 0 then v_abs else 0 end, 'credit', case when v_sign > 0 then 0 else v_abs end));
  -- … into the centre accounts
  for k, a in select key, value::bigint from jsonb_each_text(v_alloc) loop
    if a <> 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object(
        'account', public.ledger_account(v_acct ->> k, initcap(replace(v_acct ->> k, ':', ' · ')), 'revenue'),
        'debit', case when v_sign > 0 then 0 else a end, 'credit', case when v_sign > 0 then a else 0 end));
    end if;
  end loop;

  -- costs, in proportion to the revenue recognised now (a reversal reverses them)
  if v_with_costs and v_so is not null then
    v_cost := public.cc_capture_costs(v_so);
    select sum(value::numeric) into v_sub from jsonb_each_text(v_parts);
    if v_sub > 0 then
      v_cogs := round(v_cost.goods_cost_cents::numeric * v_abs / v_sub)::bigint;
      v_carrier := round(v_cost.shipping_cost_cents::numeric * v_abs / v_sub)::bigint;
      if v_cogs > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.ledger_account('cogs:dropship:goods', 'Cost of goods sold · Dropshipping · public pool · USD', 'expense'),
                             'debit', case when v_sign > 0 then v_cogs else 0 end, 'credit', case when v_sign > 0 then 0 else v_cogs end),
          jsonb_build_object('account', public.ledger_account('inv:dropship:stock', 'Stock at cost · Octopus public pool · USD', 'asset'),
                             'debit', case when v_sign > 0 then 0 else v_cogs end, 'credit', case when v_sign > 0 then v_cogs else 0 end));
      end if;
      if v_carrier > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.ledger_account('exp:shipping:carrier', 'Cost · Shipping · carrier charges · USD', 'expense'),
                             'debit', case when v_sign > 0 then v_carrier else 0 end, 'credit', case when v_sign > 0 then 0 else v_carrier end),
          jsonb_build_object('account', public.ledger_account('ap:shipping:carriers', 'Payable to carriers · USD', 'liability'),
                             'debit', case when v_sign > 0 then 0 else v_carrier end, 'credit', case when v_sign > 0 then v_carrier else 0 end));
      end if;
    end if;
  end if;

  v_jid := public.post_journal(case when v_sign > 0 then 'Cost centres · revenue split and costs' else 'Cost centres · reversal' end,
                               v_entries, 'cc:' || new.id, 'dropship', j.ref_type, j.ref_id);
  update public.journals set division_id = coalesce(j.division_id, public.division_id_of('DS')), is_seed = j.is_seed where id = v_jid;
  update public.ledger_entries set division_id = coalesce(j.division_id, public.division_id_of('DS')) where journal_id = v_jid;
  return null;
end $$;
revoke all on function public.cc_split_revenue_entry() from public, anon, authenticated;
drop trigger if exists trg_cc_split_revenue_entry on public.ledger_entries;
create trigger trg_cc_split_revenue_entry after insert on public.ledger_entries
  for each row execute function public.cc_split_revenue_entry();

-- ───────── 5. reporting: revenue, cost and margin per centre ─────────
create or replace function public.cc_report(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from timestamptz := coalesce(p_from, '2000-01-01'::date)::timestamptz;
  v_to timestamptz := (coalesce(p_to, (now() at time zone 'UTC')::date) + 1)::timestamptz;
begin
  if not (auth.role() = 'service_role' or public.can('finance', 'view')) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'from', v_from, 'to', v_to,
    'centres', coalesce((
      select jsonb_agg(jsonb_build_object(
               'centre', c.centre,
               'revenue_cents', coalesce(t.revenue, 0), 'cost_cents', coalesce(t.cost, 0),
               'margin_cents', coalesce(t.revenue, 0) - coalesce(t.cost, 0),
               'margin_pct', case when coalesce(t.revenue, 0) > 0 then round((coalesce(t.revenue, 0) - coalesce(t.cost, 0)) * 100.0 / t.revenue, 1) end,
               'accounts', coalesce(t.accounts, '[]'::jsonb)) order by c.ord)
        from (values ('dropshipping', 1), ('warehousing', 2), ('shipping', 3)) c(centre, ord)
        left join lateral (
          select sum(case when x.kind = 'revenue' then x.net end) revenue,
                 sum(case when x.kind = 'expense' then -x.net end) cost,
                 jsonb_agg(jsonb_build_object('code', x.code, 'name', x.name, 'kind', x.kind,
                                              'amount_cents', case when x.kind = 'expense' then -x.net else x.net end) order by x.kind desc, x.code) accounts
            from (select la.code, la.name, la.kind, sum(le.credit_cents - le.debit_cents) net
                    from public.ledger_entries le
                    join public.ledger_accounts la on la.id = le.account_id
                    join public.journals jj on jj.id = le.journal_id
                   where le.cost_centre = c.centre and la.kind in ('revenue', 'expense')
                     and not coalesce(jj.is_seed, false) and jj.created_at >= v_from and jj.created_at < v_to
                   group by la.code, la.name, la.kind
                  having sum(le.credit_cents - le.debit_cents) <> 0) x
        ) t on true), '[]'::jsonb),
    -- revenue and expense that belong to no centre (refunds, SaaS fees, sourcing, …) — shown so nothing is hidden
    'other', coalesce((
      select jsonb_agg(jsonb_build_object('code', x.code, 'kind', x.kind, 'amount_cents', case when x.kind = 'expense' then -x.net else x.net end) order by x.code)
        from (select la.code, la.kind, sum(le.credit_cents - le.debit_cents) net
                from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id join public.journals jj on jj.id = le.journal_id
               where le.cost_centre is null and la.kind in ('revenue', 'expense') and la.org_id is null
                 and not coalesce(jj.is_seed, false) and jj.created_at >= v_from and jj.created_at < v_to
               group by la.code, la.kind having sum(le.credit_cents - le.debit_cents) <> 0) x), '[]'::jsonb),
    -- orders sold without a known Octopus stock cost: their goods margin is overstated until a purchase is recorded
    'goods_cost_gaps', (select count(*) from public.ds_order_costs oc where oc.goods_cost_basis in ('none', 'mixed') and oc.captured_at >= v_from and oc.captured_at < v_to),
    'goods_cost_estimated', (select count(*) from public.ds_order_costs oc where oc.goods_cost_basis = 'supplier_cost' and oc.captured_at >= v_from and oc.captured_at < v_to));
end $$;
revoke all on function public.cc_report(date, date) from public, anon;
grant execute on function public.cc_report(date, date) to authenticated, service_role;

-- existing rows carry their centre too (live has no ledger history; staging test rows)
update public.ledger_entries le set cost_centre = public.cc_of_account_code(la.code)
  from public.ledger_accounts la where la.id = le.account_id and public.cc_of_account_code(la.code) is not null and le.cost_centre is null;
update public.invoice_lines set cost_centre = 'warehousing' where service = 'warehouse' and cost_centre is null and coalesce(ref_type, '') <> 'vat';
update public.invoice_lines set cost_centre = 'dropshipping' where ref_type = 'store_order' and description ilike 'Products:%' and cost_centre is null;
update public.invoice_lines set cost_centre = 'warehousing' where ref_type = 'store_order' and description ilike 'Processing%' and cost_centre is null;
update public.invoice_lines set cost_centre = 'shipping' where ref_type = 'store_order' and description ilike 'Shipping%' and cost_centre is null;

-- ───────── 6. duty out of the quote and the checklist (full text; previous text in the down file) ─────────
CREATE OR REPLACE FUNCTION public.get_dropship_order_quote(p_lines jsonb, p_country text, p_method text, p_incoterm text DEFAULT 'DDP'::text, p_buyer_currency text DEFAULT 'USD'::text, p_fx_rate_to_usd numeric DEFAULT NULL::numeric, p_quote_mode text DEFAULT 'order'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted());
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_buyer_currency text := upper(btrim(coalesce(p_buyer_currency, 'USD')));
  v_quote_mode text := lower(btrim(coalesce(p_quote_mode, 'order')));
  v_fx numeric;
  v_rc public.shipping_rate_cards;
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_im public.item_master;
  v_route public.dropship_routes;
  v_qty integer;
  v_total_qty integer := 0;
  v_sum_actual_weight_g bigint := 0;
  v_sum_box_volume_cm3 numeric := 0;
  v_combined_vol_g bigint := 0;
  v_raw_parcel_weight_g bigint := 0;
  v_billed_weight_g integer;
  v_tier_cents bigint;
  v_unit_prod_cents bigint;
  v_line_prod_cents bigint;
  v_product_cents bigint := 0;
  v_line_buyer_minor bigint;
  v_line_declared_usd_cents bigint;
  v_declared_value_usd_cents bigint := 0;
  v_all_buyer_prices_supplied boolean := true;
  v_duty_lines jsonb := '[]'::jsonb;
  v_dl_elem jsonb;
  v_elem_decl bigint;
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_duty_lookup jsonb;
  v_duty_ver_id uuid := null;
  v_duties_known boolean := true;
  v_duties_cents bigint := 0;
  v_duties_status text;
  v_duty_bp integer;
  v_tax_bp integer;
  v_de_min integer;
  v_de_min_applies text;
  -- DS16
  v_rule jsonb;
  v_ddp_forced boolean := false;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  -- C0: the declared value is only ever what the buyer paid; estimates use a separate duty basis
  v_basis_cents bigint;
  v_basis_total bigint := 0;
  v_buyer_price_missing boolean := false;
begin
  if not v_is_staff then
    v_org := dropship_merchant_org();
    if v_uid is null or v_org is null then
      raise exception 'DROPSHIP_NOT_ENABLED';
    end if;
    if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
      return jsonb_build_object('ok', false, 'code', 'MARKET_NOT_ENABLED', 'message', 'Destination country is not in your selling countries');
    end if;
  end if;

  if v_country !~ '^[A-Z]{2}$'
     or v_method not in ('economy', 'standard', 'express', 'self_ship')   -- 304: 'self_ship' is a quote option only, never a route or rate-card method
     or (v_method <> 'self_ship' and v_incoterm not in ('DDP', 'DAP'))
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
  end if;

  -- DS16 (owner 26 Nov): countries sold duties-paid only (US) are always quoted DDP
  v_rule := public.ds16_country_rule(v_country);
  if v_rule ->> 'incoterm' = 'DDP' and v_incoterm = 'DAP' then
    v_incoterm := 'DDP';
    v_ddp_forced := true;
  end if;

  if v_buyer_currency <> 'USD' and (p_fx_rate_to_usd is null or p_fx_rate_to_usd <= 0) then
    return jsonb_build_object('ok', false, 'code', 'FX_RATE_REQUIRED', 'message', 'Locked FX rate to USD is required when buyer currency is not USD');
  end if;
  if p_fx_rate_to_usd is not null and p_fx_rate_to_usd <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_FX_RATE', 'message', 'FX rate to USD must be > 0');
  end if;
  v_fx := case
    when v_buyer_currency = 'USD' then coalesce(p_fx_rate_to_usd, 1.0)
    else p_fx_rate_to_usd
  end;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_LINES', 'message', 'At least one order line is required');
  end if;

  -- 304: Self ship — the customer's own courier collects from the Octopus warehouse. No rate card, no duty, no carrier, no
  -- restricted-goods or max-weight check; shipping is zero (the customer's own collection, not free shipping). The processing
  -- fee still applies (we pick and pack either way), so NO_FEE_VERSION still refuses it.
  if v_method = 'self_ship' then
    return public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
  end if;

  select *
    into v_rc
    from public.shipping_rate_cards rc
   where rc.active
     and rc.country = v_country
     and rc.method = v_method
   order by rc.base_cents asc, rc.created_at desc
   limit 1;

  if v_rc.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set');
  end if;

  select *
    into v_fv
    from public.fee_versions
   where status = 'active'
   limit 1;

  if v_fv.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1');
    end if;

    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then
      return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found');
    end if;

    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (
         not v_is_staff
         and (
           v_prod.status <> 'active'
           or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
           or not public.dropship_product_supplier_eligible(v_prod)
         )
       ) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;

    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'WEIGHT_SIZE_MISSING',
        'needs_data', true,
        'message', 'Weight/size missing'
      );
    end if;

    if (v_im.has_battery and not v_rc.allows_battery)
       or (v_im.has_liquid and not v_rc.allows_liquid)
       or (v_im.has_magnet and not v_rc.allows_magnet)
       or (v_im.has_powder and not v_rc.allows_powder) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;

    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    v_tier_cents := null;
    select t.unit_price_cents
      into v_tier_cents
      from public.dropship_price_tiers t
     where t.product_id = v_prod.id
       and t.min_qty <= v_qty
     order by t.min_qty desc
     limit 1;

    if v_tier_cents is not null then
      v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then
      v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id
         and r.destination_country = v_country
         and r.shipping_method = v_method
         and r.is_active
       limit 1;
      if v_route.id is null then
        return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination');
      end if;
      v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    -- 298: a private-pool variant sells stock the merchant already owns — no product charge
    if v_var.pool_kind = 'private' then
      v_unit_prod_cents := 0;
    end if;

    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      -- C0: a catalogue quote is an ESTIMATE with no declared value (the product price is the merchant's cost, never a customs value)
      v_all_buyer_prices_supplied := false;
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    else
      -- C0: no buyer price → no declared value (never the cost price); create_dropship_store_order refuses such a line
      v_all_buyer_prices_supplied := false;
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;

    -- the duty ESTIMATE basis: what the buyer paid when known, otherwise the product price (estimate only, never declared)
    v_basis_cents := coalesce(v_line_declared_usd_cents, v_line_prod_cents);
    v_basis_total := v_basis_total + v_basis_cents;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    v_duty_lines := v_duty_lines || jsonb_build_array(
      jsonb_build_object('hs_code', v_im.hs_code, 'declared_usd_cents', v_basis_cents)
    );
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
  if v_billed_weight_g > v_rc.max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  v_processing_cents := v_fv.pick_pack_first_cents
    + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents)
    + v_fv.packaging_cents;

  v_shipping_cents := v_rc.base_cents
    + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
  -- EA-1: carrier fuel surcharge on the shipping line (0 unless the rate card sets one)
  v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
  -- DS16: rate cards are carrier cost; the merchant's shipping line = cost × (1 + dropship.shipping_markup_pct), integer cents, half-up
  v_ship_cost_cents := v_shipping_cents;
  v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

  -- 305: duty is never Octopus money. A rate card holds the carrier's (DDP) price, so a separately computed duty was charged on
  -- top of it — twice. No duty amount, no duty line; the carrier (or the buyer, DAP) handles duty. HS codes still matter: the
  -- carrier declares from them. (duty_rate_versions / duty_rate_entries / lookup_duty_rate are kept, not read here.)
  v_duties_known := true;
  v_duties_cents := null;
  v_duties_status := case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end;

  return jsonb_build_object(
    'ok', true,
    'option', 'octopus_shipping',
    'fulfilment_mode', 'octopus_ships',
    'country', v_country,
    'shipping_method', v_method,
    'incoterm', v_incoterm,
    'ddp_only', v_ddp_forced or coalesce(v_rule ->> 'incoterm' = 'DDP', false),
    'total_qty', v_total_qty,
    'actual_weight_g', v_sum_actual_weight_g,
    'volumetric_weight_g', v_combined_vol_g,
    'billed_weight_g', v_billed_weight_g,
    'days_min', v_rc.days_min,
    'days_max', v_rc.days_max,
    'product_cents', v_product_cents,
    'processing_cents', v_processing_cents,
    'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
    -- remote-area fee depends on the buyer postcode (Release 3): only say it may apply, never guess an amount
    'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'duty_estimate_basis_usd_cents', v_basis_total,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duty_basis', case
      when v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then 'product_price'
      else 'buyer_paid_price_usd'
    end,
    'duties_cents', v_duties_cents,
    'duties_status', v_duties_status,
    'duties_label', case
      when v_incoterm = 'DAP' then 'Duties paid by buyer'
      else 'Duty handled by the carrier — not charged by Octopus'
    end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents + coalesce(v_duties_cents, 0),
    'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'version_ids', jsonb_build_object(
      'shipping_rate_card_id', v_rc.id,
      'fee_version_id', v_fv.id,
      'duty_rate_version_id', v_duty_ver_id
    )
  ) || case when v_is_staff
            -- staff only: the carrier cost behind the merchant's shipping line (merchants never see cost or markup)
            then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct)
            else '{}'::jsonb end;
end $function$;

CREATE OR REPLACE FUNCTION public.get_dropship_publish_checklist(p_product_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_prod public.dropship_products;
  v_img_count integer;
  v_var_count integer := 0;
  v_missing_data_count integer := 0;
  v_unverified_hs_count integer := 0;
  v_missing_supplier_count integer := 0;
  v_unverified_supplier_count integer := 0;
  v_has_fee_version boolean := false;
  v_active_route_count integer := 0;
  v_route_issues text[] := '{}'::text[];
  v_duty_issues text[] := '{}'::text[];
  v_blockers jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_checks jsonb := '[]'::jsonb;
  v_rec record;
  v_rt record;
  v_rc public.shipping_rate_cards;
  v_billed integer;
begin
  if auth.uid() is not null and not (is_staff() and in_division(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_prod from public.dropship_products where id = p_product_id;
  if v_prod.id is null then
    return jsonb_build_object('ok', false, 'ready', false, 'blockers', jsonb_build_array('Product not found'));
  end if;

  -- 1. Content & images
  v_img_count := coalesce(array_length(v_prod.images, 1), 0);
  if btrim(coalesce(v_prod.title, '')) = '' then
    v_blockers := v_blockers || jsonb_build_array('Title is empty');
  end if;
  if btrim(coalesce(v_prod.description, '')) = '' then
    v_blockers := v_blockers || jsonb_build_array('Description is empty');
  end if;
  if v_img_count < 1 then
    v_blockers := v_blockers || jsonb_build_array('Add at least 1 product image');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'content_images',
      'ok', (btrim(coalesce(v_prod.title, '')) <> '' and btrim(coalesce(v_prod.description, '')) <> '' and v_img_count >= 1),
      'label', case
        when btrim(coalesce(v_prod.title, '')) <> '' and btrim(coalesce(v_prod.description, '')) <> '' and v_img_count >= 1
          then format('Title, description, %s %s', v_img_count, case when v_img_count = 1 then 'image' else 'images' end)
        when v_img_count < 1 then 'Title, description, at least 1 image required'
        else 'Title and description required'
      end
    )
  );

  -- 2. Variants, supplier verification, item_master physical data, and HS verification
  for v_rec in
    select dv.id as variant_id,
           dv.supplier_product_id,
           sp.id as sp_exists,
           s.id as sup_id,
           coalesce(s.verified and s.archived_at is null, false) as sup_verified,
           im.id as item_id,
           im.needs_data,
           im.hs_code,
           im.hs_verified,
           (public.ds_hs_attestation(dv.id) ->> 'state') as hs_state,
           im.has_battery,
           im.has_liquid,
           im.has_magnet,
           im.has_powder
      from public.dropship_variants dv
      join public.item_master im on im.id = dv.item_id
      left join public.supplier_products sp on sp.id = dv.supplier_product_id
      left join public.suppliers s on s.id = sp.supplier_id
     where dv.product_id = p_product_id
  loop
    v_var_count := v_var_count + 1;
    if v_rec.needs_data then
      v_missing_data_count := v_missing_data_count + 1;
    end if;
    -- 302: checked against the tariff for THIS code — on this item, or inherited from the Sourcing item when the code is the
    -- same (a locally different code always needs its own check; a changed code is a new declaration)
    if v_rec.hs_code is null or coalesce(v_rec.hs_state, 'needed') not in ('confirmed', 'inherited') then
      v_unverified_hs_count := v_unverified_hs_count + 1;
    end if;

    if v_prod.source_type = 'partner_supplier' and v_rec.supplier_product_id is null then
      v_missing_supplier_count := v_missing_supplier_count + 1;
    elsif v_rec.supplier_product_id is not null and (v_rec.sp_exists is null or not v_rec.sup_verified) then
      v_unverified_supplier_count := v_unverified_supplier_count + 1;
    end if;
  end loop;

  if v_var_count = 0 then
    v_blockers := v_blockers || jsonb_build_array('Add at least 1 product variant');
  end if;

  if v_missing_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier missing in Sourcing');
  elsif v_unverified_supplier_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Supplier is not verified in Sourcing');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'supplier_verified',
      'ok', (v_var_count > 0 and v_missing_supplier_count = 0 and v_unverified_supplier_count = 0),
      'label', case
        when v_missing_supplier_count > 0 then 'Supplier not linked in Sourcing'
        when v_unverified_supplier_count > 0 then 'Supplier not verified in Sourcing'
        else 'Supplier verified in Sourcing'
      end
    )
  );

  if v_missing_data_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('Weight, box size, or country of origin missing');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'physical_data',
      'ok', (v_var_count > 0 and v_missing_data_count = 0),
      'label', case
        when v_var_count > 0 and v_missing_data_count = 0 then 'Weight, box size, origin'
        else 'Weight, box size, or origin missing'
      end
    )
  );

  if v_unverified_hs_count > 0 then
    v_blockers := v_blockers || jsonb_build_array('HS code not checked');
  end if;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'hs_verified',
      'ok', (v_var_count > 0 and v_unverified_hs_count = 0),
      'label', case
        when v_var_count > 0 and v_unverified_hs_count = 0 then 'HS code checked against the tariff'
        else 'HS code not checked'
      end
    )
  );

  -- 3. Active processing fee schedule
  select exists(select 1 from public.fee_versions where status = 'active') into v_has_fee_version;
  if not v_has_fee_version then
    v_blockers := v_blockers || jsonb_build_array('No active processing fee schedule');
  end if;

  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'key', 'fee_schedule', 'ok', v_has_fee_version,
    'label', case when v_has_fee_version then 'Processing fee schedule active' else 'No active processing fee schedule' end));

  -- 304: shipping is not a property of the product. Routes, rate cards, duty, carrier max weight and restricted-goods lanes no
  -- longer block publishing — at order time the customer picks Self ship (their courier collects from our warehouse) or Octopus
  -- shipping, which is only offered when it can actually be priced. What is missing here is reported as a warning.
  -- A product still needs a price from somewhere (a tier, a product price, or a route's landed price), or nothing can be sold.
  if v_prod.product_price_cents is null
     and not exists (select 1 from public.dropship_price_tiers t where t.product_id = p_product_id)
     and not exists (select 1 from public.dropship_routes r where r.product_id = p_product_id and r.is_active) then
    v_blockers := v_blockers || jsonb_build_array('Set a product price');
  end if;

  -- 4. Octopus shipping routes: rate card, carrier max weight, restricted goods and (DDP) duty — information only
  for v_rt in
    select id, destination_country, shipping_method, incoterm
      from public.dropship_routes
     where product_id = p_product_id
       and is_active
     order by destination_country, shipping_method
  loop
    v_active_route_count := v_active_route_count + 1;

    select * into v_rc
      from public.shipping_rate_cards rc
     where rc.active
       and rc.country = v_rt.destination_country
       and rc.method = v_rt.shipping_method
     order by rc.base_cents asc, rc.created_at desc
     limit 1;

    if v_rc.id is null then
      v_route_issues := array_append(
        v_route_issues,
        format('%s (%s): no shipping rate set — Octopus shipping not offered there', v_rt.destination_country, v_rt.shipping_method)
      );
    else
      for v_rec in
        select im.id as item_id,
               im.hs_code,
               im.has_battery,
               im.has_liquid,
               im.has_magnet,
               im.has_powder
          from public.dropship_variants dv
          join public.item_master im on im.id = dv.item_id
         where dv.product_id = p_product_id
      loop
        v_billed := public.calc_billed_weight_g(v_rec.item_id, v_rc.volumetric_divisor, v_rc.step_g);
        if v_billed is not null and v_billed > v_rc.max_weight_g then
          v_route_issues := array_append(
            v_route_issues,
            format('%s (%s): exceeds carrier max weight', v_rt.destination_country, v_rt.shipping_method)
          );
          exit;
        end if;
        if (v_rec.has_battery and not v_rc.allows_battery)
           or (v_rec.has_liquid and not v_rc.allows_liquid)
           or (v_rec.has_magnet and not v_rc.allows_magnet)
           or (v_rec.has_powder and not v_rc.allows_powder) then
          v_route_issues := array_append(
            v_route_issues,
            format('%s (%s): shipping lane does not allow restricted goods', v_rt.destination_country, v_rt.shipping_method)
          );
          exit;
        end if;
      end loop;
    end if;

    -- 305: no duty check — duty is never Octopus money (the carrier or the buyer handles it)
  end loop;

  if v_active_route_count = 0 then
    v_warnings := v_warnings || jsonb_build_array(case
      when v_prod.fulfilment_type = 'fast_ship'
        then 'No Octopus shipping route yet — customers can only self ship (their courier collects from our warehouse)'
      else 'No Octopus shipping route yet, and this product is not stocked in our warehouse, so customers can''t order it until a route with a rate card exists'
    end);
  end if;
  if coalesce(array_length(v_route_issues, 1), 0) > 0 then
    select v_warnings || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_warnings from unnest(v_route_issues) as x;
  end if;
  if coalesce(array_length(v_duty_issues, 1), 0) > 0 then
    select v_warnings || coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_warnings from unnest(v_duty_issues) as x;
  end if;

  -- never blocks: 'ok' is always true; 'warn' marks something worth fixing
  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', 'routes_ready',
      'ok', true,
      'warn', (v_active_route_count = 0 or coalesce(array_length(v_route_issues, 1), 0) > 0 or coalesce(array_length(v_duty_issues, 1), 0) > 0),
      'label', case
        when v_active_route_count = 0 and v_prod.fulfilment_type = 'fast_ship' then 'Octopus shipping: no routes yet — self ship only'
        when v_active_route_count = 0 then 'Octopus shipping: no routes yet'
        when coalesce(array_length(v_route_issues, 1), 0) > 0 then 'Octopus shipping: ' || v_route_issues[1]
        when coalesce(array_length(v_duty_issues, 1), 0) > 0 then 'Octopus shipping: ' || v_duty_issues[1]
        else format('Octopus shipping: %s active %s', v_active_route_count, case when v_active_route_count = 1 then 'route' else 'routes' end)
      end
    )
  );

  -- 5. Non-blocking image review flag warning
  if coalesce(array_length(v_prod.flagged_images, 1), 0) > 0 then
    v_warnings := v_warnings || jsonb_build_array(
      format(
        '%s %s flagged',
        array_length(v_prod.flagged_images, 1),
        case when array_length(v_prod.flagged_images, 1) = 1 then 'image' else 'images' end
      )
    );
  end if;

  -- 6. (292) Images copied from Sourcing must be reviewed for supplier branding by a person before publishing
  if exists (
    select 1 from public.dropship_image_copies ic
     where ic.product_id = p_product_id
       and ic.needs_brand_review
       and ic.removed_at is null
       and ic.public_url = any(coalesce(v_prod.images, '{}'::text[]))
  ) then
    v_blockers := v_blockers || jsonb_build_array('Auto-copied image not yet reviewed for supplier branding');
  end if;

  return jsonb_build_object(
    'ok', true,
    'ready', (jsonb_array_length(v_blockers) = 0),
    'blockers', v_blockers,
    'warnings', v_warnings,
    'checks', v_checks
  );
end $function$;

CREATE OR REPLACE FUNCTION public.create_dropship_sample_order(p_variant_id uuid, p_qty integer, p_destination_country text, p_shipping_method text, p_buyer_name text, p_buyer_phone text, p_shipping_address jsonb, p_idempotency_key text, p_incoterm text DEFAULT NULL::text, p_is_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_incoterm text;
  v_existing public.store_orders;
  v_lines jsonb;
  v_quote jsonb;
  v_sub_cents bigint;
  v_total_cents bigint;
  v_cash_balance bigint;
  v_spendable_cash bigint;
  v_unit_prod bigint;
  v_var_label text;
  v_order_id uuid;
  v_order_no text;
  v_journal_id uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  v_org := public.assert_dropship_new_activity();
  perform public.assert_org_kyc_verified(v_org, 'place Dropship sample orders');

  if p_qty is null or p_qty < 1 or p_qty > 3 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SAMPLE_QTY', 'message', 'Sample quantity must be between 1 and 3 per product.');
  end if;
  if btrim(coalesce(p_buyer_name, '')) = '' then
    return jsonb_build_object('ok', false, 'code', 'BUYER_NAME_REQUIRED', 'message', 'Enter the recipient full name.');
  end if;
  if p_shipping_address is null or jsonb_typeof(p_shipping_address) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'ADDRESS_REQUIRED', 'message', 'Enter a shipping address.');
  end if;
  if v_idem is null then
    return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_REQUIRED', 'message', 'Missing idempotency key.');
  end if;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || v_org::text, 'USD')));

  select * into v_existing from public.store_orders where org_id = v_org and kind = 'sample' and channel = 'manual' and external_order_id = v_idem limit 1;
  if v_existing.id is not null then
    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
      'kind', v_existing.kind, 'merchant_status', v_existing.merchant_status, 'payment_state', v_existing.payment_state,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'total_cents', v_existing.total_cents
    );
  end if;

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.'); end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
  end if;

  select * into v_route from public.dropship_routes r
   where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active limit 1;
  if v_route.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ROUTE', 'message', 'No active shipping route for this country and method.');
  end if;

  v_incoterm := upper(btrim(coalesce(nullif(btrim(coalesce(p_incoterm, '')), ''), v_route.incoterm, 'DDP')));
  v_lines := jsonb_build_array(jsonb_build_object('variant_id', p_variant_id, 'qty', p_qty));
  v_quote := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, 'USD', null, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;

  -- 305: duty is the carrier's (no duty amount on the quote any more) — refuse only when the price itself is unknown
  if v_incoterm = 'DDP' and (
    coalesce(v_quote ->> 'duties_status', '') = 'not_known_yet'
    or v_quote -> 'total_cents' is null or v_quote -> 'total_cents' = 'null'::jsonb
  ) then
    return jsonb_build_object('ok', false, 'code', 'DUTIES_NOT_SET', 'message', 'Duties for this country aren''t set yet, choose another country or method');
  end if;

  v_sub_cents := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, v_org, v_sub_cents);
  v_total_cents := v_vat.total_cents;
  v_cash_balance := public.wallet_balance(v_org, 'USD');
  v_spendable_cash := v_cash_balance;

  if v_spendable_cash < v_total_cents then
    return jsonb_build_object(
      'ok', false, 'code', 'WALLET_INSUFFICIENT', 'wallet_balance_cents', greatest(0, v_spendable_cash),
      'required_cents', v_total_cents, 'shortfall_cents', v_total_cents - greatest(0, v_spendable_cash),
      'message', 'Not enough in your wallet'
    );
  end if;

  insert into public.store_orders (
    org_id, kind, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address,
    destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    v_org, 'sample', 'manual', v_idem, 'SAMPLE · ' || v_prod.model_no, btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''), p_shipping_address,
    v_country, 'USD', null, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint, (v_quote ->> 'duties_cents')::bigint,
    v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'paid', 'processing', 'paid_to_assign', coalesce(p_is_test, false), v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_unit_prod := ((v_quote ->> 'product_cents')::bigint / p_qty::bigint);
  select string_agg(value, ' / ') into v_var_label from jsonb_each_text(coalesce(v_var.options, '{}'::jsonb));

  insert into public.store_order_items (
    store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
    fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
  ) values (
    v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title, v_var_label,
    v_prod.fulfilment_type, p_qty, v_unit_prod, (v_quote ->> 'product_cents')::bigint, v_unit_prod, (v_quote ->> 'product_cents')::bigint
  );

  if v_total_cents > 0 then
    v_entries := jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(v_org, 'USD'), 'debit', v_total_cents, 'credit', 0, 'org', v_org),
      jsonb_build_object('account', public.revenue_account('dropship_samples', 'USD'), 'debit', 0, 'credit', v_sub_cents)
    );
    if coalesce(v_vat.vat_cents, 0) > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    v_journal_id := public.post_journal('Dropship sample order ' || v_order_no, v_entries, 'dropship_sample:' || v_order_id::text, 'dropship', 'store_order', v_order_id);
  end if;

  perform public.emit_dropship_domain_event('store_order.paid', 'store_order', v_order_id, 'store_order:' || v_order_id::text || ':paid',
    jsonb_build_object('store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample'), division_id_of('DS'), false);
  perform public.process_dropship_domain_events(25);
  select * into v_existing from public.store_orders where id = v_order_id;

  perform write_audit('dropship.sample_order_paid', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'kind', 'sample', 'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_total_cents, 'journal_id', v_journal_id));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample',
    'payment_state', v_existing.payment_state, 'merchant_status', v_existing.merchant_status,
    'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'vat_label', v_vat.vat_label, 'total_cents', v_total_cents,
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_total_cents)
  );
end $function$;

