-- 316 · Phase 0A · FIN-010
-- Card/aggregator-paid Dropship orders (`confirm_aggregator_webhook`, target_type = 'dropship_order')
-- must issue an OCT-DS- commercial_invoice + itemized invoice_lines and populate dropship_order_intake
-- (payment_option = 'aggregator', charged_cents, charged_at, charge_journal_id, invoice_id, legal_entity_id)
-- reusing the same invoice & charge-completion helpers as `ds_order_charge_core`, without posting a second
-- revenue journal.
-- Reversible: down/20261101000316_fin010_aggregator_dropship_invoice.down.sql restores exact prior bodies,
-- ACLs, and constraint without altering business data.
-- Does NOT modify any RLS policy.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Widen dropship_order_intake.payment_option CHECK to permit 'aggregator'
--    (ds_order_cancel_core in 314 already handles payment_option = 'aggregator').
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.dropship_order_intake
  drop constraint if exists dropship_order_intake_payment_option_check;
alter table public.dropship_order_intake
  add constraint dropship_order_intake_payment_option_check
  check (payment_option is null or payment_option in ('wallet', 'protection', 'pay_later', 'aggregator'));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Extract shared internal helpers (service_role only, Migration 278 ACLs):
--    - ds_issue_store_order_invoice: idempotent OCT-DS- commercial_invoice + invoice_lines
--    - ds_finalize_store_order_charge: upserts dropship_order_intake + order timeline events
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ds_issue_store_order_invoice(
  p_so uuid,
  p_option text,
  p_amount_cents bigint,
  p_paid_cents bigint,
  p_entity uuid DEFAULT NULL::uuid,
  p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_net_days integer DEFAULT NULL::integer,
  p_currency text DEFAULT 'USD'::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  v_div uuid := public.division_id_of('DS');
  v_entity uuid;
  v_cur char(3);
  v_amt bigint;
  v_sub bigint;
  v_vat bigint;
  v_vat_rate_bp int;
  v_vat_label text;
  v_paid bigint;
  v_inv_status text;
  v_doc_pay_opt text;
  v_inv_id uuid;
  v_inv_no text;
  v_items text;
  v_units int;
begin
  if p_option not in ('wallet', 'pay_later', 'aggregator') then
    raise exception 'INVALID_INPUT: Unsupported Dropship invoice option %', p_option;
  end if;

  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then
    raise exception 'NOT_FOUND: This order was not found.';
  end if;

  v_entity := coalesce(p_entity, public.current_legal_entity_id(now()));
  v_cur := upper(coalesce(nullif(btrim(p_currency), ''), 'USD'))::char(3);
  v_amt := coalesce(p_amount_cents, so.total_cents);

  select * into x from public.dropship_order_intake where store_order_id = so.id for update;

  -- Idempotency: reuse active primary OCT-DS commercial invoice if already issued for this store order.
  if x.invoice_id is not null then
    select d.id, d.number into v_inv_id, v_inv_no
      from public.documents d
     where d.id = x.invoice_id
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled');
  end if;

  if v_inv_id is null then
    select d.id, d.number into v_inv_id, v_inv_no
      from public.documents d
     where d.org_id = so.org_id
       and d.division_id = v_div
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and d.data ->> 'store_order_id' = so.id::text
       and coalesce(d.data ->> 'kind', '') <> 'reweigh'
     order by d.created_at asc, d.id asc
     limit 1;
  end if;

  if v_inv_id is not null then
    return jsonb_build_object(
      'invoice_id', v_inv_id,
      'invoice_number', v_inv_no,
      'legal_entity_id', v_entity,
      'repeated', true
    );
  end if;

  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(
      v_amt,
      coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, v_amt) - coalesce(so.vat_cents, 0))),
      coalesce(so.vat_cents, 0)
    ) s;
  v_vat_rate_bp := coalesce(so.vat_rate_bp, 0);
  v_vat_label := so.vat_label;
  v_paid := greatest(0::bigint, least(v_amt, coalesce(p_paid_cents, 0)));
  v_inv_status := case when v_paid >= v_amt then 'paid' when v_paid > 0 then 'part_paid' else 'awaiting_payment' end;
  v_doc_pay_opt := case when p_option = 'pay_later' then 'pay_later' else 'pay_now' end;

  select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
         coalesce(sum(i.qty), 0)::int
    into v_items, v_units
    from public.store_order_items i where i.store_order_id = so.id;

  v_inv_no := public.next_document_number('invoice', v_div, now(), v_entity);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status,
    payment_option, due_at, credit_terms_days, data
  )
  values (
    so.org_id, v_div, v_entity, 'commercial_invoice', v_inv_no,
    v_sub, v_vat_rate_bp, v_vat, v_vat_label, v_amt, v_paid, v_cur, v_inv_status,
    v_doc_pay_opt, p_due_at, p_net_days,
    jsonb_build_object(
      'service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number,
      'external_order_name', so.external_order_name, 'title', 'Dropship order ' || so.order_number,
      'payment_option', p_option,
      'product_cents', so.product_cents, 'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents,
      'incoterm', so.incoterm, 'destination_country', so.destination_country,
      'shipping_method', so.shipping_method, 'billed_weight_g', so.billed_weight_g,
      'buyer_currency', so.buyer_currency, 'fx_rate_to_usd', so.fx_rate_to_usd, 'net_days', p_net_days, 'due_at', p_due_at
    ) || public.uae_vat_json(v_entity, v_sub, v_vat_rate_bp, v_vat, v_vat_label)
  )
  returning id into v_inv_id;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_inv_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
    from (values
      (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
      (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
      (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
      (5, coalesce(v_vat_label, 'UAE VAT (5%)'), case when v_vat > 0 then v_vat end)
    ) as l(n, d, c)
   where l.c is not null
   order by l.n;

  return jsonb_build_object(
    'invoice_id', v_inv_id,
    'invoice_number', v_inv_no,
    'legal_entity_id', v_entity,
    'repeated', false
  );
end $function$;
revoke all on function public.ds_issue_store_order_invoice(uuid, text, bigint, bigint, uuid, timestamp with time zone, integer, text) from public, anon, authenticated;
grant execute on function public.ds_issue_store_order_invoice(uuid, text, bigint, bigint, uuid, timestamp with time zone, integer, text) to service_role;

CREATE OR REPLACE FUNCTION public.ds_finalize_store_order_charge(
  p_so uuid,
  p_option text,
  p_charged_cents bigint,
  p_journal_id uuid,
  p_invoice_id uuid,
  p_invoice_number text,
  p_entity uuid,
  p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  v_entity uuid := coalesce(p_entity, public.current_legal_entity_id(now()));
  v_hold_code text;
  v_hold_msg text;
  v_ev_title text;
  v_ev_body text;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then
    raise exception 'NOT_FOUND: This order was not found.';
  end if;

  if so.hold_reason = 'stock_shortage' then
    v_hold_code := 'stock_shortage';
    v_hold_msg := 'Paid. Waiting for stock before packing.';
  end if;

  insert into public.dropship_order_intake (
    store_order_id, org_id, channel, payment_due_at, test_order,
    payment_option, charged_cents, charged_at, charge_journal_id, invoice_id, legal_entity_id,
    last_charge_error, hold_code, hold_message
  )
  values (
    so.id, so.org_id, so.channel, so.created_at + make_interval(days => public.ds_order_expiry_days()), coalesce(so.is_test, false),
    p_option, p_charged_cents, now(), p_journal_id, p_invoice_id, v_entity,
    null, v_hold_code, v_hold_msg
  )
  on conflict (store_order_id) do update
    set payment_option = coalesce(public.dropship_order_intake.payment_option, excluded.payment_option),
        charged_cents = coalesce(public.dropship_order_intake.charged_cents, excluded.charged_cents),
        charged_at = coalesce(public.dropship_order_intake.charged_at, excluded.charged_at),
        charge_journal_id = coalesce(public.dropship_order_intake.charge_journal_id, excluded.charge_journal_id),
        invoice_id = coalesce(public.dropship_order_intake.invoice_id, excluded.invoice_id),
        legal_entity_id = coalesce(public.dropship_order_intake.legal_entity_id, excluded.legal_entity_id),
        last_charge_error = null,
        hold_code = case when excluded.hold_code is not null then excluded.hold_code
                         when public.dropship_order_intake.hold_code in ('high_risk', 'delivery_choice', 'stock_shortage') then null
                         else public.dropship_order_intake.hold_code end,
        hold_message = case when excluded.hold_code is not null then excluded.hold_message
                            when public.dropship_order_intake.hold_code in ('high_risk', 'delivery_choice', 'stock_shortage') then null
                            else public.dropship_order_intake.hold_message end,
        updated_at = now();

  if not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'charged') then
    v_ev_title := case p_option
      when 'wallet' then 'Paid from your wallet'
      when 'aggregator' then 'Paid online'
      when 'protection' then 'Paid with payment protection'
      else 'Pay later'
    end;
    v_ev_body := case p_option
      when 'wallet' then format('%s charged. Invoice %s.', public.ds_order_usd(p_charged_cents), p_invoice_number)
      when 'aggregator' then format('%s charged. Invoice %s.', public.ds_order_usd(p_charged_cents), p_invoice_number)
      when 'protection' then format('%s held until 7 days after delivery, then released. The invoice is issued on release.', public.ds_order_usd(p_charged_cents))
      else format('%s on invoice %s, due %s.', public.ds_order_usd(p_charged_cents), p_invoice_number, to_char(p_due_at at time zone 'UTC', 'DD Mon YYYY'))
    end;
    perform public.ds_order_event(so.id, so.org_id, 'charged', v_ev_title, v_ev_body, p_charged_cents);
  end if;

  if so.staff_stage in ('packing', 'sourcing', 'paid_to_assign')
     and not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'handed_to_warehouse') then
    perform public.ds_order_event(so.id, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
      case when so.staff_stage = 'sourcing' then 'Some items are being sourced first; packing starts when they arrive.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  end if;
end $function$;
revoke all on function public.ds_finalize_store_order_charge(uuid, text, bigint, uuid, uuid, text, uuid, timestamp with time zone) from public, anon, authenticated;
grant execute on function public.ds_finalize_store_order_charge(uuid, text, bigint, uuid, uuid, text, uuid, timestamp with time zone) to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Update ds_order_charge_core to reuse shared helpers
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ds_order_charge_core(p_so uuid, p_option text, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  st public.dropship_order_settings;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_opt text;
  v_amt bigint;
  v_sub bigint;
  v_vat bigint;
  v_avail bigint;
  v_inv jsonb;
  v_inv_id uuid;
  v_inv_no text;
  v_j uuid;
  v_hold uuid;
  v_res jsonb;
  v_net int;
  v_due timestamptz;
  v_entries jsonb;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER: Sample orders are paid when they are placed.'; end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_due_at)
    values (so.id, so.org_id, so.channel, so.created_at + make_interval(days => public.ds_order_expiry_days()))
    returning * into x;
  end if;
  if so.payment_state <> 'unpaid' then
    return jsonb_build_object('ok', true, 'already_paid', true, 'store_order_id', so.id, 'order_number', so.order_number, 'payment_state', so.payment_state);
  end if;
  if x.expired_at is not null then raise exception 'ORDER_EXPIRED: The payment window ended, so this order went back to your store and was not charged.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  perform public.assert_dropship_new_activity(so.org_id);
  perform public.assert_org_kyc_verified(so.org_id, 'pay for Dropship orders');
  if x.hold_code = 'address' then raise exception 'ADDRESS_PROBLEM: Fix the delivery address first. %', coalesce(x.address_issue, ''); end if;
  if x.hold_code = 'high_risk' and p_mode <> 'merchant' then
    raise exception 'HIGH_RISK: This order is on hold as high risk. Check it in your store, then choose Charge and ship or Cancel.';
  end if;
  if public.ds_order_stock_short(so.id) then
    if x.hold_code is distinct from 'stock_shortage' then
      perform public.ds_order_set_hold(so.id, 'stock_shortage', 'Not enough stock for this order right now. It is not charged; Octopus tells you when it is back.');
    end if;
    raise exception 'STOCK_SHORT: Not enough stock for this order right now, so it was not charged.';
  end if;

  select * into st from public.dropship_order_settings where org_id = so.org_id;
  v_opt := coalesce(nullif(btrim(coalesce(p_option, '')), ''), st.payment_mode, 'wallet');
  if v_opt not in ('wallet', 'protection', 'pay_later') then raise exception 'INVALID_INPUT: Choose how to pay.'; end if;
  if v_opt = 'pay_later' and not public.ds_order_pay_later_ok(so.org_id) then
    if nullif(btrim(coalesce(p_option, '')), '') is not null then raise exception 'OPTION_UNAVAILABLE: This payment option is not available.'; end if;
    v_opt := 'wallet';
  end if;
  v_amt := so.total_cents;
  v_vat := coalesce(so.vat_cents, 0);
  v_sub := coalesce(so.subtotal_cents, greatest(0::bigint, v_amt - v_vat));

  if v_opt in ('wallet', 'protection') then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    v_avail := wallet_balance(so.org_id, 'USD');
    if v_avail < v_amt then
      update public.dropship_order_intake set last_charge_error = 'WALLET_INSUFFICIENT', updated_at = now() where store_order_id = so.id;
      if p_mode = 'auto' and not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'awaiting_funds') then
        perform public.ds_order_event(so.id, so.org_id, 'awaiting_funds', 'Waiting for payment',
          format('Your wallet has %s; this order needs %s. It waits until %s, then goes back to your store unfulfilled.',
                 public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')), v_amt);
      end if;
      return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'store_order_id', so.id, 'order_number', so.order_number,
        'available_cents', v_avail, 'needed_cents', v_amt, 'payment_due_at', x.payment_due_at,
        'message', format('Not enough in your wallet: you have %s and this order needs %s. Add funds; the order waits until %s.',
                          public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')));
    end if;
  end if;

  if x.hold_code is not null then
    perform public.ds_order_set_hold(so.id, null, case when x.hold_code = 'high_risk' then 'You checked the order and chose Charge and ship.' else null end);
  end if;

  if v_opt = 'protection' then
    v_hold := public.create_escrow_hold_internal(so.org_id, v_div, 'dropship', 'dropship_order', so.id, 'wallet', v_amt, 'USD', 'ds-prot:' || so.id::text, null);
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold;
  else
    if v_opt = 'pay_later' then
      perform set_config('octopus.in_ds_order_charge_core', so.id::text, true);
      v_res := public.checkout_pay_later(so.org_id, 'dropship', 'dropship_order', so.id, v_amt, 'USD', 'ds-paylater:' || so.id::text);
      perform set_config('octopus.in_ds_order_charge_core', '', true);
      v_net := coalesce((v_res ->> 'net_days')::int, 30);
      v_due := now() + make_interval(days => v_net);
    end if;

    v_inv := public.ds_issue_store_order_invoice(
      so.id, v_opt, v_amt, case when v_opt = 'wallet' then v_amt else 0 end, v_entity, v_due, v_net, 'USD'
    );
    v_inv_id := (v_inv ->> 'invoice_id')::uuid;
    v_inv_no := v_inv ->> 'invoice_number';

    if v_opt = 'wallet' then
      v_entries := jsonb_build_array(
        jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · paid from wallet', v_entries, 'ds-charge:' || so.id::text, 'dropship', 'store_order', so.id);
    else
      v_entries := jsonb_build_array(
        jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · pay later (Net ' || v_net || ')', v_entries, 'ds-paylater-ar:' || so.id::text, 'dropship', 'store_order', so.id);
      update public.credit_reservations set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
       where id = (v_res ->> 'reservation_id')::uuid and status = 'reserved';
    end if;
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    perform public.mark_store_order_paid(so.id, null, null);
  end if;

  perform public.ds_finalize_store_order_charge(so.id, v_opt, v_amt, v_j, v_inv_id, v_inv_no, v_entity, v_due);
  select * into so from public.store_orders where id = so.id;

  perform write_audit('ds_order.charged', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'order_number', so.order_number, 'option', v_opt, 'subtotal_cents', v_sub, 'vat_cents', v_vat,
                       'amount_cents', v_amt, 'invoice', v_inv_no, 'journal_id', v_j, 'hold_id', v_hold, 'mode', p_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'store_order_id', so.id, 'order_number', so.order_number, 'option', v_opt,
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', v_amt,
    'invoice_number', v_inv_no, 'payment_state', so.payment_state, 'merchant_status', so.merchant_status);
end $function$;
revoke all on function public.ds_order_charge_core(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ds_order_charge_core(uuid, text, text) to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Update confirm_aggregator_webhook (latest staging / 313 body) to issue
--    OCT-DS- commercial_invoice + invoice_lines and finalize dropship_order_intake
--    on dropship_order settlement while preserving all W3 guards.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.confirm_aggregator_webhook(p_provider text, p_event_id text, p_event_type text, p_checkout_id uuid, p_amount_cents bigint, p_currency text, p_provider_payment_id text DEFAULT NULL::text, p_provider_customer_id text DEFAULT NULL::text, p_provider_payment_method_id text DEFAULT NULL::text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    elsif v_so.total_cents is not null and chk.base_amount_cents is distinct from v_so.total_cents then
      v_route_to_wallet := true;
      v_expected_cents := v_so.total_cents;
      v_wallet_reason := format('Dropship order %s total changed (%s expected, %s received)', v_so.order_number, v_so.total_cents, chk.base_amount_cents);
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

    if chk.target_type = 'dropship_order' then
      perform public.ds_finalize_store_order_charge(
        v_so.id, 'protection', chk.base_amount_cents, v_j, null, null,
        coalesce(chk.legal_entity_id, current_legal_entity_id(now())), null
      );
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
        v_entity uuid := coalesce(chk.legal_entity_id, current_legal_entity_id(now()));
        v_inv jsonb;
        v_inv_id uuid;
        v_inv_no text;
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

        v_inv := public.ds_issue_store_order_invoice(
          v_so.id, 'aggregator', chk.base_amount_cents, chk.base_amount_cents, v_entity, null, null, chk.currency
        );
        v_inv_id := (v_inv ->> 'invoice_id')::uuid;
        v_inv_no := v_inv ->> 'invoice_number';

        perform public.mark_store_order_paid(v_so.id, null, null);
        perform public.ds_finalize_store_order_charge(
          v_so.id, 'aggregator', chk.base_amount_cents, v_pay_j, v_inv_id, v_inv_no, v_entity, null
        );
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
