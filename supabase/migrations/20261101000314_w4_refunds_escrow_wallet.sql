-- 314 · Phase 0A · W4 (FIN-003, SRC-002, FIN-018, SOP-005, FIN-007, DS-008, FIN-011)
-- Refunds, payment protection (escrow), sample stock check, and wallet credit-limit retirement.
-- Reversible: exact function bodies & ACLs restored in down/20261101000314_w4_refunds_escrow_wallet.down.sql.
-- Does NOT modify any RLS policy.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. FIN-007: Retire legacy wallet_credit_limits / wallet_credit_default
--    wallet_available() returns real wallet funds only (>= 0).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.wallet_available(p_org uuid, p_currency text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select greatest(0::bigint, public.wallet_balance(p_org, p_currency));
$function$;
revoke all on function public.wallet_available(uuid, text) from public, anon, authenticated;
grant execute on function public.wallet_available(uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.wallet_credit_limit(p_org uuid, p_currency text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select 0::bigint;
$function$;
revoke all on function public.wallet_credit_limit(uuid, text) from public, anon, authenticated;
grant execute on function public.wallet_credit_limit(uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.wallet_charge(p_org uuid, p_amount bigint, p_memo text, p_stream text, p_idem text, p_ref_type text DEFAULT NULL::text, p_ref_id uuid DEFAULT NULL::uuid, p_currency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_bal bigint; v_cur text := coalesce(p_currency, current_platform_currency());
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, v_cur)));
  if exists(select 1 from journals where idempotency_key = p_idem) then
    return (select id from journals where idempotency_key = p_idem);
  end if;
  v_bal := wallet_available(p_org, v_cur);
  if v_bal < p_amount then
    raise exception 'WALLET_INSUFFICIENT: available % needed % %', v_bal, p_amount, v_cur using errcode = 'P0001';
  end if;
  return post_journal(p_memo, jsonb_build_array(
    jsonb_build_object('account', wallet_account(p_org, v_cur), 'debit', p_amount, 'credit', 0, 'org', p_org),
    jsonb_build_object('account', revenue_account(p_stream, v_cur), 'debit', 0, 'credit', p_amount)
  ), p_idem, p_stream, p_ref_type, p_ref_id);
end $function$;
revoke all on function public.wallet_charge(uuid, bigint, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.wallet_charge(uuid, bigint, text, text, text, text, uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.admin_set_wallet_credit(p_org uuid, p_limit_minor bigint, p_currency text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_old record; v_cur text := coalesce(p_currency, current_platform_currency());
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from organizations where id = p_org) then raise exception 'NOT_FOUND'; end if;
  if v_cur not in ('USD', 'CNY') then raise exception 'INVALID_CURRENCY'; end if;
  if p_limit_minor is not null and p_limit_minor > 0 then
    raise exception 'DEPRECATED: Wallet overdraft credit is retired. Grant Pay later terms under Finance > Credit terms (two-person approval).';
  end if;
  select * into v_old from wallet_credit_limits where org_id = p_org;
  delete from wallet_credit_limits where org_id = p_org;
  perform write_audit('wallet.credit_limit_set', 'organizations', p_org::text,
    jsonb_build_object('old_limit', v_old.limit_minor, 'old_currency', v_old.currency, 'limit_minor', p_limit_minor, 'currency', v_cur, 'note', p_note));
end $function$;
revoke all on function public.admin_set_wallet_credit(uuid, bigint, text, text) from public, anon;
grant execute on function public.admin_set_wallet_credit(uuid, bigint, text, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_set_wallet_credit_default(p_amount_minor bigint, p_currency text, p_verified_only boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_old jsonb;
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_amount_minor is null or p_amount_minor < 0 or p_amount_minor > 100000000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_currency not in ('USD', 'CNY') then raise exception 'INVALID_CURRENCY'; end if;
  if p_amount_minor > 0 then
    raise exception 'DEPRECATED: Default wallet overdraft credit is retired. Use Finance > Credit terms (two-person approval).';
  end if;
  select value into v_old from site_settings where key = 'wallet_credit_default';
  insert into site_settings(key, value, updated_at) values ('wallet_credit_default',
    jsonb_build_object('amount_minor', 0, 'currency', p_currency, 'verified_only', coalesce(p_verified_only, true)), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform write_audit('wallet.credit_default_set', 'site_settings', 'wallet_credit_default',
    jsonb_build_object('old', v_old, 'amount_minor', 0, 'currency', p_currency, 'verified_only', p_verified_only));
end $function$;
revoke all on function public.admin_set_wallet_credit_default(bigint, text, boolean) from public, anon;
grant execute on function public.admin_set_wallet_credit_default(bigint, text, boolean) to authenticated, service_role;

-- (Phase 0A review: the one-time staging data cleanup that was here was removed — rule 11, no business/test data is
--  deleted by a migration. wallet_available()/wallet_credit_limit() above already ignore legacy limits, so existing
--  wallet_credit_limits rows and wallet_credit_default no longer grant overdraft; the rows are kept for history.)

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. FIN-003 & SRC-002: Escrow hold creation, release revenue/VAT, pi: reversal,
--    and Sourcing deposit vs full-order commercial invoice alignment
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.create_escrow_hold_internal(p_org uuid, p_division uuid, p_service text, p_target_type text, p_target_id uuid, p_funding_method text, p_amount_cents bigint, p_currency text, p_idempotency_key text, p_checkout_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing uuid;
  v_hold_id uuid;
  v_div uuid := payment_division_for_service(p_service, p_division);
  v_entity uuid := current_legal_entity_id(now());
  m public.payment_option_settings;
  v_rule text;
  v_days int;
  v_label text;
  v_milestones jsonb;
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_doc_id uuid := null;
  v_pool_id uuid := null;
  v_ord public.orders;
  v_so public.store_orders;
  v_debit_acct uuid;
  v_j uuid;
  v_active_held bigint := 0;
begin
  select id into v_existing from public.escrow_holds where idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;

  select * into m from public.payment_option_settings where service = p_service and option = 'payment_protection';
  if m.service is not null and not m.enabled then
    raise exception 'OPTION_DISABLED: Payment protection is not enabled for %', p_service;
  end if;

  v_rule := coalesce(m.release_rule, case p_service
    when 'dropship' then 'delivery_plus_days'
    when 'pools' then 'pool_close'
    when 'warehouse' then 'service_month_end'
    else 'milestones'
  end);
  v_days := coalesce(m.auto_release_days, 7);

  v_label := case v_rule
    when 'delivery_plus_days' then format('tracking shows delivered (+%s days dispute window)', v_days)
    when 'pool_close' then 'the MOQ pool closes successfully'
    when 'service_month_end' then 'the end of the service month'
    when 'customer_confirmation' then 'your delivery confirmation'
    else '30% at production start, 70% at QC passed and shipped'
  end;

  v_milestones := case v_rule
    when 'milestones' then jsonb_build_array(
      jsonb_build_object('key', 'production_start', 'label', '30% at production start', 'pct', 30, 'amount_cents', round(p_amount_cents * 0.30)::bigint, 'released_cents', 0),
      jsonb_build_object('key', 'qc_shipped', 'label', '70% at QC passed and shipped', 'pct', 70, 'amount_cents', p_amount_cents - round(p_amount_cents * 0.30)::bigint, 'released_cents', 0)
    )
    else jsonb_build_array(
      jsonb_build_object('key', 'full_release', 'label', '100% when ' || v_label, 'pct', 100, 'amount_cents', p_amount_cents, 'released_cents', 0)
    )
  end;

  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id for update;
    if v_ord.id is null or v_ord.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    select coalesce(sum(e.amount_cents - e.released_cents - e.refunded_cents), 0)::bigint
      into v_active_held
      from public.escrow_holds e
     where e.order_id = v_ord.id
       and e.status in ('held', 'partially_released', 'disputed');
    if coalesce(v_ord.paid_cents, 0) + v_active_held + p_amount_cents > coalesce(v_ord.total_cents, 0) then
      raise exception 'AMOUNT_EXCEEDS_BALANCE: order has % paid and % held out of %', v_ord.paid_cents, v_active_held, v_ord.total_cents;
    end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
    v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = v_ord.id order by issued_at desc limit 1), v_entity);
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER_NO_ESCROW: Sample orders pay directly from your wallet'; end if;
    if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state; end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_amount_cents;
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
  elsif p_target_type = 'proforma' then
    v_doc_id := p_target_id;
    select order_id, legal_entity_id into v_order_id, v_entity from public.documents where id = p_target_id;
    v_entity := coalesce(v_entity, current_legal_entity_id(now()));
  elsif p_target_type = 'pool_pledge' then
    select pool_id, order_id into v_pool_id, v_order_id from public.pool_pledges where id = p_target_id;
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay for Dropship orders with Payment protection');
  end if;

  if p_funding_method = 'wallet' then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, p_currency)));
    if wallet_balance(p_org, p_currency) < p_amount_cents then
      raise exception 'WALLET_INSUFFICIENT: available % needed %', wallet_balance(p_org, p_currency), p_amount_cents;
    end if;
    v_debit_acct := wallet_account(p_org, p_currency);
  else
    v_debit_acct := cash_account(p_currency);
  end if;

  insert into public.escrow_holds (
    org_id, division_id, legal_entity_id, service, target_type, target_id, order_id, store_order_id, document_id, pool_id,
    checkout_id, funding_method, amount_cents, currency, release_rule, milestone_label,
    milestones, auto_release_days, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, v_entity, p_service, p_target_type, p_target_id, v_order_id, v_store_order_id, v_doc_id, v_pool_id,
    p_checkout_id, p_funding_method, p_amount_cents, upper(p_currency)::char(3), v_rule, v_label,
    v_milestones, v_days, 'held', p_idempotency_key, auth.uid()
  )
  returning id into v_hold_id;

  v_j := post_journal(
    'Held (payment protection) · ' || p_service || ' · ' || coalesce(v_so.order_number, p_target_id::text),
    jsonb_build_array(
      jsonb_build_object('account', v_debit_acct, 'debit', p_amount_cents, 'credit', 0, 'org', case when p_funding_method = 'wallet' then p_org::text else '' end),
      jsonb_build_object('account', protection_hold_account(p_org, p_currency), 'debit', 0, 'credit', p_amount_cents, 'org', p_org)
    ),
    'escrow-hold:' || v_hold_id::text, 'hold', 'wallet_hold', v_hold_id
  );
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;
  update public.escrow_holds set hold_journal_id = v_j where id = v_hold_id;

  insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
  values
    (v_hold_id, p_org, 'paid', 'Paid upfront', 'Payment received via ' || replace(p_funding_method, '_', ' '), p_amount_cents, auth.uid()),
    (v_hold_id, p_org, 'held', 'Held under Payment protection', 'We hold your payment until ' || v_label, p_amount_cents, auth.uid());

  if v_order_id is not null then
    update public.orders
       set payment_option = 'payment_protection',
           status = case when status in ('pi_issued', 'deposit_pending') then 'confirmed'::order_status else status end
     where id = v_order_id;
    insert into public.order_events (order_id, org_id, kind, title, body, created_by)
    values (v_order_id, p_org, 'payment', 'Payment protection active', 'Paid & held until ' || v_label, auth.uid());
  elsif v_store_order_id is not null then
    perform public.mark_store_order_paid(v_store_order_id, null, v_hold_id);
  end if;

  perform write_audit(
    'payment_protection.held', 'escrow_holds', v_hold_id::text,
    jsonb_build_object('org_id', p_org, 'service', p_service, 'target_type', p_target_type, 'target_id', p_target_id,
                       'order_id', v_order_id, 'store_order_id', v_store_order_id, 'amount_cents', p_amount_cents,
                       'funding_method', p_funding_method, 'release_rule', v_rule, 'legal_entity_id', v_entity)
  );
  return v_hold_id;
end $function$;
revoke all on function public.create_escrow_hold_internal(uuid, uuid, text, text, uuid, text, bigint, text, text, uuid) from public, anon, authenticated;
grant execute on function public.create_escrow_hold_internal(uuid, uuid, text, text, uuid, text, bigint, text, text, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.execute_escrow_action_internal(p_hold_id uuid, p_action text, p_amount_cents bigint, p_reason text, p_actor uuid, p_refund_destination text DEFAULT 'wallet'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  h public.escrow_holds;
  v_ord public.orders;
  v_rem bigint;
  v_new_rel bigint;
  v_new_ref bigint;
  v_status text;
  v_inv_id uuid;
  v_inv_no text;
  v_cn_id uuid;
  v_cn_no text;
  v_stream text;
  v_j uuid;
  v_rev_j uuid;
  v_dest_acct uuid;
  v_ar_journal_id uuid;
  v_ar_rev_acct uuid;
  v_sub bigint;
  v_vat bigint := 0;
  v_vat_rate_bp int := 0;
  v_vat_label text := null;
  v_rel_sub bigint;
  v_rel_vat bigint;
  v_inv_amt bigint;
  v_inv_sub bigint;
  v_inv_vat bigint;
  v_inv_paid bigint;
  v_ord_new_paid bigint;
  v_inv_doc public.documents;
  v_cn_sub bigint;
  v_cn_vat bigint;
  v_entries jsonb;
begin
  select * into h from public.escrow_holds where id = p_hold_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  v_rem := h.amount_cents - h.released_cents - h.refunded_cents;
  if p_amount_cents <= 0 or p_amount_cents > v_rem then
    raise exception 'INVALID_AMOUNT: remaining held % cents, requested % cents', v_rem, p_amount_cents;
  end if;

  v_stream := case h.service when 'sourcing' then 'orders' when 'advertising' then 'ads' when 'saas' then 'service_fees' else h.service end;

  -- Determine target VAT split basis
  v_sub := h.amount_cents;
  if h.store_order_id is not null then
    select coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0), coalesce(so.vat_rate_bp, 0), so.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label
      from public.store_orders so where so.id = h.store_order_id;
  elsif h.order_id is not null then
    select * into v_ord from public.orders where id = h.order_id for update;
    select coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0), coalesce(v_ord.vat_rate_bp, 0), v_ord.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label;
  elsif h.document_id is not null then
    select coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0))), coalesce(d.vat_cents, 0), coalesce(d.vat_rate_bp, 0), d.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label
      from public.documents d where d.id = h.document_id;
  end if;

  -- Check whether an upfront AR/revenue journal (pi:, poolpi:, paylater-ar:, doc-ar:) already exists
  select j.id into v_ar_journal_id
    from public.journals j
   where (h.order_id is not null and (
            j.idempotency_key in ('pi:' || h.order_id::text, 'paylater-ar:' || h.order_id::text)
            or (j.ref_type = 'order' and j.ref_id = h.order_id and coalesce(j.idempotency_key, '') ~ '^(pi|poolpi|paylater-ar):')
         ))
      or (h.document_id is not null and j.idempotency_key = 'doc-ar:' || h.document_id::text)
   order by j.created_at asc
   limit 1;

  if p_action in ('release', 'partial_release') then
    v_new_rel := h.released_cents + p_amount_cents;
    v_new_ref := h.refunded_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'released' else 'partially_released' end;
    if h.order_id is not null then
      v_ord_new_paid := least(v_ord.total_cents, coalesce(v_ord.paid_cents, 0) + p_amount_cents);
    end if;

    v_inv_id := h.invoice_id;
    if v_inv_id is null and h.order_id is not null then
      select id into v_inv_id from public.documents where order_id = h.order_id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled') limit 1;
    end if;

    if v_inv_id is not null then
      update public.documents
         set paid_cents = least(amount_cents, greatest(coalesce(paid_cents, 0) + p_amount_cents, case when h.order_id is not null then v_ord_new_paid else 0 end)),
             status = case when least(amount_cents, greatest(coalesce(paid_cents, 0) + p_amount_cents, case when h.order_id is not null then v_ord_new_paid else 0 end)) >= coalesce(amount_cents, 0) then 'paid' else 'part_paid' end
       where id = v_inv_id;
    elsif v_status = 'released' and v_new_rel > 0 and (h.order_id is null or v_ord_new_paid >= v_ord.total_cents) then
      -- Issue the commercial_invoice only on full release (and for multi-tranche B2B orders, only once full total is paid/released so deposit holds never block balance invoicing).
      v_inv_amt := case when h.order_id is not null then v_ord.total_cents else v_new_rel end;
      v_inv_paid := case when h.order_id is not null then v_ord_new_paid else v_new_rel end;
      select s.subtotal_part, s.vat_part into v_inv_sub, v_inv_vat from public.split_vat_inclusive(v_inv_amt, v_sub, v_vat) s;

      v_inv_no := next_document_number('invoice', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
        currency, status, payment_option, from_proforma_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'commercial_invoice', v_inv_no, h.order_id,
        v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label, v_inv_amt, v_inv_paid,
        h.currency, case when v_inv_paid >= v_inv_amt then 'paid' else 'part_paid' end,
        'payment_protection', h.document_id,
        jsonb_build_object('service', h.service, 'hold_id', h.id, 'payment_option', 'payment_protection', 'released_cents', v_new_rel)
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label)
      )
      returning id into v_inv_id;
    end if;

    if h.store_order_id is not null or v_ar_journal_id is not null then
      -- Dropship store_orders recognize rev/VAT via trg_ds_escrow_release_revenue; pi:/poolpi:/doc-ar: targets already booked revenue/VAT into ar:<org>.
      v_dest_acct := receivable_account(h.org_id, h.currency);
      v_entries := jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id::text)
      );
    else
      -- Non-Dropship hold without prior pi:/doc-ar: book Revenue & UAE VAT directly on release (never drive AR negative).
      select s.subtotal_part, s.vat_part into v_rel_sub, v_rel_vat from public.split_vat_inclusive(p_amount_cents, v_sub, v_vat) s;
      v_entries := jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', revenue_account(v_stream, h.currency), 'debit', 0, 'credit', v_rel_sub)
      );
      if v_rel_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(h.currency), 'debit', 0, 'credit', v_rel_vat)
        );
      end if;
    end if;

    v_j := post_journal(
      'Payment protection released · ' || coalesce(v_inv_no, h.id::text) || ' · ' || p_reason,
      v_entries,
      'escrow-rel:' || h.id::text || ':' || v_new_rel::text, v_stream, 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    update public.escrow_holds
       set released_cents = v_new_rel, status = v_status, invoice_id = v_inv_id,
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if h.order_id is not null then
      update public.orders
         set paid_cents = v_ord_new_paid,
             status = case when status = 'balance_pending' and v_ord_new_paid >= total_cents then 'balance_paid'::order_status else status end
       where id = h.order_id;
    elsif v_status = 'released' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'paid', updated_at = now() where id = h.store_order_id and payment_state = 'held';
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values
      (p_hold_id, h.org_id, 'milestone_reached', 'Milestone reached', p_reason, p_amount_cents, p_actor),
      (p_hold_id, h.org_id, 'released', case when v_status = 'released' then 'Released in full' else 'Partly released' end, p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.released', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'invoice_id', v_inv_id, 'store_order_id', h.store_order_id, 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'released_cents', v_new_rel, 'invoice_id', v_inv_id);
  else
    v_new_rel := h.released_cents;
    v_new_ref := h.refunded_cents + p_amount_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'refunded' else h.status end;
    if v_status = 'disputed' and v_new_rel + v_new_ref < h.amount_cents then
      v_status := case when v_new_rel > 0 then 'partially_released' else 'held' end;
    end if;

    v_dest_acct := case when coalesce(p_refund_destination, 'wallet') = 'wallet' then wallet_account(h.org_id, h.currency) else cash_account(h.currency) end;
    v_j := post_journal(
      'Payment protection refund · ' || h.id::text || ' · ' || p_reason,
      jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when coalesce(p_refund_destination, 'wallet') = 'wallet' then h.org_id::text else '' end)
      ),
      'escrow-ref:' || h.id::text || ':' || v_new_ref::text, 'refunds', 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    -- FIN-003: if prior pi:/poolpi:/doc-ar: booked AR + Revenue + VAT upfront, reverse the refunded portion cleanly.
    if v_ar_journal_id is not null then
      select s.subtotal_part, s.vat_part into v_cn_sub, v_cn_vat from public.split_vat_inclusive(p_amount_cents, v_sub, v_vat) s;
      select la.id into v_ar_rev_acct
        from public.ledger_entries le
        join public.ledger_accounts la on la.id = le.account_id
       where le.journal_id = v_ar_journal_id and la.kind = 'revenue' and le.credit_cents > 0
       limit 1;
      v_ar_rev_acct := coalesce(v_ar_rev_acct, revenue_account(case when h.order_id is not null then 'orders' else v_stream end, h.currency));
      v_entries := jsonb_build_array(
        jsonb_build_object('account', v_ar_rev_acct, 'debit', v_cn_sub, 'credit', 0),
        jsonb_build_object('account', receivable_account(h.org_id, h.currency), 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id::text)
      );
      if v_cn_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(h.currency), 'debit', v_cn_vat, 'credit', 0)
        );
      end if;
      v_rev_j := post_journal(
        'Payment protection refund AR/revenue reversal · ' || h.id::text || ' · ' || p_reason,
        v_entries,
        'escrow-pi-rev:' || h.id::text || ':' || v_new_ref::text, case when h.order_id is not null then 'orders' else v_stream end, 'wallet_hold', h.id
      );
      update public.journals set division_id = h.division_id where id = v_rev_j;
      update public.ledger_entries set division_id = h.division_id where journal_id = v_rev_j;
    end if;

    v_inv_id := h.invoice_id;
    if v_inv_id is not null then
      select * into v_inv_doc from public.documents where id = v_inv_id;
      select s.subtotal_part, s.vat_part into v_cn_sub, v_cn_vat
        from public.split_vat_inclusive(p_amount_cents, coalesce(v_inv_doc.subtotal_cents, greatest(0::bigint, coalesce(v_inv_doc.amount_cents, 0) - coalesce(v_inv_doc.vat_cents, 0))), coalesce(v_inv_doc.vat_cents, 0)) s;
      v_cn_no := next_document_number('credit_note', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
        currency, status, original_document_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'credit_note', v_cn_no, h.order_id,
        v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label, p_amount_cents,
        h.currency, 'issued', v_inv_id,
        jsonb_build_object('reason', p_reason, 'hold_id', h.id, 'refund_destination', coalesce(p_refund_destination, 'wallet'))
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label)
      )
      returning id into v_cn_id;
    elsif v_new_rel > 0 and v_new_rel + v_new_ref >= h.amount_cents and h.order_id is null then
      -- Earlier partial_release recognized v_new_rel without an invoice yet; issue the net commercial_invoice for v_new_rel on close.
      select s.subtotal_part, s.vat_part into v_inv_sub, v_inv_vat from public.split_vat_inclusive(v_new_rel, v_sub, v_vat) s;
      v_inv_no := next_document_number('invoice', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
        currency, status, payment_option, from_proforma_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'commercial_invoice', v_inv_no, null,
        v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label, v_new_rel, v_new_rel,
        h.currency, 'paid', 'payment_protection', h.document_id,
        jsonb_build_object('service', h.service, 'hold_id', h.id, 'payment_option', 'payment_protection', 'released_cents', v_new_rel)
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label)
      )
      returning id into v_inv_id;
      if h.store_order_id is not null then
        update public.dropship_order_intake set invoice_id = coalesce(invoice_id, v_inv_id), updated_at = now() where store_order_id = h.store_order_id;
      end if;
    end if;

    update public.escrow_holds
       set refunded_cents = v_new_ref, status = v_status, invoice_id = coalesce(invoice_id, v_inv_id),
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if v_status = 'refunded' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'refunded', staff_stage = 'refunded', updated_at = now() where id = h.store_order_id;
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values (p_hold_id, h.org_id, 'refunded', 'Refunded to ' || replace(coalesce(p_refund_destination, 'wallet'), '_', ' '), p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.refunded', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'credit_note_id', v_cn_id, 'invoice_id', v_inv_id, 'store_order_id', h.store_order_id, 'destination', coalesce(p_refund_destination, 'wallet'), 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'refunded_cents', v_new_ref, 'credit_note_id', v_cn_id, 'invoice_id', v_inv_id);
  end if;
end $function$;
revoke all on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.ds_escrow_release_revenue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_delta bigint := new.released_cents - old.released_cents;
  so public.store_orders;
  v_j uuid;
  v_div uuid := division_id_of('DS');
  v_items text;
  v_units int;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if new.store_order_id is null or v_delta <= 0 then return new; end if;
  select * into so from public.store_orders where id = new.store_order_id;
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(v_delta, coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0)) s;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', receivable_account(new.org_id, new.currency), 'debit', v_delta, 'credit', 0, 'org', new.org_id),
    jsonb_build_object('account', revenue_account('dropship', new.currency), 'debit', 0, 'credit', v_sub)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(new.currency), 'debit', 0, 'credit', v_vat)
    );
  end if;

  v_j := post_journal('Dropship order ' || coalesce(so.order_number, new.store_order_id::text) || ' · revenue on payment protection release',
    v_entries, 'ds-prot-rev:' || new.id::text || ':' || new.released_cents::text, 'dropship', 'wallet_hold', new.id);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;

  if new.invoice_id is not null and so.id is not null and not exists (select 1 from public.invoice_lines il where il.document_id = new.invoice_id) then
    select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
           coalesce(sum(i.qty), 0)::int into v_items, v_units
      from public.store_order_items i where i.store_order_id = so.id;
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select new.invoice_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (5, coalesce(so.vat_label, 'UAE VAT (5%)'), case when coalesce(so.vat_cents, 0) > 0 then so.vat_cents end),
        (6, 'Pre-release refund adjustment', case when coalesce(new.refunded_cents, 0) > 0 then -new.refunded_cents end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;
    update public.dropship_order_intake set invoice_id = coalesce(invoice_id, new.invoice_id), updated_at = now() where store_order_id = so.id;
  end if;
  return new;
end $function$;
revoke all on function public.ds_escrow_release_revenue() from public, anon, authenticated;
grant execute on function public.ds_escrow_release_revenue() to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. FIN-018 & FIN-011: DS10 partial protection refunds, over-remaining refunds,
--    auto-release after resolved partial-refund disputes, and paid Dropship sample refunds / pre-pack cancellation
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.ds_protection_release_due()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  h record;
  n int := 0;
  v_no text;
begin
  for h in
    select e.id, e.org_id, e.store_order_id, e.amount_cents - e.released_cents - e.refunded_cents as rem
      from public.escrow_holds e
     where e.service = 'dropship' and e.store_order_id is not null and e.status = 'held'
       and (e.dispute_opened_at is null or e.dispute_resolved_at is not null)
       and e.auto_release_at is not null and e.auto_release_at <= now()
     order by e.auto_release_at
     for update skip locked
  loop
    begin
      if h.rem > 0 then
        perform public.execute_escrow_action_internal(h.id, 'release', h.rem, 'Delivered + 7 days, no dispute', null, 'wallet');
        select coalesce(external_order_name, order_number) into v_no from public.store_orders where id = h.store_order_id;
        perform public.ds_order_event(h.store_order_id, h.org_id, 'protection_released', 'Payment released',
          format('%s moved from Held to paid for order %s. The order is complete.', public.ds_order_usd(h.rem), v_no), h.rem);
        n := n + 1;
      end if;
    exception when others then
      perform write_audit('ds_order.protection_release_failed', 'escrow_holds', h.id::text, jsonb_build_object('error', left(sqlerrm, 300)));
    end;
  end loop;
  return n;
end $function$;
revoke all on function public.ds_protection_release_due() from public, anon, authenticated;
grant execute on function public.ds_protection_release_due() to service_role;

CREATE OR REPLACE FUNCTION public.ds10_refund_cap(p_so uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select greatest(0, coalesce(
    x.charged_cents,
    (select e.amount_cents from public.escrow_holds e where e.id = so.escrow_hold_id),
    case when so.kind = 'sample' and so.payment_state = 'paid' then so.total_cents else 0 end,
    0
  ) - coalesce(x.refunded_cents, 0))::bigint
    from public.store_orders so left join public.dropship_order_intake x on x.store_order_id = so.id
   where so.id = p_so
$function$;
revoke all on function public.ds10_refund_cap(uuid) from public, anon, authenticated;
grant execute on function public.ds10_refund_cap(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.ds10_refund_execute(p_case uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.dropship_cases;
  so public.store_orders;
  x public.dropship_order_intake;
  h public.escrow_holds;
  inv public.documents;
  v_amt bigint;
  v_rem bigint;
  v_hold_refund bigint := 0;
  v_excess bigint := 0;
  v_dest text;
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_label text;
  v_msg text;
  v_res jsonb;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into c from public.dropship_cases where id = p_case for update;
  if c.id is null then raise exception 'NOT_FOUND: This case was not found.'; end if;
  if c.status in ('refunded', 'reshipped', 'rejected', 'closed') then raise exception 'CASE_CLOSED: This case is already decided.'; end if;
  v_amt := c.refund_cents;
  if v_amt is null or v_amt <= 0 then raise exception 'INVALID_AMOUNT: Enter the refund amount.'; end if;
  select * into so from public.store_orders where id = c.store_order_id for update;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null and so.kind = 'sample' and so.payment_state = 'paid' then
    insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_option, charged_cents, charged_at)
    values (so.id, so.org_id, so.channel, 'wallet', so.total_cents, so.created_at)
    on conflict (store_order_id) do nothing;
    select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  end if;
  if v_amt > public.ds10_refund_cap(so.id) then
    raise exception 'REFUND_TOO_HIGH: The refund can be at most %, what was paid for this order and not refunded yet.', ds_order_usd(public.ds10_refund_cap(so.id));
  end if;
  v_label := case c.kind when 'lost' then 'lost parcel claim' when 'damaged' then 'damaged parcel claim' else 'return' end;

  h := public.ds10_open_hold(so.id);
  if h.id is not null then
    v_rem := h.amount_cents - h.released_cents - h.refunded_cents;
    v_hold_refund := least(v_amt, v_rem);
    v_excess := v_amt - v_hold_refund;
    v_res := public.execute_escrow_action_internal(h.id, 'refund', v_hold_refund, 'Dropship ' || v_label || ' ' || c.code, auth.uid(), 'wallet');
    select id into v_j from public.journals where idempotency_key = 'escrow-ref:' || h.id::text || ':' || (v_res ->> 'refunded_cents');
    v_cn := nullif(v_res ->> 'credit_note_id', '')::uuid;
    if v_excess = 0 then
      v_dest := 'protection';
    else
      -- Refund remainder > v_rem against the released invoice below (do not truncate v_amt).
      select * into x from public.dropship_order_intake where store_order_id = so.id;
    end if;
  else
    v_excess := v_amt;
  end if;

  if v_dest is null then
    select * into inv from public.documents
     where id = coalesce(x.invoice_id, (select e.invoice_id from public.escrow_holds e where e.id = so.escrow_hold_id));
    if inv.id is null and so.kind <> 'sample' then raise exception 'NO_INVOICE: This order has no invoice to credit yet.'; end if;
    v_dest := case when x.payment_option = 'pay_later' and inv.id is not null and coalesce(inv.paid_cents, 0) < inv.amount_cents then 'invoice' else 'wallet' end;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(
        v_excess,
        coalesce(inv.subtotal_cents, so.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, so.total_cents, 0) - coalesce(inv.vat_cents, so.vat_cents, 0))),
        coalesce(inv.vat_cents, so.vat_cents, 0)
      ) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', refunds_account('USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      case when v_dest = 'wallet'
        then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_excess, 'org', so.org_id)
        else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_excess, 'org', so.org_id) end
    );
    v_j := post_journal('Dropship ' || v_label || ' ' || c.code || ' · order ' || so.order_number || ' · ' || case when v_dest = 'wallet' then 'refund to wallet' else 'invoice credited' end,
      v_entries, 'ds10-refund:' || c.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    if inv.id is not null then
      v_cn := public.ds10_credit_note(so.id, inv.id, v_excess, initcap(v_label) || ' ' || c.code, v_dest, c.code);
      if v_dest = 'invoice' then
        update public.documents set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + v_excess),
               status = case when coalesce(paid_cents, 0) + v_excess >= amount_cents then 'paid' else status end,
               data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', (select number from public.documents where id = v_cn))
         where id = inv.id;
      end if;
    end if;
  end if;

  update public.dropship_order_intake set refunded_cents = refunded_cents + v_amt, updated_at = now() where store_order_id = so.id;
  update public.dropship_cases
     set status = 'refunded', outcome = 'refund', refund_cents = v_amt, refund_destination = v_dest, refund_journal_id = v_j,
         credit_document_id = coalesce(v_cn, credit_document_id), decided_at = coalesce(decided_at, now()), updated_at = now()
   where id = c.id;
  v_msg := format('%s refunded %s for order %s (%s %s).', ds_order_usd(v_amt),
                  case v_dest when 'invoice' then 'against your invoice' else 'to your wallet' end,
                  coalesce(so.external_order_name, so.order_number), v_label, c.code);
  perform public.ds10_case_step(c.id, 'refunded', v_msg);
  perform public.ds_order_event(so.id, so.org_id, 'refunded', case when v_dest = 'invoice' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_amt);
  perform public.ds10_ticket_reply(c.ticket_id, v_msg || coalesce(' ' || c.outcome_message, ''), true);
  perform public.ds10_notify(so.org_id, 'Refund for order ' || coalesce(so.external_order_name, so.order_number), v_msg, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_case.refunded', 'dropship_cases', c.id::text,
    jsonb_build_object('org_id', so.org_id, 'code', c.code, 'amount_cents', v_amt, 'destination', v_dest, 'journal_id', v_j,
                       'credit_note_id', v_cn, 'finance_approval_id', c.finance_approval_id));
  return jsonb_build_object('ok', true, 'code', c.code, 'status', 'refunded', 'refund_cents', v_amt, 'destination', v_dest,
    'credit_note', (select number from public.documents where id = v_cn), 'message', v_msg);
end $function$;
revoke all on function public.ds10_refund_execute(uuid) from public, anon, authenticated;
grant execute on function public.ds10_refund_execute(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.ds_order_cancel_core(p_so uuid, p_reason text, p_source text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  w public.wh_orders;
  l public.wh_order_lines;
  h public.escrow_holds;
  inv public.documents;
  v_reason text := left(coalesce(nullif(btrim(coalesce(p_reason, '')), ''), case when p_source = 'store' then 'Cancelled in the store' else 'Cancelled by the merchant' end), 300);
  v_refund bigint := 0;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_claims text;
  v_msg text;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if so.cancelled_at is not null then
    return jsonb_build_object('ok', true, 'accepted', true, 'already', true, 'store_order_id', so.id, 'order_number', so.order_number);
  end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel) values (so.id, so.org_id, so.channel) returning * into x;
  end if;

  if public.ds_order_packing_started(so.id) then
    v_msg := 'Packing has started, so this order can''t be cancelled. After delivery you can ask for a return from Support.';
    update public.dropship_order_intake set cancel_state = 'rejected', cancel_message = v_msg, updated_at = now() where store_order_id = so.id;
    perform public.ds_order_event(so.id, so.org_id, 'cancel_rejected', 'Cancellation refused', v_msg);
    if p_source = 'store' then perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'reject_cancellation', jsonb_build_object('reason', v_msg)); end if;
    perform write_audit('ds_order.cancel_rejected', 'store_orders', so.id::text, jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason));
    return jsonb_build_object('ok', true, 'accepted', false, 'store_order_id', so.id, 'order_number', so.order_number, 'message', v_msg);
  end if;

  select * into w from public.wh_orders where store_order_id = so.id and status <> 'cancelled' for update;
  if w.id is not null then
    v_claims := coalesce(current_setting('request.jwt.claims', true), '');
    perform set_config('request.jwt.claims', '', true);
    begin
      if w.allocated_at is not null then
        for l in select * from public.wh_order_lines where order_id = w.id order by item_id loop
          perform public.wh_post_order_movement(w.id, l.item_id, 'release', l.qty, format('Order %s cancelled: %s', w.code, v_reason), w.warehouse_code);
        end loop;
      end if;
      update public.wh_orders set status = 'cancelled', cancel_reason = left(v_reason, 500), cancelled_at = now(), updated_at = now() where id = w.id;
    exception when others then
      perform set_config('request.jwt.claims', v_claims, true);
      raise;
    end;
    perform set_config('request.jwt.claims', v_claims, true);
    perform write_audit('wh_order.cancelled', 'wh_orders', w.id::text, jsonb_build_object('code', w.code, 'from', w.status, 'reason', v_reason, 'by', 'dropship_cancel'));
  end if;

  if so.payment_state = 'held' or (x.payment_option = 'protection' and so.escrow_hold_id is not null) then
    select * into h from public.escrow_holds where id = so.escrow_hold_id;
    if h.id is not null and h.amount_cents - h.released_cents - h.refunded_cents > 0 then
      v_refund := h.amount_cents - h.released_cents - h.refunded_cents;
      perform public.execute_escrow_action_internal(h.id, 'refund', v_refund, 'Cancelled before packing: ' || v_reason, auth.uid(), 'wallet');
    end if;
  elsif so.payment_state = 'paid' and x.charged_cents is not null and x.payment_option in ('wallet', 'aggregator', 'pay_later') then
    v_refund := x.charged_cents;
    select * into inv from public.documents where id = x.invoice_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(
        v_refund,
        coalesce(inv.subtotal_cents, so.subtotal_cents, greatest(0::bigint, v_refund - coalesce(inv.vat_cents, so.vat_cents, 0))),
        coalesce(inv.vat_cents, so.vat_cents, 0)
      ) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      case when x.payment_option in ('wallet', 'aggregator')
        then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id)
        else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id) end
    );
    v_j := post_journal('Dropship order ' || so.order_number || ' cancelled before packing · ' || case when x.payment_option in ('wallet', 'aggregator') then 'refund to wallet' else 'invoice credited' end,
      v_entries, 'ds-refund:' || so.id::text, case when x.payment_option in ('wallet', 'aggregator') then 'refunds' else 'dropship' end, 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    if inv.id is not null then
      v_cn_no := next_document_number('credit_note', v_div, now(), inv.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
        currency, status, original_document_id, data
      )
      values (
        so.org_id, v_div, inv.legal_entity_id, 'credit_note', v_cn_no,
        v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, v_refund,
        'USD', 'issued', inv.id,
        jsonb_build_object('service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number, 'reason', v_reason,
                           'refund_destination', case when x.payment_option in ('wallet', 'aggregator') then 'wallet' else 'invoice' end)
          || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
      )
      returning id into v_cn_id;
      if x.payment_option = 'pay_later' then
        update public.documents set paid_cents = amount_cents, status = 'paid',
               data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', v_cn_no, 'settled_by', 'credit_note') where id = inv.id;
      end if;
    end if;
    update public.store_orders set payment_state = 'refunded', updated_at = now() where id = so.id;
  elsif so.payment_state = 'paid' and so.kind = 'sample' and coalesce(so.total_cents, 0) > 0 then
    v_refund := so.total_cents;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(v_refund, coalesce(so.subtotal_cents, greatest(0::bigint, v_refund - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0)) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship_samples', 'USD'), 'debit', v_sub, 'credit', 0),
      jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_j := post_journal('Dropship sample order ' || so.order_number || ' cancelled before packing · refund to wallet',
      v_entries, 'ds-refund:' || so.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    update public.store_orders set payment_state = 'refunded', updated_at = now() where id = so.id;
  end if;

  perform public.cancel_store_order(so.id, v_reason);
  v_msg := case when v_refund > 0 and x.payment_option = 'pay_later' then format('Order %s cancelled. Invoice credited with %s.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                when v_refund > 0 then format('Order %s cancelled. %s returned to your wallet.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                else format('Order %s cancelled. Nothing was charged.', coalesce(so.external_order_name, so.order_number)) end;
  update public.dropship_order_intake
     set cancel_state = 'accepted', cancel_message = v_msg, refunded_cents = refunded_cents + v_refund, credit_document_id = coalesce(v_cn_id, credit_document_id), updated_at = now()
   where store_order_id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'cancel_accepted', 'Cancelled', v_msg, nullif(v_refund, 0));
  if v_refund > 0 then perform public.ds_order_event(so.id, so.org_id, 'refunded', case when x.payment_option = 'pay_later' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_refund); end if;
  perform public.ds_order_channel_task(so.id, so.org_id, so.channel, case when p_source = 'store' then 'accept_cancellation' else 'release_fulfillment' end, jsonb_build_object('reason', v_reason));
  perform write_audit('ds_order.cancelled', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'journal_id', v_j));
  return jsonb_build_object('ok', true, 'accepted', true, 'store_order_id', so.id, 'order_number', so.order_number, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'message', v_msg);
end $function$;
revoke all on function public.ds_order_cancel_core(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ds_order_cancel_core(uuid, text, text) to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. SOP-005: issue_payment_refund enforces step-up 2FA, two-person approval
--    above payments.approval_threshold_cents ($1,000), and inv.paid_cents cap
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.issue_payment_refund(p_org uuid, p_invoice_id uuid, p_amount_cents bigint, p_reason text, p_destination text DEFAULT 'wallet'::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  inv public.documents;
  v_dest text := coalesce(nullif(lower(btrim(coalesce(p_destination, ''))), ''), 'wallet');
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'cn-refund:' || coalesce(p_invoice_id::text, p_org::text) || ':' || p_amount_cents::text);
  v_existing_j uuid;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_credit_acct uuid;
  v_already_credited bigint;
  v_already_ar_credited bigint;
  v_already_cash_refunded bigint;
  v_cash_paid bigint;
  v_threshold bigint := coalesce((select (value #>> '{}')::bigint from public.site_settings where key = 'payments.approval_threshold_cents'), 100000);
  v_usd bigint;
  v_staff_app_id uuid;
  v_fin_app_id uuid;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if v_uid is not null then
    perform public.require_step_up();
    if not (is_staff() and (can('finance', 'approve') or can('finance', 'edit') or is_admin())) then
      raise exception 'FORBIDDEN';
    end if;
  end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'REASON_REQUIRED'; end if;
  if v_dest not in ('wallet', 'cash', 'original_method', 'invoice') then
    raise exception 'INVALID_DESTINATION: %', v_dest;
  end if;

  select id into v_existing_j from public.journals where idempotency_key = v_key;
  if v_existing_j is not null then
    select id, number into v_cn_id, v_cn_no from public.documents where original_document_id = p_invoice_id and doc_type = 'credit_note' order by created_at desc limit 1;
    return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_existing_j, 'repeated', true);
  end if;

  select * into inv from public.documents where id = p_invoice_id for update;
  if inv.id is null then raise exception 'DOCUMENT_NOT_FOUND'; end if;
  if inv.org_id <> p_org then raise exception 'ORG_MISMATCH'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT: refund amount must be positive';
  end if;

  -- Two-person approval required above payments.approval_threshold_cents ($1,000) for signed-in staff callers
  if v_uid is not null then
    v_usd := public.convert_amount(p_amount_cents, inv.currency, 'USD');
    if v_usd > v_threshold then
      select a.id into v_staff_app_id
        from public.staff_approvals a
       where a.kind in ('refund', 'credit_note')
         and a.ref_type = 'document'
         and a.ref_id = inv.id::text
         and a.status = 'approved'
         and a.executed_at is null
         and a.approved_by is not null
         and a.approved_by <> a.requested_by
         and a.amount_minor >= p_amount_cents
       order by a.decided_at desc
       limit 1
       for update;

      if v_staff_app_id is null then
        select f.id into v_fin_app_id
          from public.finance_approvals f
         where f.kind in ('refund', 'credit_note')
           and f.status = 'approved'
           and f.executed_journal_id is null
           and f.approved_by is not null
           and f.approved_by <> f.requested_by
           and f.amount_cents >= p_amount_cents
           and (f.org_id = p_org or (inv.order_id is not null and f.order_id = inv.order_id))
         order by f.decided_at desc
         limit 1
         for update;
      end if;

      if v_staff_app_id is null and v_fin_app_id is null then
        raise exception 'SECOND_APPROVER_REQUIRED: Refunds above % USD require an approved two-person Finance approval', to_char(v_threshold / 100.0, 'FM999,999,990.00');
      end if;
    end if;
  end if;

  v_credit_acct := case
    when v_dest = 'wallet' then wallet_account(inv.org_id, inv.currency)
    when v_dest = 'invoice' then receivable_account(inv.org_id, inv.currency)
    else cash_account(inv.currency)
  end;

  if inv.doc_type = 'proforma_invoice' then
    if v_dest = 'invoice' then raise exception 'INVALID_DESTINATION: proforma refunds go to wallet or cash'; end if;
    if exists (select 1 from public.documents where from_proforma_id = inv.id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled')) then
      raise exception 'PROFORMA_ALREADY_INVOICED: refund against the issued commercial_invoice instead';
    end if;
    if p_amount_cents > coalesce(inv.paid_cents, 0) then
      raise exception 'INVALID_AMOUNT: proforma paid % cents, requested refund % cents', coalesce(inv.paid_cents, 0), p_amount_cents;
    end if;

    v_j := post_journal(
      'Deposit refund (pre-invoice) · Proforma ' || inv.number || ' · ' || btrim(p_reason),
      jsonb_build_array(
        jsonb_build_object('account', receivable_account(inv.org_id, inv.currency), 'debit', p_amount_cents, 'credit', 0, 'org', inv.org_id),
        jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when v_dest = 'wallet' then inv.org_id::text else '' end)
      ),
      v_key, 'refunds', 'document', inv.id
    );
    update public.journals set division_id = inv.division_id where id = v_j;
    update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

    update public.documents
       set paid_cents = greatest(0, coalesce(paid_cents, 0) - p_amount_cents),
           status = case when greatest(0, coalesce(paid_cents, 0) - p_amount_cents) = 0 then 'awaiting_payment' else 'part_paid' end
     where id = inv.id;

    if v_staff_app_id is not null then
      update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = v_staff_app_id;
    elsif v_fin_app_id is not null then
      update public.finance_approvals set status = 'executed', executed_journal_id = v_j where id = v_fin_app_id;
    end if;

    perform write_audit('payment.deposit_refund_no_invoice', 'documents', inv.id::text,
      jsonb_build_object('proforma', inv.number, 'amount_cents', p_amount_cents, 'destination', v_dest, 'reason', p_reason));
    return jsonb_build_object('credit_note_id', null, 'credit_note_number', null, 'journal_id', v_j, 'repeated', false);
  end if;

  if inv.doc_type <> 'commercial_invoice' then
    raise exception 'INVOICE_REQUIRED: a credit note refund must reference an issued commercial_invoice (or proforma_invoice for pre-invoice deposit reversal)';
  end if;

  select coalesce(sum(amount_cents), 0)::bigint,
         coalesce(sum(amount_cents) filter (where coalesce(data ->> 'refund_destination', 'wallet') = 'invoice'), 0)::bigint
    into v_already_credited, v_already_ar_credited
    from public.documents
   where original_document_id = inv.id and doc_type = 'credit_note' and coalesce(status, '') not in ('void', 'cancelled');

  v_already_cash_refunded := v_already_credited - v_already_ar_credited;
  v_cash_paid := greatest(0::bigint, coalesce(inv.paid_cents, 0) - v_already_ar_credited);

  if v_already_credited + p_amount_cents > inv.amount_cents then
    raise exception 'INVALID_AMOUNT: invoice % cents, already credited % cents, requested % cents', inv.amount_cents, v_already_credited, p_amount_cents;
  end if;

  if v_dest = 'invoice' then
    if p_amount_cents > greatest(0::bigint, inv.amount_cents - coalesce(inv.paid_cents, 0)) then
      raise exception 'INVALID_AMOUNT: unpaid invoice balance % cents, requested AR credit % cents', greatest(0::bigint, inv.amount_cents - coalesce(inv.paid_cents, 0)), p_amount_cents;
    end if;
  else
    if v_already_cash_refunded + p_amount_cents > v_cash_paid then
      raise exception 'INVALID_AMOUNT: invoice paid % cents, already refunded % cents, requested % cents (cannot refund unpaid balance to %)', v_cash_paid, v_already_cash_refunded, p_amount_cents, v_dest;
    end if;
  end if;

  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(p_amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;

  v_cn_no := next_document_number('credit_note', inv.division_id, now(), inv.legal_entity_id);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number, order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
    currency, status, original_document_id, data
  )
  values (
    inv.org_id, inv.division_id, inv.legal_entity_id, 'credit_note', v_cn_no, inv.order_id,
    v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, p_amount_cents,
    inv.currency, 'issued', inv.id,
    jsonb_build_object('reason', btrim(p_reason), 'original_invoice', inv.number, 'refund_destination', v_dest, 'currency', inv.currency)
      || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
  )
  returning id into v_cn_id;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', refunds_account(inv.currency), 'debit', v_sub, 'credit', 0)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(inv.currency), 'debit', v_vat, 'credit', 0)
    );
  end if;
  v_entries := v_entries || jsonb_build_array(
    jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when v_dest in ('wallet', 'invoice') then inv.org_id::text else '' end)
  );

  v_j := post_journal('Refund · Credit note ' || v_cn_no || ' (for ' || inv.number || ') · ' || btrim(p_reason), v_entries, v_key, 'refunds', 'document', v_cn_id);
  update public.journals set division_id = inv.division_id where id = v_j;
  update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

  if v_dest = 'invoice' then
    update public.documents
       set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + p_amount_cents),
           status = case when coalesce(paid_cents, 0) + p_amount_cents >= amount_cents then 'paid' else status end,
           data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', v_cn_no)
     where id = inv.id;
  end if;

  if v_staff_app_id is not null then
    update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = v_staff_app_id;
  elsif v_fin_app_id is not null then
    update public.finance_approvals set status = 'executed', executed_journal_id = v_j where id = v_fin_app_id;
  end if;

  perform write_audit('payment.refund_credit_note_issued', 'documents', v_cn_id::text,
    jsonb_build_object('credit_note', v_cn_no, 'original_invoice', inv.number, 'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', p_amount_cents, 'destination', v_dest, 'reason', p_reason));

  return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_j, 'repeated', false);
end $function$;
revoke all on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) from public, anon;
grant execute on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) to authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. DS-008: create_dropship_sample_order checks stock BEFORE wallet debit
-- ─────────────────────────────────────────────────────────────────────────────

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
  v_sellable integer;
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

  -- Lock warehouse stock row for fast_ship variants and refuse out-of-stock samples BEFORE debiting wallet
  if v_prod.fulfilment_type = 'fast_ship' then
    perform 1
      from public.warehouse_stock
     where warehouse_id = public.default_warehouse_code() and item_id = v_var.item_id
       for update;
  end if;
  v_sellable := public.ds_variant_sellable_qty(p_variant_id);
  if v_sellable is not null and v_sellable < p_qty then
    return jsonb_build_object(
      'ok', false, 'code', 'STOCK_SHORT', 'available_qty', v_sellable, 'requested_qty', p_qty,
      'message', 'Not enough stock for this sample order right now.'
    );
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
    product_cents, processing_cents, shipping_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    v_org, 'sample', 'manual', v_idem, 'SAMPLE · ' || v_prod.model_no, btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''), p_shipping_address,
    v_country, 'USD', null, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint,
    v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid,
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
revoke all on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) from public, anon;
grant execute on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) to authenticated, service_role;
