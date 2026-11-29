-- Down migration for 20261101000271_order_inspection_payment_gates.sql
-- Restores schema, policies, functions, triggers and settings cleanly (EMPTY up -> down diff).

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'octopus-order-inspection-windows') then
      perform cron.unschedule('octopus-order-inspection-windows');
    end if;
  end if;
end $$;

-- 1. Drop new RPCs & triggers
drop function if exists public.release_shipment_bl(uuid, text, text, text);
drop function if exists public.update_shipment_bl(uuid, text, text, text);
drop function if exists public.create_b2b_shipment(uuid, text, text, text, text, numeric, integer, bigint, text, text, text, text);
drop function if exists public.job_order_inspection_windows();
drop function if exists public.confirm_order_conformity(uuid);
drop function if exists public.accept_order_for_payment(uuid);
drop function if exists public.resolve_order_inspection_defect(uuid, text, text);
drop function if exists public.raise_order_inspection_defect(uuid, text);
drop function if exists public.issue_order_qc_report(uuid, uuid, integer);
drop function if exists public.save_order_qc_report(uuid, text, text, text, text, text, bigint, boolean, integer);
drop function if exists public._issue_order_qc_report_internal(uuid, uuid, integer);

drop trigger if exists trg_shipments_payment_bl_gate on public.shipments;
drop function if exists public.trg_shipments_payment_bl_gate_fn();

drop trigger if exists trg_orders_mark_invoices_paid on public.orders;
drop function if exists public.trg_orders_mark_invoices_paid_fn();

drop trigger if exists trg_orders_sync_payment_gates on public.orders;
drop function if exists public.trg_orders_sync_payment_gates_fn();

drop function if exists public.order_setting_days(text, integer);
drop function if exists public.order_balance_cleared(public.orders);
drop function if exists public.order_incoterm_code(text);

-- 2. Restore exact prior definitions & ACLs of modified functions
create or replace function public.order_transition_allowed(p_from order_status, p_to order_status) returns boolean
language sql immutable set search_path = public, extensions as $$
  select (p_from, p_to) in (
    ('pi_issued','deposit_pending'),('deposit_pending','deposit_paid'),('deposit_paid','confirmed'),('confirmed','in_production'),
    ('in_production','qc'),('in_production','balance_pending'),('qc','balance_pending'),('balance_pending','balance_paid'),
    ('balance_paid','ready_to_ship'),('ready_to_ship','shipped'),('shipped','delivered'),('delivered','closed'),
    ('pi_issued','cancelled'),('deposit_pending','cancelled'),('confirmed','cancelled'),('delivered','disputed'),('disputed','closed'),
    ('confirmed','ready_to_ship'),('confirmed','shipped'),('in_production','shipped')
  );
$$;

CREATE OR REPLACE FUNCTION public.transition_order(p_order uuid, p_to order_status, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o record; v_inv text;
begin
  select * into o from orders where id = p_order for update;
  if o is null then raise exception 'NOT_FOUND'; end if;
  if not (can('orders','edit') or (p_to = 'cancelled' and o.org_id in (select my_org_ids()))) then raise exception 'FORBIDDEN'; end if;
  if not order_transition_allowed(o.status, p_to) then raise exception 'INVALID_TRANSITION: % → %', o.status, p_to; end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then raise exception 'BALANCE_NOT_PAID'; end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then raise exception 'DEPOSIT_NOT_PAID'; end if;
  update orders set status = p_to,
    delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
    claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int,7)) else claim_visible_until end,
    claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_hidden_days'))::text::int,30)) else claim_hidden_until end
  where id = p_order;
  if p_to = 'balance_pending' then
    v_inv := next_document_number('invoice', o.division_id);
    insert into documents(org_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, 'commercial_invoice', v_inv, p_order, o.total_cents, o.currency, case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
              jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                                 'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency));
  elsif p_to = 'confirmed' then
    insert into documents(org_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, 'confirmation', 'CNF-' || replace(o.code,'ORD-',''), p_order, o.total_cents, o.currency, 'issued', jsonb_build_object('title', o.title, 'currency', o.currency));
  end if;
  insert into order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text,'_',' ')), p_reason, auth.uid());
  perform log_status('order', p_order, o.status::text, p_to::text, p_reason);
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id));
end $function$;
revoke all on function public.transition_order(uuid, order_status, text) from public, anon;
grant execute on function public.transition_order(uuid, order_status, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.system_transition_order(p_order uuid, p_to order_status, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o record; v_inv text;
begin
  select * into o from orders where id = p_order for update;
  if o is null then raise exception 'NOT_FOUND'; end if;
  if o.status = p_to then return; end if;
  if not order_transition_allowed(o.status, p_to) then raise exception 'INVALID_TRANSITION: % → %', o.status, p_to; end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then raise exception 'BALANCE_NOT_PAID'; end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then raise exception 'DEPOSIT_NOT_PAID'; end if;
  update orders set status = p_to,
    delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
    claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int,7)) else claim_visible_until end,
    claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_hidden_days'))::text::int,30)) else claim_hidden_until end
  where id = p_order;
  if p_to = 'balance_pending' then
    v_inv := next_document_number('invoice', o.division_id);
    insert into documents(org_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, 'commercial_invoice', v_inv, p_order, o.total_cents, o.currency, case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
              jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                                 'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency));
  elsif p_to = 'confirmed' then
    insert into documents(org_id, doc_type, number, order_id, amount_cents, currency, status, data)
      values (o.org_id, 'confirmation', 'CNF-' || replace(o.code,'ORD-',''), p_order, o.total_cents, o.currency, 'issued', jsonb_build_object('title', o.title, 'currency', o.currency));
  end if;
  insert into order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text,'_',' ')), coalesce(p_reason, 'System'), null);
  perform log_status('order', p_order, o.status::text, p_to::text, coalesce(p_reason, 'system'));
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id, 'source', 'system'));
end $function$;
revoke all on function public.system_transition_order(uuid, order_status, text) from public, anon, authenticated;
grant execute on function public.system_transition_order(uuid, order_status, text) to service_role;

create or replace function warehouse_update_shipment(p_id uuid, p_status shipment_status default null, p_tracking_no text default null,
                                                     p_carrier_code text default null, p_weight_kg numeric default null, p_parcels int default null)
returns void language plpgsql security definer set search_path = public as $$
declare s shipments;
begin
  if not in_division(division_id_of('3PL'), array['warehouse', 'manager']) then raise exception 'FORBIDDEN: 3PL warehouse only'; end if;
  select * into s from shipments where id = p_id for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  update shipments set status = coalesce(p_status, status), tracking_no = coalesce(nullif(btrim(p_tracking_no), ''), tracking_no),
         carrier_code = coalesce(nullif(btrim(p_carrier_code), ''), carrier_code), weight_kg = coalesce(p_weight_kg, weight_kg),
         parcels = coalesce(p_parcels, parcels), last_event_at = now()
   where id = p_id;
  perform audit('shipment.warehouse_update', s.org_id, 'warehouse', 'shipment', s.code,
                jsonb_build_object('status', s.status, 'tracking_no', s.tracking_no),
                jsonb_build_object('status', coalesce(p_status, s.status), 'tracking_no', coalesce(p_tracking_no, s.tracking_no)));
end $$;
revoke all on function warehouse_update_shipment(uuid, shipment_status, text, text, numeric, int) from public, anon;
grant execute on function warehouse_update_shipment(uuid, shipment_status, text, text, numeric, int) to authenticated;

-- 3. Restore docs_read policy
drop policy if exists docs_read on public.documents;
create policy docs_read on public.documents as permissive for select to authenticated
  using (((org_id IN ( SELECT my_org_ids() AS my_org_ids)) OR (can('orders'::text, 'view'::text) AND in_division(division_id)) OR (can('finance'::text, 'view'::text) AND in_division(division_id))));

-- 4. Drop shipments BL columns & index
drop index if exists public.shipments_bl_number_idx;
alter table public.shipments
  drop column if exists bl_released_by,
  drop column if exists bl_released_at,
  drop column if exists bl_release_state,
  drop column if exists bl_consignee,
  drop column if exists bl_number,
  drop column if exists bl_type;

-- 5. Drop defects table & trigger fn
drop table if exists public.order_inspection_defects;
drop function if exists public.trg_order_defect_division_fn();

-- 6. Drop orders inspection/claim/acceptance columns & indexes
drop index if exists public.orders_inspection_report_doc_idx;
drop index if exists public.orders_inspection_due_idx;
alter table public.orders
  drop column if exists claim_window_ends_at,
  drop column if exists claim_window_days,
  drop column if exists accepted_as_conforming_at,
  drop column if exists accepted_as_conforming,
  drop column if exists accepted_for_payment_at,
  drop column if exists accepted_for_payment,
  drop column if exists balance_cleared_at,
  drop column if exists balance_due_at,
  drop column if exists defect_resolution,
  drop column if exists defect_resolved_at,
  drop column if exists defect_summary,
  drop column if exists defect_raised_at,
  drop column if exists inspection_remaining_seconds,
  drop column if exists inspection_paused_at,
  drop column if exists inspection_window_ends_at,
  drop column if exists inspection_issued_at,
  drop column if exists inspection_status,
  drop column if exists inspection_report_doc_id,
  drop column if exists inspection_window_days;

-- 7. Remove new site_settings
delete from public.site_settings where key in ('orders.inspection_window_days', 'orders.claim_window_days');
