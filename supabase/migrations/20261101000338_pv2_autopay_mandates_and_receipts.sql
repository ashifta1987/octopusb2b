-- =============================================================================
-- Migration 338: PV2-Autopay — Mandate Enforcement, Default-Off Dropship Settings & Direct-Debit Receipts
-- =============================================================================
-- Scope:
--   1. Default dropship_order_settings.auto_pay to FALSE across DDL + DS8 RPCs;
--      respect explicit auto_pay = false while NEVER allowing auto_pay = true
--      to bypass wallet_mandates consent/limit checks.
--   2. Enforce wallet_mandates (active, non-expired, per-txn & period limits,
--      terms/price version) across ALL automated wallet debit callers:
--        - ds_order_charge_core(..., 'auto') / ds_order_try_auto / ds_order_autopay_waiting
--        - ds_billing_charge / ds_billing_jobs (via _pv2_ds_billing_charge_core)
--        - record_ad_click (via wallet_charge_billable_event(..., 'autopay'))
--        - ds10_reweigh_decide(..., 'charge') (via _pv2_ds10_reweigh_charge_core)
--      Keep explicit customer-clicked payments working without mandates:
--        - ds_order_charge ('merchant'), ds_billing_choose_plan ('explicit'),
--          retry_failed_charge(..., p_as_explicit := true), core_submit_rfq,
--          core_request_service, create_dropship_product_request,
--          subscribe_saas_plan, create_dropship_sample_order, etc.
--   3. On missing/invalid mandate for automated callers: zero debit, zero fallback,
--      leave target awaiting payment, record idempotent failed_charges row
--      (AUTOPAY_MANDATE_REQUIRED) + deduped simulated in-app notification.
--   4. Minimal safe receipts (doc_type = 'receipt' + invoice_lines) on
--      pay_event (> 0) and create_dropship_sample_order (> 0), plus linking
--      escrow-released dropship invoices cleanly so Detector 3b & reconciliation stay green.
--
-- Rules: No commercial values; no RLS policy edits; M278 ACL discipline; M321 safe.
-- =============================================================================

-- 1. Default dropship_order_settings.auto_pay OFF by default
alter table public.dropship_order_settings
  alter column auto_pay set default false;

-- 2. Private M278 helpers (_pv2_* so ds8/ds10 function-prefix audits remain isolated)

create or replace function public._pv2_record_autopay_failure(
  p_event_key text,
  p_org uuid,
  p_division_id uuid,
  p_currency text,
  p_service_code text,
  p_stream text,
  p_kind text,
  p_amount_minor bigint,
  p_ref_type text,
  p_ref_id uuid,
  p_memo text,
  p_reason_code text,
  p_reason_detail text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_div uuid;
  v_ev_id uuid;
  v_fc_id uuid;
  v_fc_inserted boolean := false;
begin
  if p_org is null or not exists (select 1 from public.organizations where id = p_org and archived_at is null) then
    return jsonb_build_object('billable_event_id', null, 'failed_charge_id', null);
  end if;

  v_div := coalesce(
    p_division_id,
    case
      when lower(coalesce(v_svc, '')) in ('ads', 'advertising') then null
      else coalesce(public.division_id_of(public.division_code_for_service(v_svc)), public.division_id_of('SRC'))
    end
  );

  if p_amount_minor is not null and p_amount_minor > 0 then
    insert into public.billable_events (
      event_key, org_id, division_id, currency, service_code, stream, kind, mode,
      amount_minor, status, ref_type, ref_id, memo, error_code, created_by
    )
    values (
      p_event_key, p_org, v_div, v_cur::bpchar, v_svc,
      coalesce(nullif(btrim(coalesce(p_stream, '')), ''), lower(v_svc)),
      coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'usage'),
      'autopay', p_amount_minor, 'failed', p_ref_type, p_ref_id, p_memo, p_reason_code, auth.uid()
    )
    on conflict (event_key) do update
      set status = case when public.billable_events.status in ('captured', 'refunded') then public.billable_events.status else 'failed' end,
          error_code = case when public.billable_events.status in ('captured', 'refunded') then public.billable_events.error_code else excluded.error_code end,
          updated_at = now()
    where public.billable_events.org_id = p_org
    returning id into v_ev_id;

    if v_ev_id is null then
      select id into v_ev_id from public.billable_events where event_key = p_event_key and org_id = p_org;
    end if;

    insert into public.failed_charges (
      org_id, division_id, billable_event_id, event_key, service_code, currency,
      amount_minor, mode, ref_type, ref_id, reason_code, reason_detail, status
    )
    values (
      p_org, v_div, v_ev_id, p_event_key, v_svc, v_cur::bpchar,
      p_amount_minor, 'autopay', p_ref_type, p_ref_id, p_reason_code, left(coalesce(p_reason_detail, p_reason_code), 500), 'open'
    )
    on conflict (org_id, event_key) where status in ('open', 'retrying') do update
      set reason_code = excluded.reason_code,
          reason_detail = excluded.reason_detail,
          amount_minor = excluded.amount_minor,
          mode = excluded.mode,
          ref_type = coalesce(excluded.ref_type, public.failed_charges.ref_type),
          ref_id = coalesce(excluded.ref_id, public.failed_charges.ref_id),
          updated_at = now()
    returning id, (xmax = 0) into v_fc_id, v_fc_inserted;

    if v_fc_inserted then
      perform public.audit(
        'wallet.charge_failed', p_org, v_svc, coalesce(p_ref_type, 'billable_event'),
        coalesce(p_ref_id::text, p_event_key), null,
        jsonb_build_object(
          'event_key', p_event_key,
          'failed_charge_id', v_fc_id,
          'reason_code', p_reason_code,
          'amount_minor', p_amount_minor,
          'currency', v_cur,
          'mode', 'autopay'
        )
      );
    end if;
  end if;

  return jsonb_build_object('billable_event_id', v_ev_id, 'failed_charge_id', v_fc_id);
end $fn$;

revoke all on function public._pv2_record_autopay_failure(text, uuid, uuid, text, text, text, text, bigint, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public._pv2_record_autopay_failure(text, uuid, uuid, text, text, text, text, bigint, text, uuid, text, text, text) to service_role;

create or replace function public._pv2_record_captured_billable_event(
  p_event_key text,
  p_org uuid,
  p_division_id uuid,
  p_currency text,
  p_service_code text,
  p_stream text,
  p_kind text,
  p_mode text,
  p_amount_minor bigint,
  p_journal_id uuid,
  p_document_id uuid,
  p_ref_type text,
  p_ref_id uuid,
  p_memo text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_mode text := case when lower(btrim(coalesce(p_mode, 'explicit'))) = 'autopay' then 'autopay' else 'explicit' end;
  v_ev_id uuid;
begin
  insert into public.billable_events (
    event_key, org_id, division_id, currency, service_code, stream, kind, mode,
    amount_minor, status, journal_id, document_id, ref_type, ref_id, memo, error_code, created_by
  )
  values (
    p_event_key, p_org, p_division_id, v_cur::bpchar, p_service_code, p_stream, p_kind, v_mode,
    p_amount_minor, 'captured', p_journal_id, p_document_id, p_ref_type, p_ref_id, p_memo, null, auth.uid()
  )
  on conflict (event_key) do update
    set status = case when public.billable_events.status = 'refunded' then 'refunded' else 'captured' end,
        mode = excluded.mode,
        amount_minor = excluded.amount_minor,
        journal_id = coalesce(public.billable_events.journal_id, excluded.journal_id),
        document_id = coalesce(public.billable_events.document_id, excluded.document_id),
        error_code = null,
        updated_at = now()
  where public.billable_events.org_id = p_org
  returning id into v_ev_id;

  update public.failed_charges
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         resolved_journal_id = coalesce(resolved_journal_id, p_journal_id),
         updated_at = now()
   where org_id = p_org
     and event_key = p_event_key
     and status in ('open', 'retrying');

  return v_ev_id;
end $fn$;

revoke all on function public._pv2_record_captured_billable_event(text, uuid, uuid, text, text, text, text, text, bigint, uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public._pv2_record_captured_billable_event(text, uuid, uuid, text, text, text, text, text, bigint, uuid, uuid, text, uuid, text) to service_role;

create or replace function public._pv2_issue_direct_debit_receipt(
  p_billable_event_id uuid,
  p_org uuid,
  p_division_id uuid,
  p_currency text,
  p_service_code text,
  p_mode text,
  p_amount_minor bigint,
  p_ref_type text,
  p_ref_id uuid,
  p_memo text,
  p_event_key text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_doc_id uuid;
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_entity uuid := public.current_legal_entity_id(now());
  v_no text;
  v_line_svc text;
  v_doc_svc text;
  v_purpose text;
begin
  if p_billable_event_id is null or p_amount_minor is null or p_amount_minor <= 0 then
    return null;
  end if;

  select document_id into v_doc_id from public.billable_events where id = p_billable_event_id;
  if v_doc_id is not null then
    return v_doc_id;
  end if;

  -- Reuse an already-issued active invoice / receipt if the upstream workflow already created one
  if p_ref_type is not null and p_ref_id is not null then
    select d.id into v_doc_id
      from public.documents d
     where d.org_id = p_org
       and d.doc_type in ('commercial_invoice', 'receipt', 'proforma_invoice')
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and (
         (p_ref_type = 'order' and d.order_id = p_ref_id)
         or (p_ref_type = 'store_order' and d.data ->> 'store_order_id' = p_ref_id::text)
         or d.data ->> 'ref_id' = p_ref_id::text
         or d.data ->> 'subscription_id' = p_ref_id::text
         or d.data ->> 'service_request_id' = p_ref_id::text
         or d.data ->> 'rfq_id' = p_ref_id::text
       )
     order by d.created_at asc, d.id asc
     limit 1;
  end if;

  if v_doc_id is null then
    v_no := 'RCT-EV-' || upper(substr(replace(p_billable_event_id::text, '-', ''), 1, 12));
    select id into v_doc_id
      from public.documents
     where org_id = p_org and doc_type = 'receipt' and number = v_no
     limit 1;
  end if;

  if v_doc_id is null then
    v_line_svc := case lower(coalesce(p_service_code, ''))
      when 'dropship' then 'dropship'
      when 'dropship_request' then 'dropship'
      when 'saas' then 'saas'
      when 'ads' then 'advertising'
      when 'advertising' then 'advertising'
      when '3pl' then 'warehouse'
      when 'warehouse' then 'warehouse'
      when 'shipping' then 'shipping'
      when 'brand' then 'brand'
      when 'turnkey' then 'turnkey'
      when 'rfq' then 'sourcing'
      when 'sample' then 'sourcing'
      when 'qc' then 'sourcing'
      when 'factory_audit' then 'sourcing'
      when 'certification' then 'sourcing'
      when 'sourcing' then 'sourcing'
      else 'wallet'
    end;
    v_doc_svc := case lower(coalesce(p_service_code, ''))
      when 'ads' then 'advertising'
      else lower(coalesce(p_service_code, 'wallet'))
    end;
    v_purpose := coalesce(nullif(btrim(coalesce(p_memo, '')), ''), p_service_code || ' wallet debit');

    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label,
      amount_cents, paid_cents, currency, status, payment_option, data
    )
    values (
      p_org, p_division_id, v_entity, 'receipt', v_no,
      p_amount_minor, 0, 0, null,
      p_amount_minor, p_amount_minor, v_cur::bpchar, 'paid', 'pay_now',
      jsonb_strip_nulls(jsonb_build_object(
        'service', v_doc_svc,
        'kind', 'direct_debit_receipt',
        'billable_event_id', p_billable_event_id,
        'event_key', p_event_key,
        'mode', p_mode,
        'method', case when p_mode = 'autopay' then 'wallet_autopay' else 'wallet' end,
        'purpose', v_purpose,
        'reference', p_event_key,
        'ref_type', p_ref_type,
        'ref_id', p_ref_id,
        'service_request_id', case when p_ref_type = 'service_request' then p_ref_id end,
        'rfq_id', case when p_ref_type = 'rfq' then p_ref_id end,
        'store_order_id', case when p_ref_type in ('store_order', 'dropship_sample') then p_ref_id end
      ))
    )
    returning id into v_doc_id;

    insert into public.invoice_lines (
      document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id
    )
    values (
      v_doc_id, v_line_svc, v_purpose, 1, p_amount_minor, p_amount_minor,
      coalesce(p_ref_type, 'billable_event'), coalesce(p_ref_id::text, p_billable_event_id::text)
    );
  end if;

  update public.billable_events
     set document_id = coalesce(document_id, v_doc_id),
         updated_at = now()
   where id = p_billable_event_id;

  return v_doc_id;
end $fn$;

revoke all on function public._pv2_issue_direct_debit_receipt(uuid, uuid, uuid, text, text, text, bigint, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public._pv2_issue_direct_debit_receipt(uuid, uuid, uuid, text, text, text, bigint, text, uuid, text, text) to service_role;

-- 3. Update pay_event to issue receipt + invoice_lines for positive direct debits when missing
create or replace function public.pay_event(
  p_event_key text,
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint,
  p_mode text default 'explicit'::text,
  p_ref_type text default null::text,
  p_ref_id uuid default null::uuid,
  p_memo text default null::text,
  p_kind text default 'usage'::text,
  p_stream text default null::text,
  p_division_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_event_key, '')), '');
  v_cur text := upper(btrim(coalesce(p_currency, current_platform_currency())));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_mode text := lower(btrim(coalesce(p_mode, 'explicit')));
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'usage');
  v_stream text;
  v_div uuid;
  v_ev public.billable_events;
  v_avail bigint;
  v_j uuid;
  v_doc_id uuid;
begin
  if v_key is null then raise exception 'EVENT_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_org is null or not exists (select 1 from public.organizations where id = p_org and archived_at is null) then
    raise exception 'NO_ORG' using errcode = 'P0001';
  end if;
  if v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;
  if v_svc is null then raise exception 'SERVICE_REQUIRED' using errcode = 'P0001'; end if;
  if v_mode not in ('explicit', 'autopay') then
    raise exception 'INVALID_MODE: %', p_mode using errcode = 'P0001';
  end if;

  if p_amount_minor is null then
    raise exception 'RATE_UNSET: rate is not set for service % (%)', v_svc, v_cur using errcode = 'P0001';
  end if;
  if p_amount_minor < 0 then
    raise exception 'INVALID_AMOUNT: negative amount % not allowed', p_amount_minor using errcode = 'P0001';
  end if;

  v_stream := coalesce(
    nullif(btrim(coalesce(p_stream, '')), ''),
    case lower(v_svc)
      when 'rfq' then 'rfq_fees'
      when 'dropship_request' then 'dropship_request_fees'
      when 'ads' then 'ads'
      when 'advertising' then 'ads'
      when 'sample' then 'service_fees'
      when 'qc' then 'service_fees'
      when 'certification' then 'service_fees'
      when 'factory_audit' then 'service_fees'
      when '3pl' then 'service_fees'
      when 'saas' then 'service_fees'
      else lower(v_svc)
    end
  );
  v_div := coalesce(
    p_division_id,
    case
      when v_stream = 'ads' or p_ref_type in ('ad_campaign', 'ad_click') then null
      else coalesce(
        division_id_of(division_code_for_service(v_svc)),
        division_id_of(division_code_for_service(v_stream)),
        division_id_of('SRC')
      )
    end
  );

  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || p_org::text, v_cur)));

  select * into v_ev from public.billable_events where event_key = v_key for update;
  if found then
    if v_ev.org_id <> p_org then
      raise exception 'EVENT_KEY_CONFLICT: event_key already belongs to another organization' using errcode = 'P0001';
    end if;
    if v_ev.status in ('captured', 'refunded') then
      if trim(v_ev.currency) <> v_cur or v_ev.service_code <> v_svc or (v_ev.amount_minor is distinct from p_amount_minor) then
        raise exception 'EVENT_KEY_CONFLICT: event_key already captured with different parameters' using errcode = 'P0001';
      end if;
      return jsonb_build_object(
        'ok', true, 'replayed', true, 'event_id', v_ev.id, 'event_key', v_ev.event_key,
        'status', v_ev.status, 'amount_minor', v_ev.amount_minor, 'currency', trim(v_ev.currency),
        'service_code', v_ev.service_code, 'mode', v_ev.mode, 'journal_id', v_ev.journal_id,
        'document_id', v_ev.document_id
      );
    end if;
  end if;

  if p_amount_minor > 0 then
    perform public.assert_wallet_debit_allowed();
    if v_mode = 'autopay' and not public.wallet_mandate_ok(p_org, v_cur, v_svc, p_amount_minor) then
      raise exception 'AUTOPAY_MANDATE_REQUIRED: Active autopay mandate is required for % (%)', v_svc, v_cur using errcode = 'P0001';
    end if;
    v_avail := public.wallet_available(p_org, v_cur);
    if v_avail < p_amount_minor then
      raise exception 'WALLET_INSUFFICIENT: available % needed % %', v_avail, p_amount_minor, v_cur using errcode = 'P0001';
    end if;
  end if;

  if v_ev.id is null then
    insert into public.billable_events (
      event_key, org_id, division_id, currency, service_code, stream, kind, mode,
      amount_minor, status, ref_type, ref_id, memo, created_by
    )
    values (
      v_key, p_org, v_div, v_cur::bpchar, v_svc, v_stream, v_kind, v_mode,
      p_amount_minor, 'pending', p_ref_type, p_ref_id, p_memo, auth.uid()
    )
    on conflict (event_key) do nothing
    returning * into v_ev;

    if v_ev.id is null then
      select * into v_ev from public.billable_events where event_key = v_key for update;
      if v_ev.org_id <> p_org then
        raise exception 'EVENT_KEY_CONFLICT: event_key already belongs to another organization' using errcode = 'P0001';
      end if;
      if v_ev.status in ('captured', 'refunded') then
        if trim(v_ev.currency) <> v_cur or v_ev.service_code <> v_svc or (v_ev.amount_minor is distinct from p_amount_minor) then
          raise exception 'EVENT_KEY_CONFLICT: event_key already captured with different parameters' using errcode = 'P0001';
        end if;
        return jsonb_build_object(
          'ok', true, 'replayed', true, 'event_id', v_ev.id, 'event_key', v_ev.event_key,
          'status', v_ev.status, 'amount_minor', v_ev.amount_minor, 'currency', trim(v_ev.currency),
          'service_code', v_ev.service_code, 'mode', v_ev.mode, 'journal_id', v_ev.journal_id,
          'document_id', v_ev.document_id
        );
      end if;
    end if;
  end if;

  if p_amount_minor = 0 then
    update public.billable_events
       set amount_minor = 0,
           mode = v_mode,
           memo = coalesce(nullif(btrim(coalesce(p_memo, '')), ''), memo),
           status = 'captured',
           journal_id = null,
           error_code = null,
           updated_at = now()
     where id = v_ev.id;

    perform public.audit(
      'wallet.pay_event_free', p_org, v_svc,
      coalesce(p_ref_type, 'billable_event'), coalesce(p_ref_id::text, v_ev.id::text),
      null, jsonb_build_object('event_key', v_key, 'amount_minor', 0, 'currency', v_cur, 'mode', v_mode)
    );

    return jsonb_build_object(
      'ok', true, 'replayed', false, 'event_id', v_ev.id, 'event_key', v_key,
      'status', 'captured', 'amount_minor', 0, 'currency', v_cur,
      'service_code', v_svc, 'mode', v_mode, 'journal_id', null, 'document_id', null
    );
  end if;

  v_j := public.post_journal(
    coalesce(nullif(btrim(coalesce(p_memo, '')), ''), v_svc || ' charge'),
    jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(p_org, v_cur), 'debit', p_amount_minor, 'credit', 0, 'org', p_org),
      jsonb_build_object('account', public.revenue_account(v_stream, v_cur), 'debit', 0, 'credit', p_amount_minor)
    ),
    'ev:' || v_key,
    v_stream,
    p_ref_type,
    p_ref_id
  );

  if v_div is not null then
    update public.journals set division_id = coalesce(division_id, v_div) where id = v_j;
    update public.ledger_entries set division_id = coalesce(division_id, v_div) where journal_id = v_j;
  end if;

  update public.billable_events
     set amount_minor = p_amount_minor,
         mode = v_mode,
         memo = coalesce(nullif(btrim(coalesce(p_memo, '')), ''), memo),
         status = 'captured',
         journal_id = v_j,
         error_code = null,
         updated_at = now()
   where id = v_ev.id;

  v_doc_id := public._pv2_issue_direct_debit_receipt(
    v_ev.id, p_org, v_div, v_cur, v_svc, v_mode, p_amount_minor,
    p_ref_type, p_ref_id, coalesce(nullif(btrim(coalesce(p_memo, '')), ''), v_ev.memo), v_key
  );

  perform public.audit(
    'wallet.pay_event', p_org, v_svc,
    coalesce(p_ref_type, 'billable_event'), coalesce(p_ref_id::text, v_ev.id::text),
    null, jsonb_build_object('event_key', v_key, 'amount_minor', p_amount_minor, 'currency', v_cur, 'mode', v_mode, 'journal_id', v_j, 'document_id', v_doc_id)
  );

  return jsonb_build_object(
    'ok', true, 'replayed', false, 'event_id', v_ev.id, 'event_key', v_key,
    'status', 'captured', 'amount_minor', p_amount_minor, 'currency', v_cur,
    'service_code', v_svc, 'mode', v_mode, 'journal_id', v_j, 'document_id', v_doc_id
  );
end $function$;

revoke all on function public.pay_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.pay_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) to service_role;

-- 4. Update create_dropship_sample_order to emit a receipt + invoice_lines + billable_events link
create or replace function public.create_dropship_sample_order(
  p_variant_id uuid,
  p_qty integer,
  p_destination_country text,
  p_shipping_method text,
  p_buyer_name text,
  p_buyer_phone text,
  p_shipping_address jsonb,
  p_idempotency_key text,
  p_incoterm text default null::text,
  p_is_test boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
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
  v_spendable_cash bigint;
  v_unit_prod bigint;
  v_var_label text;
  v_order_id uuid;
  v_order_no text;
  v_journal_id uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_div uuid := division_id_of('DS');
  v_vat record;
  v_entries jsonb;
  v_rec_id uuid;
  v_rec_no text;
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
    select id, number into v_rec_id, v_rec_no
      from public.documents
     where org_id = v_org and doc_type = 'receipt' and data ->> 'store_order_id' = v_existing.id::text
     order by created_at desc limit 1;
    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
      'kind', v_existing.kind, 'merchant_status', v_existing.merchant_status, 'payment_state', v_existing.payment_state,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'total_cents', v_existing.total_cents,
      'receipt_id', v_rec_id, 'receipt_number', v_rec_no
    );
  end if;

  perform public.assert_wallet_debit_allowed();

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.'); end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
  end if;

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
  v_spendable_cash := public.wallet_available(v_org, 'USD');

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

    v_rec_no := 'RCT-SMP-' || upper(substr(replace(v_order_id::text, '-', ''), 1, 10));
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
    )
    values (
      v_org, v_div, v_entity, 'receipt', v_rec_no,
      v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label,
      v_total_cents, v_total_cents, 'USD', 'paid', 'pay_now',
      jsonb_build_object(
        'service', 'dropship',
        'kind', 'sample',
        'store_order_id', v_order_id,
        'order_number', v_order_no,
        'method', 'wallet',
        'reference', v_order_no,
        'purpose', 'Dropship sample order · ' || v_order_no,
        'title', 'Dropship sample order · ' || v_order_no
      ) || public.uae_vat_json(v_entity, v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
    )
    returning id into v_rec_id;

    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (
      v_rec_id, 'dropship',
      format('Sample order %s · %s × %s (%s %s)', v_order_no, p_qty, coalesce(v_prod.model_no, v_prod.title), v_country, v_incoterm),
      p_qty, round(v_sub_cents::numeric / p_qty::numeric)::bigint, v_sub_cents, 'dropship_sample', v_order_id::text
    );
    if coalesce(v_vat.vat_cents, 0) > 0 then
      insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
      values (v_rec_id, 'dropship', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v_order_id::text);
    end if;

    perform public._pv2_record_captured_billable_event(
      'ds-sample:' || v_order_id::text, v_org, v_div, 'USD', 'sample', 'dropship_samples', 'usage', 'explicit',
      v_total_cents, v_journal_id, v_rec_id, 'dropship_sample', v_order_id, 'Dropship sample order ' || v_order_no
    );
  end if;

  perform public.emit_dropship_domain_event('store_order.paid', 'store_order', v_order_id, 'store_order:' || v_order_id::text || ':paid',
    jsonb_build_object('store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample'), v_div, false);
  perform public.process_dropship_domain_events(25);
  select * into v_existing from public.store_orders where id = v_order_id;

  perform write_audit('dropship.sample_order_paid', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'kind', 'sample', 'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_total_cents, 'journal_id', v_journal_id, 'receipt_id', v_rec_id, 'receipt_number', v_rec_no));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample',
    'receipt_id', v_rec_id, 'receipt_number', v_rec_no,
    'payment_state', v_existing.payment_state, 'merchant_status', v_existing.merchant_status,
    'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'vat_label', v_vat.vat_label, 'total_cents', v_total_cents,
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_total_cents)
  );
end $function$;

revoke all on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) from public, anon;
grant execute on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) to authenticated, service_role;

-- 5. Dropship order autopay (ds_order_charge_core, ds_order_try_auto, ds_order_autopay_waiting, settings defaults)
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
      select sc.id into v_store_conn_id
        from public.store_connections sc
       where sc.org_id = so.org_id
         and sc.platform = so.channel
         and sc.status = 'active'
       order by sc.connected_at desc nulls last, sc.created_at desc
       limit 1;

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

create or replace function public.ds_order_try_auto(p_so uuid)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v jsonb;
  v_org uuid;
  v_st public.dropship_order_settings;
begin
  select org_id into v_org from public.store_orders where id = p_so;
  select * into v_st from public.dropship_order_settings where org_id = v_org;

  if v_st.org_id is not null and not v_st.auto_pay then
    return jsonb_build_object('ok', false, 'code', 'AUTO_PAY_OFF', 'message', 'Automatic payment is off; pay this order from the Orders page.');
  end if;

  if v_st.org_id is null and not exists (
    select 1 from public.wallet_mandates wm
     where wm.org_id = v_org
       and wm.service_code = 'dropship'
       and wm.currency = 'USD'::bpchar
       and wm.status = 'active'
       and (wm.expires_at is null or wm.expires_at > now())
  ) then
    return jsonb_build_object('ok', false, 'code', 'AUTO_PAY_OFF', 'message', 'Automatic payment is off by default; grant a Dropship auto-debit mandate or pay from the Orders page.');
  end if;

  begin
    v := public.ds_order_charge_core(p_so, null, 'auto');
  exception when others then
    v := public.ds_order_err(sqlerrm);
  end;
  return v;
end $function$;

revoke all on function public.ds_order_try_auto(uuid) from public, anon, authenticated;
grant execute on function public.ds_order_try_auto(uuid) to service_role;

create or replace function public.ds_order_autopay_waiting()
returns integer
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  o record;
  r record;
  v jsonb;
  n int := 0;
begin
  for o in
    select distinct so.org_id
      from public.store_orders so
      join public.dropship_order_intake x on x.store_order_id = so.id
      join public.company_services cs on cs.org_id = so.org_id and cs.service = 'dropship' and cs.status = 'on'
      join public.organizations org on org.id = so.org_id and org.kyc_status = 'verified'::public.kyc_status
     where so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null
       and (
         exists (select 1 from public.dropship_order_settings s where s.org_id = so.org_id and s.auto_pay = true)
         or (
           not exists (select 1 from public.dropship_order_settings s where s.org_id = so.org_id)
           and exists (
             select 1 from public.wallet_mandates wm
              where wm.org_id = so.org_id
                and wm.service_code = 'dropship'
                and wm.currency = 'USD'::bpchar
                and wm.status = 'active'
                and (wm.expires_at is null or wm.expires_at > now())
           )
         )
       )
  loop
    for r in
      select so.id from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id
       where so.org_id = o.org_id and so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null
       order by so.created_at, so.order_number
    loop
      begin
        v := public.ds_order_charge_core(r.id, null, 'auto');
      exception when others then
        v := public.ds_order_err(sqlerrm);
      end;
      if coalesce((v ->> 'ok')::boolean, false) then n := n + 1;
      elsif (v ->> 'code') in ('WALLET_INSUFFICIENT', 'WALLET_DISABLED', 'DEBITS_PAUSED') then exit;
      end if;
    end loop;
  end loop;
  return n;
end $function$;

revoke all on function public.ds_order_autopay_waiting() from public, anon, authenticated;
grant execute on function public.ds_order_autopay_waiting() to service_role;

create or replace function public.ds_order_settings_save(p_payment_mode text, p_auto_pay boolean)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_org uuid := public.assert_dropship_new_activity(null);
  v_mode text := lower(btrim(coalesce(p_payment_mode, '')));
  v_auto boolean := coalesce(p_auto_pay, false);
begin
  perform ds_feature_guard('orders');
  if v_mode not in ('wallet', 'protection', 'pay_later') or (v_mode = 'pay_later' and not public.ds_order_pay_later_ok(v_org)) then
    raise exception 'INVALID_INPUT: Choose how new orders are paid.';
  end if;
  if v_mode = 'protection' and exists (select 1 from public.payment_option_settings m where m.service = 'dropship' and m.option = 'payment_protection' and not m.enabled) then
    raise exception 'OPTION_DISABLED: Payment protection is switched off by Octopus at the moment.';
  end if;
  insert into public.dropship_order_settings (org_id, payment_mode, auto_pay, saved_at, saved_by)
  values (v_org, v_mode, v_auto, now(), auth.uid())
  on conflict (org_id) do update set payment_mode = excluded.payment_mode, auto_pay = excluded.auto_pay, saved_at = now(), saved_by = auth.uid();
  perform write_audit('ds_order.settings_saved', 'dropship_order_settings', v_org::text, jsonb_build_object('org_id', v_org, 'payment_mode', v_mode, 'auto_pay', v_auto));
  return jsonb_build_object('ok', true, 'payment_mode', v_mode, 'auto_pay', v_auto);
end $function$;

revoke all on function public.ds_order_settings_save(text, boolean) from public, anon;
grant execute on function public.ds_order_settings_save(text, boolean) to authenticated, service_role;

create or replace function public.ds_wallet_get()
returns jsonb
language plpgsql
stable security definer
set search_path = 'public'
as $function$
declare
  v_org uuid := ds_org_read();
  st public.dropship_order_settings;
  v_credit boolean;
  v_wait record;
  v_held record;
begin
  select * into st from public.dropship_order_settings where org_id = v_org;
  select coalesce(credit_eligible, false) into v_credit from public.organizations where id = v_org;
  select count(*)::int n, coalesce(sum(so.total_cents), 0)::bigint cents into v_wait
    from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id
   where so.org_id = v_org and so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null;
  select count(*)::int n into v_held from public.escrow_holds e
   where e.org_id = v_org and e.service = 'dropship' and e.store_order_id is not null and e.status in ('held', 'partially_released', 'disputed');
  return jsonb_build_object(
    'orders_on', dropship_feature_on('orders'),
    'dropship_status', coalesce((select status from public.company_services where org_id = v_org and service = 'dropship'), 'off'),
    'available_cents', wallet_balance(v_org, 'USD'),
    'held_cents', public.ds_order_held_cents(v_org),
    'held_orders', v_held.n,
    'waiting_orders', v_wait.n,
    'waiting_cents', v_wait.cents,
    'expiry_days', public.ds_order_expiry_days(),
    'protection_days', coalesce((select auto_release_days from public.payment_option_settings where service = 'dropship' and option = 'payment_protection'), 7),
    'protection_enabled', coalesce((select enabled from public.payment_option_settings where service = 'dropship' and option = 'payment_protection'), true),
    'settings', jsonb_build_object('payment_mode', coalesce(st.payment_mode, 'wallet'), 'auto_pay', coalesce(st.auto_pay, false), 'saved', st.org_id is not null),
    'pay_later', case when v_credit then public.ds_order_pay_later_ok(v_org) end);
end $function$;

revoke all on function public.ds_wallet_get() from public, anon;
grant execute on function public.ds_wallet_get() to authenticated, service_role;

create or replace function public.ds_orders_page()
returns jsonb
language plpgsql
stable security definer
set search_path = 'public'
as $function$
declare
  v_org uuid := ds_org_read();
  st public.dropship_order_settings;
  v_status text;
  v_rows jsonb;
  v_credit boolean;
begin
  perform ds_feature_guard('orders');
  select * into st from public.dropship_order_settings where org_id = v_org;
  select status into v_status from public.company_services where org_id = v_org and service = 'dropship';
  select coalesce(credit_eligible, false) into v_credit from public.organizations where id = v_org;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.order_number desc), '[]'::jsonb) into v_rows from (
    select so.id, so.order_number, so.external_order_name, so.channel, so.kind, so.created_at, so.destination_country, so.incoterm, so.shipping_method,
           so.total_cents, so.product_cents, so.processing_cents, so.shipping_cents, so.payment_state, so.merchant_status,
           so.cancelled_at, so.delivered_at, public.ds_order_buyer_short(so.buyer_name) as buyer,
           (select coalesce(jsonb_agg(jsonb_build_object('title', i.title_snapshot, 'variant', i.variant_label, 'qty', i.qty, 'model_no', i.model_no) order by i.created_at, i.id), '[]'::jsonb)
              from public.store_order_items i where i.store_order_id = so.id) as items,
           coalesce(x.other_items_count, 0) as other_items, x.hold_code, x.hold_message, x.address_issue, x.payment_option, x.payment_due_at, x.expired_at,
           case when x.payment_due_at is not null and so.payment_state = 'unpaid' and so.cancelled_at is null
                then greatest(0, ceil(extract(epoch from (x.payment_due_at - now())) / 86400.0))::int end as days_left,
           x.cancel_state, x.cancel_message, x.problem_code, coalesce(x.refunded_cents, 0) as refunded_cents, x.last_charge_error, x.charged_at,
           coalesce(x.test_order, false) as test_order,
           d.number as invoice_number, d.due_at as invoice_due_at, d.status as invoice_status,
           eh.status as protection_status, eh.auto_release_at as protection_release_at,
           coalesce((select w.tracking_token from public.wh_orders w where w.store_order_id = so.id and w.tracking_token is not null limit 1),
                    (select sh.tracking_token from public.shipments sh where sh.store_order_id = so.id and sh.tracking_token is not null order by sh.created_at desc limit 1)) as track_token,
           so.shipping_address as address
      from public.store_orders so
      left join public.dropship_order_intake x on x.store_order_id = so.id
      left join public.documents d on d.id = coalesce(x.invoice_id, (select e2.invoice_id from public.escrow_holds e2 where e2.id = so.escrow_hold_id))
      left join public.escrow_holds eh on eh.id = so.escrow_hold_id
     where so.org_id = v_org
     order by so.created_at desc
     limit 200) r;
  return jsonb_build_object(
    'dropship_status', coalesce(v_status, 'off'),
    'wallet', jsonb_build_object('available_cents', wallet_balance(v_org, 'USD'), 'held_cents', public.ds_order_held_cents(v_org)),
    'settings', jsonb_build_object('payment_mode', coalesce(st.payment_mode, 'wallet'), 'auto_pay', coalesce(st.auto_pay, false), 'saved', st.org_id is not null),
    'pay_later', case when v_credit then public.ds_order_pay_later_ok(v_org) end,
    'expiry_days', public.ds_order_expiry_days(),
    'store_connected', exists (select 1 from public.store_connections c where c.org_id = v_org and c.status = 'active'),
    'rows', v_rows);
end $function$;

revoke all on function public.ds_orders_page() from public, anon;
grant execute on function public.ds_orders_page() to authenticated, service_role;

-- 6. Dropship plan subscription billing: _pv2_ds_billing_charge_core, ds_billing_charge, ds_billing_choose_plan, ds_billing_jobs
create or replace function public._pv2_ds_billing_charge_core(
  p_org uuid,
  p_mode text default 'autopay'
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  s public.saas_billing_settings;
  sub public.dropship_plan_subscriptions;
  p public.dropship_plans;
  v_mode text := case when lower(btrim(coalesce(p_mode, 'autopay'))) = 'explicit' then 'explicit' else 'autopay' end;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_total bigint;
  v_start timestamptz;
  v_end timestamptz;
  v_avail bigint;
  v_charge uuid;
  v_inv uuid;
  v_no text;
  v_j uuid;
  v_desc text;
  v_entries jsonb;
  v_ev_key text;
  v_fail jsonb;
  v_fc_id uuid;
  v_be_id uuid;
begin
  select * into s from public.saas_billing_settings where id = 1;
  select * into sub from public.dropship_plan_subscriptions where org_id = p_org for update;
  if not coalesce(s.enabled, false) or sub.org_id is null then return jsonb_build_object('ok', false, 'code', 'BILLING_OFF'); end if;
  if sub.status in ('free', 'free_forever', 'cancelled') then return jsonb_build_object('ok', false, 'code', 'NOTHING_TO_CHARGE'); end if;
  if sub.plan_code is null or sub.plan_approved_at is null then return jsonb_build_object('ok', false, 'code', 'PLAN_NOT_APPROVED'); end if;
  if exists (select 1 from public.store_connections c where c.org_id = p_org and c.status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'SHOPIFY_BILLING', 'message', 'Billed through Shopify once your store is connected.');
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to pay for your Dropship plan.');
  end if;
  select * into p from public.dropship_plans where code = sub.plan_code;
  if p.price_cents is null then return jsonb_build_object('ok', false, 'code', 'PRICE_NOT_SET'); end if;

  v_start := case
    when sub.status = 'trial' then least(coalesce(sub.trial_ends_at, now()), now())
    when sub.status = 'active' and sub.current_period_end is not null then sub.current_period_end
    else now() end;
  v_start := date_trunc('second', v_start);
  if sub.status = 'active' and sub.current_period_end is not null and sub.current_period_end > now() then
    return jsonb_build_object('ok', true, 'already_paid', true, 'period_end', sub.current_period_end);
  end if;
  v_end := v_start + interval '1 month';
  if exists (select 1 from public.dropship_plan_charges c where c.org_id = p_org and c.period_start = v_start) then
    return jsonb_build_object('ok', true, 'already_paid', true);
  end if;

  perform public.assert_wallet_debit_allowed();

  select * into v_vat from public.compute_uae_vat(v_entity, p_org, p.price_cents);
  v_total := v_vat.total_cents;
  -- Reuse open failed billing cycle key while in grace/paused so hourly cron stays idempotent (1 row per billing attempt)
  if sub.status in ('grace', 'paused') then
    select fc.event_key into v_ev_key
      from public.failed_charges fc
     where fc.org_id = p_org
       and fc.ref_type = 'dropship_plan_charge'
       and fc.status in ('open', 'retrying')
     order by fc.created_at desc
     limit 1;
  end if;
  v_ev_key := coalesce(v_ev_key, 'ds-plan:' || p_org::text || ':' || to_char(v_start at time zone 'UTC', 'YYYYMMDDHH24MISS'));
  v_desc := format('Octopus Dropship plan · %s · %s – %s', p.name, to_char(v_start at time zone 'UTC', 'DD Mon YYYY'), to_char(v_end at time zone 'UTC', 'DD Mon YYYY'));

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, 'USD')));

  if v_mode = 'autopay' and v_total > 0 and not public.wallet_mandate_ok(p_org, 'USD', 'saas', v_total) then
    update public.dropship_plan_subscriptions
       set last_charge_error = 'AUTOPAY_MANDATE_REQUIRED',
           status = case when status in ('grace', 'paused') then status else 'grace' end,
           grace_ends_at = case when status in ('grace', 'paused') then grace_ends_at else now() + make_interval(days => s.grace_days) end,
           updated_at = now()
     where org_id = p_org returning * into sub;

    v_fail := public._pv2_record_autopay_failure(
      v_ev_key, p_org, v_div, 'USD', 'saas', 'service_fees', 'subscription',
      v_total, 'dropship_plan_charge', null, v_desc,
      'AUTOPAY_MANDATE_REQUIRED',
      'Active auto-debit mandate within limits is required for subscription billing (USD).'
    );
    v_fc_id := nullif(v_fail ->> 'failed_charge_id', '')::uuid;
    v_be_id := nullif(v_fail ->> 'billable_event_id', '')::uuid;

    perform ds_notify(
      p_org, null, 'Auto-debit consent required for plan renewal',
      format('Your %s plan costs %s a month and needs an active Platform subscription auto-debit mandate within limits before automatic renewal can proceed.',
             p.name, ds12_usd(v_total)),
      '/account/wallet#auto-debit',
      'ds-plan-mandate:' || v_ev_key
    );

    return jsonb_build_object(
      'ok', false,
      'code', 'AUTOPAY_MANDATE_REQUIRED',
      'status', 'awaiting_payment',
      'event_key', v_ev_key,
      'billable_event_id', v_be_id,
      'failed_charge_id', v_fc_id,
      'fallback_attempted', false,
      'needed_cents', v_total,
      'period_start', v_start,
      'period_end', v_end,
      'message', 'Active auto-debit mandate within limits is required for automatic plan billing.'
    );
  end if;

  v_avail := wallet_available(p_org, 'USD');
  if v_avail < v_total then
    update public.dropship_plan_subscriptions
       set last_charge_error = 'WALLET_INSUFFICIENT',
           status = case when status in ('grace', 'paused') then status else 'grace' end,
           grace_ends_at = case when status in ('grace', 'paused') then grace_ends_at else now() + make_interval(days => s.grace_days) end,
           updated_at = now()
     where org_id = p_org returning * into sub;
    perform ds_notify(p_org, null, 'Plan fee not paid: add funds',
      format('Your %s plan costs %s a month and your wallet has %s. Add funds before %s; after that new pushes pause. Paid orders keep shipping.',
             p.name, ds12_usd(v_total), ds12_usd(v_avail), to_char(coalesce(sub.grace_ends_at, now()) at time zone 'UTC', 'DD Mon YYYY')),
      '/account/dropship/wallet#add-funds', 'ds-plan-unpaid:' || p_org::text || ':' || to_char(coalesce(sub.grace_ends_at, v_start), 'YYYYMMDD'));
    return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'status', 'awaiting_payment', 'available_cents', v_avail, 'needed_cents', v_total,
      'fallback_attempted', false,
      'message', format('Not enough in your wallet: you have %s and the plan costs %s.', ds12_usd(v_avail), ds12_usd(v_total)));
  end if;

  insert into public.dropship_plan_charges (org_id, plan_code, period_start, period_end, amount_cents, legal_entity_id)
  values (p_org, p.code, v_start, v_end, v_total, v_entity) returning id into v_charge;
  v_no := next_document_number('invoice', v_div, now(), v_entity);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
  )
  values (
    p_org, v_div, v_entity, 'commercial_invoice', v_no,
    p.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, v_total, 'USD', 'paid', 'pay_now',
    jsonb_build_object('service', 'dropship', 'kind', 'plan_fee', 'title', v_desc, 'plan_code', p.code, 'plan_name', p.name,
                       'period_start', v_start, 'period_end', v_end, 'payment_option', 'wallet', 'plan_charge_id', v_charge)
      || public.uae_vat_json(v_entity, p.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_inv;
  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_inv, 'dropship', v_desc, 1, p.price_cents, p.price_cents, 'dropship_plan_charge', v_charge::text);
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv, 'dropship', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v_charge::text);
  end if;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', wallet_account(p_org, 'USD'), 'debit', v_total, 'credit', 0, 'org', p_org),
    jsonb_build_object('account', revenue_account('service_fees', 'USD'), 'debit', 0, 'credit', p.price_cents)
  );
  if v_vat.vat_cents > 0 then
    v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents));
  end if;
  v_j := post_journal(v_desc || ' · ' || v_no || ' · paid from wallet', v_entries,
    v_ev_key, 'dropship', 'dropship_plan_charge', v_charge);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;
  update public.dropship_plan_charges set journal_id = v_j, invoice_id = v_inv where id = v_charge;
  update public.dropship_plan_subscriptions
     set status = 'active', channel = 'wallet', current_period_start = v_start, current_period_end = v_end,
         grace_ends_at = null, paused_at = null, last_charge_error = null, updated_at = now()
   where org_id = p_org;

  perform public._pv2_record_captured_billable_event(
    v_ev_key, p_org, v_div, 'USD', 'saas', 'service_fees', 'subscription', v_mode,
    v_total, v_j, v_inv, 'dropship_plan_charge', v_charge, v_desc
  );

  update public.failed_charges
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         resolved_journal_id = coalesce(resolved_journal_id, v_j),
         updated_at = now()
   where org_id = p_org
     and ref_type = 'dropship_plan_charge'
     and status in ('open', 'retrying');

  perform ds_notify(p_org, null, format('Plan invoice %s: %s', v_no, ds12_usd(v_total)),
    format('%s paid from your wallet. It is on your weekly statement.', v_desc), '/account/dropship/billing', 'ds-plan-paid:' || v_charge::text);
  perform write_audit('ds_plan.charged', 'dropship_plan_charges', v_charge::text,
    jsonb_build_object('org_id', p_org, 'plan', p.code, 'subtotal_cents', p.price_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'invoice', v_no, 'journal_id', v_j,
                       'period_start', v_start, 'period_end', v_end, 'mode', v_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'invoice_number', v_no, 'invoice_id', v_inv, 'journal_id', v_j, 'subtotal_cents', p.price_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'period_start', v_start, 'period_end', v_end);
end $function$;

revoke all on function public._pv2_ds_billing_charge_core(uuid, text) from public, anon, authenticated;
grant execute on function public._pv2_ds_billing_charge_core(uuid, text) to service_role;

create or replace function public.ds_billing_charge(p_org uuid)
returns jsonb
language sql
security definer
set search_path = 'public'
as $function$
  select public._pv2_ds_billing_charge_core(p_org, 'autopay');
$function$;

revoke all on function public.ds_billing_charge(uuid) from public, anon, authenticated;
grant execute on function public.ds_billing_charge(uuid) to service_role;

create or replace function public.ds_billing_choose_plan(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_org uuid;
  v jsonb;
  p public.dropship_plans;
  sub public.dropship_plan_subscriptions;
  v_res jsonb := null;
begin
  perform ds_feature_guard('billing');
  v_org := assert_dropship_new_activity();
  perform ds_assert_role(v_org, 'plan');
  v := ds_plan_state(v_org);
  if not (v ->> 'billing_enabled')::boolean then
    raise exception 'BILLING_OFF: Plans are free while plan fees are off. There is nothing to choose yet.';
  end if;
  if (v ->> 'free_forever')::boolean then raise exception 'FREE_FOREVER: Your company uses Octopus Dropship free. No plan is needed.'; end if;
  if v ->> 'channel' = 'shopify' then
    raise exception 'SHOPIFY_BILLING: Your plan is billed through Shopify once your store is connected. You approve it in Shopify.';
  end if;
  select * into p from public.dropship_plans where code = lower(btrim(coalesce(p_code, ''))) and active;
  if p.code is null or p.price_cents is null then raise exception 'NOT_FOUND: This plan is not available.'; end if;
  if p.live_products_limit is not null and (v -> 'usage' ->> 'live_products')::int > p.live_products_limit then
    raise exception 'OVER_LIMIT: % products are over the % limit. Unlink % product(s) in Pushed products first.',
      (v -> 'usage' ->> 'live_products')::int - p.live_products_limit, p.name, (v -> 'usage' ->> 'live_products')::int - p.live_products_limit;
  end if;
  if p.stores_limit is not null and (v -> 'usage' ->> 'stores')::int > p.stores_limit then
    raise exception 'OVER_LIMIT: The % plan allows % connected store(s). Disconnect a store first.', p.name, p.stores_limit;
  end if;
  sub := ds_billing_ensure(v_org);
  update public.dropship_plan_subscriptions
     set plan_code = p.code, plan_approved_at = now(), plan_approved_user = auth.uid(), channel = 'wallet', updated_at = now()
   where org_id = v_org returning * into sub;
  if sub.status in ('grace', 'paused') then
    -- Customer explicitly clicked Choose/Approve plan -> explicit wallet charge (no autopay mandate required)
    v_res := public._pv2_ds_billing_charge_core(v_org, 'explicit');
  end if;
  perform write_audit('ds_plan.chosen', 'dropship_plan_subscriptions', v_org::text,
    jsonb_build_object('org_id', v_org, 'plan', p.code, 'status', sub.status, 'charge', v_res));
  return jsonb_build_object('ok', true, 'plan_code', p.code, 'plan_name', p.name,
    'status', (select status from public.dropship_plan_subscriptions where org_id = v_org), 'charge', v_res);
end $function$;

revoke all on function public.ds_billing_choose_plan(text) from public, anon;
grant execute on function public.ds_billing_choose_plan(text) to authenticated, service_role;

create or replace function public.ds_billing_jobs()
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  s public.saas_billing_settings;
  r record;
  v jsonb;
  v_started int := 0;
  v_charged int := 0;
  v_failed int := 0;
  v_grace int := 0;
  v_paused int := 0;
  v_reminders int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('cron:ds_billing_jobs')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;
  select * into s from public.saas_billing_settings where id = 1;
  if not s.enabled and s.scheduled_start is not null and s.scheduled_start <= now() and s.pending_enabled is null and s.approved_by is not null then
    perform set_config('octopus.saas_switch', 'on', true);
    update public.saas_billing_settings set enabled = true, enabled_at = now(), scheduled_start = null, updated_at = now() where id = 1;
    perform set_config('octopus.saas_switch', '', true);
    perform write_audit('saas_billing.started_on_date', 'saas_billing_settings', '1', jsonb_build_object('at', now()));
    select * into s from public.saas_billing_settings where id = 1;
  end if;
  if not s.enabled then
    return jsonb_build_object('enabled', false);
  end if;
  for r in select cs.org_id from public.company_services cs
            where cs.service = 'dropship' and cs.status in ('on', 'paused')
              and not exists (select 1 from public.dropship_plan_subscriptions x where x.org_id = cs.org_id) loop
    perform ds_billing_ensure(r.org_id);
    v_started := v_started + 1;
  end loop;

  for r in select x.* from public.dropship_plan_subscriptions x
            where x.status in ('trial', 'active', 'grace', 'paused')
              and not exists (select 1 from public.store_connections c where c.org_id = x.org_id and c.status = 'active')
            order by x.org_id loop
    if r.status = 'trial' and r.trial_ends_at > now() then
      if r.trial_ends_at - now() <= interval '7 days' and r.plan_approved_at is null then
        perform ds_notify(r.org_id, null,
          format('Free trial: %s days left', greatest(1, ceil(extract(epoch from (r.trial_ends_at - now())) / 86400.0))::int),
          format('Choose and approve your plan before %s to keep pushing products. Nothing is charged before then.', to_char(r.trial_ends_at at time zone 'UTC', 'DD Mon YYYY')),
          '/account/dropship/billing',
          'ds-plan-trial-' || case when r.trial_ends_at - now() <= interval '2 days' then '2' else '7' end || ':' || r.org_id::text || ':' || to_char(r.trial_ends_at, 'YYYYMMDD'));
        v_reminders := v_reminders + 1;
      end if;
    elsif r.status = 'trial' then
      if r.plan_approved_at is not null and r.plan_code is not null then
        begin
          v := ds_billing_charge(r.org_id);
        exception when others then
          v := public.ds_order_err(sqlerrm);
        end;
        if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; else v_failed := v_failed + 1; end if;
      else
        update public.dropship_plan_subscriptions
           set status = 'grace', grace_ends_at = r.trial_ends_at + make_interval(days => s.grace_days), updated_at = now()
         where org_id = r.org_id;
        perform ds_notify(r.org_id, null, 'Approve your plan to keep pushing',
          format('Your free trial ended. New pushes pause on %s. Paid orders keep shipping.', to_char((r.trial_ends_at + make_interval(days => s.grace_days)) at time zone 'UTC', 'DD Mon YYYY')),
          '/account/dropship/billing', 'ds-plan-grace:' || r.org_id::text || ':' || to_char(r.trial_ends_at, 'YYYYMMDD'));
        v_grace := v_grace + 1;
      end if;
    elsif r.status = 'active' and r.current_period_end is not null and r.current_period_end <= now() then
      begin
        v := ds_billing_charge(r.org_id);
      exception when others then
        v := public.ds_order_err(sqlerrm);
      end;
      if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; else v_failed := v_failed + 1; end if;
    elsif r.status in ('grace', 'paused') then
      if r.plan_approved_at is not null and r.plan_code is not null then
        begin
          v := ds_billing_charge(r.org_id);
        exception when others then
          v := public.ds_order_err(sqlerrm);
        end;
        if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; continue; end if;
        if (v ->> 'code') in ('DEBITS_PAUSED', 'WALLET_DISABLED') then v_failed := v_failed + 1; continue; end if;
        if (v ->> 'code') = 'AUTOPAY_MANDATE_REQUIRED' then v_failed := v_failed + 1; continue; end if;
      end if;
      if r.status = 'grace' and r.grace_ends_at is not null and r.grace_ends_at <= now() then
        update public.dropship_plan_subscriptions set status = 'paused', paused_at = now(), updated_at = now() where org_id = r.org_id;
        perform ds_notify(r.org_id, null, 'New pushes are paused',
          'Your plan is not approved or paid, so new pushes are paused. Paid orders keep shipping. Approve your plan in Plan and billing to continue.',
          '/account/dropship/billing', 'ds-plan-paused:' || r.org_id::text || ':' || to_char(now(), 'YYYYMMDD'));
        perform write_audit('ds_plan.paused', 'dropship_plan_subscriptions', r.org_id::text, jsonb_build_object('org_id', r.org_id));
        v_paused := v_paused + 1;
      end if;
    end if;
  end loop;

  for r in select x.org_id, p.orders_month_limit lim, p.name
             from public.dropship_plan_subscriptions x join public.dropship_plans p on p.code = x.plan_code
            where x.status in ('trial', 'active', 'grace', 'paused') and p.orders_month_limit is not null
              and x.orders_limit_month is distinct from date_trunc('month', now())::date loop
    if (select count(*) from public.store_orders so where so.org_id = r.org_id and coalesce(so.kind, 'store') = 'store'
          and so.created_at >= date_trunc('month', now())) >= r.lim then
      update public.dropship_plan_subscriptions set orders_limit_month = date_trunc('month', now())::date, updated_at = now() where org_id = r.org_id;
      perform ds_notify(r.org_id, null, format('Orders this month reached your %s plan (%s)', r.name, r.lim),
        'Orders keep coming in and shipping. Consider a bigger plan in Plan and billing.', '/account/dropship/billing',
        'ds-plan-orders:' || r.org_id::text || ':' || to_char(now(), 'YYYYMM'));
    end if;
  end loop;
  return jsonb_build_object('enabled', true, 'started', v_started, 'charged', v_charged, 'failed', v_failed, 'grace', v_grace,
                            'paused', v_paused, 'reminders', v_reminders);
end $function$;

revoke all on function public.ds_billing_jobs() from public, anon, authenticated;
grant execute on function public.ds_billing_jobs() to service_role;

-- 7. DS10 Reweigh charge core + ds10_reweigh_decide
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
    select sc.id into v_store_conn_id
      from public.store_connections sc
     where sc.org_id = so.org_id
       and sc.platform = so.channel
       and sc.status = 'active'
     order by sc.connected_at desc nulls last, sc.created_at desc
     limit 1;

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

create or replace function public.ds10_reweigh_decide(p_so uuid, p_decision text)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  so public.store_orders;
  v jsonb;
  v_dec text := lower(btrim(coalesce(p_decision, '')));
  v_amt bigint;
  v_id uuid;
begin
  if not public.ds10_staff_edit() then raise exception 'FORBIDDEN: Support or Dropship editors decide re-weigh charges.'; end if;
  if v_dec not in ('charge', 'absorb') then raise exception 'INVALID_INPUT: Choose charge or absorb.'; end if;

  if v_dec = 'charge' then
    return public._pv2_ds10_reweigh_charge_core(p_so, 'autopay');
  end if;

  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.dropship_reweighs where store_order_id = so.id) then raise exception 'ALREADY_DECIDED: This parcel''s weight was already decided.'; end if;
  v := public.ds10_reweigh_calc(so.id);
  if not coalesce((v ->> 'ok')::boolean, false) then raise exception 'NOT_READY: %', v ->> 'reason'; end if;
  v_amt := greatest((v ->> 'amount_cents')::bigint, 0);

  insert into public.dropship_reweighs (store_order_id, org_id, wh_order_id, quoted_weight_g, measured_weight_g, billed_weight_g, tolerance_g, amount_cents,
                                        decision, invoice_id, charge_journal_id, photo_path, dispute_until)
  values (so.id, so.org_id, (v ->> 'wh_order_id')::uuid, (v ->> 'quoted_g')::int, (v ->> 'actual_g')::int, (v ->> 'billed_g')::int, (v ->> 'tolerance_g')::int,
          v_amt, 'absorbed', null, null, v ->> 'photo_path', null)
  returning id into v_id;

  update public.store_orders set actual_pack_weight_g = (v ->> 'actual_g')::int, updated_at = now() where id = so.id;
  update public.failed_charges
     set status = 'cancelled', updated_at = now()
   where org_id = so.org_id
     and event_key = 'ds10-reweigh:' || so.id::text
     and status in ('open', 'retrying');

  perform write_audit('ds_reweigh.absorbed', 'dropship_reweighs', v_id::text,
    jsonb_build_object('org_id', so.org_id, 'store_order_id', so.id, 'amount_cents', v_amt, 'invoice', null, 'journal_id', null));
  return jsonb_build_object('ok', true, 'id', v_id, 'decision', 'absorb', 'amount_cents', v_amt, 'invoice_number', null);
end $function$;

revoke all on function public.ds10_reweigh_decide(uuid, text) from public, anon;
grant execute on function public.ds10_reweigh_decide(uuid, text) to authenticated, service_role;

-- 8. Advertising click billing: route record_ad_click via wallet_charge_billable_event(..., 'autopay')
create or replace function public.record_ad_click(p_campaign uuid, p_fingerprint text)
returns boolean
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  c record;
  v_charge bigint;
  v_ev_key text;
  v_click_id uuid;
  v_res jsonb;
  v_day text := to_char(now() at time zone 'UTC', 'YYYYMMDD');
begin
  select * into c from public.ad_campaigns where id = p_campaign for update;
  if c is null or c.status <> 'active' or not public.setting_bool('ads_enabled') then
    return false;
  end if;

  if exists (
    select 1 from public.ad_clicks
     where campaign_id = p_campaign
       and fingerprint = p_fingerprint
       and created_at > now() - interval '24 hours'
  ) then
    insert into public.ad_clicks (campaign_id, fingerprint, charged_cents, currency, valid)
    values (p_campaign, p_fingerprint, 0, c.currency, false);
    return false;
  end if;

  perform public.assert_wallet_debit_allowed();

  v_charge := c.max_cpc_cents;
  if c.org_id is null or c.spent_today_cents + v_charge > c.daily_budget_cents then
    update public.ad_campaigns
       set status = 'paused',
           pause_reason = case when c.org_id is not null then 'paused_budget' else pause_reason end
     where id = p_campaign;
    return false;
  end if;

  v_ev_key := 'adclick:' || p_campaign::text || ':' || p_fingerprint || ':' || v_day;
  v_click_id := md5(v_ev_key)::uuid;

  v_res := public.wallet_charge_billable_event(
    v_ev_key,
    c.org_id,
    c.currency,
    'ads',
    v_charge,
    'autopay',
    'ad_click',
    v_click_id,
    'Ad click · ' || c.name,
    'usage',
    'ads',
    null::uuid
  );

  if not coalesce((v_res ->> 'ok')::boolean, false) then
    if (v_res ->> 'code') = 'AUTOPAY_MANDATE_REQUIRED' then
      insert into public.notifications (org_id, service, title, body, link, dedupe_key)
      values (
        c.org_id,
        'ads',
        'Auto-debit consent required for ad campaign',
        left(format('Campaign "%s" did not charge a validated click because Advertising CPC auto-debit needs an active mandate within limits.', c.name), 600),
        '/account/wallet#auto-debit',
        'ad-mandate-req:' || p_campaign::text || ':' || v_day
      )
      on conflict (dedupe_key) do nothing;
      return false;
    end if;

    update public.ad_campaigns
       set status = 'paused',
           pause_reason = case when (v_res ->> 'code') = 'WALLET_INSUFFICIENT' then 'paused_wallet' else pause_reason end
     where id = p_campaign;
    return false;
  end if;

  if not coalesce((v_res ->> 'replayed')::boolean, false) then
    insert into public.ad_clicks (id, campaign_id, fingerprint, charged_cents, currency)
    values (v_click_id, p_campaign, p_fingerprint, v_charge, c.currency)
    on conflict (id) do nothing;
    update public.ad_campaigns set spent_today_cents = spent_today_cents + v_charge where id = p_campaign;
  end if;

  return true;
end $function$;

revoke all on function public.record_ad_click(uuid, text) from public, anon, authenticated;
grant execute on function public.record_ad_click(uuid, text) to service_role;

-- 9. Route retry_failed_charge cleanly for domain-specific failed_charges (dropship orders, plans, re-weighs)
create or replace function public.retry_failed_charge(p_failed_charge_id uuid, p_as_explicit boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_is_customer boolean := false;
  v_is_finance boolean := false;
  fc public.failed_charges;
  v_mode text;
  v_res jsonb;
  v_err text;
  v_code text;
  v_opts jsonb;
  v_j uuid;
begin
  select * into fc from public.failed_charges where id = p_failed_charge_id for update;
  if fc.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_jwt_role <> 'service_role' or v_uid is not null then
    if v_uid is null then
      raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
    end if;
    select exists (
      select 1 from public.org_members m
       where m.org_id = fc.org_id and m.user_id = v_uid and m.member_role in ('owner', 'buyer', 'admin')
    ) into v_is_customer;
    v_is_finance := public.is_staff() and (public.can('finance', 'approve') or public.is_admin());
    if not (v_is_customer or v_is_finance) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
    if v_is_finance and not v_is_customer then
      perform public.require_step_up();
    end if;
  end if;

  if fc.status <> 'open' then
    raise exception 'INVALID_TRANSITION: failed charge is %', fc.status using errcode = 'P0001';
  end if;

  if coalesce(p_as_explicit, false) and not v_is_customer then
    raise exception 'FORBIDDEN: only the customer organization can switch a failed autopay charge to explicit payment' using errcode = 'P0001';
  end if;

  v_mode := case when coalesce(p_as_explicit, false) then 'explicit' else fc.mode end;

  begin
    if fc.ref_type = 'store_order' and fc.ref_id is not null and fc.event_key like 'ds-order:%' then
      v_res := public.ds_order_charge_core(fc.ref_id, null, case when v_mode = 'explicit' then 'merchant' else 'auto' end);
      if not coalesce((v_res ->> 'ok')::boolean, false) then
        raise exception '%: %', coalesce(v_res ->> 'code', 'PAYMENT_FAILED'), coalesce(v_res ->> 'message', 'Could not pay order');
      end if;
      select charge_journal_id into v_j from public.dropship_order_intake where store_order_id = fc.ref_id;
    elsif fc.ref_type = 'dropship_plan_charge' and fc.event_key like 'ds-plan:%' then
      v_res := public._pv2_ds_billing_charge_core(fc.org_id, v_mode);
      if not coalesce((v_res ->> 'ok')::boolean, false) then
        raise exception '%: %', coalesce(v_res ->> 'code', 'PAYMENT_FAILED'), coalesce(v_res ->> 'message', 'Could not pay plan');
      end if;
      v_j := nullif(v_res ->> 'journal_id', '')::uuid;
    elsif fc.ref_type = 'dropship_reweigh' and fc.ref_id is not null and fc.event_key like 'ds10-reweigh:%' then
      v_res := public._pv2_ds10_reweigh_charge_core(fc.ref_id, v_mode);
      if not coalesce((v_res ->> 'ok')::boolean, false) then
        raise exception '%: %', coalesce(v_res ->> 'code', 'PAYMENT_FAILED'), coalesce(v_res ->> 'message', 'Could not pay re-weigh');
      end if;
      v_j := nullif(v_res ->> 'journal_id', '')::uuid;
    else
      v_res := public.pay_event(
        fc.event_key, fc.org_id, trim(fc.currency), fc.service_code, fc.amount_minor,
        v_mode, fc.ref_type, fc.ref_id, 'Explicit retry · ' || fc.event_key, 'usage', null, fc.division_id
      );
      v_j := nullif(v_res ->> 'journal_id', '')::uuid;
    end if;

    update public.failed_charges
       set status = 'resolved',
           retry_count = retry_count + 1,
           last_retried_at = now(),
           last_retried_by = v_uid,
           resolved_at = now(),
           resolved_by = v_uid,
           resolved_journal_id = coalesce(resolved_journal_id, v_j),
           updated_at = now()
     where id = fc.id;

    perform public.audit(
      'wallet.failed_charge_retried_ok', fc.org_id, fc.service_code, 'failed_charge', fc.id::text,
      jsonb_build_object('status', 'open', 'reason_code', fc.reason_code),
      jsonb_build_object('status', 'resolved', 'mode', v_mode, 'journal_id', v_j)
    );

    return v_res || jsonb_build_object('failed_charge_id', fc.id, 'retried', true);
  exception when others then
    v_err := sqlerrm;
    v_code := upper(btrim(split_part(v_err, ':', 1)));
    if v_code = '' then v_code := 'PAYMENT_FAILED'; end if;

    update public.failed_charges
       set reason_code = v_code,
           reason_detail = left(v_err, 500),
           retry_count = retry_count + 1,
           last_retried_at = now(),
           last_retried_by = v_uid,
           updated_at = now()
     where id = fc.id;

    perform public.audit(
      'wallet.failed_charge_retry_failed', fc.org_id, fc.service_code, 'failed_charge', fc.id::text,
      jsonb_build_object('status', 'open', 'reason_code', fc.reason_code),
      jsonb_build_object('status', 'open', 'reason_code', v_code, 'mode', v_mode)
    );

    v_opts := public.wallet_payment_recovery_options(fc.org_id, trim(fc.currency), fc.amount_minor);

    return jsonb_build_object(
      'ok', false,
      'code', v_code,
      'status', 'awaiting_payment',
      'failed_charge_id', fc.id,
      'retried', true,
      'currency', trim(fc.currency),
      'available_minor', (v_opts ->> 'available_minor')::bigint,
      'needed_minor', fc.amount_minor,
      'shortfall_minor', (v_opts ->> 'shortfall_minor')::bigint,
      'fallback_attempted', false,
      'payment_options', v_opts -> 'options',
      'message', v_err
    );
  end;
end $function$;

revoke all on function public.retry_failed_charge(uuid, boolean) from public, anon;
grant execute on function public.retry_failed_charge(uuid, boolean) to authenticated, service_role;

-- 10. Link escrow-released store_order invoices on billable_events & exclude held protection orders in Detector 3b
create or replace function public.ds_escrow_release_revenue()
returns trigger
language plpgsql
security definer
set search_path = 'public'
as $function$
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

  if new.invoice_id is not null and so.id is not null then
    update public.billable_events
       set document_id = coalesce(document_id, new.invoice_id),
           updated_at = now()
     where org_id = new.org_id
       and service_code = 'dropship'
       and ref_type = 'store_order'
       and ref_id = so.id;
  end if;

  return new;
end $function$;

revoke all on function public.ds_escrow_release_revenue() from public, anon, authenticated;
grant execute on function public.ds_escrow_release_revenue() to service_role;

create or replace function public.run_revenue_leakage_scan(
  p_trigger_source text default null::text,
  p_from timestamp with time zone default null::timestamp with time zone,
  p_to timestamp with time zone default null::timestamp with time zone,
  p_org_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_src text := case
    when lower(btrim(coalesce(p_trigger_source, ''))) in ('cron', 'manual') then lower(btrim(p_trigger_source))
    when v_uid is null then 'cron'
    else 'manual'
  end;
  v_run_id uuid;
  v_total int := 0;
  v_counts_kind jsonb := '{}'::jsonb;
  v_counts_dept jsonb := '{}'::jsonb;
  v_tbl text;
  v_sql text;
  r record;
  v_std_exclusions text[] := array[
    'explicit_free_zero',
    'trial_or_rfq_credit',
    'active_credit_terms',
    'credit_reservation',
    'contractual_inclusion',
    'customer_contract_rates',
    'fca_buyer_collects'
  ];
begin
  if v_uid is not null then
    if not (
      public.is_staff()
      and not public.distributor_restricted()
      and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
    ) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
  end if;

  if v_src = 'cron' then
    if not pg_try_advisory_xact_lock(hashtext('cron:run_revenue_leakage_scan')) then
      return jsonb_build_object('skipped', true, 'reason', 'lock_held');
    end if;
  end if;

  insert into public.revenue_leakage_runs (
    triggered_by, trigger_source, status, finding_count, window_from, window_to, scoped_org_id
  )
  values (
    v_uid, v_src, 'clean', 0, p_from, p_to, p_org_id
  )
  returning id into v_run_id;

  -- ── Detector 1: completed_without_billing ───────────────────────────────────────────────────────────────────
  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
     where not coalesce(sr.is_seed, false)
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and sr.status in ('paid', 'accepted', 'in_progress', 'report_ready', 'completed')
       and sr.fee_minor > 0
       and coalesce(sr.pricing_status, 'PRICED') <> 'FREE'
       and coalesce(sr.paid_via, '') not in ('free', 'trial', 'credit', 'allowance')
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'service_request' and be.ref_id = sr.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = sr.org_id
            and d.doc_type in ('commercial_invoice', 'proforma_invoice', 'receipt')
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and (d.data ->> 'service_request_id' = sr.id::text or d.data ->> 'ref_id' = sr.id::text)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'service_request' and j.ref_id = sr.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:service_request:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) progressed/completed without a billable_events or billing record.', r.code, r.service_code),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select q.id, q.code, q.org_id, q.division_id, q.created_at
      from public.rfqs q
     where not coalesce(q.is_seed, false)
       and (p_org_id is null or q.org_id = p_org_id)
       and (p_from is null or q.created_at >= p_from)
       and (p_to is null or q.created_at < p_to)
       and q.status in ('submitted', 'assigned', 'quoting', 'quoted', 'accepted')
       and q.fee_minor > 0
       and coalesce(q.pricing_status, 'PRICED') = 'PRICED'
       and coalesce(q.billing_mode, '') not in ('trial', 'credit', 'free', 'quote_required')
       and coalesce(q.paid_via, '') not in ('free', 'trial', 'credit', 'allowance', 'quote_required')
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'rfq' and be.ref_id = q.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'rfq' and j.ref_id = q.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(q.org_id, 'rfq', q.id, null, q.created_at)
       and not public._leakage_has_contract_inclusion(q.org_id, 'rfq', q.product_id, null, q.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:rfq:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'rfq', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'rfq', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Chargeable RFQ %s has no matching billable_events or journal record.', r.code),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and (so.merchant_status in ('shipped', 'delivered') or so.staff_stage in ('handed_over', 'delivered'))
       and coalesce(so.total_cents, 0) > 0
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'store_order' and be.ref_id = so.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.dropship_order_intake x
          where x.store_order_id = so.id
            and (x.invoice_id is not null or x.charge_journal_id is not null)
       )
       and not exists (
         select 1 from public.escrow_holds eh
          where eh.store_order_id = so.id or (eh.target_type = 'dropship_order' and eh.target_id = so.id)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:store_order:' || r.id::text,
      'completed_without_billing', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Shipped/delivered dropship order %s has no billing event, invoice, escrow hold, or revenue journal.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status in ('delivered', 'closed')
       and o.total_cents > 0
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'order' and be.ref_id = o.id and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.documents d
          where d.order_id = o.id and d.doc_type in ('commercial_invoice', 'proforma_invoice')
            and coalesce(d.status, '') not in ('void', 'cancelled')
       )
       and not exists (
         select 1 from public.payments p where p.order_id = o.id and p.status = 'confirmed'
       )
       and not public._leakage_has_active_credit(o.org_id, 'order', o.id, o.id, o.created_at)
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:order:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Completed B2B order %s has no billing event, invoice, or payment record.', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 2: chargeable_delivered_unpaid ─────────────────────────────────────────────────────────────────
  for r in
    select o.id, o.code, o.org_id, o.division_id, coalesce(o.delivered_at, o.created_at) as ev_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status in ('shipped', 'delivered', 'closed')
       and o.total_cents > 0
       and coalesce(o.paid_cents, 0) < o.total_cents
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or coalesce(o.delivered_at, o.created_at) >= p_from)
       and (p_to is null or coalesce(o.delivered_at, o.created_at) < p_to)
       and not public._leakage_has_active_credit(o.org_id, 'order', o.id, o.id, coalesce(o.delivered_at, o.created_at))
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:order:' || r.id::text,
      'chargeable_delivered_unpaid', 'critical',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Shipped/delivered B2B order %s remains unpaid without active in-term credit.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, coalesce(so.delivered_at, so.created_at) as ev_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.total_cents, 0) > 0
       and so.payment_state = 'unpaid'
       and (so.merchant_status in ('shipped', 'delivered') or so.staff_stage in ('handed_over', 'delivered'))
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or coalesce(so.delivered_at, so.created_at) >= p_from)
       and (p_to is null or coalesce(so.delivered_at, so.created_at) < p_to)
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, coalesce(so.delivered_at, so.created_at))
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:store_order:' || r.id::text,
      'chargeable_delivered_unpaid', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s reached shipped/delivered state while still unpaid.', r.order_number),
      r.ev_at, 'open'
    );
  end loop;

  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
     where not coalesce(sr.is_seed, false)
       and sr.status in ('report_ready', 'completed')
       and sr.fee_minor > 0
       and coalesce(sr.pricing_status, 'PRICED') = 'PRICED'
       and coalesce(sr.paid_via, '') not in ('free', 'trial', 'credit', 'allowance')
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'service_request' and be.ref_id = sr.id and be.status = 'captured'
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = sr.org_id and d.doc_type in ('commercial_invoice', 'receipt')
            and d.status = 'paid'
            and (d.data ->> 'service_request_id' = sr.id::text or d.data ->> 'ref_id' = sr.id::text)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'service_request' and j.ref_id = sr.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:service_request:' || r.id::text,
      'chargeable_delivered_unpaid', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) delivered/completed without captured payment.', r.code, r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 3: missing_invoice_record ──────────────────────────────────────────────────────────────────────
  for r in
    select d.id, d.number, d.org_id, d.division_id, d.created_at
      from public.documents d
     where not coalesce(d.is_seed, false)
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and coalesce(d.amount_cents, 0) > 0
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.created_at >= p_from)
       and (p_to is null or d.created_at < p_to)
       and not exists (select 1 from public.invoice_lines il where il.document_id = d.id)
       and not public._leakage_has_contract_inclusion(d.org_id, d.data ->> 'service', null, null, d.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:document:' || r.id::text,
      'missing_invoice_record', 'medium',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Commercial invoice %s has no invoice_lines items.', r.number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.service_code, be.ref_type, be.ref_id, be.created_at
      from public.billable_events be
     where be.status = 'captured'
       and coalesce(be.amount_minor, 0) > 0
       and be.document_id is null
       and not (
         be.kind = 'hold'
         and be.ref_type = 'store_order'
         and be.ref_id is not null
         and exists (
           select 1 from public.escrow_holds eh
            where eh.store_order_id = be.ref_id
              and eh.status in ('held', 'partially_released', 'disputed', 'refunded')
         )
       )
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and not exists (
         select 1 from public.documents d
          where d.org_id = be.org_id
            and d.doc_type in ('commercial_invoice', 'receipt', 'proforma_invoice')
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and (
              (be.ref_type = 'order' and d.order_id = be.ref_id)
              or (be.ref_type = 'store_order' and d.data ->> 'store_order_id' = be.ref_id::text)
              or (be.ref_type is not null and be.ref_id is not null and (
                d.data ->> 'ref_id' = be.ref_id::text
                or d.data ->> 'subscription_id' = be.ref_id::text
                or d.data ->> 'service_request_id' = be.ref_id::text
                or d.data ->> 'rfq_id' = be.ref_id::text
              ))
            )
       )
       and not public._leakage_has_contract_inclusion(be.org_id, be.service_code, null, null, be.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:billable_event:' || r.id::text,
      'missing_invoice_record', 'medium',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key, 'service_code', r.service_code),
        jsonb_build_object('ref_type', coalesce(r.ref_type, 'none'), 'ref_id', coalesce(r.ref_id::text, ''))
      ),
      v_std_exclusions,
      format('Captured billable event (%s) has no linked invoice or receipt document.', r.service_code),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.kind, 'store') = 'store'
       and so.payment_state = 'paid'
       and coalesce(so.total_cents, 0) > 0
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and not exists (
         select 1 from public.dropship_order_intake x
         join public.documents d on d.id = x.invoice_id
         where x.store_order_id = so.id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = so.org_id and d.doc_type = 'commercial_invoice'
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and d.data ->> 'store_order_id' = so.id::text
       )
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:store_order:' || r.id::text,
      'missing_invoice_record', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Paid dropship store order %s is missing its commercial_invoice document.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 4: duplicate_deduction ─────────────────────────────────────────────────────────────────────────
  for r in
    select be.org_id, be.service_code, be.ref_type, be.ref_id::text as ref_id,
           max(be.division_id::text)::uuid as division_id,
           min(be.created_at) as first_at,
           jsonb_agg(jsonb_build_object('ref_type', 'billable_event', 'ref_id', be.id::text, 'event_key', be.event_key) order by be.created_at) as evs
      from public.billable_events be
     where be.ref_type is not null
       and be.ref_id is not null
       and be.status in ('captured', 'refunded')
       and coalesce(be.amount_minor, 0) > 0
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
     group by be.org_id, be.service_code, be.ref_type, be.ref_id
    having count(*) > 1
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_deduction:be:' || r.service_code || ':' || r.ref_type || ':' || r.ref_id,
      'duplicate_deduction', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, r.ref_type, r.ref_id,
      r.evs,
      v_std_exclusions,
      format('Multiple captured billable_events detected for %s (%s:%s).', r.service_code, r.ref_type, r.ref_id),
      r.first_at, 'open'
    );
  end loop;

  for r in
    select le.org_id, j.ref_type, j.ref_id::text as ref_id,
           max(j.division_id::text)::uuid as division_id,
           min(j.created_at) as first_at,
           jsonb_agg(jsonb_build_object('ref_type', 'journal', 'ref_id', j.id::text, 'idempotency_key', j.idempotency_key) order by j.created_at) as evs
      from public.journals j
      join public.ledger_entries le on le.journal_id = j.id
      join public.ledger_accounts la on la.id = le.account_id and la.code like 'wallet:%'
     where not coalesce(j.is_seed, false)
       and j.ref_type in ('store_order', 'rfq', 'service_request', 'dropship_plan_charge', 'saas_subscription')
       and j.ref_id is not null
       and le.debit_cents > 0
       and coalesce(j.idempotency_key, '') !~ '^(ds10-reweigh|escrow-rel|cc):'
       and (p_org_id is null or le.org_id = p_org_id)
       and (p_from is null or j.created_at >= p_from)
       and (p_to is null or j.created_at < p_to)
     group by le.org_id, j.ref_type, j.ref_id
    having count(distinct j.id) > 1
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_deduction:journal:' || r.ref_type || ':' || r.ref_id,
      'duplicate_deduction', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, r.ref_type, r.ref_id,
      r.evs,
      v_std_exclusions,
      format('Multiple wallet debit journals recorded for single business event %s:%s.', r.ref_type, r.ref_id),
      r.first_at, 'open'
    );
  end loop;

  -- ── Detector 5: duplicate_refund ────────────────────────────────────────────────────────────────────────────
  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.created_at
      from public.billable_events be
     where be.amount_minor is not null
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and (
         be.refunded_minor + be.pending_refund_minor > be.amount_minor
         or coalesce((
           select sum(ber.amount_minor) from public.billable_event_refunds ber
            where ber.billable_event_id = be.id and ber.status in ('completed', 'pending')
         ), 0) > be.amount_minor
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:be:' || r.id::text,
      'duplicate_refund', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key)),
      v_std_exclusions,
      'Billable event total completed and pending refunds exceed captured amount.',
      r.created_at, 'open'
    );
  end loop;

  for r in
    select inv.id, inv.number, inv.org_id, inv.division_id, inv.created_at
      from public.documents inv
     where not coalesce(inv.is_seed, false)
       and inv.doc_type = 'commercial_invoice'
       and coalesce(inv.status, '') not in ('void', 'cancelled')
       and (p_org_id is null or inv.org_id = p_org_id)
       and (p_from is null or inv.created_at >= p_from)
       and (p_to is null or inv.created_at < p_to)
       and (
         coalesce((
           select sum(cn.amount_cents) from public.documents cn
            where cn.original_document_id = inv.id and cn.doc_type = 'credit_note' and coalesce(cn.status, '') not in ('void', 'cancelled')
         ), 0) > coalesce(inv.amount_cents, 0)
         or coalesce((
           select sum(cn.amount_cents) from public.documents cn
            where cn.original_document_id = inv.id and cn.doc_type = 'credit_note'
              and coalesce(cn.status, '') not in ('void', 'cancelled')
              and coalesce(cn.data ->> 'refund_destination', 'wallet') <> 'invoice'
         ), 0) > coalesce(inv.paid_cents, 0)
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:invoice:' || r.id::text,
      'duplicate_refund', 'critical',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Credit notes issued against invoice %s exceed invoice total or paid cash amount.', r.number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.dropship_order_intake x on x.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and x.refunded_cents > coalesce(
         x.charged_cents,
         (select eh.amount_cents from public.escrow_holds eh where eh.id = so.escrow_hold_id),
         case when so.kind = 'sample' and so.payment_state in ('paid', 'refunded') then so.total_cents else 0 end,
         0
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:store_order:' || r.id::text,
      'duplicate_refund', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s refunded total exceeds paid/charged amount.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 6: incorrect_free_classification (status = 'review', NEVER auto-converted) ─────────────────────
  for r in
    select q.id, q.code, q.org_id, q.division_id, q.created_at
      from public.rfqs q
      cross join lateral (
        select case when exists (select 1 from public.dropship_product_requests dpr where dpr.rfq_id = q.id) then 'dropship_request' else 'rfq' end as svc_code,
               public._pricing_org_active_plan(q.org_id) as org_plan,
               public._leakage_dept_from_division(q.division_id, 'SRC') as div_code,
               nullif(upper(btrim(coalesce(q.destination_country, ''))), '') as dest_country
      ) ctx
      left join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, q.created_at, false)
           and srv.service_code = ctx.svc_code
           and srv.currency = q.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and (srv.country is null or srv.country = ctx.dest_country)
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code or (ctx.svc_code = 'dropship_request' and srv.division_code = 'DS'))
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 4 + (srv.country is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) win_srv on true
     where not coalesce(q.is_seed, false)
       and coalesce(q.fee_minor, 0) = 0
       and coalesce(q.billing_mode, '') not in ('trial', 'credit', 'quote_required')
       and coalesce(q.pricing_status, '') <> 'QUOTE_REQUIRED'
       and (p_org_id is null or q.org_id = p_org_id)
       and (p_from is null or q.created_at >= p_from)
       and (p_to is null or q.created_at < p_to)
       and not exists (
         select 1 from public.rfq_credit_ledger cl
          where cl.ref_type = 'rfq' and cl.ref_id = q.id::text and cl.delta < 0
       )
       and (
         (win_srv.id is not null and win_srv.rate_status in ('FIXED', 'USAGE') and coalesce(win_srv.amount_minor, 0) > 0)
         or (
           win_srv.id is null
           and exists (
             select 1 from public.service_prices sp
              where sp.service_code = ctx.svc_code
                and sp.currency = q.currency
                and coalesce(sp.amount_minor, 0) > 0
           )
         )
       )
       and not public._leakage_has_contract_inclusion(q.org_id, ctx.svc_code, q.product_id, null, q.created_at)
       and not public._leakage_has_active_credit(q.org_id, 'rfq', q.id, null, q.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'incorrect_free_classification:rfq:' || r.id::text,
      'incorrect_free_classification', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'rfq', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'rfq', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('RFQ %s is recorded at zero/free without trial, credit, or contractual inclusion while policy is chargeable (review only; never auto-converted).', r.code),
      r.created_at, 'review'
    );
  end loop;

  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
      cross join lateral (
        select public._pricing_org_active_plan(sr.org_id) as org_plan,
               public._leakage_dept_from_division(sr.division_id, 'SRC') as div_code
      ) ctx
      left join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, sr.created_at, false)
           and srv.service_code = sr.service_code
           and srv.currency = sr.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and srv.country is null
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code)
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) win_srv on true
     where not coalesce(sr.is_seed, false)
       and coalesce(sr.fee_minor, 0) = 0
       and coalesce(sr.pricing_status, '') <> 'QUOTE_REQUIRED'
       and coalesce(sr.paid_via, '') not in ('trial', 'credit', 'allowance')
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and (
         (win_srv.id is not null and win_srv.rate_status in ('FIXED', 'USAGE') and coalesce(win_srv.amount_minor, 0) > 0)
         or (
           win_srv.id is null
           and exists (
             select 1 from public.service_prices sp
              where sp.service_code = sr.service_code
                and sp.currency = sr.currency
                and coalesce(sp.amount_minor, 0) > 0
           )
         )
       )
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'incorrect_free_classification:service_request:' || r.id::text,
      'incorrect_free_classification', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) is recorded at zero/free while policy is chargeable (review only; never auto-converted).', r.code, r.service_code),
      r.created_at, 'review'
    );
  end loop;

  -- ── Detector 7: unapproved_discount ─────────────────────────────────────────────────────────────────────────
  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and (
         (
           o.subtotal_cents is not null
           and o.subtotal_cents < (o.unit_price_cents::bigint * o.quantity::bigint + coalesce(o.shipping_cents, 0))
         )
         or exists (
           select 1 from public.quotes q
            where q.id = o.quote_id and o.unit_price_cents < q.unit_price_cents
         )
       )
       and not public._leakage_has_contract_or_promo_discount(o.org_id, 'sourcing', null, 'SRC', o.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_type = 'order' and sa.ref_id = o.id::text and sa.status = 'approved'
       )
       and not exists (
         select 1 from public.pricing_quote_freezes pqf
          where pqf.target_type = 'order' and pqf.target_id = o.id
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:order:' || r.id::text,
      'unapproved_discount', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('B2B order %s reflects a price reduction without an active promotion, contract rate, or approved override.', r.code),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select d.id, d.number, d.org_id, d.division_id, d.created_at
      from public.documents d
     where not coalesce(d.is_seed, false)
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and d.subtotal_cents is not null
       and coalesce(d.amount_cents, 0) < (d.subtotal_cents + coalesce(d.vat_cents, 0))
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.created_at >= p_from)
       and (p_to is null or d.created_at < p_to)
       and not public._leakage_has_contract_or_promo_discount(d.org_id, d.data ->> 'service', null, null, d.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_type = 'document' and sa.ref_id = d.id::text and sa.status = 'approved'
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:document:' || r.id::text,
      'unapproved_discount', 'high',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Commercial invoice %s total is below subtotal + VAT without an approved promotion, contract, or override.', r.number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.fee_versions fv on fv.id = so.fee_version_id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and fv.pick_pack_first_cents is not null
       and fv.pick_pack_first_cents > 0
       and so.processing_cents < fv.pick_pack_first_cents
       and not public._leakage_has_contract_or_promo_discount(so.org_id, 'dropship', null, 'DS', so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:store_order:' || r.id::text,
      'unapproved_discount', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s processing charge is below its fee_version base without approved promotion or contract override.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.service_code, be.created_at
      from public.billable_events be
      cross join lateral (
        select public._pricing_org_active_plan(be.org_id) as org_plan,
               public._leakage_dept_from_division(be.division_id, 'SRC') as div_code
      ) ctx
      join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, be.created_at, false)
           and srv.service_code = be.service_code
           and srv.currency = be.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and srv.country is null
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code)
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) srv on true
     where be.status = 'captured'
       and coalesce(be.amount_minor, 0) > 0
       and srv.rate_status in ('FIXED', 'USAGE')
       and coalesce(srv.amount_minor, 0) > 0
       and be.amount_minor < srv.amount_minor
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and not public._leakage_has_contract_or_promo_discount(be.org_id, be.service_code, null, null, be.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_id = coalesce(be.ref_id::text, be.id::text) and sa.status = 'approved'
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:billable_event:' || r.id::text,
      'unapproved_discount', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Captured charge for %s is below active service rate without approved promotion or contract override.', r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 8: expired_pricing_config ──────────────────────────────────────────────────────────────────────
  for v_tbl in
    select gt.table_name
      from public.pricing_governed_tables gt
     where to_regclass(format('public.%I', gt.table_name)) is not null
     order by gt.table_name
  loop
    if exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_tbl and c.column_name = 'effective_to'
    ) then
      v_sql := format(
        $q$
          select t.id, t.scope_key, t.version, t.effective_to
            from public.%I t
           where t.status = 'active'
             and t.effective_to is not null
             and t.effective_to <= now()
             and ($1::timestamptz is null or t.effective_to >= $1)
             and ($2::timestamptz is null or t.effective_to < $2)
        $q$,
        v_tbl
      );
      for r in execute v_sql using p_from, p_to loop
        insert into public.revenue_leakage_findings (
          run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
          evidence_refs, exclusions_checked, summary, occurred_at, status
        ) values (
          v_run_id, 'expired_pricing_config:' || v_tbl || ':' || r.id::text,
          'expired_pricing_config', 'high', 'PLATFORM',
          null, v_tbl, r.id::text,
          jsonb_build_array(jsonb_build_object('ref_type', v_tbl, 'ref_id', r.id::text, 'scope_key', r.scope_key, 'version', r.version, 'effective_to', r.effective_to)),
          array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
          format('Governed config %s (scope=%s, v%s) remains active past its effective_to timestamp.', v_tbl, r.scope_key, r.version),
          r.effective_to, 'open'
        );
      end loop;
    end if;
  end loop;

  for r in
    select rc.id, rc.country, rc.method, rc.effective_to
      from public.shipping_rate_cards rc
     where rc.active = true
       and rc.effective_to is not null
       and rc.effective_to <= now()
       and (p_from is null or rc.effective_to >= p_from)
       and (p_to is null or rc.effective_to < p_to)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:shipping_rate_cards:' || r.id::text,
      'expired_pricing_config', 'high', 'SHIP',
      null, 'shipping_rate_cards', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'shipping_rate_cards', 'ref_id', r.id::text, 'country', r.country, 'method', r.method, 'effective_to', r.effective_to)),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('Shipping rate card (%s/%s) remains active past effective_to.', r.country, r.method),
      r.effective_to, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.shipping_rate_card_id, rc.effective_to, so.created_at
      from public.store_orders so
      join public.shipping_rate_cards rc on rc.id = so.shipping_rate_card_id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and rc.effective_to is not null
       and so.created_at > rc.effective_to
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and not exists (
         select 1 from public.pricing_quote_freezes pqf
          where pqf.target_type = 'store_order' and pqf.target_id = so.id and pqf.frozen_at <= rc.effective_to
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:store_order_rc:' || r.id::text,
      'expired_pricing_config', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number),
        jsonb_build_object('ref_type', 'shipping_rate_cards', 'ref_id', r.shipping_rate_card_id::text, 'effective_to', r.effective_to)
      ),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('Dropship order %s references an expired shipping rate card after effective_to.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select wv.id, wv.plan_code, wv.version, wv.effective_to
      from public.wh_rate_versions wv
     where wv.status = 'active'
       and wv.effective_to is not null
       and wv.effective_to <= now()
       and (p_from is null or wv.effective_to >= p_from)
       and (p_to is null or wv.effective_to < p_to)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:wh_rate_versions:' || r.id::text,
      'expired_pricing_config', 'high', '3PL',
      null, 'wh_rate_versions', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_rate_versions', 'ref_id', r.id::text, 'plan_code', r.plan_code, 'version', r.version, 'effective_to', r.effective_to)),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('3PL rate version (%s v%s) remains active past effective_to.', r.plan_code, r.version),
      r.effective_to, 'open'
    );
  end loop;

  -- ── Detector 9: unbilled_warehouse_activity ─────────────────────────────────────────────────────────────────
  for r in
    select a.id, a.code, a.org_id, a.warehouse_code, coalesce(a.received_at, a.created_at) as ev_at
      from public.wh_asns a
     where a.org_id is not null
       and a.status = 'received'
       and (p_org_id is null or a.org_id = p_org_id)
       and (p_from is null or coalesce(a.received_at, a.created_at) >= p_from)
       and (p_to is null or coalesce(a.received_at, a.created_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind in ('receiving', 'receiving_pallet')
            and wl.refs @> jsonb_build_array(jsonb_build_object('id', a.id::text))
       )
       and not exists (
         select 1 from public.wh_rate_versions rv
          where rv.status = 'active' and (rv.warehouse_code = a.warehouse_code or rv.warehouse_code is null)
            and coalesce(rv.receiving_per_carton_cents, 0) = 0 and coalesce(rv.receiving_per_pallet_cents, 0) = 0
       )
       and not public._leakage_has_contract_inclusion(a.org_id, '3pl_receiving', null, a.warehouse_code, coalesce(a.received_at, a.created_at))
       and not public._leakage_has_active_credit(a.org_id, 'wh_asn', a.id, null, coalesce(a.received_at, a.created_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_asn:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_asn', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_asn', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('Received 3PL ASN %s has no matching warehouse invoice line.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  for r in
    select rt.id, rt.code, rt.org_id, rt.warehouse_code, coalesce(rt.inspected_at, rt.created_at) as ev_at
      from public.wh_returns rt
     where rt.org_id is not null
       and rt.status in ('inspected', 'decided', 'done')
       and rt.invoiced_at is null
       and (rt.charge_cents is null or rt.charge_cents > 0)
       and (p_org_id is null or rt.org_id = p_org_id)
       and (p_from is null or coalesce(rt.inspected_at, rt.created_at) >= p_from)
       and (p_to is null or coalesce(rt.inspected_at, rt.created_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'returns' and wl.refs @> jsonb_build_array(jsonb_build_object('id', rt.id::text))
       )
       and not public._leakage_has_contract_inclusion(rt.org_id, '3pl_returns', null, rt.warehouse_code, coalesce(rt.inspected_at, rt.created_at))
       and not public._leakage_has_active_credit(rt.org_id, 'wh_return', rt.id, null, coalesce(rt.inspected_at, rt.created_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_return:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_return', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_return', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('3PL return %s is inspected/completed without being invoiced.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  for r in
    select u.id, u.org_id, u.warehouse_code, u.order_id, u.created_at
      from public.wh_material_usage u
      left join public.wh_orders o on o.id = u.order_id
     where u.org_id is not null
       and coalesce(o.source, '') <> 'dropship'
       and u.voided_at is null
       and u.invoiced_at is null
       and coalesce(u.charge_cents, 1) > 0
       and (p_org_id is null or u.org_id = p_org_id)
       and (p_from is null or u.created_at >= p_from)
       and (p_to is null or u.created_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'materials' and wl.refs @> jsonb_build_array(jsonb_build_object('id', u.id::text))
       )
       and not public._leakage_has_contract_inclusion(u.org_id, '3pl_materials', null, u.warehouse_code, u.created_at)
       and not public._leakage_has_active_credit(u.org_id, 'wh_material_usage', u.id, null, u.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_material_usage:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_material_usage', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_material_usage', 'ref_id', r.id::text, 'warehouse_code', r.warehouse_code, 'order_id', r.order_id)),
      v_std_exclusions,
      '3PL packaging material usage has not been invoiced.',
      r.created_at, 'open'
    );
  end loop;

  for r in
    select d.id, d.code, d.org_id, d.warehouse_code, d.raised_at
      from public.wh_stock_disposals d
     where d.org_id is not null
       and d.status = 'done'
       and d.invoiced_at is null
       and (d.charge_cents is null or d.charge_cents > 0)
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.raised_at >= p_from)
       and (p_to is null or d.raised_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'disposal' and wl.refs @> jsonb_build_array(jsonb_build_object('id', d.id::text))
       )
       and not public._leakage_has_contract_inclusion(d.org_id, '3pl_disposal', null, d.warehouse_code, d.raised_at)
       and not public._leakage_has_active_credit(d.org_id, 'wh_stock_disposal', d.id, null, d.raised_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_stock_disposal:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_stock_disposal', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_stock_disposal', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('Completed 3PL stock disposal %s has no invoice line.', r.code),
      r.raised_at, 'open'
    );
  end loop;

  for r in
    select wc.id, a.org_id, a.warehouse_code, wc.created_at
      from public.wh_counts wc
      join public.wh_asn_lines al on al.id = wc.line_id
      join public.wh_asns a on a.id = al.asn_id
     where a.org_id is not null
       and wc.billable = true
       and wc.qc_covered_order_id is null
       and (p_org_id is null or a.org_id = p_org_id)
       and (p_from is null or wc.created_at >= p_from)
       and (p_to is null or wc.created_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'counting' and wl.refs @> jsonb_build_array(jsonb_build_object('id', wc.id::text))
       )
       and not public._leakage_has_contract_inclusion(a.org_id, '3pl_counting', null, a.warehouse_code, wc.created_at)
       and not public._leakage_has_active_credit(a.org_id, 'wh_count', wc.id, null, wc.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_count:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_count', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_count', 'ref_id', r.id::text, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      'Billable 3PL count activity has no matching warehouse invoice line.',
      r.created_at, 'open'
    );
  end loop;

  for r in
    select ps.id, ps.pallet_id, ps.org_id, ps.warehouse_code, coalesce(ps.ended_at, ps.started_at) as ev_at
      from public.wh_pallet_stays ps
     where ps.org_id is not null
       and ps.ended_at is not null
       and (p_org_id is null or ps.org_id = p_org_id)
       and (p_from is null or coalesce(ps.ended_at, ps.started_at) >= p_from)
       and (p_to is null or coalesce(ps.ended_at, ps.started_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'storage'
            and (
              wl.refs @> jsonb_build_array(jsonb_build_object('id', ps.pallet_id::text))
              or wl.refs @> jsonb_build_array(jsonb_build_object('id', ps.id::text))
            )
       )
       and not public._leakage_has_contract_inclusion(ps.org_id, '3pl_storage', null, ps.warehouse_code, coalesce(ps.ended_at, ps.started_at))
       and not public._leakage_has_active_credit(ps.org_id, 'wh_pallet_stay', ps.id, null, coalesce(ps.ended_at, ps.started_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_pallet_stay:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_pallet_stay', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_pallet_stay', 'ref_id', r.id::text, 'pallet_id', r.pallet_id::text, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      'Ended 3PL pallet storage stay has no storage invoice line.',
      r.ev_at, 'open'
    );
  end loop;

  -- ── Detector 10: carrier_cost_exceeds_shipping_charge ─────────────────────────────────────────────────────────
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      left join public.ds_order_costs oc on oc.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.fulfilment_mode, 'octopus_ships') <> 'buyer_collects'
       and so.shipping_cents is not null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and (
         (oc.store_order_id is not null and oc.shipping_cost_cents > so.shipping_cents)
         or coalesce((
           select sum(le.debit_cents - le.credit_cents)
             from public.ledger_entries le
             join public.ledger_accounts la on la.id = le.account_id
             join public.journals j on j.id = le.journal_id
            where j.ref_type = 'store_order' and j.ref_id = so.id
              and la.code = 'exp:shipping:carrier'
              and not coalesce(j.is_seed, false)
         ), 0) > greatest(
           coalesce((
             select sum(le.credit_cents - le.debit_cents)
               from public.ledger_entries le
               join public.ledger_accounts la on la.id = le.account_id
               join public.journals j on j.id = le.journal_id
              where j.ref_type = 'store_order' and j.ref_id = so.id
                and la.code = 'rev:shipping:partner'
                and not coalesce(j.is_seed, false)
           ), 0),
           so.shipping_cents
         )
       )
       and not public._leakage_has_contract_inclusion(so.org_id, 'shipping', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'carrier_cost_exceeds_shipping_charge:store_order:' || r.id::text,
      'carrier_cost_exceeds_shipping_charge', 'high', 'SHIP',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Carrier shipping cost (exp:shipping:carrier) exceeds customer shipping charge on dropship order %s.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select s.id, s.code, o.id as order_id, o.code as order_code, o.org_id, o.division_id, s.created_at
      from public.shipments s
      join public.orders o on o.id = s.order_id
     where not coalesce(s.is_seed, false)
       and not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and coalesce(upper(o.incoterm), '') <> 'EXW'
       and s.rate_cents is not null
       and s.rate_cents > coalesce(o.shipping_cents, 0)
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or s.created_at >= p_from)
       and (p_to is null or s.created_at < p_to)
       and not public._leakage_has_contract_inclusion(o.org_id, 'shipping', null, null, s.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'carrier_cost_exceeds_shipping_charge:shipment:' || r.id::text,
      'carrier_cost_exceeds_shipping_charge', 'high',
      public._leakage_dept_from_division(r.division_id, 'SHIP'),
      r.org_id, 'shipment', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'shipment', 'ref_id', r.id::text, 'code', r.code),
        jsonb_build_object('ref_type', 'order', 'ref_id', r.order_id::text, 'code', r.order_code)
      ),
      v_std_exclusions,
      format('B2B shipment %s carrier cost exceeds customer shipping charge on order %s.', r.code, r.order_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 11: negative_contribution ──────────────────────────────────────────────────────────────────────
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.ds_order_costs oc on oc.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and so.payment_state <> 'refunded'
       and oc.goods_cost_basis not in ('none', 'mixed')
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and coalesce(so.subtotal_cents, so.total_cents, 0) > 0
       and coalesce(so.subtotal_cents, so.total_cents, 0) < (coalesce(oc.goods_cost_cents, 0) + coalesce(oc.shipping_cost_cents, 0))
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'negative_contribution:store_order:' || r.id::text,
      'negative_contribution', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s has negative contribution (known direct variable costs exceed net revenue).', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and o.supplier_cost_minor is not null
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and coalesce(o.subtotal_cents, o.total_cents, 0) > 0
       and coalesce(o.subtotal_cents, o.total_cents, 0) < (
         o.supplier_cost_minor + coalesce((select sum(s.rate_cents) from public.shipments s where s.order_id = o.id and not coalesce(s.is_seed, false)), 0)
       )
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'negative_contribution:order:' || r.id::text,
      'negative_contribution', 'critical',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('B2B order %s has negative contribution (direct supplier and shipping costs exceed net revenue).', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Summaries (counts only; NO commercial values) ───────────────────────────────────────────────────────────
  select count(*)::int into v_total from public.revenue_leakage_findings where run_id = v_run_id;

  select coalesce(jsonb_object_agg(k, cnt), '{}'::jsonb)
    into v_counts_kind
    from (select kind as k, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run_id group by kind) t;

  select coalesce(jsonb_object_agg(d, cnt), '{}'::jsonb)
    into v_counts_dept
    from (select department as d, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run_id group by department) t;

  update public.revenue_leakage_runs
     set status = case when v_total = 0 then 'clean' else 'findings_found' end,
         finding_count = v_total,
         counts_by_kind = v_counts_kind,
         counts_by_department = v_counts_dept
   where id = v_run_id;

  if v_total > 0 then
    perform public.staff_notify(
      null,
      case when exists (select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id and p.active where ur.role_code = 'finance') then 'finance' else 'admin' end,
      'pricing.revenue_leakage_alert',
      format('Revenue leakage scan found %s item(s)', v_total),
      format('Leakage run detected %s item(s) across %s detector category(ies). Review in Pricing / Finance.', v_total, (select count(*) from jsonb_object_keys(v_counts_kind))),
      '/admin/pricing/readiness',
      'revenue_leakage_run',
      v_run_id::text,
      'leakage-scan:' || v_run_id::text
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'run_id', v_run_id,
    'trigger_source', v_src,
    'status', case when v_total = 0 then 'clean' else 'findings_found' end,
    'finding_count', v_total,
    'counts_by_kind', v_counts_kind,
    'counts_by_department', v_counts_dept
  );
end $function$;

revoke all on function public.run_revenue_leakage_scan(text, timestamp with time zone, timestamp with time zone, uuid) from public, anon;
grant execute on function public.run_revenue_leakage_scan(text, timestamp with time zone, timestamp with time zone, uuid) to authenticated, service_role;
