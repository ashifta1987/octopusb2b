-- 313 · Phase 0A (W3: payments & MOQ pools) — PLB-001, PLB-002, SOP-007, FIN-012.
--
-- Fixes:
--   1. PLB-001: create_payment_checkout() validates target_type = 'pool_pledge' (service = 'pools', org ownership,
--      pledge status = 'pending', pool status = 'open' & before deadline, currency match, base_amount = deposit_minor,
--      and no existing active protection hold). confirm_aggregator_webhook() re-checks pledge/pool state BEFORE
--      booking escrow/holds or marking 'paid' — if withdrawn/lapsed/closed/paid, leaves pledge untouched, credits
--      the customer wallet, inserts a reconciliation alert, notifies Finance & the customer, and audits.
--   2. PLB-001/PLB-002/SOP-007: pool_refund_deposit() skips pledges backed by escrow_holds so escrow:pools never
--      goes negative or double-refunds; withdraw_pledge(), expire_pool(), cancel_pool(), and settle_pool() handle
--      escrow_holds cleanly alongside escrow:pools deposits.
--   3. PLB-002: fail_pool_and_refund_all() requires p.status = 'open' (else INVALID_TRANSITION), never double-refunds
--      protection pledges.
--   4. SOP-007: expire_pool() refunds open escrow_holds linked to the pool/pledges; job_pools() logs settle_pool /
--      expire_pool / default_pledge failures to audit_log + staff_notifications and isolates errors per pool/pledge.
--   5. FIN-012: create_payment_checkout() locks targets, enforces remaining balance bounds for 'order' and 'proforma'
--      (plus org ownership / doc_type / status on 'proforma'), prevents duplicate payment_protection holds, and
--      reuses unexpired 'pending' checkouts for identical requests; confirm_aggregator_webhook() enforces overpayment
--      & duplicate-hold/invoice guards across multiple checkouts, routing excess/late settlements safely to wallet +
--      raising a reconciliation alert instead of overpaying orders or issuing duplicate OCT- invoices/holds.
--
-- Overlap note: Preserves W2's FIN-004 (312) pi:/poolpi:/paylater-ar: AR check inline inside confirm_aggregator_webhook
-- so 313 both works standalone and preserves FIN-004 when applied after 312. If 313.down.sql runs independently
-- after 312, re-apply 312's confirm_aggregator_webhook (order_ar_posted) or merge rollbacks.
--
-- Down: supabase/migrations/down/20261101000313_sec_w3_payments_pools.down.sql

create or replace function public.pool_refund_deposit(pl pool_pledges, p_memo text, p_idem text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if pl.deposit_minor > 0 and pl.paid_at is not null
     and not exists (
       select 1 from public.escrow_holds h
        where h.target_type = 'pool_pledge' and h.target_id = pl.id
     ) then
    perform post_journal(p_memo, jsonb_build_array(
      jsonb_build_object('account', escrow_account(pl.currency), 'debit', pl.deposit_minor, 'credit', 0),
      jsonb_build_object('account', wallet_account(pl.org_id, pl.currency), 'debit', 0, 'credit', pl.deposit_minor, 'org', pl.org_id)
    ), p_idem, 'pools', 'pool_pledge', pl.id);
  end if;
end $function$;
revoke all on function public.pool_refund_deposit(pool_pledges, text, text) from public, anon, authenticated;
grant execute on function public.pool_refund_deposit(pool_pledges, text, text) to service_role;

create or replace function public.withdraw_pledge(p_pledge uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  pl pool_pledges;
  p pools;
  h escrow_holds;
begin
  select * into pl from pool_pledges where id = p_pledge for update;
  if pl.id is null then raise exception 'NOT_FOUND'; end if;
  if pl.org_id not in (select my_org_ids()) and not can('orders','edit') then raise exception 'FORBIDDEN'; end if;
  select * into p from pools where id = pl.pool_id for update;
  if p.status <> 'open' then raise exception 'POOL_ALREADY_FILLED'; end if;    -- after fill: no backing out
  if pl.status not in ('pending','paid') then raise exception 'INVALID_TRANSITION: %', pl.status; end if;

  perform pool_refund_deposit(pl, 'Group-buy pledge withdrawn · ' || p.code, 'poolwd:' || pl.id);
  for h in
    select * from public.escrow_holds
     where target_type = 'pool_pledge' and target_id = pl.id
       and status in ('held', 'partially_released', 'disputed')
       for update
  loop
    if (h.amount_cents - h.released_cents - h.refunded_cents) > 0 then
      perform public.execute_escrow_action_internal(
        h.id, 'refund', h.amount_cents - h.released_cents - h.refunded_cents,
        'Group-buy pledge withdrawn · ' || p.code, auth.uid(), 'wallet'
      );
    end if;
  end loop;

  update pool_pledges set status = 'withdrawn', withdrawn_at = now() where id = p_pledge;
  update pools set filled_qty = greatest(filled_qty - pl.qty, 0),
                   pool_price_minor = pool_unit_price(product_id, greatest(filled_qty - pl.qty, 0), currency, fx_rate_id)
    where id = p.id;
  perform pool_log(p.id, 'withdrawn', 'A buyer withdrew', (select buyer_code from organizations where id = pl.org_id) || ' withdrew ' || pl.qty, -pl.qty);
  perform log_status('pool_pledge', p_pledge, pl.status::text, 'withdrawn');
  perform write_audit('pool.pledge_withdrawn', 'pool_pledges', p_pledge::text, jsonb_build_object('pool', p.code, 'qty', pl.qty));
  perform emit_event('pool.withdrawn', 'pool', p.id, jsonb_build_object('org_id', pl.org_id, 'pledge_id', pl.id));
end $function$;
revoke all on function public.withdraw_pledge(uuid) from public, anon;
grant execute on function public.withdraw_pledge(uuid) to authenticated, service_role;

create or replace function public.cancel_pool(p_pool uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  p pools;
  pl pool_pledges;
  o orders;
  h escrow_holds;
  n int := 0;
begin
  if not (is_admin() or can('orders','approve')) then raise exception 'FORBIDDEN'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'REASON_REQUIRED'; end if;
  select * into p from pools where id = p_pool for update;
  if p.status in ('cancelled','expired','completed','shipped') then raise exception 'INVALID_TRANSITION: %', p.status; end if;
  for pl in select * from pool_pledges where pool_id = p_pool and status in ('pending','paid','confirmed') for update loop
    if pl.order_id is null then
      perform pool_refund_deposit(pl, 'Group-buy pool cancelled · refund · ' || p.code, 'poolcancel:' || pl.id);
    else
      select * into o from orders where id = pl.order_id for update;
      if o.total_cents - o.paid_cents > 0 then
        perform post_journal('Group-buy cancelled · balance reversed · ' || o.code, jsonb_build_array(
          jsonb_build_object('account', revenue_account('orders', o.currency), 'debit', o.total_cents - o.paid_cents, 'credit', 0),
          jsonb_build_object('account', receivable_account(o.org_id, o.currency), 'debit', 0, 'credit', o.total_cents - o.paid_cents, 'org', o.org_id)
        ), 'poolcancel-ar:' || pl.id, 'orders', 'order', o.id);
      end if;
      if o.paid_cents > 0 then     -- everything the buyer paid (deposit + balance) goes back to their wallet
        perform post_journal('Group-buy cancelled · refund · ' || o.code, jsonb_build_array(
          jsonb_build_object('account', revenue_account('orders', o.currency), 'debit', o.paid_cents, 'credit', 0),
          jsonb_build_object('account', wallet_account(o.org_id, o.currency), 'debit', 0, 'credit', o.paid_cents, 'org', o.org_id)
        ), 'poolcancel-refund:' || pl.id, 'orders', 'order', o.id);
      end if;
      update orders set status = 'cancelled' where id = o.id;
      perform log_status('order', o.id, o.status::text, 'cancelled', 'pool cancelled: ' || p_reason);
    end if;
    update pool_pledges set status = 'withdrawn', withdrawn_at = now() where id = pl.id;
    n := n + 1;
  end loop;
  for h in
    select * from public.escrow_holds
     where (pool_id = p_pool or (target_type = 'pool_pledge' and target_id in (select id from public.pool_pledges where pool_id = p_pool)))
       and status in ('held', 'partially_released', 'disputed')
       for update
  loop
    if (h.amount_cents - h.released_cents - h.refunded_cents) > 0 then
      perform public.execute_escrow_action_internal(
        h.id, 'refund', h.amount_cents - h.released_cents - h.refunded_cents,
        'Group-buy pool cancelled · ' || p_reason, auth.uid(), 'wallet'
      );
    end if;
  end loop;
  update documents set status = 'cancelled' where id = p.po_document_id;
  update pools set status = 'cancelled', closed_at = now() where id = p_pool;
  perform pool_log(p_pool, 'cancelled', 'Pool cancelled by Octopus', p_reason);
  perform log_status('pool', p_pool, p.status::text, 'cancelled', p_reason);
  perform write_audit('pool.cancelled', 'pools', p_pool::text, jsonb_build_object('reason', p_reason, 'refunds', n));
  perform emit_event('pool.cancelled', 'pool', p_pool, jsonb_build_object('reason', p_reason));
  return n;
end $function$;
revoke all on function public.cancel_pool(uuid, text) from public, anon;
grant execute on function public.cancel_pool(uuid, text) to authenticated, service_role;

create or replace function public.settle_pool(p_pool uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  p public.pools;
  pr public.products;
  pl public.pool_pledges;
  v_hold public.escrow_holds;
  v_hold_rem bigint;
  v_src_acct uuid;
  v_src_org text;
  v_dep_applied bigint;
  v_dep_excess bigint;
  v_price bigint;
  v_sub bigint;
  v_total bigint;
  v_order uuid;
  v_code text;
  v_pi text;
  v_qty int;
  v_n int := 0;
  v_po uuid;
  v_cost bigint;
  v_due timestamptz;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  if not (can('orders','edit') or auth.role() = 'service_role' or auth.uid() is null) then raise exception 'FORBIDDEN'; end if;
  select * into p from public.pools where id = p_pool for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'open' then return jsonb_build_object('ok', true, 'idempotent', true, 'status', p.status); end if;

  for pl in select * from public.pool_pledges where pool_id = p_pool and status = 'pending' for update loop
    update public.pool_pledges set status = 'withdrawn', withdrawn_at = now() where id = pl.id;
    perform pool_log(p_pool, 'lapsed', 'Unpaid pledge lapsed', null, -pl.qty);
  end loop;
  select coalesce(sum(qty),0) into v_qty from public.pool_pledges where pool_id = p_pool and status = 'paid';
  if v_qty < p.target_qty then
    update public.pools set filled_qty = v_qty where id = p_pool;
    raise exception 'POOL_NOT_FILLED: % of %', v_qty, p.target_qty;
  end if;
  select * into pr from public.products where id = p.product_id;
  v_price := pool_unit_price(p.product_id, v_qty, p.currency, p.fx_rate_id);
  v_due := now() + make_interval(hours => pool_setting_int('pool_balance_hours', 48));

  for pl in select * from public.pool_pledges where pool_id = p_pool and status = 'paid' order by joined_at for update loop
    v_hold := null;
    v_hold_rem := 0;
    select * into v_hold
      from public.escrow_holds
     where target_type = 'pool_pledge' and target_id = pl.id
       and status in ('held', 'partially_released', 'disputed')
     order by created_at desc
     limit 1
     for update;
    if v_hold.id is not null and v_hold.status = 'disputed' then
      raise exception 'HOLD_DISPUTED: pledge % has an open protection dispute', pl.id;
    end if;

    v_sub := v_price * pl.qty;
    select * into v_vat from public.compute_uae_vat(v_entity, pl.org_id, v_sub);
    v_total := v_vat.total_cents;

    insert into public.orders(
      org_id, supplier_id, status, title, quantity, unit_price_cents, shipping_cents,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
      deposit_pct, deposit_cents, paid_cents, incoterm, terms_version_id, currency, fx_rate_id, pool_id, pool_pledge_id
    )
    values (
      pl.org_id, p.supplier_id, 'balance_pending', 'Group buy ' || p.code || ' · ' || pr.title, pl.qty, v_price, 0,
      v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total,
      p.deposit_pct, least(pl.deposit_minor, v_total), least(pl.deposit_minor, v_total), pr.incoterm, pl.terms_version_id, p.currency, p.fx_rate_id, p_pool, pl.id
    )
    returning id, code into v_order, v_code;

    v_pi := next_document_number('proforma', null, now(), v_entity);
    insert into public.proforma_invoices(
      number, order_id, org_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, deposit_cents, currency, fx_rate_id, pool_id
    )
    values (v_pi, v_order, pl.org_id, v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, least(pl.deposit_minor, v_total), p.currency, p.fx_rate_id, p_pool);

    insert into public.documents(
      org_id, legal_entity_id, doc_type, number, order_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      pl.org_id, v_entity, 'proforma_invoice', v_pi, v_order, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, p.currency, 'awaiting_payment',
      jsonb_build_object(
        'pool', p.code, 'title', pr.title, 'qty', pl.qty, 'unit_price_cents', v_price, 'unit', pr.unit,
        'deposit_cents', least(pl.deposit_minor, v_total), 'balance_cents', v_total - least(pl.deposit_minor, v_total),
        'balance_due_at', v_due, 'currency', p.currency, 'shipping', 'Freight charged per buyer at balance time'
      ) || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
    );

    v_entries := jsonb_build_array(
      jsonb_build_object('account', receivable_account(pl.org_id, p.currency), 'debit', v_total, 'credit', 0, 'org', pl.org_id),
      jsonb_build_object('account', revenue_account('orders', p.currency), 'debit', 0, 'credit', v_sub)
    );
    if v_vat.vat_cents > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account(p.currency), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    perform post_journal('PI ' || v_pi || ' issued · ' || p.code, v_entries, 'poolpi:' || pl.id, 'orders', 'order', v_order);

    v_dep_applied := least(pl.deposit_minor, v_total);
    v_dep_excess := greatest(0::bigint, pl.deposit_minor - v_total);
    if v_hold.id is not null then
      v_hold_rem := v_hold.amount_cents - v_hold.released_cents - v_hold.refunded_cents;
      v_src_acct := protection_hold_account(pl.org_id, p.currency);
      v_src_org := pl.org_id::text;
      v_dep_applied := least(v_hold_rem, v_dep_applied);
      v_dep_excess := greatest(0::bigint, v_hold_rem - v_dep_applied);
    else
      v_src_acct := escrow_account(p.currency);
      v_src_org := '';
    end if;

    if v_dep_applied > 0 then
      perform post_journal('Group-buy deposit applied · ' || v_pi, jsonb_build_array(
        jsonb_build_object('account', v_src_acct, 'debit', v_dep_applied, 'credit', 0, 'org', v_src_org),
        jsonb_build_object('account', receivable_account(pl.org_id, p.currency), 'debit', 0, 'credit', v_dep_applied, 'org', pl.org_id)
      ), 'pooldepapply:' || pl.id, 'pools', 'order', v_order);
    end if;
    if v_dep_excess > 0 then
      perform post_journal('Group-buy deposit excess refunded · ' || v_pi, jsonb_build_array(
        jsonb_build_object('account', v_src_acct, 'debit', v_dep_excess, 'credit', 0, 'org', v_src_org),
        jsonb_build_object('account', wallet_account(pl.org_id, p.currency), 'debit', 0, 'credit', v_dep_excess, 'org', pl.org_id)
      ), 'pooldepexcess:' || pl.id, 'pools', 'order', v_order);
    end if;
    if v_hold.id is not null and v_hold_rem > 0 then
      update public.escrow_holds
         set released_cents = released_cents + v_hold_rem,
             status = 'released',
             order_id = v_order,
             updated_at = now()
       where id = v_hold.id;
      insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
      values
        (v_hold.id, pl.org_id, 'milestone_reached', 'Pool closed successfully', p.code || ' settled', v_hold_rem, auth.uid()),
        (v_hold.id, pl.org_id, 'released', 'Released in full', 'Applied to order ' || v_code, v_hold_rem, auth.uid());
    end if;

    update public.pool_pledges set balance_minor = v_total - least(pl.deposit_minor, v_total), order_id = v_order where id = pl.id;
    insert into public.order_events(order_id, org_id, kind, title, body) values (v_order, pl.org_id, 'status', 'Group buy filled',
      p.code || ' · PI ' || v_pi || ' · balance due by ' || to_char(v_due at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC');
    perform log_status('order', v_order, null, 'balance_pending', 'pool ' || p.code);
    perform emit_event('pi.created', 'order', v_order, jsonb_build_object('org_id', pl.org_id, 'pi', v_pi, 'pool', p.code));
    v_n := v_n + 1;
  end loop;

  select supplier_cost_cents into v_cost from public.product_costs where product_id = p.product_id;
  insert into public.documents(org_id, supplier_id, legal_entity_id, doc_type, number, amount_cents, currency, status, data)
    values (null, p.supplier_id, v_entity, 'purchase_order', 'PO-' || p.code, case when v_cost is not null then v_cost * v_qty end, 'USD', 'awaiting_balance',
            jsonb_build_object('pool', p.code, 'product', pr.title, 'aggregate_qty', v_qty, 'unit', pr.unit, 'buyers', v_n,
                               'note', 'Confirmed after balance payments; ship to Octopus consolidation for split shipments'))
    returning id into v_po;
  update public.pools set status = 'locked', filled_qty = v_qty, final_price_minor = v_price, pool_price_minor = v_price, filled_at = now(),
                   balance_due_at = v_due, settled_at = now(), po_document_id = v_po where id = p_pool;
  perform pool_log(p_pool, 'filled', 'Pool filled', v_n || ' buyers · ' || v_qty || ' ' || pr.unit || ' · balance due in ' || pool_setting_int('pool_balance_hours', 48) || ' h', v_qty);
  perform log_status('pool', p_pool, 'open', 'locked', 'filled');
  perform emit_event('pool.filled', 'pool', p_pool, jsonb_build_object('qty', v_qty, 'buyers', v_n, 'price_minor', v_price, 'currency', p.currency));
  perform emit_event('po.created', 'pool', p_pool, jsonb_build_object('document_id', v_po, 'qty', v_qty));
  return jsonb_build_object('ok', true, 'orders', v_n, 'qty', v_qty, 'unit_price_minor', v_price, 'po_document_id', v_po);
end $function$;
revoke all on function public.settle_pool(uuid) from public, anon;
grant execute on function public.settle_pool(uuid) to authenticated, service_role;

create or replace function public.expire_pool(p_pool uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  p pools;
  pl pool_pledges;
  h escrow_holds;
  n int := 0;
  v_holds int := 0;
begin
  if not (can('orders','edit') or auth.role() = 'service_role' or auth.uid() is null) then raise exception 'FORBIDDEN'; end if;
  select * into p from pools where id = p_pool for update;
  if p.id is null or p.status <> 'open' then return 0; end if;
  for pl in select * from pool_pledges where pool_id = p_pool and status in ('pending','paid') for update loop
    perform pool_refund_deposit(pl, 'Group-buy pool expired · refund · ' || p.code, 'poolexp:' || pl.id);
    update pool_pledges set status = 'withdrawn', withdrawn_at = now() where id = pl.id;
    n := n + 1;
  end loop;
  for h in
    select * from public.escrow_holds
     where (pool_id = p_pool or (target_type = 'pool_pledge' and target_id in (select id from public.pool_pledges where pool_id = p_pool)))
       and status in ('held', 'partially_released', 'disputed')
       for update
  loop
    if (h.amount_cents - h.released_cents - h.refunded_cents) > 0 then
      perform public.execute_escrow_action_internal(
        h.id, 'refund', h.amount_cents - h.released_cents - h.refunded_cents,
        'Group-buy pool expired · refund · ' || p.code,
        auth.uid(), 'wallet'
      );
      v_holds := v_holds + 1;
    end if;
  end loop;
  update pools set status = 'expired', closed_at = now() where id = p_pool;
  perform pool_log(p_pool, 'expired', 'Pool did not fill', n || ' pledge(s) closed, ' || v_holds || ' protection hold(s) refunded to wallets');
  perform log_status('pool', p_pool, 'open', 'expired');
  perform emit_event('pool.expired', 'pool', p_pool, jsonb_build_object('refunds', n, 'refunded_holds', v_holds));
  return n;
end $function$;
revoke all on function public.expire_pool(uuid) from public, anon;
grant execute on function public.expire_pool(uuid) to authenticated, service_role;

create or replace function public.fail_pool_and_refund_all(
  p_pool_id uuid,
  p_reason text default 'Pool closed without reaching target MOQ'::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  p pools;
  pl pool_pledges;
  h escrow_holds;
  v_refunded_pledges int := 0;
  v_refunded_holds int := 0;
begin
  if auth.uid() is not null and not (is_staff() and (can('orders', 'edit') or can('finance', 'approve') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;

  select * into p from pools where id = p_pool_id for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'open' then
    raise exception 'INVALID_TRANSITION: pool % is %', p.code, p.status;
  end if;

  -- 1. Refund every paid pool_pledge deposit from escrow:pools → customer wallet (skip pledges funded via escrow_holds)
  for pl in select * from pool_pledges where pool_id = p_pool_id and status in ('paid', 'pending') for update loop
    if pl.status = 'paid' and pl.deposit_minor > 0 and pl.paid_at is not null
       and not exists (select 1 from public.escrow_holds eh where eh.target_type = 'pool_pledge' and eh.target_id = pl.id) then
      perform pool_refund_deposit(pl, 'Pool failed · automatic full refund · ' || p.code, 'poolfail-pledge:' || pl.id::text);
      v_refunded_pledges := v_refunded_pledges + 1;
    end if;
    update pool_pledges set status = 'withdrawn', withdrawn_at = now(), updated_at = now() where id = pl.id;
  end loop;

  -- 2. Refund every open Payment protection hold linked to this pool or its pledges back to the customer's wallet
  for h in
    select * from escrow_holds
     where (pool_id = p_pool_id or (target_type = 'pool_pledge' and target_id in (select id from pool_pledges where pool_id = p_pool_id)))
       and status in ('held', 'partially_released', 'disputed')
       for update
  loop
    if (h.amount_cents - h.released_cents - h.refunded_cents) > 0 then
      perform execute_escrow_action_internal(
        h.id, 'refund', h.amount_cents - h.released_cents - h.refunded_cents,
        'Pool ' || p.code || ' failed: ' || coalesce(p_reason, 'Automatic full refund to wallet'),
        auth.uid(), 'wallet'
      );
      v_refunded_holds := v_refunded_holds + 1;
    end if;
  end loop;

  update pools set status = 'cancelled', closed_at = now(), updated_at = now() where id = p_pool_id;
  perform pool_log(p_pool_id, 'cancelled', 'Pool closed — deposits refunded', p_reason, 0);
  perform write_audit('pool.failed_auto_refunded', 'pools', p_pool_id::text, jsonb_build_object('refunded_pledges', v_refunded_pledges, 'refunded_holds', v_refunded_holds, 'reason', p_reason));

  return jsonb_build_object('pool_id', p_pool_id, 'status', 'cancelled', 'refunded_pledges', v_refunded_pledges, 'refunded_holds', v_refunded_holds);
end $function$;
revoke all on function public.fail_pool_and_refund_all(uuid, text) from public, anon;
grant execute on function public.fail_pool_and_refund_all(uuid, text) to authenticated, service_role;

create or replace function public.job_pools()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v uuid;
  s int := 0;
  e int := 0;
  d int := 0;
  r int := 0;
  err_cnt int := 0;
  pl record;
  v_err text;
  v_state text;
  v_code text;
begin
  for v in select id from pools where status = 'open' and filled_qty >= target_qty loop
    perform set_config('app.trace_id', coalesce((select trace_id from pool_pledges where pool_id = v and trace_id is not null order by joined_at desc limit 1),
                                                (select trace_id from pools where id = v), ''), true);
    begin
      perform settle_pool(v);
      s := s + 1;
    exception when others then
      v_err := sqlerrm;
      v_state := sqlstate;
      err_cnt := err_cnt + 1;
      select code into v_code from public.pools where id = v;
      perform public.write_audit('pool.settle_failed', 'pools', v::text, jsonb_build_object('pool', v_code, 'error', v_err, 'sqlstate', v_state));
      perform public.staff_notify(
        null, 'operations', 'pool.settle_failed',
        'Pool settlement failed',
        coalesce(v_code, v::text) || ' · ' || v_err,
        '/admin/pools', 'pool', v::text,
        'pool-settle-err:' || v::text || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD-HH24')
      );
    end;
  end loop;
  for v in select id from pools where status = 'open' and deadline_at <= now() loop
    perform set_config('app.trace_id', coalesce((select trace_id from pools where id = v), ''), true);
    begin
      perform expire_pool(v);
      e := e + 1;
    exception when others then
      v_err := sqlerrm;
      v_state := sqlstate;
      err_cnt := err_cnt + 1;
      select code into v_code from public.pools where id = v;
      perform public.write_audit('pool.expire_failed', 'pools', v::text, jsonb_build_object('pool', v_code, 'error', v_err, 'sqlstate', v_state));
      perform public.staff_notify(
        null, 'operations', 'pool.expire_failed',
        'Pool expiry failed',
        coalesce(v_code, v::text) || ' · ' || v_err,
        '/admin/pools', 'pool', v::text,
        'pool-expire-err:' || v::text || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD-HH24')
      );
    end;
  end loop;
  for pl in select pp.id, pp.trace_id, pp.pool_id from pool_pledges pp join pools p on p.id = pp.pool_id
            where pp.status = 'paid' and p.status = 'locked' and p.balance_due_at <= now() loop
    perform set_config('app.trace_id', coalesce(pl.trace_id, ''), true);
    begin
      perform default_pledge(pl.id);
      d := d + 1;
    exception when others then
      v_err := sqlerrm;
      v_state := sqlstate;
      err_cnt := err_cnt + 1;
      perform public.write_audit('pool.default_failed', 'pool_pledges', pl.id::text, jsonb_build_object('pool_id', pl.pool_id, 'error', v_err, 'sqlstate', v_state));
      perform public.staff_notify(
        null, 'operations', 'pool.default_failed',
        'Pool pledge default failed',
        pl.id::text || ' · ' || v_err,
        '/admin/pools', 'pool_pledge', pl.id::text,
        'pool-default-err:' || pl.id::text || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD-HH24')
      );
    end;
  end loop;
  -- balance reminders at T+24h and T+36h after fill
  for pl in select pp.id, pp.org_id, pp.reminders_sent, pp.trace_id, p.id pool_id, p.code, p.filled_at from pool_pledges pp join pools p on p.id = pp.pool_id
            where pp.status = 'paid' and p.status = 'locked'
              and ((pp.reminders_sent = 0 and p.filled_at <= now() - interval '24 hours') or (pp.reminders_sent = 1 and p.filled_at <= now() - interval '36 hours')) loop
    perform set_config('app.trace_id', coalesce(pl.trace_id, ''), true);
    update pool_pledges set reminders_sent = reminders_sent + 1 where id = pl.id;
    perform emit_event('pool.balance_reminder', 'pool', pl.pool_id, jsonb_build_object('org_id', pl.org_id, 'pledge_id', pl.id, 'reminder', pl.reminders_sent + 1));
    r := r + 1;
  end loop;
  perform set_config('app.trace_id', '', true);
  return jsonb_build_object('settled', s, 'expired', e, 'defaulted', d, 'reminders', r, 'errors', err_cnt);
end $function$;
revoke all on function public.job_pools() from public, anon, authenticated;
grant execute on function public.job_pools() to service_role;

create or replace function public.create_payment_checkout(
  p_org uuid,
  p_service text,
  p_payment_option text,
  p_target_type text,
  p_target_id uuid,
  p_base_amount_cents bigint,
  p_currency text default 'USD'::text,
  p_method_kind text default 'card'::text,
  p_preferred_provider text default null::text,
  p_save_payment_method boolean default false,
  p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'chk:' || p_payment_option || ':' || p_target_type || ':' || p_target_id::text);
  v_existing public.payment_checkouts;
  m public.payment_option_settings;
  prov public.payment_provider_settings;
  v_ord public.orders;
  v_so public.store_orders;
  v_doc public.documents;
  v_pledge public.pool_pledges;
  v_pool public.pools;
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_surcharge bigint := 0;
  v_fee bigint := 0;
  v_total bigint;
  v_div uuid;
  v_entity uuid;
  v_sub bigint;
  v_vat_rate_bp int := 0;
  v_vat bigint := 0;
  v_vat_label text := null;
  v_vat_rec record;
  v_id uuid;
begin
  if p_org is null then raise exception 'NO_ORG'; end if;
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  if p_payment_option not in ('pay_now', 'payment_protection') then
    raise exception 'INVALID_PAYMENT_OPTION';
  end if;
  if p_base_amount_cents is null or p_base_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;

  select * into v_existing from public.payment_checkouts where idempotency_key = v_key;
  if v_existing.id is not null then
    return jsonb_build_object(
      'checkout_id', v_existing.id, 'order_id', v_existing.order_id, 'store_order_id', v_existing.store_order_id,
      'provider', v_existing.provider, 'provider_session_id', v_existing.provider_session_id,
      'base_amount_cents', v_existing.base_amount_cents,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'vat_label', v_existing.vat_label,
      'surcharge_cents', v_existing.surcharge_cents, 'total_amount_cents', v_existing.total_amount_cents,
      'currency', v_existing.currency, 'status', v_existing.status, 'repeated', true
    );
  end if;

  select * into m from public.payment_option_settings where service = p_service and option = p_payment_option;
  if m.service is null or not m.enabled then
    raise exception 'OPTION_DISABLED: % is not enabled for %', p_payment_option, p_service;
  end if;
  if p_base_amount_cents < m.min_amount_cents or (m.max_amount_cents is not null and p_base_amount_cents > m.max_amount_cents) then
    raise exception 'AMOUNT_OUT_OF_RANGE';
  end if;

  v_div := payment_division_for_service(p_service);
  v_sub := p_base_amount_cents;
  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id for update;
    if v_ord.id is null or v_ord.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    if v_ord.status = 'cancelled' then raise exception 'ORDER_CANCELLED'; end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_ord.currency) then
      raise exception 'CURRENCY_MISMATCH: order expects %, got %', v_ord.currency, p_currency;
    end if;
    if coalesce(v_ord.paid_cents, 0) >= v_ord.total_cents then
      raise exception 'ORDER_ALREADY_PAID';
    end if;
    if coalesce(v_ord.paid_cents, 0) + p_base_amount_cents > v_ord.total_cents then
      raise exception 'INVALID_AMOUNT: remaining order balance is % cents, got % cents',
        greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.paid_cents, 0)), p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.order_id = v_ord.id or (eh.target_type = 'order' and eh.target_id = v_ord.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
    v_entity := (select legal_entity_id from public.proforma_invoices where order_id = v_ord.id order by issued_at desc limit 1);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_ord.vat_rate_bp, 0);
    v_vat_label := v_ord.vat_label;
  elsif p_target_type = 'proforma' then
    select * into v_doc from public.documents where id = p_target_id for update;
    if v_doc.id is null or v_doc.org_id <> p_org or v_doc.doc_type <> 'proforma_invoice' then
      raise exception 'DOCUMENT_NOT_FOUND';
    end if;
    if coalesce(v_doc.status, '') in ('void', 'cancelled') then
      raise exception 'PROFORMA_CANCELLED';
    end if;
    if coalesce(v_doc.status, '') in ('invoiced', 'paid')
       or coalesce(v_doc.paid_cents, 0) >= coalesce(v_doc.amount_cents, 0) then
      raise exception 'PROFORMA_ALREADY_PAID';
    end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_doc.currency) then
      raise exception 'CURRENCY_MISMATCH: proforma expects %, got %', v_doc.currency, p_currency;
    end if;
    if coalesce(v_doc.paid_cents, 0) + p_base_amount_cents > coalesce(v_doc.amount_cents, 0) then
      raise exception 'INVALID_AMOUNT: remaining proforma balance is % cents, got % cents',
        greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.paid_cents, 0)), p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.document_id = v_doc.id or (eh.target_type = 'proforma' and eh.target_id = v_doc.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_order_id := v_doc.order_id;
    v_div := coalesce(v_doc.division_id, v_div);
    v_entity := v_doc.legal_entity_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_doc.subtotal_cents, greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.vat_cents, 0))), coalesce(v_doc.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_doc.vat_rate_bp, 0);
    v_vat_label := v_doc.vat_label;
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER_WALLET_ONLY: Sample orders pay directly from your wallet'; end if;
    if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state; end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_base_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.store_order_id = v_so.id or (eh.target_type = 'dropship_order' and eh.target_id = v_so.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
    v_sub := coalesce(v_so.subtotal_cents, greatest(0::bigint, coalesce(v_so.total_cents, p_base_amount_cents) - coalesce(v_so.vat_cents, 0)));
    v_vat := coalesce(v_so.vat_cents, 0);
    v_vat_rate_bp := coalesce(v_so.vat_rate_bp, 0);
    v_vat_label := v_so.vat_label;
  elsif p_target_type = 'pool_pledge' then
    if p_service <> 'pools' then raise exception 'INVALID_SERVICE_TARGET'; end if;
    select * into v_pledge from public.pool_pledges where id = p_target_id for update;
    if v_pledge.id is null or v_pledge.org_id <> p_org then raise exception 'PLEDGE_NOT_FOUND'; end if;
    if v_pledge.status <> 'pending' then
      raise exception 'PLEDGE_NOT_PENDING: pledge is %', v_pledge.status;
    end if;
    select * into v_pool from public.pools where id = v_pledge.pool_id for update;
    if v_pool.id is null or v_pool.status <> 'open' then
      raise exception 'POOL_NOT_OPEN: %', coalesce(v_pool.status::text, 'missing');
    end if;
    if v_pool.deadline_at <= now() then
      raise exception 'POOL_DEADLINE_PASSED';
    end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_pledge.currency) then
      raise exception 'CURRENCY_MISMATCH: pool pledge expects %, got %', v_pledge.currency, p_currency;
    end if;
    if v_pledge.deposit_minor is null or v_pledge.deposit_minor <= 0 then
      raise exception 'INVALID_AMOUNT';
    end if;
    if p_base_amount_cents is distinct from v_pledge.deposit_minor then
      raise exception 'AMOUNT_MISMATCH: pool pledge expects % cents, got % cents', v_pledge.deposit_minor, p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where eh.target_type = 'pool_pledge' and eh.target_id = v_pledge.id
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_div := coalesce(v_pledge.division_id, division_id_of('POOL'));
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay or top up for Dropshipping');
  end if;

  select * into prov
    from public.payment_provider_settings
   where enabled
     and (p_method_kind = any(methods) or 'card' = any(methods))
     and (provider <> 'mock' or exists (select 1 from public.site_settings where key = 'app_environment' and (value #>> '{}') = 'staging'))
   order by (provider = p_preferred_provider) desc, priority asc
   limit 1;

  if prov.provider is null then
    raise exception 'NO_PAYMENT_PROVIDER_ENABLED: no online payment provider is currently switched on';
  end if;

  if p_target_type in ('order', 'proforma', 'dropship_order', 'pool_pledge') then
    select * into v_existing
      from public.payment_checkouts
     where org_id = p_org
       and service = p_service
       and payment_option = p_payment_option
       and target_type = p_target_type
       and target_id = p_target_id
       and base_amount_cents = p_base_amount_cents
       and btrim(currency) = upper(coalesce(p_currency, 'USD'))
       and method_kind = coalesce(p_method_kind, 'card')
       and save_payment_method = coalesce(p_save_payment_method, false)
       and provider = prov.provider
       and status = 'pending'
       and expires_at > now()
     order by created_at desc
     limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'checkout_id', v_existing.id, 'order_id', v_existing.order_id, 'store_order_id', v_existing.store_order_id,
        'provider', v_existing.provider, 'provider_session_id', v_existing.provider_session_id,
        'base_amount_cents', v_existing.base_amount_cents,
        'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'vat_label', v_existing.vat_label,
        'surcharge_cents', v_existing.surcharge_cents, 'total_amount_cents', v_existing.total_amount_cents,
        'currency', v_existing.currency, 'status', v_existing.status, 'repeated', true
      );
    end if;
  end if;

  v_entity := coalesce(v_entity, prov.legal_entity_id, current_legal_entity_id(now()));

  if p_target_type = 'saas_subscription' then
    select * into v_vat_rec from public.compute_uae_vat(v_entity, p_org, p_base_amount_cents);
    if v_vat_rec.vat_rate_bp > 0 then
      select sp.price_cents into v_sub
        from public.saas_subscriptions sub join public.saas_plans sp on sp.code = sub.plan_code
       where sub.id = p_target_id;
      if v_sub is not null and v_sub <= p_base_amount_cents then
        v_vat := p_base_amount_cents - v_sub;
      else
        select s.subtotal_part, s.vat_part into v_sub, v_vat from public.split_vat_inclusive(p_base_amount_cents, round(p_base_amount_cents::numeric / 1.05)::bigint, p_base_amount_cents - round(p_base_amount_cents::numeric / 1.05)::bigint) s;
      end if;
      v_vat_rate_bp := v_vat_rec.vat_rate_bp;
      v_vat_label := v_vat_rec.vat_label;
    else
      v_vat_label := v_vat_rec.vat_label;
    end if;
  end if;

  v_fee := round((p_base_amount_cents * prov.fee_bp) / 10000.0)::bigint + prov.fee_fixed_cents;
  if prov.fee_mode = 'surcharge' then v_surcharge := v_fee; else v_surcharge := 0; end if;
  v_total := p_base_amount_cents + v_surcharge;

  insert into public.payment_checkouts (
    org_id, division_id, legal_entity_id, service, payment_option, target_type, target_id,
    order_id, store_order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label,
    base_amount_cents, surcharge_cents, provider_fee_cents, total_amount_cents, currency,
    provider, method_kind, save_payment_method, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, v_entity, p_service, p_payment_option, p_target_type, p_target_id,
    v_order_id, v_store_order_id,
    v_sub, v_vat_rate_bp, v_vat, v_vat_label,
    p_base_amount_cents, v_surcharge, v_fee, v_total, upper(coalesce(p_currency, 'USD'))::char(3),
    prov.provider, coalesce(p_method_kind, 'card'), coalesce(p_save_payment_method, false), 'pending', v_key, auth.uid()
  )
  returning id into v_id;

  update public.payment_checkouts set provider_session_id = prov.provider || '_sess_' || replace(v_id::text, '-', '') where id = v_id;

  return jsonb_build_object(
    'checkout_id', v_id, 'order_id', v_order_id, 'store_order_id', v_store_order_id,
    'provider', prov.provider, 'provider_session_id', prov.provider || '_sess_' || replace(v_id::text, '-', ''),
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'vat_label', v_vat_label,
    'base_amount_cents', p_base_amount_cents, 'surcharge_cents', v_surcharge, 'total_amount_cents', v_total,
    'currency', upper(coalesce(p_currency, 'USD')), 'status', 'pending', 'repeated', false
  );
end $function$;
revoke all on function public.create_payment_checkout(uuid, text, text, text, uuid, bigint, text, text, text, boolean, text) from public, anon;
grant execute on function public.create_payment_checkout(uuid, text, text, text, uuid, bigint, text, text, text, boolean, text) to authenticated, service_role;

create or replace function public.confirm_aggregator_webhook(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_checkout_id uuid,
  p_amount_cents bigint,
  p_currency text,
  p_provider_payment_id text default null::text,
  p_provider_customer_id text default null::text,
  p_provider_payment_method_id text default null::text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing public.payment_webhook_events;
  chk public.payment_checkouts;
  v_j uuid;
  v_hold_id uuid;
  v_pay_id uuid;
  v_pledge public.pool_pledges;
  v_pool public.pools;
  v_ord public.orders;
  v_so public.store_orders;
  v_pf public.documents;
  v_route_to_wallet boolean := false;
  v_wallet_reason text := null;
  v_expected_cents bigint := 0;
  v_wallet_div uuid;
  v_rows int;
begin
  if btrim(coalesce(p_event_id, '')) = '' then raise exception 'EVENT_ID_REQUIRED'; end if;

  select * into v_existing from public.payment_webhook_events where provider = p_provider and event_id = p_event_id;
  if v_existing.id is not null then
    return jsonb_build_object('webhook_event_id', v_existing.id, 'checkout_id', v_existing.checkout_id, 'journal_id', v_existing.journal_id, 'repeated', true);
  end if;

  select * into chk from public.payment_checkouts where id = p_checkout_id for update;
  if chk.id is null then raise exception 'CHECKOUT_NOT_FOUND'; end if;

  if p_amount_cents is distinct from chk.total_amount_cents then
    raise exception 'WEBHOOK_AMOUNT_MISMATCH: checkout expects % cents, webhook reported % cents', chk.total_amount_cents, p_amount_cents;
  end if;
  if upper(btrim(coalesce(p_currency, ''))) is distinct from btrim(chk.currency) then
    raise exception 'WEBHOOK_CURRENCY_MISMATCH: checkout expects %, webhook reported %', chk.currency, p_currency;
  end if;

  if chk.status = 'paid' then
    insert into public.payment_webhook_events (provider, event_id, event_type, checkout_id, amount_cents, currency, journal_id, payload)
    values (p_provider, p_event_id, p_event_type, chk.id, p_amount_cents, chk.currency, chk.journal_id, coalesce(p_payload, '{}'::jsonb));
    return jsonb_build_object('checkout_id', chk.id, 'journal_id', chk.journal_id, 'hold_id', chk.hold_id, 'repeated', true);
  end if;

  if chk.save_payment_method and nullif(btrim(coalesce(p_provider_customer_id, '')), '') is not null
     and nullif(btrim(coalesce(p_provider_payment_method_id, '')), '') is not null then
    insert into public.customer_payment_methods (
      org_id, provider, provider_customer_id, provider_payment_method_id,
      method_kind, label, consented_for_recurring, consented_at, is_default
    )
    values (chk.org_id, p_provider, btrim(p_provider_customer_id), btrim(p_provider_payment_method_id), chk.method_kind, initcap(p_provider) || ' ' || chk.method_kind, true, now(), true)
    on conflict (org_id, provider, provider_payment_method_id) do update
      set consented_for_recurring = true, consented_at = now(), is_default = true;
  end if;

  v_wallet_div := coalesce(chk.division_id, division_id_of('SRC'));

  -- Pre-settlement target lock & overpayment / late-pledge guard
  if chk.target_type = 'pool_pledge' then
    select * into v_pledge from public.pool_pledges where id = chk.target_id for update;
    if v_pledge.id is not null then
      select * into v_pool from public.pools where id = v_pledge.pool_id for update;
      v_wallet_div := coalesce(v_pledge.division_id, division_id_of('POOL'));
    else
      v_wallet_div := division_id_of('POOL');
    end if;
    if v_pledge.id is null or v_pledge.org_id <> chk.org_id then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := 'Pool pledge no longer exists for this company';
    elsif v_pledge.status <> 'pending' then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Pool pledge %s is %s (cannot mark paid)', v_pledge.id, v_pledge.status);
    elsif v_pool.id is null or v_pool.status <> 'open' then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Pool %s is %s (not open)', coalesce(v_pool.code, v_pledge.pool_id::text), coalesce(v_pool.status::text, 'missing'));
    elsif chk.base_amount_cents is distinct from v_pledge.deposit_minor or btrim(chk.currency) is distinct from btrim(v_pledge.currency) then
      v_route_to_wallet := true;
      v_expected_cents := coalesce(v_pledge.deposit_minor, 0);
      v_wallet_reason := format('Checkout amount %s %s does not match pledge deposit %s %s', chk.base_amount_cents, btrim(chk.currency), v_pledge.deposit_minor, btrim(v_pledge.currency));
    elsif chk.payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where eh.target_type = 'pool_pledge' and eh.target_id = v_pledge.id
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Payment protection hold already exists for pledge %s', v_pledge.id);
    end if;
  elsif chk.target_type = 'order' then
    select * into v_ord from public.orders where id = coalesce(chk.order_id, chk.target_id) for update;
    if v_ord.id is null then raise exception 'ORDER_NOT_FOUND'; end if;
    v_wallet_div := coalesce(v_ord.division_id, chk.division_id);
    if v_ord.status = 'cancelled' then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Order %s is cancelled', coalesce(v_ord.code, v_ord.id::text));
    elsif coalesce(v_ord.paid_cents, 0) + chk.base_amount_cents > v_ord.total_cents then
      v_route_to_wallet := true;
      v_expected_cents := greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.paid_cents, 0));
      v_wallet_reason := format('Order %s overpayment (%s paid + %s incoming > %s total)', coalesce(v_ord.code, v_ord.id::text), v_ord.paid_cents, chk.base_amount_cents, v_ord.total_cents);
    elsif chk.payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.order_id = v_ord.id or (eh.target_type = 'order' and eh.target_id = v_ord.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Order %s already has a Payment protection hold', coalesce(v_ord.code, v_ord.id::text));
    end if;
  elsif chk.target_type = 'proforma' then
    select * into v_pf from public.documents where id = chk.target_id for update;
    if v_pf.id is null then raise exception 'DOCUMENT_NOT_FOUND'; end if;
    v_wallet_div := coalesce(v_pf.division_id, chk.division_id);
    if coalesce(v_pf.status, '') in ('invoiced', 'paid', 'void', 'cancelled') then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Proforma %s is already %s', v_pf.number, v_pf.status);
    elsif coalesce(v_pf.paid_cents, 0) + chk.base_amount_cents > coalesce(v_pf.amount_cents, 0) then
      v_route_to_wallet := true;
      v_expected_cents := greatest(0::bigint, coalesce(v_pf.amount_cents, 0) - coalesce(v_pf.paid_cents, 0));
      v_wallet_reason := format('Proforma %s overpayment (%s paid + %s incoming > %s total)', v_pf.number, coalesce(v_pf.paid_cents, 0), chk.base_amount_cents, coalesce(v_pf.amount_cents, 0));
    elsif chk.payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.document_id = v_pf.id or (eh.target_type = 'proforma' and eh.target_id = v_pf.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Proforma %s already has a Payment protection hold', v_pf.number);
    elsif chk.payment_option = 'pay_now'
      and coalesce(v_pf.paid_cents, 0) + chk.base_amount_cents >= coalesce(v_pf.amount_cents, 0)
      and exists (
        select 1 from public.documents inv
         where inv.from_proforma_id = v_pf.id
           and inv.doc_type = 'commercial_invoice'
           and coalesce(inv.status, '') not in ('void', 'cancelled')
      ) then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Proforma %s already has an issued commercial invoice', v_pf.number);
    end if;
  elsif chk.target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = coalesce(chk.store_order_id, chk.target_id) for update;
    if v_so.id is null or v_so.org_id <> chk.org_id then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    v_wallet_div := division_id_of('DS');
    if v_so.cancelled_at is not null then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Dropship order %s is cancelled', v_so.order_number);
    elsif v_so.payment_state <> 'unpaid' then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Dropship order %s is already %s', v_so.order_number, v_so.payment_state);
    elsif chk.payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.store_order_id = v_so.id or (eh.target_type = 'dropship_order' and eh.target_id = v_so.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      v_route_to_wallet := true;
      v_expected_cents := 0;
      v_wallet_reason := format('Dropship order %s already has a Payment protection hold', v_so.order_number);
    end if;
  end if;

  if v_route_to_wallet then
    v_j := post_journal(
      'Payment credited to wallet (' || p_provider || ') · ' || v_wallet_reason,
      jsonb_build_array(
        jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
        jsonb_build_object('account', wallet_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id)
      ),
      case when chk.target_type = 'pool_pledge' then 'pooldep-late-wallet:' else 'chk-overpay-wallet:' end || chk.id::text,
      case when chk.target_type = 'pool_pledge' then 'pools' else 'wallet' end,
      'payment',
      chk.id
    );
    update public.journals set division_id = v_wallet_div where id = v_j;
    update public.ledger_entries set division_id = v_wallet_div where journal_id = v_j;

    if chk.surcharge_cents > 0 then
      perform post_journal(
        'Payment aggregator surcharge · ' || chk.id::text,
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.surcharge_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('service_fees', chk.currency), 'debit', 0, 'credit', chk.surcharge_cents)
        ),
        'chk-surcharge:' || chk.id::text, 'service_fees', 'payment', chk.id
      );
    end if;

    insert into public.payment_reconciliation_alerts (
      provider, provider_payment_id, checkout_id, kind, expected_cents, actual_cents, currency, detail
    )
    values (
      p_provider, coalesce(p_provider_payment_id, p_event_id), chk.id, 'amount_mismatch',
      v_expected_cents, chk.base_amount_cents, chk.currency, v_wallet_reason || ' · credited to customer wallet'
    );

    insert into public.notifications (org_id, division_id, service, title, body, link, dedupe_key)
    values (
      chk.org_id, v_wallet_div, chk.service,
      'Payment credited to your wallet',
      v_wallet_reason || '. We credited ' || ((chk.base_amount_cents / 100.0)::numeric(12,2)) || ' ' || btrim(chk.currency) || ' to your wallet.',
      '/account/wallet',
      'overpay-wallet:' || chk.id::text
    )
    on conflict (dedupe_key) do nothing;

    perform public.staff_notify(
      null, 'finance', 'payment.overpayment_wallet',
      'Duplicate or late online payment credited to wallet',
      v_wallet_reason,
      '/admin/finance/receivables', 'payment_checkout', chk.id::text,
      'overpay:' || chk.id::text
    );

    update public.payment_checkouts
       set status = 'paid', provider_payment_id = coalesce(p_provider_payment_id, p_event_id),
           journal_id = v_j, hold_id = null, paid_at = now(), updated_at = now()
     where id = chk.id;

    insert into public.payment_webhook_events (provider, event_id, event_type, checkout_id, amount_cents, currency, journal_id, payload)
    values (p_provider, p_event_id, p_event_type, chk.id, p_amount_cents, chk.currency, v_j, coalesce(p_payload, '{}'::jsonb));

    insert into public.payment_settlements (provider, provider_payment_id, checkout_id, gross_amount_cents, fee_amount_cents, net_amount_cents, currency)
    values (p_provider, coalesce(p_provider_payment_id, p_event_id), chk.id, chk.total_amount_cents, chk.provider_fee_cents, chk.total_amount_cents - chk.provider_fee_cents, chk.currency)
    on conflict (provider, provider_payment_id) do nothing;

    perform write_audit('payment.webhook_overpayment_wallet', 'payment_checkouts', chk.id::text,
      jsonb_build_object('provider', p_provider, 'event_id', p_event_id, 'target_type', chk.target_type, 'target_id', chk.target_id,
                         'amount_cents', chk.base_amount_cents, 'expected_cents', v_expected_cents, 'reason', v_wallet_reason, 'journal_id', v_j));

    return jsonb_build_object('checkout_id', chk.id, 'journal_id', v_j, 'hold_id', null, 'status', 'paid', 'credited_to_wallet', true, 'reason', v_wallet_reason, 'repeated', false);
  end if;

  if chk.payment_option = 'payment_protection' then
    v_hold_id := create_escrow_hold_internal(
      chk.org_id, chk.division_id, chk.service, chk.target_type, chk.target_id,
      'aggregator', chk.base_amount_cents, chk.currency, 'chk-hold:' || chk.id::text, chk.id
    );
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold_id;

    if chk.surcharge_cents > 0 then
      perform post_journal(
        'Payment aggregator surcharge · ' || chk.id::text,
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.surcharge_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('service_fees', chk.currency), 'debit', 0, 'credit', chk.surcharge_cents)
        ),
        'chk-surcharge:' || chk.id::text, 'service_fees', 'payment', chk.id
      );
    end if;

    if chk.target_type = 'pool_pledge' then
      update public.pool_pledges
         set status = 'paid', paid_at = now(), updated_at = now()
       where id = chk.target_id and status = 'pending';
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then raise exception 'PLEDGE_NOT_PENDING'; end if;
      perform public.log_status('pool_pledge', chk.target_id, 'pending', 'paid');
    end if;
  else
    if chk.target_type = 'order' then
      declare
        v_pay_j uuid;
        v_new_paid bigint;
        v_new_st order_status;
        v_has_pi boolean;
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
      begin
        insert into public.payments (order_id, org_id, division_id, legal_entity_id, purpose, method, amount_cents, currency, status, reference, provider_event_id, confirmed_at)
        values (
          v_ord.id, chk.org_id, coalesce(v_ord.division_id, chk.division_id), chk.legal_entity_id,
          case when v_ord.paid_cents < v_ord.deposit_cents then 'deposit' else 'balance' end,
          p_provider, chk.base_amount_cents, chk.currency, 'confirmed',
          coalesce(p_provider_payment_id, p_event_id), p_provider || ':' || p_event_id, now()
        )
        returning id into v_pay_id;

        v_has_pi := exists (
          select 1
            from public.journals j
           where (j.ref_type = 'order' and j.ref_id = v_ord.id
                  and coalesce(j.idempotency_key, '') ~ '^(pi|poolpi|paylater-ar):')
              or (v_ord.pool_pledge_id is not null
                  and j.idempotency_key = 'poolpi:' || v_ord.pool_pledge_id::text)
        );
        if v_has_pi then
          v_entries := jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', receivable_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id::text)
          );
        else
          select s.subtotal_part, s.vat_part into v_sub, v_vat
            from public.split_vat_inclusive(chk.base_amount_cents, coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0)) s;
          v_entries := jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', revenue_account('orders', chk.currency), 'debit', 0, 'credit', v_sub)
          );
          if v_vat > 0 then
            v_entries := v_entries || jsonb_build_array(
              jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
            );
          end if;
        end if;
        v_pay_j := post_journal('Order payment (' || p_provider || ') · ' || coalesce(v_ord.code, v_ord.id::text), v_entries, 'pay:' || v_pay_id::text, 'orders', 'payment', v_pay_id);
        update public.journals set division_id = coalesce(v_ord.division_id, chk.division_id) where id = v_pay_j;
        update public.ledger_entries set division_id = coalesce(v_ord.division_id, chk.division_id) where journal_id = v_pay_j;
        v_j := v_pay_j;

        v_new_paid := v_ord.paid_cents + chk.base_amount_cents;
        v_new_st := v_ord.status;
        if v_ord.status in ('pi_issued', 'deposit_pending') and v_new_paid >= v_ord.deposit_cents then
          v_new_st := 'deposit_paid';
        elsif v_ord.status = 'balance_pending' and v_new_paid >= v_ord.total_cents then
          v_new_st := 'balance_paid';
        end if;
        update public.orders set paid_cents = v_new_paid, status = v_new_st, payment_option = 'pay_now', updated_at = now() where id = v_ord.id;
        insert into public.order_events (order_id, org_id, kind, title, body)
        values (v_ord.id, chk.org_id, 'payment', 'Paid via ' || initcap(p_provider), ((chk.base_amount_cents / 100.0)::numeric(12,2)) || ' ' || chk.currency);
      end;
    elsif chk.target_type = 'dropship_order' then
      declare
        v_pay_j uuid;
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
      begin
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(chk.base_amount_cents, coalesce(v_so.subtotal_cents, greatest(0::bigint, coalesce(v_so.total_cents, chk.base_amount_cents) - coalesce(v_so.vat_cents, 0))), coalesce(v_so.vat_cents, 0)) s;
        v_entries := jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('dropship', chk.currency), 'debit', 0, 'credit', v_sub)
        );
        if v_vat > 0 then
          v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
          );
        end if;
        v_pay_j := post_journal('Dropship order payment (' || p_provider || ') · ' || coalesce(v_so.order_number, v_so.id::text), v_entries, 'pay-ds-agg:' || chk.id::text, 'dropship', 'store_order', v_so.id);
        update public.journals set division_id = division_id_of('DS') where id = v_pay_j;
        update public.ledger_entries set division_id = division_id_of('DS') where journal_id = v_pay_j;
        v_j := v_pay_j;
        perform public.mark_store_order_paid(v_so.id, null, null);
      end;
    elsif chk.target_type = 'proforma' then
      declare
        v_pf_new_paid bigint;
        v_pf_st text;
        v_inv_id uuid;
        v_inv_no text;
      begin
        v_j := post_journal(
          'Proforma ' || v_pf.number || ' paid via ' || p_provider,
          jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', receivable_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id)
          ),
          'chk-pf:' || chk.id::text, coalesce(v_pf.data ->> 'stream', 'service_fees'), 'document', v_pf.id
        );
        update public.journals set division_id = v_pf.division_id where id = v_j;
        update public.ledger_entries set division_id = v_pf.division_id where journal_id = v_j;

        insert into public.document_payments (document_id, org_id, legal_entity_id, method, amount_cents, currency, reference, journal_id, idempotency_key)
        values (v_pf.id, chk.org_id, coalesce(v_pf.legal_entity_id, chk.legal_entity_id), 'bank_transfer', chk.base_amount_cents, chk.currency, coalesce(p_provider_payment_id, p_event_id), v_j, 'chk-pf:' || chk.id::text);

        v_pf_new_paid := coalesce(v_pf.paid_cents, 0) + chk.base_amount_cents;
        v_pf_st := case when v_pf_new_paid >= v_pf.amount_cents then 'invoiced' else 'part_paid' end;
        update public.documents set paid_cents = v_pf_new_paid, status = v_pf_st, payment_option = 'pay_now' where id = v_pf.id;

        if v_pf_st = 'invoiced' then
          v_inv_no := next_document_number('invoice', v_pf.division_id, now(), v_pf.legal_entity_id);
          insert into public.documents (
            org_id, division_id, legal_entity_id, doc_type, number, order_id,
            subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
            currency, status, payment_option, from_proforma_id, data
          )
          values (
            v_pf.org_id, v_pf.division_id, v_pf.legal_entity_id, 'commercial_invoice', v_inv_no, v_pf.order_id,
            coalesce(v_pf.subtotal_cents, greatest(0::bigint, coalesce(v_pf.amount_cents, 0) - coalesce(v_pf.vat_cents, 0))),
            coalesce(v_pf.vat_rate_bp, 0), coalesce(v_pf.vat_cents, 0), v_pf.vat_label,
            v_pf.amount_cents, v_pf_new_paid, v_pf.currency, 'paid', 'pay_now', v_pf.id,
            coalesce(v_pf.data, '{}'::jsonb) || jsonb_build_object('from_proforma', v_pf.number, 'paid_cents', v_pf_new_paid, 'balance_cents', 0)
          )
          returning id into v_inv_id;
          insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
          select v_inv_id, l.service, l.description, l.qty, l.unit_cents, l.amount_cents, l.ref_type, l.ref_id
            from public.invoice_lines l where l.document_id = v_pf.id order by l.created_at;
        end if;
      end;
    elsif chk.target_type = 'pool_pledge' then
      v_j := post_journal(
        'Group-buy deposit (' || p_provider || ') · ' || coalesce(v_pool.code, ''),
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', escrow_account(chk.currency), 'debit', 0, 'credit', chk.base_amount_cents)
        ),
        'pooldep-agg:' || chk.id::text, 'pools', 'pool_pledge', chk.target_id
      );
      update public.journals set division_id = division_id_of('POOL') where id = v_j;
      update public.ledger_entries set division_id = division_id_of('POOL') where journal_id = v_j;
      update public.pool_pledges
         set status = 'paid', paid_at = now(), updated_at = now()
       where id = chk.target_id and status = 'pending';
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then raise exception 'PLEDGE_NOT_PENDING'; end if;
      perform public.log_status('pool_pledge', chk.target_id, 'pending', 'paid');
    elsif chk.target_type = 'wallet_topup' then
      v_j := post_journal(
        'Wallet top-up (' || p_provider || ') · ' || coalesce(p_provider_payment_id, p_event_id),
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', wallet_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id)
        ),
        'topup-agg:' || chk.id::text, 'topup', 'wallet_topup', chk.id
      );
    else
      declare
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
        v_stream text := case chk.service when 'advertising' then 'ads' when 'saas' then 'service_fees' else chk.service end;
      begin
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(chk.base_amount_cents, coalesce(chk.subtotal_cents, greatest(0::bigint, chk.base_amount_cents - coalesce(chk.vat_cents, 0))), coalesce(chk.vat_cents, 0)) s;
        v_entries := jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account(v_stream, chk.currency), 'debit', 0, 'credit', v_sub)
        );
        if v_vat > 0 then
          v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
          );
        end if;
        v_j := post_journal(
          initcap(chk.service) || ' payment (' || p_provider || ') · ' || coalesce(p_provider_payment_id, p_event_id),
          v_entries, 'pay-agg:' || chk.id::text, v_stream, 'payment', chk.id
        );
        if chk.division_id is not null then
          update public.journals set division_id = chk.division_id where id = v_j;
          update public.ledger_entries set division_id = chk.division_id where journal_id = v_j;
        end if;

        if chk.target_type = 'saas_subscription' then
          declare
            v_sub_row public.saas_subscriptions;
            v_inv_no text := next_document_number('invoice', chk.division_id, now(), chk.legal_entity_id);
            v_inv_id uuid;
            v_plan_name text;
          begin
            select * into v_sub_row from public.saas_subscriptions where id = chk.target_id;
            select name into v_plan_name from public.saas_plans where code = v_sub_row.plan_code;
            insert into public.documents (
              org_id, division_id, legal_entity_id, doc_type, number,
              subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
              currency, status, payment_option, data
            )
            values (
              chk.org_id, chk.division_id, chk.legal_entity_id, 'commercial_invoice', v_inv_no,
              v_sub, coalesce(chk.vat_rate_bp, 0), v_vat, chk.vat_label, chk.base_amount_cents, chk.base_amount_cents, chk.currency, 'paid', 'pay_now',
              jsonb_build_object('service', 'saas', 'subscription_id', chk.target_id, 'plan_code', v_sub_row.plan_code, 'title', coalesce(v_plan_name, v_sub_row.plan_code))
                || public.uae_vat_json(chk.legal_entity_id, v_sub, coalesce(chk.vat_rate_bp, 0), v_vat, chk.vat_label)
            )
            returning id into v_inv_id;
            insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
            values (v_inv_id, 'saas', coalesce(v_plan_name, 'SaaS plan'), 1, v_sub, v_sub, 'saas_subscription', chk.target_id::text);
            if v_vat > 0 then
              insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
              values (v_inv_id, 'saas', coalesce(chk.vat_label, 'UAE VAT (5%)'), 1, v_vat, v_vat, 'vat', chk.target_id::text);
            end if;
            update public.saas_subscriptions set status = 'active', current_document_id = v_inv_id, updated_at = now() where id = chk.target_id;
          end;
        end if;
      end;
    end if;

    if chk.surcharge_cents > 0 then
      perform post_journal(
        'Payment aggregator surcharge · ' || chk.id::text,
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.surcharge_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('service_fees', chk.currency), 'debit', 0, 'credit', chk.surcharge_cents)
        ),
        'chk-surcharge:' || chk.id::text, 'service_fees', 'payment', chk.id
      );
    end if;
  end if;

  update public.payment_checkouts
     set status = 'paid', provider_payment_id = coalesce(p_provider_payment_id, p_event_id),
         journal_id = v_j, hold_id = v_hold_id, paid_at = now(), updated_at = now()
   where id = chk.id;

  insert into public.payment_webhook_events (provider, event_id, event_type, checkout_id, amount_cents, currency, journal_id, payload)
  values (p_provider, p_event_id, p_event_type, chk.id, p_amount_cents, chk.currency, v_j, coalesce(p_payload, '{}'::jsonb));

  insert into public.payment_settlements (provider, provider_payment_id, checkout_id, gross_amount_cents, fee_amount_cents, net_amount_cents, currency)
  values (p_provider, coalesce(p_provider_payment_id, p_event_id), chk.id, chk.total_amount_cents, chk.provider_fee_cents, chk.total_amount_cents - chk.provider_fee_cents, chk.currency)
  on conflict (provider, provider_payment_id) do nothing;

  perform write_audit('payment.webhook_confirmed', 'payment_checkouts', chk.id::text,
    jsonb_build_object('provider', p_provider, 'event_id', p_event_id, 'payment_option', chk.payment_option, 'target_type', chk.target_type,
                       'target_id', chk.target_id, 'order_id', chk.order_id, 'store_order_id', chk.store_order_id, 'amount_cents', chk.total_amount_cents, 'journal_id', v_j, 'hold_id', v_hold_id));

  return jsonb_build_object('checkout_id', chk.id, 'journal_id', v_j, 'hold_id', v_hold_id, 'status', 'paid', 'repeated', false);
end $function$;
revoke all on function public.confirm_aggregator_webhook(text, text, text, uuid, bigint, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_aggregator_webhook(text, text, text, uuid, bigint, text, text, text, text, jsonb) to service_role;
