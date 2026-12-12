-- Pricing v2 · auto-debit mandate checked against the ORDER's store (11 Dec 2026).
-- 338 resolved the store for wallet_mandate_for_store_ok() as "the org's newest active connection on this channel". With two
-- Shopify stores in one org that is the wrong store whenever the order came from the older one: a mandate limited to the
-- order's store was ignored, or a mandate of the other store was used. ds_order_charge_core and _pv2_ds10_reweigh_charge_core
-- now use store_orders.store_connection_id (octopusb2b 358; set at INSERT by 359 for the Shopify app intake) and keep the old
-- lookup only for orders that carry no store. Nothing else in either function changes; the wallet debit stays one statement
-- under the org wallet advisory lock with its idempotent journal key (ds-charge:<order>, ds10-reweigh:<order>).
-- REQUIRES 20261101000358_shopify_order_intake (store_orders.store_connection_id); refuses to run without it.
-- Down: supabase/migrations/down/20261101000360_pv2_mandate_order_store.down.sql (restores the 338 bodies).

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'store_orders' and column_name = 'store_connection_id') then
    raise exception 'apply 20261101000358_shopify_order_intake first: store_orders.store_connection_id is missing';
  end if;
end $$;

create or replace function public.ds_order_charge_core(p_so uuid, p_option text, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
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
  v_store_conn_id uuid;
  v_ev_key text;
  v_ev_mode text := case when p_mode = 'auto' then 'autopay' else 'explicit' end;
  v_fail jsonb;
  v_fc_id uuid;
  v_be_id uuid;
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
  v_ev_key := 'ds-order:' || so.id::text;

  if v_opt in ('wallet', 'protection') then
    perform public.assert_wallet_debit_allowed();
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));

    if p_mode = 'auto' and v_amt > 0 then
      -- 360: the order's own store (store_orders.store_connection_id, set at intake since 358/359); only an order without
      -- one (CSV / manual / API, or an old order of an org with several stores) falls back to the org's newest active store
      v_store_conn_id := so.store_connection_id;
      if v_store_conn_id is null then
        select sc.id into v_store_conn_id
          from public.store_connections sc
         where sc.org_id = so.org_id
           and sc.platform = so.channel
           and sc.status = 'active'
         order by sc.connected_at desc nulls last, sc.created_at desc
         limit 1;
      end if;

      if not public.wallet_mandate_for_store_ok(so.org_id, 'USD', 'dropship', v_amt, v_store_conn_id) then
        update public.dropship_order_intake
           set last_charge_error = 'AUTOPAY_MANDATE_REQUIRED', updated_at = now()
         where store_order_id = so.id;

        v_fail := public._pv2_record_autopay_failure(
          v_ev_key, so.org_id, v_div, 'USD', 'dropship', 'dropship',
          case when v_opt = 'protection' then 'hold' else 'usage' end,
          v_amt, 'store_order', so.id, 'Dropship order ' || so.order_number,
          'AUTOPAY_MANDATE_REQUIRED',
          'Active auto-debit mandate within limits is required for dropship (USD).'
        );
        v_fc_id := nullif(v_fail ->> 'failed_charge_id', '')::uuid;
        v_be_id := nullif(v_fail ->> 'billable_event_id', '')::uuid;

        perform public.ds_notify(
          so.org_id,
          'awaiting_payment',
          'Auto-debit consent required: order ' || coalesce(so.external_order_name, so.order_number),
          format('Order %s (%s) stays awaiting payment because automatic wallet payment needs an active Dropship auto-debit mandate within limits.',
                 coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_amt)),
          '/account/wallet#auto-debit',
          'ds-mandate-req:' || so.id::text
        );

        if not exists (
          select 1 from public.dropship_order_events e
           where e.store_order_id = so.id and e.kind = 'charge_failed' and e.title = 'Auto-debit consent required'
        ) then
          perform public.ds_order_event(
            so.id, so.org_id, 'charge_failed', 'Auto-debit consent required',
            format('Order (%s) was not charged automatically and stays awaiting payment until an active Dropship mandate is enabled or you pay manually.', public.ds_order_usd(v_amt)),
            v_amt
          );
        end if;

        return jsonb_build_object(
          'ok', false,
          'code', 'AUTOPAY_MANDATE_REQUIRED',
          'status', 'awaiting_payment',
          'store_order_id', so.id,
          'order_number', so.order_number,
          'event_key', v_ev_key,
          'billable_event_id', v_be_id,
          'failed_charge_id', v_fc_id,
          'fallback_attempted', false,
          'needed_cents', v_amt,
          'payment_due_at', x.payment_due_at,
          'message', 'Active auto-debit mandate within limits is required; order stays awaiting payment.'
        );
      end if;
    end if;

    v_avail := wallet_available(so.org_id, 'USD');
    if v_avail < v_amt then
      update public.dropship_order_intake set last_charge_error = 'WALLET_INSUFFICIENT', updated_at = now() where store_order_id = so.id;
      if p_mode = 'auto' and not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'awaiting_funds') then
        perform public.ds_order_event(so.id, so.org_id, 'awaiting_funds', 'Waiting for payment',
          format('Your wallet has %s; this order needs %s. It waits until %s, then goes back to your store unfulfilled.',
                 public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')), v_amt);
      end if;
      return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'status', 'awaiting_payment', 'store_order_id', so.id, 'order_number', so.order_number,
        'available_cents', v_avail, 'needed_cents', v_amt, 'fallback_attempted', false, 'payment_due_at', x.payment_due_at,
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

  if v_opt in ('wallet', 'protection') and v_amt > 0 then
    perform public._pv2_record_captured_billable_event(
      v_ev_key, so.org_id, v_div, 'USD', 'dropship', 'dropship',
      case when v_opt = 'protection' then 'hold' else 'usage' end,
      v_ev_mode, v_amt, v_j, v_inv_id, 'store_order', so.id, 'Dropship order ' || so.order_number
    );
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

create or replace function public._pv2_ds10_reweigh_charge_core(
  p_so uuid,
  p_mode text default 'autopay'
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  so public.store_orders;
  v jsonb;
  v_mode text := case when lower(btrim(coalesce(p_mode, 'autopay'))) = 'explicit' then 'explicit' else 'autopay' end;
  v_sub bigint;
  v_amt bigint;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_inv uuid;
  v_no text;
  v_j uuid;
  v_until timestamptz;
  v_id uuid;
  v_entries jsonb;
  v_store_conn_id uuid;
  v_ev_key text;
  v_fail jsonb;
  v_fc_id uuid;
  v_be_id uuid;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.dropship_reweighs where store_order_id = so.id) then
    raise exception 'ALREADY_DECIDED: This parcel''s weight was already decided.';
  end if;
  v := public.ds10_reweigh_calc(so.id);
  if not coalesce((v ->> 'ok')::boolean, false) then raise exception 'NOT_READY: %', v ->> 'reason'; end if;
  if (v ->> 'tolerance_unknown')::boolean then
    raise exception 'TOLERANCE_NOT_SET: The weighing tolerance of this order''s fee version is not set, so nothing can be charged. Absorb it.';
  end if;
  if not (v ->> 'over')::boolean then
    raise exception 'WITHIN_TOLERANCE: The parcel is within the tolerance; Octopus absorbs it.';
  end if;

  v_sub := (v ->> 'amount_cents')::bigint;
  perform public.assert_wallet_debit_allowed();
  select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
  v_amt := v_vat.total_cents;
  v_ev_key := 'ds10-reweigh:' || so.id::text;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));

  if v_mode = 'autopay' and v_amt > 0 then
    -- 360: the order's own store first (see ds_order_charge_core)
    v_store_conn_id := so.store_connection_id;
    if v_store_conn_id is null then
      select sc.id into v_store_conn_id
        from public.store_connections sc
       where sc.org_id = so.org_id
         and sc.platform = so.channel
         and sc.status = 'active'
       order by sc.connected_at desc nulls last, sc.created_at desc
       limit 1;
    end if;

    if not public.wallet_mandate_for_store_ok(so.org_id, 'USD', 'dropship', v_amt, v_store_conn_id) then
      v_fail := public._pv2_record_autopay_failure(
        v_ev_key, so.org_id, v_div, 'USD', 'dropship', 'dropship', 'reweigh',
        v_amt, 'dropship_reweigh', so.id, 'Dropship re-weigh · order ' || so.order_number,
        'AUTOPAY_MANDATE_REQUIRED',
        'Active auto-debit mandate within limits is required for dropship re-weigh debit (USD).'
      );
      v_fc_id := nullif(v_fail ->> 'failed_charge_id', '')::uuid;
      v_be_id := nullif(v_fail ->> 'billable_event_id', '')::uuid;

      perform public.ds_notify(
        so.org_id, null,
        'Auto-debit consent required: re-weigh on order ' || coalesce(so.external_order_name, so.order_number),
        format('A weight adjustment of %s for order %s stays awaiting payment because automatic debit needs an active Dropship auto-debit mandate within limits.',
               ds_order_usd(v_amt), coalesce(so.external_order_name, so.order_number)),
        '/account/wallet#auto-debit',
        'ds10-reweigh-mandate:' || so.id::text
      );

      return jsonb_build_object(
        'ok', false,
        'code', 'AUTOPAY_MANDATE_REQUIRED',
        'status', 'awaiting_payment',
        'store_order_id', so.id,
        'order_number', so.order_number,
        'event_key', v_ev_key,
        'billable_event_id', v_be_id,
        'failed_charge_id', v_fc_id,
        'fallback_attempted', false,
        'needed_cents', v_amt,
        'message', format('Merchant auto-debit mandate (%s within limits) is required before charging re-weigh on order %s; stays awaiting payment.',
                          ds_order_usd(v_amt), so.order_number)
      );
    end if;
  end if;

  if wallet_available(so.org_id, 'USD') < v_amt then
    raise exception 'WALLET_INSUFFICIENT: The merchant''s wallet has % and the re-weigh charge is %. Try again after a top-up.', ds_order_usd(wallet_available(so.org_id, 'USD')), ds_order_usd(v_amt);
  end if;

  v_until := now() + make_interval(days => (v ->> 'dispute_days')::int);
  v_no := next_document_number('invoice', v_div, now(), v_entity);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
  )
  values (
    so.org_id, v_div, v_entity, 'commercial_invoice', v_no,
    v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_amt, v_amt, 'USD', 'paid', 'pay_now',
    jsonb_build_object('service', 'dropship', 'kind', 'reweigh', 'store_order_id', so.id, 'order_number', so.order_number, 'external_order_name', so.external_order_name,
                       'title', 'Re-weigh adjustment · order ' || so.order_number, 'quoted_weight_g', v ->> 'quoted_g', 'billed_weight_g', v ->> 'billed_g',
                       'payment_option', 'wallet', 'dispute_until', v_until)
      || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_inv;
  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_inv, 'dropship', format('Shipping re-weigh · order %s · billed %s g vs %s g at payment (+%s g)', so.order_number, v ->> 'billed_g', v ->> 'quoted_g', v ->> 'diff_g'),
          1, v_sub, v_sub, 'store_order', so.id::text);
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv, 'dropship', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', so.id::text);
  end if;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
    jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
  );
  if v_vat.vat_cents > 0 then
    v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents));
  end if;
  v_j := post_journal('Dropship re-weigh · order ' || so.order_number || ' · ' || v_no || ' · paid from wallet',
    v_entries, v_ev_key, 'dropship', 'store_order', so.id);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;

  insert into public.dropship_reweighs (store_order_id, org_id, wh_order_id, quoted_weight_g, measured_weight_g, billed_weight_g, tolerance_g, amount_cents,
                                        decision, invoice_id, charge_journal_id, photo_path, dispute_until)
  values (so.id, so.org_id, (v ->> 'wh_order_id')::uuid, (v ->> 'quoted_g')::int, (v ->> 'actual_g')::int, (v ->> 'billed_g')::int, (v ->> 'tolerance_g')::int,
          v_amt, 'charged', v_inv, v_j, v ->> 'photo_path', v_until)
  returning id into v_id;

  update public.store_orders set actual_pack_weight_g = (v ->> 'actual_g')::int, updated_at = now() where id = so.id;

  perform public._pv2_record_captured_billable_event(
    v_ev_key, so.org_id, v_div, 'USD', 'dropship', 'dropship', 'reweigh', v_mode,
    v_amt, v_j, v_inv, 'dropship_reweigh', so.id, 'Dropship re-weigh · order ' || so.order_number
  );

  perform public.ds10_notify(so.org_id, 'Re-weigh on order ' || coalesce(so.external_order_name, so.order_number) || ': +' || ds_order_usd(v_amt),
    format('The parcel weighed more than the product data (%s g billed vs %s g). You can dispute this until %s.', v ->> 'billed_g', v ->> 'quoted_g', to_char(v_until at time zone 'UTC', 'DD Mon YYYY')),
    '/account/dropship/orders/' || so.id::text);

  perform write_audit('ds_reweigh.charged', 'dropship_reweighs', v_id::text,
    jsonb_build_object('org_id', so.org_id, 'store_order_id', so.id, 'amount_cents', v_amt, 'invoice', v_no, 'journal_id', v_j, 'mode', v_mode));

  return jsonb_build_object('ok', true, 'id', v_id, 'decision', 'charge', 'amount_cents', v_amt, 'invoice_number', v_no, 'invoice_id', v_inv, 'journal_id', v_j);
end $function$;


revoke all on function public._pv2_ds10_reweigh_charge_core(uuid, text) from public, anon, authenticated;
grant execute on function public._pv2_ds10_reweigh_charge_core(uuid, text) to service_role;
