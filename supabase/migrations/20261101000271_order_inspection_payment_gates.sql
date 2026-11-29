-- 20261101000271_order_inspection_payment_gates.sql
-- B2B Sourcing order inspection, payment, conformity & document release gates (owner decision, 29 Nov 2026; CISG Art 58(1) & 58(3)):
--   1. Inspection report step (staff uploads/prepares QC report -> issued to buyer) + fixed inspection window
--      (setting orders.inspection_window_days, default 7 calendar days). Buyer can raise a defect inside the window,
--      pausing the balance due date until staff resolve it. When the window ends without an open defect, the balance
--      falls due automatically (scheduled pg_cron + /api/cron/order-inspection-windows job, audited, notified).
--   2. Separate "Accepted for payment" vs "Accepted as conforming". Paying the balance never admits conformity and
--      never shortens the post-delivery claim window (setting orders.claim_window_days, default 30 days).
--   3. DDP orders: full balance must be cleared BEFORE any B2B shipment can be booked or dispatched (DB-enforced).
--   4. FOB / CIF orders: Bill of Lading must be an ORDER bill (bl_type = 'order', consignee "To order", never the buyer),
--      and BL release / telex release / surrender is blocked until the balance has cleared (DB-enforced).
-- Down: supabase/migrations/down/20261101000271_order_inspection_payment_gates.down.sql

-- ───────── 1. Platform settings (defaults: 7d inspection window, 30d post-delivery claim window) ─────────
insert into public.site_settings (key, value, description, is_public) values
  ('orders.inspection_window_days', '7'::jsonb,
   'B2B Sourcing inspection window (calendar days) after the QC report is issued to the buyer before the balance falls due automatically.', false),
  ('orders.claim_window_days', '30'::jsonb,
   'B2B Sourcing post-delivery claim window (calendar days). Paying the balance never shortens this claim period.', false)
on conflict (key) do nothing;

-- ───────── 2. Orders: inspection window, defect pause, payment vs conformity, and claim window columns ─────────
alter table public.orders
  add column if not exists inspection_window_days integer not null default 7 check (inspection_window_days between 1 and 90),
  add column if not exists inspection_report_doc_id uuid references public.documents(id) on delete set null,
  add column if not exists inspection_status text not null default 'not_started'
    check (inspection_status in ('not_started', 'report_draft', 'window_open', 'defect_raised', 'resolved', 'window_elapsed', 'accepted')),
  add column if not exists inspection_issued_at timestamptz,
  add column if not exists inspection_window_ends_at timestamptz,
  add column if not exists inspection_paused_at timestamptz,
  add column if not exists inspection_remaining_seconds integer check (inspection_remaining_seconds is null or inspection_remaining_seconds >= 0),
  add column if not exists defect_raised_at timestamptz,
  add column if not exists defect_summary text,
  add column if not exists defect_resolved_at timestamptz,
  add column if not exists defect_resolution text,
  add column if not exists balance_due_at timestamptz,
  add column if not exists balance_cleared_at timestamptz,
  add column if not exists accepted_for_payment boolean not null default false,
  add column if not exists accepted_for_payment_at timestamptz,
  add column if not exists accepted_as_conforming boolean not null default false,
  add column if not exists accepted_as_conforming_at timestamptz,
  add column if not exists claim_window_days integer not null default 30 check (claim_window_days between 1 and 365),
  add column if not exists claim_window_ends_at timestamptz;

create index if not exists orders_inspection_due_idx
  on public.orders (inspection_window_ends_at)
  where inspection_status = 'window_open';

create index if not exists orders_inspection_report_doc_idx
  on public.orders (inspection_report_doc_id)
  where inspection_report_doc_id is not null;

-- Customer-safe SELECT grants (migration 195 uses column-level grants on orders)
grant select (
  inspection_window_days,
  inspection_report_doc_id,
  inspection_status,
  inspection_issued_at,
  inspection_window_ends_at,
  inspection_paused_at,
  inspection_remaining_seconds,
  defect_raised_at,
  defect_summary,
  defect_resolved_at,
  defect_resolution,
  balance_due_at,
  balance_cleared_at,
  accepted_for_payment,
  accepted_for_payment_at,
  accepted_as_conforming,
  accepted_as_conforming_at,
  claim_window_days,
  claim_window_ends_at
) on public.orders to authenticated;

-- ───────── 3. Inspection defects history table (RLS + division-guarded) ─────────
create table if not exists public.order_inspection_defects (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete restrict,
  division_id uuid references public.divisions(id) on delete restrict,
  document_id uuid references public.documents(id) on delete set null,
  summary text not null check (length(btrim(summary)) between 3 and 2000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  raised_by uuid references auth.users(id) on delete set null,
  raised_at timestamptz not null default now(),
  resolution text check (resolution is null or length(btrim(resolution)) <= 2000),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists order_inspection_defects_order_idx on public.order_inspection_defects (order_id, created_at desc);
create index if not exists order_inspection_defects_org_idx on public.order_inspection_defects (org_id);
create index if not exists order_inspection_defects_open_idx on public.order_inspection_defects (order_id) where status = 'open';

alter table public.order_inspection_defects enable row level security;
revoke all on public.order_inspection_defects from public, anon, authenticated;
grant select (
  id, order_id, org_id, division_id, document_id, summary, status, raised_at, resolution, resolved_at, created_at
) on public.order_inspection_defects to authenticated;
grant all on public.order_inspection_defects to service_role;

drop policy if exists order_inspection_defects_read on public.order_inspection_defects;
create policy order_inspection_defects_read on public.order_inspection_defects for select to authenticated
  using (
    org_id in (select my_org_ids())
    or (can('orders', 'view') and in_division(division_id))
    or is_my_customer(org_id)
  );

create or replace function public.trg_order_defect_division_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.division_id is null then
    select o.division_id into new.division_id from public.orders o where o.id = new.order_id;
  end if;
  return new;
end $$;

revoke all on function public.trg_order_defect_division_fn() from public, anon, authenticated;
grant execute on function public.trg_order_defect_division_fn() to service_role;

drop trigger if exists trg_set_division on public.order_inspection_defects;
create trigger trg_set_division
  before insert on public.order_inspection_defects
  for each row execute function public.trg_order_defect_division_fn();

drop trigger if exists trg_zz_division_guard on public.order_inspection_defects;
create trigger trg_zz_division_guard
  before insert or update or delete on public.order_inspection_defects
  for each row execute function public.division_write_guard();

-- ───────── 4. Shipments: Bill of Lading fields for FOB / CIF document gate ─────────
alter table public.shipments
  add column if not exists bl_type text check (bl_type is null or bl_type in ('order', 'straight', 'seaway')),
  add column if not exists bl_number text check (bl_number is null or (btrim(bl_number) <> '' and length(bl_number) <= 80)),
  add column if not exists bl_consignee text check (bl_consignee is null or length(btrim(bl_consignee)) <= 200),
  add column if not exists bl_release_state text not null default 'not_applicable'
    check (bl_release_state in ('not_applicable', 'held', 'released', 'telex_released', 'surrendered')),
  add column if not exists bl_released_at timestamptz,
  add column if not exists bl_released_by uuid references auth.users(id) on delete set null;

create index if not exists shipments_bl_number_idx on public.shipments (bl_number) where bl_number is not null;

-- bl_released_by remains staff/internal only (never granted to anon/authenticated)
grant select (bl_type, bl_number, bl_consignee, bl_release_state, bl_released_at) on public.shipments to anon, authenticated;

-- Hide draft QC reports from customers until issued to the buyer
drop policy if exists docs_read on public.documents;
create policy docs_read on public.documents for select to authenticated
  using (
    (org_id in (select my_org_ids()) and (doc_type <> 'qc_report' or coalesce(status, 'issued') <> 'draft'))
    or (can('orders', 'view') and in_division(division_id))
    or (can('finance', 'view') and in_division(division_id))
  );

-- ───────── 5. Pure & DB helper functions ─────────
create or replace function public.order_incoterm_code(p_incoterm text)
returns text
language sql
immutable
as $$
  select nullif(split_part(upper(btrim(coalesce(p_incoterm, ''))), ' ', 1), '');
$$;

create or replace function public.order_balance_cleared(p_order public.orders)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(p_order.paid_cents, 0) >= coalesce(p_order.total_cents, 0)
     and not exists (
       select 1
         from public.payments py
        where py.order_id = p_order.id
          and py.purpose = 'balance'
          and py.status in ('initiated', 'pending')
     );
$$;
revoke all on function public.order_balance_cleared(public.orders) from public, anon, authenticated;
grant execute on function public.order_balance_cleared(public.orders) to service_role;

create or replace function public.order_setting_days(p_key text, p_default integer)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text;
  v_val integer;
begin
  v_raw := nullif(btrim(coalesce(public.setting(p_key) #>> '{}', '')), '');
  if v_raw is null then return p_default; end if;
  v_val := v_raw::integer;
  return greatest(1, least(365, v_val));
exception when others then
  return p_default;
end $$;
revoke all on function public.order_setting_days(text, integer) from public, anon, authenticated;
grant execute on function public.order_setting_days(text, integer) to service_role;

-- ───────── 6. Triggers on orders (balance clearance, delivery claim window, non-conformity protection) ─────────
create or replace function public.trg_orders_sync_payment_gates_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claim_days integer;
  v_insp_days integer;
begin
  if tg_op = 'INSERT' then
    v_insp_days := public.order_setting_days('orders.inspection_window_days', 7);
    v_claim_days := public.order_setting_days('orders.claim_window_days', 30);
    if new.inspection_window_days is null or new.inspection_window_days = 7 then
      new.inspection_window_days := v_insp_days;
    end if;
    if new.claim_window_days is null or new.claim_window_days = 30 then
      new.claim_window_days := v_claim_days;
    end if;
  end if;

  -- When full balance is paid, record payment acceptance & balance clearance timestamp without touching conformity or claim window
  if coalesce(new.total_cents, 0) > 0 and coalesce(new.paid_cents, 0) >= coalesce(new.total_cents, 0) then
    new.balance_cleared_at := coalesce(new.balance_cleared_at, now());
    new.accepted_for_payment := true;
    new.accepted_for_payment_at := coalesce(new.accepted_for_payment_at, now());
  end if;

  if tg_op = 'UPDATE' then
    -- Paying the balance must NEVER shorten claim windows or mark accepted_as_conforming
    if coalesce(new.paid_cents, 0) > coalesce(old.paid_cents, 0) then
      if old.claim_window_days is not null and new.claim_window_days < old.claim_window_days then
        new.claim_window_days := old.claim_window_days;
      end if;
      if old.claim_window_ends_at is not null and (new.claim_window_ends_at is null or new.claim_window_ends_at < old.claim_window_ends_at) then
        new.claim_window_ends_at := old.claim_window_ends_at;
      end if;
      if old.claim_hidden_until is not null and (new.claim_hidden_until is null or new.claim_hidden_until < old.claim_hidden_until) then
        new.claim_hidden_until := old.claim_hidden_until;
      end if;
      if old.claim_visible_until is not null and (new.claim_visible_until is null or new.claim_visible_until < old.claim_visible_until) then
        new.claim_visible_until := old.claim_visible_until;
      end if;
      if coalesce(old.accepted_as_conforming, false) = false then
        new.accepted_as_conforming := false;
        new.accepted_as_conforming_at := null;
      end if;
    end if;

    -- Delivered sets claim_window_days & claim_window_ends_at from orders.claim_window_days
    if new.status = 'delivered' and old.status is distinct from 'delivered' then
      new.delivered_at := coalesce(new.delivered_at, now());
      v_claim_days := public.order_setting_days('orders.claim_window_days', coalesce(new.claim_window_days, 30));
      new.claim_window_days := v_claim_days;
      new.claim_window_ends_at := coalesce(new.claim_window_ends_at, new.delivered_at + make_interval(days => v_claim_days));
      if new.claim_hidden_until is null or new.claim_hidden_until < new.claim_window_ends_at then
        new.claim_hidden_until := new.claim_window_ends_at;
      end if;
    end if;
  end if;

  return new;
end $$;
revoke all on function public.trg_orders_sync_payment_gates_fn() from public, anon, authenticated;
grant execute on function public.trg_orders_sync_payment_gates_fn() to service_role;

drop trigger if exists trg_orders_sync_payment_gates on public.orders;
create trigger trg_orders_sync_payment_gates
  before insert or update on public.orders
  for each row execute function public.trg_orders_sync_payment_gates_fn();

create or replace function public.trg_orders_mark_invoices_paid_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.total_cents, 0) > 0
     and coalesce(new.paid_cents, 0) >= coalesce(new.total_cents, 0)
     and coalesce(old.paid_cents, 0) < coalesce(old.total_cents, 0) then
    update public.documents
       set status = 'paid',
           paid_cents = coalesce(amount_cents, paid_cents)
     where order_id = new.id
       and doc_type in ('commercial_invoice', 'proforma_invoice')
       and coalesce(status, '') not in ('void', 'cancelled', 'paid');

    perform public.write_audit(
      'order.balance_cleared',
      'orders',
      new.id::text,
      jsonb_build_object(
        'code', new.code,
        'paid_cents', new.paid_cents,
        'total_cents', new.total_cents,
        'accepted_as_conforming', new.accepted_as_conforming
      )
    );

    if new.status in ('ready_to_ship', 'shipped', 'delivered') then
      insert into public.order_events (order_id, org_id, kind, title, body)
      values (
        new.id,
        new.org_id,
        'payment',
        'Balance cleared',
        'Full balance cleared. Shipping documents / Bill of Lading may now be released. Paying the balance is not an acceptance that the goods conform and does not affect your claim period.'
      );
    end if;
  end if;
  return new;
end $$;
revoke all on function public.trg_orders_mark_invoices_paid_fn() from public, anon, authenticated;
grant execute on function public.trg_orders_mark_invoices_paid_fn() to service_role;

drop trigger if exists trg_orders_mark_invoices_paid on public.orders;
create trigger trg_orders_mark_invoices_paid
  after update of paid_cents on public.orders
  for each row execute function public.trg_orders_mark_invoices_paid_fn();

-- ───────── 7. Shipments trigger: DB-enforced DDP pre-shipment balance gate & FOB/CIF Order BL gate ─────────
create or replace function public.trg_shipments_payment_bl_gate_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_inco text;
  v_org_name text;
begin
  if new.order_id is null then
    return new;
  end if;

  select * into o from public.orders where id = new.order_id;
  if o.id is null then
    return new;
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);

  -- Rule 3: DDP orders require full balance cleared BEFORE booking or dispatching any B2B shipment
  if v_inco = 'DDP'
     and (tg_op = 'INSERT' or new.status is distinct from old.status or new.tracking_no is distinct from old.tracking_no) then
    if not public.order_balance_cleared(o) then
      raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
    end if;
    if o.inspection_status = 'defect_raised' then
      raise exception 'DEFECT_UNRESOLVED: Resolve the open inspection defect before booking or dispatching shipment';
    end if;
  end if;

  -- Rule 4: FOB / CIF orders require an ORDER Bill of Lading (consignee "To order", never the buyer)
  if v_inco in ('FOB', 'CIF') then
    if tg_op = 'INSERT' then
      if new.bl_type is null then
        new.bl_type := 'order';
      end if;
      if new.bl_consignee is null or btrim(new.bl_consignee) = '' then
        new.bl_consignee := 'To order';
      end if;
      if new.bl_release_state is null or new.bl_release_state = 'not_applicable' then
        new.bl_release_state := 'held';
      end if;
    end if;

    if new.bl_type is distinct from 'order' then
      raise exception 'ORDER_BL_REQUIRED: % orders require an ORDER Bill of Lading (consignee "To order"), not a % bill',
        v_inco, coalesce(new.bl_type, 'blank');
    end if;

    if coalesce(btrim(new.bl_consignee), '') !~* '^to\s+order(\b|$)' then
      raise exception 'ORDER_BL_REQUIRED: Bill of Lading consignee for % orders must be "To order", not the buyer', v_inco;
    end if;

    select name into v_org_name from public.organizations where id = o.org_id;
    if v_org_name is not null and btrim(v_org_name) <> ''
       and position(lower(btrim(v_org_name)) in lower(new.bl_consignee)) > 0 then
      raise exception 'ORDER_BL_REQUIRED: Bill of Lading consignee for % orders cannot name the buyer (%) — use an ORDER bill ("To order")',
        v_inco, v_org_name;
    end if;
  end if;

  -- Rule 4: BL release, telex release or surrender is blocked until balance payment has cleared
  if new.bl_release_state in ('released', 'telex_released', 'surrendered') then
    if not public.order_balance_cleared(o) then
      raise exception 'BL_RELEASE_BLOCKED: Bill of Lading release, telex release, and surrender are blocked until the balance has cleared';
    end if;
    if nullif(btrim(coalesce(new.bl_number, '')), '') is null then
      raise exception 'BL_NUMBER_REQUIRED: Enter the Bill of Lading number before releasing or surrendering it';
    end if;
    if tg_op = 'INSERT' or old.bl_release_state is distinct from new.bl_release_state then
      new.bl_released_at := coalesce(new.bl_released_at, now());
    end if;
  end if;

  return new;
end $$;
revoke all on function public.trg_shipments_payment_bl_gate_fn() from public, anon, authenticated;
grant execute on function public.trg_shipments_payment_bl_gate_fn() to service_role;

drop trigger if exists trg_shipments_payment_bl_gate on public.shipments;
create trigger trg_shipments_payment_bl_gate
  before insert or update on public.shipments
  for each row execute function public.trg_shipments_payment_bl_gate_fn();

-- ───────── 8. Updated state machine & order transition RPCs ─────────
create or replace function public.order_transition_allowed(p_from order_status, p_to order_status)
returns boolean
language sql
immutable
set search_path = public, extensions
as $$
  select (p_from, p_to) in (
    ('pi_issued','deposit_pending'),('deposit_pending','deposit_paid'),('deposit_paid','confirmed'),('confirmed','in_production'),
    ('in_production','qc'),('in_production','balance_pending'),('qc','balance_pending'),('balance_pending','balance_paid'),
    ('balance_pending','ready_to_ship'),
    ('balance_paid','ready_to_ship'),('ready_to_ship','shipped'),('shipped','delivered'),('delivered','closed'),
    ('pi_issued','cancelled'),('deposit_pending','cancelled'),('confirmed','cancelled'),('delivered','disputed'),('disputed','closed'),
    ('confirmed','ready_to_ship'),('confirmed','shipped'),('in_production','shipped')
  );
$$;

create or replace function public.transition_order(p_order uuid, p_to order_status, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_inv text;
  v_inco text;
  v_claim_days integer;
  v_div uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not (can('orders', 'edit') or (p_to = 'cancelled' and o.org_id in (select my_org_ids()))) then
    raise exception 'FORBIDDEN';
  end if;
  if not order_transition_allowed(o.status, p_to) then
    raise exception 'INVALID_TRANSITION: % → %', o.status, p_to;
  end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then
    raise exception 'BALANCE_NOT_PAID';
  end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then
    raise exception 'DEPOSIT_NOT_PAID';
  end if;

  if o.inspection_status = 'defect_raised' and p_to in ('balance_pending', 'ready_to_ship', 'shipped') then
    raise exception 'DEFECT_UNRESOLVED: Resolve the open inspection defect before advancing to %', p_to;
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);
  if p_to in ('ready_to_ship', 'shipped') and v_inco = 'DDP' and not public.order_balance_cleared(o) then
    raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
  end if;
  if o.status = 'balance_pending' and p_to = 'ready_to_ship'
     and coalesce(o.payment_option, '') <> 'pay_later'
     and not public.order_balance_cleared(o)
     and v_inco not in ('FOB', 'CIF') then
    raise exception 'BALANCE_NOT_PAID: Balance must be paid before moving to ready to ship';
  end if;

  v_claim_days := public.order_setting_days('orders.claim_window_days', coalesce(o.claim_window_days, 30));

  update public.orders
     set status = p_to,
         balance_due_at = case when p_to = 'balance_pending' then coalesce(balance_due_at, now()) else balance_due_at end,
         delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
         claim_window_days = case when p_to = 'delivered' then v_claim_days else claim_window_days end,
         claim_window_ends_at = case when p_to = 'delivered' then now() + make_interval(days => v_claim_days) else claim_window_ends_at end,
         claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int, 7)) else claim_visible_until end,
         claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => greatest(v_claim_days, coalesce((setting('claim_hidden_days'))::text::int, 30))) else claim_hidden_until end
   where id = p_order;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  if p_to = 'balance_pending'
     and not exists (select 1 from public.documents d where d.order_id = p_order and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then
    v_inv := next_document_number('invoice', v_div);
    insert into public.documents(org_id, division_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, v_div, 'commercial_invoice', v_inv, p_order, o.total_cents, o.currency, case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
              jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                                 'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency,
                                 'non_conformity_notice', 'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.'));
  elsif p_to = 'confirmed' then
    insert into public.documents(org_id, division_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, v_div, 'confirmation', 'CNF-' || replace(o.code, 'ORD-', ''), p_order, o.total_cents, o.currency, 'issued',
              jsonb_build_object('title', o.title, 'currency', o.currency));
  end if;

  insert into public.order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text, '_', ' ')), p_reason, auth.uid());
  perform log_status('order', p_order, o.status::text, p_to::text, p_reason);
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id));
end $$;
revoke all on function public.transition_order(uuid, order_status, text) from public, anon;
grant execute on function public.transition_order(uuid, order_status, text) to authenticated, service_role;

create or replace function public.system_transition_order(p_order uuid, p_to order_status, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_inv text;
  v_inco text;
  v_claim_days integer;
  v_div uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.status = p_to then return; end if;
  if not order_transition_allowed(o.status, p_to) then
    raise exception 'INVALID_TRANSITION: % → %', o.status, p_to;
  end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then
    raise exception 'BALANCE_NOT_PAID';
  end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then
    raise exception 'DEPOSIT_NOT_PAID';
  end if;

  if o.inspection_status = 'defect_raised' and p_to in ('balance_pending', 'ready_to_ship', 'shipped') then
    raise exception 'DEFECT_UNRESOLVED: Resolve the open inspection defect before advancing to %', p_to;
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);
  if p_to in ('ready_to_ship', 'shipped') and v_inco = 'DDP' and not public.order_balance_cleared(o) then
    raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
  end if;
  if o.status = 'balance_pending' and p_to = 'ready_to_ship'
     and coalesce(o.payment_option, '') <> 'pay_later'
     and not public.order_balance_cleared(o)
     and v_inco not in ('FOB', 'CIF') then
    raise exception 'BALANCE_NOT_PAID: Balance must be paid before moving to ready to ship';
  end if;

  v_claim_days := public.order_setting_days('orders.claim_window_days', coalesce(o.claim_window_days, 30));

  update public.orders
     set status = p_to,
         balance_due_at = case when p_to = 'balance_pending' then coalesce(balance_due_at, now()) else balance_due_at end,
         delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
         claim_window_days = case when p_to = 'delivered' then v_claim_days else claim_window_days end,
         claim_window_ends_at = case when p_to = 'delivered' then now() + make_interval(days => v_claim_days) else claim_window_ends_at end,
         claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int, 7)) else claim_visible_until end,
         claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => greatest(v_claim_days, coalesce((setting('claim_hidden_days'))::text::int, 30))) else claim_hidden_until end
   where id = p_order;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  if p_to = 'balance_pending'
     and not exists (select 1 from public.documents d where d.order_id = p_order and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then
    v_inv := next_document_number('invoice', v_div);
    insert into public.documents(org_id, division_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, v_div, 'commercial_invoice', v_inv, p_order, o.total_cents, o.currency, case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
              jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                                 'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency,
                                 'non_conformity_notice', 'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.'));
  elsif p_to = 'confirmed' then
    insert into public.documents(org_id, division_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, v_div, 'confirmation', 'CNF-' || replace(o.code, 'ORD-', ''), p_order, o.total_cents, o.currency, 'issued',
              jsonb_build_object('title', o.title, 'currency', o.currency));
  end if;

  insert into public.order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text, '_', ' ')), coalesce(p_reason, 'System'), null);
  perform log_status('order', p_order, o.status::text, p_to::text, coalesce(p_reason, 'system'));
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id, 'source', 'system'));
end $$;
revoke all on function public.system_transition_order(uuid, order_status, text) from public, anon, authenticated;
grant execute on function public.system_transition_order(uuid, order_status, text) to service_role;

create or replace function public.warehouse_update_shipment(
  p_id uuid,
  p_status shipment_status default null,
  p_tracking_no text default null,
  p_carrier_code text default null,
  p_weight_kg numeric default null,
  p_parcels int default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.shipments;
  o public.orders;
begin
  if not in_division(division_id_of('3PL'), array['warehouse', 'manager']) then
    raise exception 'FORBIDDEN: 3PL warehouse only';
  end if;
  select * into s from public.shipments where id = p_id for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;

  if s.order_id is not null then
    select * into o from public.orders where id = s.order_id;
    if o.id is not null and public.order_incoterm_code(o.incoterm) = 'DDP' and not public.order_balance_cleared(o) then
      raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
    end if;
  end if;

  update public.shipments
     set status = coalesce(p_status, status),
         tracking_no = coalesce(nullif(btrim(p_tracking_no), ''), tracking_no),
         carrier_code = coalesce(nullif(btrim(p_carrier_code), ''), carrier_code),
         weight_kg = coalesce(p_weight_kg, weight_kg),
         parcels = coalesce(p_parcels, parcels),
         last_event_at = now()
   where id = p_id;
  perform audit('shipment.warehouse_update', s.org_id, 'warehouse', 'shipment', s.code,
                jsonb_build_object('status', s.status, 'tracking_no', s.tracking_no),
                jsonb_build_object('status', coalesce(p_status, s.status), 'tracking_no', coalesce(p_tracking_no, s.tracking_no)));
end $$;
revoke all on function public.warehouse_update_shipment(uuid, shipment_status, text, text, numeric, int) from public, anon;
grant execute on function public.warehouse_update_shipment(uuid, shipment_status, text, text, numeric, int) to authenticated;

-- ───────── 9. Inspection report upload & issue RPCs (Rule 1) ─────────
create or replace function public._issue_order_qc_report_internal(
  p_order uuid,
  p_document_id uuid,
  p_window_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  d public.documents;
  v_days integer;
  v_ends timestamptz;
  v_div uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.status in ('cancelled', 'closed', 'delivered', 'shipped') then
    raise exception 'INVALID_TRANSITION: cannot issue QC report when order is %', o.status;
  end if;
  if o.status in ('pi_issued', 'deposit_pending') then
    raise exception 'DEPOSIT_NOT_PAID: deposit must be paid before QC inspection';
  end if;

  select * into d from public.documents where id = p_document_id and order_id = p_order and doc_type = 'qc_report' for update;
  if d.id is null then raise exception 'QC_REPORT_NOT_FOUND'; end if;

  v_days := greatest(1, least(90, coalesce(p_window_days, public.order_setting_days('orders.inspection_window_days', 7))));
  v_ends := now() + make_interval(days => v_days);
  v_div := coalesce(o.division_id, division_id_of('SRC'));

  update public.documents
     set status = 'issued',
         data = coalesce(data, '{}'::jsonb) || jsonb_build_object(
           'issued_to_buyer', true,
           'issued_at', now(),
           'inspection_window_days', v_days,
           'inspection_window_ends_at', v_ends
         )
   where id = d.id;

  if o.status = 'deposit_paid' then
    perform public.system_transition_order(o.id, 'confirmed', 'Order confirmed for inspection');
    perform public.system_transition_order(o.id, 'in_production', 'Production completed');
    perform public.system_transition_order(o.id, 'qc', 'QC report issued');
  elsif o.status = 'confirmed' then
    perform public.system_transition_order(o.id, 'in_production', 'Production completed');
    perform public.system_transition_order(o.id, 'qc', 'QC report issued');
  elsif o.status = 'in_production' then
    perform public.system_transition_order(o.id, 'qc', 'QC report issued');
  end if;

  update public.orders
     set inspection_report_doc_id = d.id,
         inspection_status = 'window_open',
         inspection_window_days = v_days,
         inspection_issued_at = now(),
         inspection_window_ends_at = v_ends,
         inspection_paused_at = null,
         inspection_remaining_seconds = null,
         defect_resolved_at = null,
         defect_resolution = null
   where id = o.id;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'qc',
    'Inspection report issued to buyer',
    format('Report %s issued. Inspection window ends on %s (%s calendar days).', d.number, to_char(v_ends at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC', v_days),
    auth.uid()
  );

  perform public.write_audit(
    'order.qc_report_issued',
    'orders',
    o.id::text,
    jsonb_build_object(
      'document_id', d.id,
      'number', d.number,
      'inspection_window_days', v_days,
      'inspection_window_ends_at', v_ends
    )
  );

  insert into public.notifications (org_id, division_id, service, title, body, link, dedupe_key)
  values (
    o.org_id,
    v_div,
    'sourcing',
    'Inspection report ready · ' || o.code,
    format('Your QC report (%s) is ready. Review and raise any defect within %s days (by %s UTC), or accept for payment.', d.number, v_days, to_char(v_ends at time zone 'UTC', 'YYYY-MM-DD')),
    '/account/orders/' || o.code,
    'qc-issued:' || d.id::text
  )
  on conflict (dedupe_key) where dedupe_key is not null do nothing;

  perform public.emit_event('order.qc_issued', 'order', o.id, jsonb_build_object('org_id', o.org_id, 'document_id', d.id, 'window_ends_at', v_ends));

  return jsonb_build_object(
    'order_id', o.id,
    'document_id', d.id,
    'number', d.number,
    'inspection_status', 'window_open',
    'inspection_window_days', v_days,
    'inspection_window_ends_at', v_ends
  );
end $$;
revoke all on function public._issue_order_qc_report_internal(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public._issue_order_qc_report_internal(uuid, uuid, integer) to service_role;

create or replace function public.save_order_qc_report(
  p_order uuid,
  p_summary text,
  p_result text default 'pass',
  p_file_path text default null,
  p_file_name text default null,
  p_mime_type text default null,
  p_size_bytes bigint default null,
  p_issue_now boolean default true,
  p_window_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_summary text := btrim(coalesce(p_summary, ''));
  v_path text := nullif(btrim(coalesce(p_file_path, '')), '');
  v_name text := nullif(btrim(coalesce(p_file_name, '')), '');
  v_mime text := nullif(btrim(coalesce(p_mime_type, '')), '');
  v_seq integer;
  v_num text;
  v_doc_id uuid;
  v_div uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;

  if not v_is_service and not (can('orders', 'edit') and in_division(o.division_id)) then
    raise exception 'FORBIDDEN';
  end if;
  if p_result not in ('pass', 'pass_with_remarks', 'fail') then
    raise exception 'INVALID_INPUT: result must be pass, pass_with_remarks, or fail';
  end if;
  if length(v_summary) < 3 and v_path is null then
    raise exception 'INVALID_INPUT: enter QC findings summary or attach a report file';
  end if;
  if length(v_summary) > 4000 then
    raise exception 'INVALID_INPUT: summary exceeds 4000 characters';
  end if;
  if v_path is not null and v_path not like ('orders/' || o.id::text || '/qc/%') then
    raise exception 'INVALID_INPUT: file path must belong to this order';
  end if;
  if o.status in ('cancelled', 'closed', 'delivered', 'shipped') then
    raise exception 'INVALID_TRANSITION: cannot upload QC report when order is %', o.status;
  end if;
  if o.status in ('pi_issued', 'deposit_pending') then
    raise exception 'DEPOSIT_NOT_PAID: deposit must be paid before QC inspection';
  end if;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  select count(*)::integer + 1 into v_seq
    from public.documents
   where order_id = o.id and doc_type = 'qc_report';
  v_num := 'QC-' || replace(o.code, 'ORD-', '') || '-' || v_seq;

  insert into public.documents (
    org_id, division_id, doc_type, number, order_id, currency, status, pdf_path, data
  )
  values (
    o.org_id,
    v_div,
    'qc_report',
    v_num,
    o.id,
    o.currency,
    'draft',
    v_path,
    jsonb_build_object(
      'title', 'QC / Inspection report · ' || o.title,
      'result', p_result,
      'summary', nullif(v_summary, ''),
      'file_name', v_name,
      'mime_type', v_mime,
      'size_bytes', p_size_bytes,
      'issued_to_buyer', false
    )
  )
  returning id into v_doc_id;

  update public.orders
     set inspection_report_doc_id = v_doc_id,
         inspection_status = case when inspection_status = 'not_started' then 'report_draft' else inspection_status end
   where id = o.id;

  perform public.write_audit(
    'order.qc_report_uploaded',
    'orders',
    o.id::text,
    jsonb_build_object('document_id', v_doc_id, 'number', v_num, 'result', p_result, 'has_file', v_path is not null, 'issue_now', coalesce(p_issue_now, true))
  );

  if coalesce(p_issue_now, true) then
    return public._issue_order_qc_report_internal(o.id, v_doc_id, p_window_days);
  end if;

  return jsonb_build_object(
    'order_id', o.id,
    'document_id', v_doc_id,
    'number', v_num,
    'inspection_status', 'report_draft'
  );
end $$;
revoke all on function public.save_order_qc_report(uuid, text, text, text, text, text, bigint, boolean, integer) from public, anon;
grant execute on function public.save_order_qc_report(uuid, text, text, text, text, text, bigint, boolean, integer) to authenticated, service_role;

create or replace function public.issue_order_qc_report(
  p_order uuid,
  p_document_id uuid default null,
  p_window_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_doc_id uuid;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not v_is_service and not (can('orders', 'edit') and in_division(o.division_id)) then
    raise exception 'FORBIDDEN';
  end if;

  v_doc_id := coalesce(p_document_id, o.inspection_report_doc_id);
  if v_doc_id is null then
    select id into v_doc_id
      from public.documents
     where order_id = p_order and doc_type = 'qc_report'
     order by created_at desc
     limit 1;
  end if;
  if v_doc_id is null then
    raise exception 'QC_REPORT_NOT_FOUND: upload a QC report first';
  end if;

  return public._issue_order_qc_report_internal(o.id, v_doc_id, p_window_days);
end $$;
revoke all on function public.issue_order_qc_report(uuid, uuid, integer) from public, anon;
grant execute on function public.issue_order_qc_report(uuid, uuid, integer) to authenticated, service_role;

-- ───────── 10. Defect raise & resolve + acceptance RPCs (Rules 1 & 2) ─────────
create or replace function public.raise_order_inspection_defect(
  p_order uuid,
  p_summary text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_summary text := btrim(coalesce(p_summary, ''));
  v_rem integer;
  v_def_id uuid;
  v_role text;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;

  if not v_is_service and not (o.org_id in (select my_org_ids()) or (can('orders', 'edit') and in_division(o.division_id))) then
    raise exception 'FORBIDDEN';
  end if;
  if length(v_summary) < 3 or length(v_summary) > 2000 then
    raise exception 'INVALID_INPUT: describe the defect (3 to 2000 characters)';
  end if;
  if o.inspection_status = 'defect_raised' then
    raise exception 'DEFECT_ALREADY_OPEN: an inspection defect is already open on this order';
  end if;
  if o.inspection_status <> 'window_open' then
    raise exception 'INSPECTION_WINDOW_NOT_OPEN: defects may only be raised while the inspection window is open';
  end if;
  if o.inspection_window_ends_at is null or now() > o.inspection_window_ends_at then
    raise exception 'INSPECTION_WINDOW_CLOSED: the inspection window ended on %', o.inspection_window_ends_at;
  end if;

  v_rem := greatest(0, floor(extract(epoch from (o.inspection_window_ends_at - now())))::integer);

  insert into public.order_inspection_defects (
    order_id, org_id, division_id, document_id, summary, status, raised_by, raised_at
  )
  values (
    o.id, o.org_id, coalesce(o.division_id, division_id_of('SRC')), o.inspection_report_doc_id, v_summary, 'open', auth.uid(), now()
  )
  returning id into v_def_id;

  update public.orders
     set inspection_status = 'defect_raised',
         inspection_paused_at = now(),
         inspection_remaining_seconds = v_rem,
         defect_raised_at = now(),
         defect_summary = v_summary,
         defect_resolved_at = null,
         defect_resolution = null
   where id = o.id;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'qc',
    'Inspection defect raised — due date paused',
    v_summary || ' · Balance due date is paused until staff resolve this defect.',
    auth.uid()
  );

  perform public.write_audit(
    'order.inspection_defect_raised',
    'orders',
    o.id::text,
    jsonb_build_object('defect_id', v_def_id, 'remaining_seconds', v_rem, 'summary', v_summary)
  );

  begin
    v_role := case when exists (select 1 from public.roles where code = 'operations' and is_staff) then 'operations' else 'admin' end;
    perform public.staff_notify(
      null,
      v_role,
      'order.defect_raised',
      'Inspection defect raised · ' || o.code,
      v_summary,
      '/office/orders/' || o.id::text,
      'order',
      o.id::text,
      'defect:' || v_def_id::text
    );
  exception when others then
    raise warning 'staff_notify skipped on order.defect_raised: %', sqlerrm;
  end;

  perform public.emit_event('order.defect_raised', 'order', o.id, jsonb_build_object('org_id', o.org_id, 'defect_id', v_def_id));

  return jsonb_build_object(
    'defect_id', v_def_id,
    'inspection_status', 'defect_raised',
    'remaining_seconds', v_rem,
    'paused_at', now()
  );
end $$;
revoke all on function public.raise_order_inspection_defect(uuid, text) from public, anon;
grant execute on function public.raise_order_inspection_defect(uuid, text) to authenticated, service_role;

create or replace function public.resolve_order_inspection_defect(
  p_order uuid,
  p_resolution text,
  p_action text default 'resume_window'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_res text := btrim(coalesce(p_resolution, ''));
  v_new_ends timestamptz;
  v_rem integer;
  v_div uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;

  if not v_is_service and not (can('orders', 'edit') and in_division(o.division_id)) then
    raise exception 'FORBIDDEN';
  end if;
  if o.inspection_status <> 'defect_raised' then
    raise exception 'NO_OPEN_DEFECT: this order does not have a paused inspection defect';
  end if;
  if length(v_res) < 3 or length(v_res) > 2000 then
    raise exception 'RESOLUTION_REQUIRED: explain how the defect was resolved (3+ characters)';
  end if;
  if p_action not in ('resume_window', 'reset_window', 'due_now') then
    raise exception 'INVALID_INPUT: action must be resume_window, reset_window, or due_now';
  end if;

  v_div := coalesce(o.division_id, division_id_of('SRC'));

  update public.order_inspection_defects
     set status = 'resolved',
         resolution = v_res,
         resolved_by = auth.uid(),
         resolved_at = now()
   where order_id = o.id and status = 'open';

  if p_action = 'due_now' then
    update public.orders
       set inspection_status = 'resolved',
           inspection_paused_at = null,
           inspection_remaining_seconds = 0,
           defect_resolved_at = now(),
           defect_resolution = v_res,
           balance_due_at = coalesce(balance_due_at, now())
     where id = o.id;

    if o.status = 'qc' then
      perform public.system_transition_order(o.id, 'balance_pending', 'Defect resolved: ' || v_res);
    end if;
  else
    if p_action = 'reset_window' then
      v_new_ends := now() + make_interval(days => greatest(1, coalesce(o.inspection_window_days, 7)));
    else
      v_rem := greatest(1, coalesce(o.inspection_remaining_seconds, o.inspection_window_days * 86400, 7 * 86400));
      v_new_ends := now() + make_interval(secs => v_rem);
    end if;

    update public.orders
       set inspection_status = 'window_open',
           inspection_window_ends_at = v_new_ends,
           inspection_paused_at = null,
           defect_resolved_at = now(),
           defect_resolution = v_res
     where id = o.id;
  end if;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'qc',
    'Inspection defect resolved',
    v_res || case
      when p_action = 'due_now' then ' · Balance is now due.'
      else format(' · Inspection window resumed until %s UTC.', to_char(v_new_ends at time zone 'UTC', 'YYYY-MM-DD HH24:MI'))
    end,
    auth.uid()
  );

  perform public.write_audit(
    'order.inspection_defect_resolved',
    'orders',
    o.id::text,
    jsonb_build_object('action', p_action, 'resolution', v_res, 'window_ends_at', v_new_ends)
  );

  insert into public.notifications (org_id, division_id, service, title, body, link)
  values (
    o.org_id,
    v_div,
    'sourcing',
    'Inspection defect resolved · ' || o.code,
    v_res || case when p_action = 'due_now' then ' Balance is now due.' else ' Your inspection window has resumed.' end,
    '/account/orders/' || o.code
  );

  perform public.emit_event('order.defect_resolved', 'order', o.id, jsonb_build_object('org_id', o.org_id, 'action', p_action));

  return jsonb_build_object(
    'order_id', o.id,
    'inspection_status', case when p_action = 'due_now' then 'resolved' else 'window_open' end,
    'inspection_window_ends_at', v_new_ends
  );
end $$;
revoke all on function public.resolve_order_inspection_defect(uuid, text, text) from public, anon;
grant execute on function public.resolve_order_inspection_defect(uuid, text, text) to authenticated, service_role;

create or replace function public.accept_order_for_payment(p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not v_is_service and not (o.org_id in (select my_org_ids()) or (can('orders', 'edit') and in_division(o.division_id))) then
    raise exception 'FORBIDDEN';
  end if;
  if o.inspection_status = 'defect_raised' then
    raise exception 'DEFECT_UNRESOLVED: resolve the open inspection defect before accepting for payment';
  end if;
  if o.status in ('pi_issued', 'deposit_pending', 'cancelled') then
    raise exception 'INVALID_TRANSITION: order cannot be accepted for payment from %', o.status;
  end if;

  update public.orders
     set accepted_for_payment = true,
         accepted_for_payment_at = coalesce(accepted_for_payment_at, now()),
         inspection_status = case when inspection_status in ('not_started', 'report_draft', 'window_open', 'resolved') then 'accepted' else inspection_status end,
         balance_due_at = coalesce(balance_due_at, now())
   where id = o.id;

  if o.status = 'qc' then
    perform public.system_transition_order(o.id, 'balance_pending', 'Accepted for payment (does not admit conformity or affect claim window)');
  elsif o.status in ('confirmed', 'in_production') then
    perform public.system_transition_order(o.id, 'balance_pending', 'Accepted for payment (does not admit conformity or affect claim window)');
  end if;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'payment',
    'Accepted for payment',
    'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.',
    auth.uid()
  );

  perform public.write_audit(
    'order.accepted_for_payment',
    'orders',
    o.id::text,
    jsonb_build_object('accepted_for_payment', true, 'accepted_as_conforming', o.accepted_as_conforming)
  );

  return jsonb_build_object(
    'order_id', o.id,
    'accepted_for_payment', true,
    'accepted_as_conforming', o.accepted_as_conforming
  );
end $$;
revoke all on function public.accept_order_for_payment(uuid) from public, anon;
grant execute on function public.accept_order_for_payment(uuid) to authenticated, service_role;

create or replace function public.confirm_order_conformity(p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not v_is_service and not (o.org_id in (select my_org_ids())) then
    raise exception 'FORBIDDEN';
  end if;
  if o.status not in ('delivered', 'closed') and o.delivered_at is null then
    raise exception 'NOT_DELIVERED_YET: goods conformity can only be confirmed after delivery';
  end if;

  update public.orders
     set accepted_as_conforming = true,
         accepted_as_conforming_at = coalesce(accepted_as_conforming_at, now())
   where id = o.id;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'qc',
    'Goods confirmed as conforming',
    'Buyer confirmed goods conformity after delivery.',
    auth.uid()
  );

  perform public.write_audit(
    'order.accepted_as_conforming',
    'orders',
    o.id::text,
    jsonb_build_object('accepted_as_conforming', true, 'delivered_at', o.delivered_at)
  );

  return jsonb_build_object(
    'order_id', o.id,
    'accepted_as_conforming', true,
    'accepted_as_conforming_at', coalesce(o.accepted_as_conforming_at, now())
  );
end $$;
revoke all on function public.confirm_order_conformity(uuid) from public, anon;
grant execute on function public.confirm_order_conformity(uuid) to authenticated, service_role;

-- ───────── 11. Scheduled job: auto-advance balance due when inspection window expires (Rule 1) ─────────
create or replace function public.job_order_inspection_windows()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_ids uuid[] := '{}'::uuid[];
  v_div uuid;
  v_role text;
begin
  if not pg_try_advisory_xact_lock(hashtext('cron:job_order_inspection_windows')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;

  v_role := case when exists (select 1 from public.roles where code = 'finance' and is_staff) then 'finance' else 'admin' end;

  for o in
    select *
      from public.orders
     where inspection_status = 'window_open'
       and inspection_paused_at is null
       and inspection_window_ends_at is not null
       and inspection_window_ends_at <= now()
       and status in ('confirmed', 'in_production', 'qc')
       and not exists (
         select 1 from public.order_inspection_defects d where d.order_id = orders.id and d.status = 'open'
       )
     order by inspection_window_ends_at asc
     for update skip locked
  loop
    v_div := coalesce(o.division_id, division_id_of('SRC'));

    update public.orders
       set inspection_status = 'window_elapsed',
           balance_due_at = coalesce(balance_due_at, o.inspection_window_ends_at, now())
     where id = o.id;

    if o.status = 'confirmed' then
      perform public.system_transition_order(o.id, 'in_production', 'Inspection window ended');
      perform public.system_transition_order(o.id, 'qc', 'Inspection window ended');
    elsif o.status = 'in_production' then
      perform public.system_transition_order(o.id, 'qc', 'Inspection window ended');
    end if;

    perform public.system_transition_order(
      o.id,
      'balance_pending',
      format('Inspection window (%s days) ended without open defects — balance now due automatically.', o.inspection_window_days)
    );

    perform public.write_audit(
      'order.inspection_window_elapsed',
      'orders',
      o.id::text,
      jsonb_build_object(
        'code', o.code,
        'inspection_window_days', o.inspection_window_days,
        'inspection_window_ends_at', o.inspection_window_ends_at,
        'balance_due_at', coalesce(o.balance_due_at, o.inspection_window_ends_at, now()),
        'auto_due', true
      )
    );

    insert into public.notifications (org_id, division_id, service, title, body, link, dedupe_key)
    values (
      o.org_id,
      v_div,
      'sourcing',
      'Balance due · ' || o.code,
      format('Your %s-day inspection window ended with no open defects. The balance is now due. Paying the balance is not an acceptance that the goods conform and does not affect your claim period.', o.inspection_window_days),
      '/account/orders/' || o.code,
      'insp-due:' || o.id::text
    )
    on conflict (dedupe_key) where dedupe_key is not null do nothing;

    begin
      perform public.staff_notify(
        null,
        v_role,
        'order.balance_due',
        'Balance now due · ' || o.code,
        format('Inspection window (%s days) ended; balance falls due automatically.', o.inspection_window_days),
        '/office/orders/' || o.id::text,
        'order',
        o.id::text,
        'staff-insp-due:' || o.id::text
      );
    exception when others then
      raise warning 'staff_notify skipped on order.balance_due: %', sqlerrm;
    end;

    v_ids := array_append(v_ids, o.id);
  end loop;

  return jsonb_build_object('processed', coalesce(array_length(v_ids, 1), 0), 'order_ids', v_ids);
end $$;
revoke all on function public.job_order_inspection_windows() from public, anon, authenticated;
grant execute on function public.job_order_inspection_windows() to service_role;

-- ───────── 12. B2B shipment creation & Bill of Lading management RPCs (Rules 3 & 4) ─────────
create or replace function public.create_b2b_shipment(
  p_order uuid,
  p_carrier_code text,
  p_service_code text,
  p_tracking_no text,
  p_label_url text,
  p_weight_kg numeric,
  p_parcels integer,
  p_rate_cents bigint,
  p_currency text default 'USD',
  p_bl_type text default null,
  p_bl_number text default null,
  p_bl_consignee text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_inco text;
  v_bl_type text;
  v_bl_consignee text;
  v_bl_number text := nullif(btrim(coalesce(p_bl_number, '')), '');
  v_bl_state text;
  v_ship_id uuid;
  v_ship_code text;
  v_div uuid;
  v_cur char(3);
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not v_is_service and not (can('orders', 'edit') and in_division(o.division_id)) then
    raise exception 'FORBIDDEN';
  end if;

  if o.inspection_status = 'defect_raised' then
    raise exception 'DEFECT_UNRESOLVED: resolve the open inspection defect before creating a shipment';
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);
  if v_inco = 'DDP' and not public.order_balance_cleared(o) then
    raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
  end if;

  if o.status = 'balance_paid' then
    perform public.system_transition_order(o.id, 'ready_to_ship', 'Ready to ship');
    select * into o from public.orders where id = p_order for update;
  elsif o.status = 'balance_pending' and v_inco in ('FOB', 'CIF') then
    perform public.system_transition_order(o.id, 'ready_to_ship', 'Ready to ship (Order BL held until balance clears)');
    select * into o from public.orders where id = p_order for update;
  elsif o.status <> 'ready_to_ship' then
    raise exception 'INVALID_TRANSITION: order must be ready_to_ship (currently %)', o.status;
  end if;

  if v_inco in ('FOB', 'CIF') then
    v_bl_type := coalesce(nullif(btrim(coalesce(p_bl_type, '')), ''), 'order');
    v_bl_consignee := coalesce(nullif(btrim(coalesce(p_bl_consignee, '')), ''), 'To order');
    v_bl_state := 'held';
  else
    v_bl_type := nullif(btrim(coalesce(p_bl_type, '')), '');
    v_bl_consignee := nullif(btrim(coalesce(p_bl_consignee, '')), '');
    v_bl_state := 'not_applicable';
  end if;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  v_cur := upper(coalesce(nullif(btrim(coalesce(p_currency, '')), ''), 'USD'))::char(3);

  insert into public.shipments (
    order_id, org_id, division_id, carrier_code, service_code, tracking_no, label_url,
    status, weight_kg, parcels, rate_cents, currency, last_event_at,
    bl_type, bl_number, bl_consignee, bl_release_state
  )
  values (
    o.id, o.org_id, v_div, lower(btrim(coalesce(p_carrier_code, 'yunexpress'))), p_service_code, p_tracking_no, p_label_url,
    'label_ready', p_weight_kg, greatest(1, coalesce(p_parcels, 1)), p_rate_cents, v_cur, now(),
    v_bl_type, v_bl_number, v_bl_consignee, v_bl_state
  )
  returning id, code into v_ship_id, v_ship_code;

  if nullif(btrim(coalesce(p_tracking_no, '')), '') is not null then
    perform public.system_record_tracking(
      p_tracking_no,
      'created-' || p_tracking_no,
      'created',
      'Shipment created. Label ready.',
      'Origin',
      now()
    );
  end if;

  perform public.system_transition_order(o.id, 'shipped', 'Shipped · tracking ' || coalesce(p_tracking_no, v_ship_code));

  perform public.write_audit(
    'shipment.b2b_created',
    'shipments',
    v_ship_id::text,
    jsonb_build_object(
      'order_id', o.id,
      'code', v_ship_code,
      'incoterm', o.incoterm,
      'bl_type', v_bl_type,
      'bl_number', v_bl_number,
      'bl_release_state', v_bl_state
    )
  );

  return jsonb_build_object(
    'id', v_ship_id,
    'code', v_ship_code,
    'tracking_no', p_tracking_no,
    'bl_type', v_bl_type,
    'bl_number', v_bl_number,
    'bl_release_state', v_bl_state
  );
end $$;
revoke all on function public.create_b2b_shipment(uuid, text, text, text, text, numeric, integer, bigint, text, text, text, text) from public, anon;
grant execute on function public.create_b2b_shipment(uuid, text, text, text, text, numeric, integer, bigint, text, text, text, text) to authenticated, service_role;

create or replace function public.update_shipment_bl(
  p_shipment uuid,
  p_bl_type text default null,
  p_bl_number text default null,
  p_bl_consignee text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.shipments;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  select * into s from public.shipments where id = p_shipment for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  if not v_is_service and not (can('orders', 'edit') and in_division(s.division_id)) then
    raise exception 'FORBIDDEN';
  end if;
  if s.bl_release_state in ('released', 'telex_released', 'surrendered') then
    raise exception 'BL_ALREADY_RELEASED: Bill of Lading is already %', s.bl_release_state;
  end if;

  update public.shipments
     set bl_type = coalesce(nullif(btrim(coalesce(p_bl_type, '')), ''), bl_type),
         bl_number = coalesce(nullif(btrim(coalesce(p_bl_number, '')), ''), bl_number),
         bl_consignee = coalesce(nullif(btrim(coalesce(p_bl_consignee, '')), ''), bl_consignee),
         bl_release_state = case when bl_release_state = 'not_applicable' then 'held' else bl_release_state end
   where id = p_shipment
   returning * into s;

  perform public.write_audit(
    'shipment.bl_updated',
    'shipments',
    s.id::text,
    jsonb_build_object('order_id', s.order_id, 'bl_type', s.bl_type, 'bl_number', s.bl_number, 'bl_consignee', s.bl_consignee)
  );

  return jsonb_build_object('id', s.id, 'bl_type', s.bl_type, 'bl_number', s.bl_number, 'bl_consignee', s.bl_consignee, 'bl_release_state', s.bl_release_state);
end $$;
revoke all on function public.update_shipment_bl(uuid, text, text, text) from public, anon;
grant execute on function public.update_shipment_bl(uuid, text, text, text) to authenticated, service_role;

create or replace function public.release_shipment_bl(
  p_shipment uuid,
  p_release_state text default 'released',
  p_bl_number text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.shipments;
  o public.orders;
  v_is_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_bl_no text;
  v_label text;
  v_div uuid;
begin
  if p_release_state not in ('released', 'telex_released', 'surrendered') then
    raise exception 'INVALID_INPUT: release state must be released, telex_released, or surrendered';
  end if;

  select * into s from public.shipments where id = p_shipment for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  if s.order_id is null then raise exception 'NOT_B2B_SHIPMENT'; end if;

  select * into o from public.orders where id = s.order_id for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;

  if not v_is_service and not ((can('orders', 'edit') or can('finance', 'approve')) and in_division(s.division_id)) then
    raise exception 'FORBIDDEN';
  end if;

  if not public.order_balance_cleared(o) then
    raise exception 'BL_RELEASE_BLOCKED: Bill of Lading release, telex release, and surrender are blocked until the balance has cleared';
  end if;

  v_bl_no := coalesce(nullif(btrim(coalesce(p_bl_number, '')), ''), s.bl_number);
  if v_bl_no is null then
    raise exception 'BL_NUMBER_REQUIRED: Enter the Bill of Lading number before releasing it';
  end if;

  update public.shipments
     set bl_number = v_bl_no,
         bl_release_state = p_release_state,
         bl_released_at = now(),
         bl_released_by = auth.uid()
   where id = s.id
   returning * into s;

  v_label := case p_release_state
    when 'telex_released' then 'Bill of Lading telex-released'
    when 'surrendered' then 'Bill of Lading surrendered'
    else 'Bill of Lading released'
  end;

  insert into public.order_events (order_id, org_id, kind, title, body, created_by)
  values (
    o.id,
    o.org_id,
    'document',
    v_label,
    'BL ' || v_bl_no || coalesce(' · ' || nullif(btrim(coalesce(p_reason, '')), ''), ''),
    auth.uid()
  );

  perform public.write_audit(
    'shipment.bl_released',
    'shipments',
    s.id::text,
    jsonb_build_object(
      'order_id', o.id,
      'code', s.code,
      'bl_type', s.bl_type,
      'bl_number', v_bl_no,
      'bl_release_state', p_release_state,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    )
  );

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  insert into public.notifications (org_id, division_id, service, title, body, link, dedupe_key)
  values (
    o.org_id,
    v_div,
    'sourcing',
    v_label || ' · ' || o.code,
    format('Shipping documents (%s · BL %s) have been released for order %s.', replace(p_release_state, '_', ' '), v_bl_no, o.code),
    '/account/orders/' || o.code || '?tab=shipping',
    'bl-rel:' || s.id::text || ':' || p_release_state
  )
  on conflict (dedupe_key) where dedupe_key is not null do nothing;

  perform public.emit_event('shipment.bl_released', 'shipment', s.id, jsonb_build_object('org_id', o.org_id, 'order_id', o.id, 'bl_release_state', p_release_state));

  return jsonb_build_object(
    'shipment_id', s.id,
    'order_id', o.id,
    'bl_type', s.bl_type,
    'bl_number', v_bl_no,
    'bl_release_state', s.bl_release_state,
    'bl_released_at', s.bl_released_at
  );
end $$;
revoke all on function public.release_shipment_bl(uuid, text, text, text) from public, anon;
grant execute on function public.release_shipment_bl(uuid, text, text, text) to authenticated, service_role;

-- ───────── 13. Private documents bucket (for uploaded QC inspection reports) & pg_cron job ─────────
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'storage' and c.relname = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('documents', 'documents', false, 20971520, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'octopus-order-inspection-windows') then
      perform cron.unschedule('octopus-order-inspection-windows');
    end if;
    perform cron.schedule('octopus-order-inspection-windows', '*/15 * * * *', 'select public.job_order_inspection_windows()');
  end if;
end $$;
