-- 332 · Pricing v2 (W3 PV2-Engine): Wire Existing Preview / Checkout / Invoice / Quote Paths
-- Through Engine With Byte-Identical Legacy Fallback.
--
-- INVARIANT: While typed PV2 tables have zero active rows matching the scope, EVERY wired
-- function executes its exact legacy path and produces byte-identical outputs & side effects.
-- New engine results apply ONLY when an approved+active typed row (or trial/credit allowance) exists.
--
-- Wired paths:
--   1. core_submit_rfq
--   2. core_request_service
--   3. create_dropship_product_request
--   4. get_dropship_order_quote
--   5. wh_invoice_compute (also covers wh_invoice_preview / wh_invoice_board / wh_invoice_issue)
--   6. quote_carrier_rates
--   7. dropship_rate_estimate
--   8. create_payment_checkout
--
-- Reversible: docs/pricing-v2/wip/20261101000332_pv2_wiring_legacy_fallback.down.sql
-- Migration-278: exact REVOKE/GRANT ACLs preserved.

-- ───────────────────────── 1. core_submit_rfq ─────────────────────────
create or replace function public.core_submit_rfq(
  p_org uuid,
  p_actor uuid,
  p_title text,
  p_quantity integer,
  p_details text,
  p_product uuid,
  p_destination_country text,
  p_destination_city text,
  p_target_price_minor bigint,
  p_incoterm text,
  p_idem text,
  p_source text default null::text,
  p_needed_by date default null::date
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_billing_mode text := null;
  v_id uuid;
  v_unit text;
  v_ev_key text;
  v_has_typed boolean := false;
  v_calc jsonb;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;

  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('rfq_idem:' || p_org::text || ':' || v_idem));
    select id into v_id from public.rfqs where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into public.idempotency_hits(scope, key, original_trace_id, detail)
        select 'submit_rfq', v_idem, trace_id, jsonb_build_object('rfq_id', id) from public.rfqs where id = v_id;
      return v_id;
    end if;
  end if;

  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_needed_by is not null and p_needed_by < (now() at time zone 'Etc/GMT+12')::date then
    raise exception 'NEEDED_BY_PAST';
  end if;
  if p_product is not null and not exists(select 1 from products where id = p_product and status = 'live' and archived_at is null) then
    raise exception 'NOT_FOUND: product';
  end if;
  select unit into v_unit from products where id = p_product;

  -- Check if any approved+active typed PV2 rule or trial/credit allowance applies
  v_has_typed := (
    (public._pricing_resolve_contract_rate(p_org, 'rfq', null, null, p_destination_country, p_product, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'rfq' and s.currency = v_cur
    )
    or exists (
      select 1 from public.rfq_trial_usage t
       where t.org_id = p_org and t.allowance_granted is not null and t.used_count < t.allowance_granted
    )
    or exists (
      select 1 from public.rfq_credit_balances cb
       where cb.org_id = p_org and cb.credits_remaining > 0
    )
  );

  if v_has_typed then
    v_calc := public._pricing_calc_b_rfq_sample(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', p_org, 'request_kind', 'rfq', 'currency', v_cur, 'country', p_destination_country
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    v_billing_mode := v_calc ->> 'billing_mode';
    if v_calc ->> 'pricing_status' = 'QUOTE_REQUIRED' then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_calc ->> 'pricing_status' = 'FREE' then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := case when v_billing_mode in ('trial', 'credit') then v_billing_mode else 'free' end;
    else
      v_fee := (v_calc ->> 'total_minor')::bigint;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  else
    -- Byte-identical legacy path
    v_raw_fee := public.current_service_price('rfq', v_cur);
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  end if;

  insert into public.rfqs(
    org_id, product_id, title, details, quantity, unit, destination_country, destination_city,
    target_price_cents, incoterm, needed_by, status, fee_minor, currency, expires_at,
    created_by, category_id, idempotency_key, pricing_status, paid_via, billing_mode
  )
  values (
    p_org, p_product, p_title, p_details, p_quantity, coalesce(v_unit, 'pcs'), p_destination_country, p_destination_city,
    p_target_price_minor, p_incoterm, p_needed_by, 'submitted', v_fee, v_cur, now() + interval '14 days',
    p_actor, (select category_id from products where id = p_product), v_idem, v_pricing_status, v_paid_via, v_billing_mode
  )
  returning id into v_id;

  v_ev_key := 'rfq:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', null, 'quote', 'rfq', v_id, 'RFQ quote required', 'rfq_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'RFQ submitted without set rate (Quote required)',
      'RFQ ' || p_title || ' accepted as QUOTE_REQUIRED because the rfq service price is unset.',
      '/office/rfqs/' || v_id::text, 'rfq', v_id::text, 'quote-req:rfq:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    if v_billing_mode = 'trial' then
      update public.rfq_trial_usage set used_count = used_count + 1, updated_at = now()
       where org_id = p_org and (allowance_granted is null or used_count < allowance_granted);
    elsif v_billing_mode = 'credit' then
      update public.rfq_credit_balances set credits_remaining = credits_remaining - 1, updated_at = now()
       where org_id = p_org and credits_remaining > 0;
      insert into public.rfq_credit_ledger (org_id, delta, reason, ref_type, ref_id, created_by)
      values (p_org, -1, 'RFQ credit consumed', 'rfq', v_id::text, p_actor);
    end if;
    perform public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', 0, 'explicit', 'rfq', v_id, 'RFQ fee (Free)', 'usage', 'rfq_fees', division_id_of('SRC')
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'explicit', 'rfq', v_id, 'RFQ fee', 'usage', 'rfq_fees', division_id_of('SRC')
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'usage', 'rfq', v_id, 'RFQ fee (awaiting invoice)', 'rfq_fees', division_id_of('SRC')
    );
  end if;

  perform log_status('rfq', v_id, null, 'submitted', p_source);
  perform emit_event('rfq.submitted', 'rfq', v_id, jsonb_build_object('org_id', p_org, 'pricing_status', v_pricing_status, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) from public, anon, authenticated;
grant execute on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) to service_role;

-- ───────────────────────── 2. core_request_service ─────────────────────────
create or replace function public.core_request_service(
  p_org uuid,
  p_actor uuid,
  p_service text,
  p_details jsonb,
  p_product uuid,
  p_idem text,
  p_source text default null::text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_id uuid;
  v_wallet boolean := setting_bool('wallet_enabled');
  v_status service_request_status;
  v_paid_via text;
  v_pricing_status text;
  v_date_raw text;
  v_date_val date;
  v_ev_key text;
  v_div uuid;
  v_has_typed boolean := false;
  v_calc jsonb;
  v_allowance_hit boolean := false;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;
  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('svc_idem:' || p_org::text || ':' || v_idem));
    select id into v_id from service_requests where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into idempotency_hits(scope, key, original_trace_id, detail)
        select 'request_service', v_idem, trace_id, jsonb_build_object('service_request_id', id) from service_requests where id = v_id;
      return v_id;
    end if;
  end if;
  if not exists(select 1 from services where code = p_service and active) then raise exception 'SERVICE_INACTIVE'; end if;
  for v_date_raw in
    select nullif(btrim(p_details ->> k), '')
      from unnest(array['inspection_date', 'audit_date']) k
  loop
    if v_date_raw is not null then
      if v_date_raw !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_DATE'; end if;
      begin v_date_val := v_date_raw::date; exception when others then raise exception 'INVALID_DATE'; end;
      if v_date_val < (now() at time zone 'Etc/GMT+12')::date then raise exception 'NEEDED_BY_PAST'; end if;
    end if;
  end loop;

  v_has_typed := (
    (public._pricing_resolve_contract_rate(p_org, p_service, null, null, null, p_product, null, now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = p_service and s.currency = v_cur
    )
    or exists (
      select 1 from public.org_service_allowances a
       where a.org_id = p_org and a.service_code = p_service and a.allowance_limit is not null and a.used_count < a.allowance_limit
         and (a.allowance_period_end is null or a.allowance_period_end > now())
    )
  );

  if v_has_typed then
    v_calc := public._pricing_evaluate_charge_event(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', p_org, 'service_code', p_service, 'product_id', p_product, 'currency', v_cur, 'qty', 1
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    if coalesce((v_calc ->> 'requires_quote')::boolean, false) then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_status := 'requested';
    else
      v_fee := coalesce((v_calc ->> 'total_minor')::bigint, 0);
      if v_fee = 0 then
        v_pricing_status := 'FREE';
        v_paid_via := 'free';
        v_status := 'paid';
        v_allowance_hit := exists (
          select 1 from jsonb_array_elements(coalesce(v_calc -> 'inclusions', '[]'::jsonb)) inc
           where inc ->> 'reason' = 'org_service_allowance'
        );
      else
        v_pricing_status := 'PRICED';
        if v_wallet then
          v_paid_via := 'wallet';
          v_status := 'paid';
        else
          v_paid_via := 'invoice';
          v_status := 'requested';
        end if;
      end if;
    end if;
  else
    -- Byte-identical legacy path
    v_raw_fee := public.current_service_price(p_service, v_cur);
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_status := 'requested';
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
      v_status := 'paid';
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      if v_wallet then
        v_paid_via := 'wallet';
        v_status := 'paid';
      else
        v_paid_via := 'invoice';
        v_status := 'requested';
      end if;
    end if;
  end if;

  insert into service_requests(
    org_id, service_code, product_id, details, fee_minor, currency, fx_rate_id,
    paid_via, pricing_status, status, created_by, idempotency_key
  )
  values (
    p_org, p_service, p_product, coalesce(p_details,'{}'), v_fee, v_cur, current_fx_rate_id(),
    v_paid_via, v_pricing_status, v_status, p_actor, v_idem
  )
  returning id, division_id into v_id, v_div;

  v_ev_key := 'svc:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, null, 'quote', 'service_request', v_id, 'Service quote required · ' || p_service, 'service_fees', v_div
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Service request needs pricing quote (' || p_service || ')',
      'Service request accepted as QUOTE_REQUIRED because the service price is unset.',
      '/office/services?f=open&r=' || v_id::text, 'service_request', v_id::text, 'quote-req:sr:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    if v_allowance_hit then
      update public.org_service_allowances set used_count = used_count + 1, updated_at = now()
       where org_id = p_org and service_code = p_service and allowance_limit is not null and used_count < allowance_limit;
    end if;
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, 0, 'explicit', 'service_request', v_id, 'Service fee (Free) · ' || p_service, 'usage', 'service_fees', v_div
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'explicit', 'service_request', v_id, 'Service fee · ' || p_service, 'usage', 'service_fees', v_div
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'usage', 'service_request', v_id, 'Service fee (awaiting invoice) · ' || p_service, 'service_fees', v_div
    );
  end if;

  perform log_status('service_request', v_id, null, v_status::text, p_source);
  perform emit_event('service_request.' || v_status, 'service_request', v_id, jsonb_build_object('org_id', p_org, 'service', p_service, 'pricing_status', v_pricing_status, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) to service_role;

-- ───────────────────────── 3. create_dropship_product_request ─────────────────────────
create or replace function public.create_dropship_product_request(
  p_title text,
  p_product_link text default null::text,
  p_category text default null::text,
  p_target_landed_cents bigint default null::bigint,
  p_monthly_volume_band text default null::text,
  p_ship_to_countries text[] default '{}'::text[],
  p_wants_brand boolean default false,
  p_notes text default null::text,
  p_images text[] default '{}'::text[],
  p_idem text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_link text := nullif(btrim(coalesce(p_product_link, '')), '');
  v_cat text := nullif(btrim(coalesce(p_category, '')), '');
  v_band text := nullif(btrim(coalesce(p_monthly_volume_band, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_rfq_idem text;
  v_countries text[];
  v_main_country text;
  v_qty integer;
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_billing_mode text := null;
  v_details text;
  v_rfq public.rfqs;
  v_ev_key text;
  v_has_typed boolean := false;
  v_calc jsonb;
begin
  v_org := public.assert_dropship_new_activity();

  v_rfq_idem := case when v_idem is null then null else 'ds_req:' || v_idem end;
  if v_rfq_idem is not null then
    perform pg_advisory_xact_lock(hashtext('ds_req_idem:' || v_org::text || ':' || v_idem));
    select r.* into v_rfq
      from public.rfqs r
      join public.dropship_product_requests dpr on dpr.rfq_id = r.id
     where r.org_id = v_org and r.idempotency_key = v_rfq_idem
     limit 1;
    if v_rfq.id is not null then
      return jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'rfq_id', v_rfq.id,
        'rfq_code', v_rfq.code,
        'fee_cents', v_rfq.fee_minor,
        'pricing_status', v_rfq.pricing_status
      );
    end if;
  end if;

  if length(v_title) < 2 or length(v_title) > 160 then
    raise exception 'INVALID_TITLE: Enter a product name between 2 and 160 characters.';
  end if;

  if v_link is not null and v_link !~* '^https?://' then
    raise exception 'INVALID_LINK: Product link must start with https:// or http://';
  end if;

  select coalesce(array_agg(distinct upper(btrim(c)) order by upper(btrim(c))), '{}'::text[])
    into v_countries
    from unnest(coalesce(p_ship_to_countries, '{}'::text[])) c
   where upper(btrim(c)) ~ '^[A-Z]{2}$';

  if coalesce(array_length(v_countries, 1), 0) = 0 then
    raise exception 'COUNTRY_REQUIRED: Choose at least one destination country.';
  end if;
  v_main_country := v_countries[1];

  v_qty := case v_band
    when 'Under 50' then 25
    when '50 to 200' then 100
    when '200 to 1,000' then 500
    when 'More than 1,000' then 1000
    else 50
  end;

  v_has_typed := (
    (public._pricing_resolve_contract_rate(v_org, 'dropship_request', null, null, v_main_country, null, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'dropship_request' and s.currency = 'USD'
    )
    or exists (
      select 1 from public.rfq_trial_usage t
       where t.org_id = v_org and t.allowance_granted is not null and t.used_count < t.allowance_granted
    )
    or exists (
      select 1 from public.rfq_credit_balances cb
       where cb.org_id = v_org and cb.credits_remaining > 0
    )
  );

  if v_has_typed then
    v_calc := public._pricing_calc_b_rfq_sample(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', v_org, 'request_kind', 'dropship_request', 'currency', 'USD', 'country', v_main_country
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    v_billing_mode := v_calc ->> 'billing_mode';
    if v_calc ->> 'pricing_status' = 'QUOTE_REQUIRED' then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_calc ->> 'pricing_status' = 'FREE' then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := case when v_billing_mode in ('trial', 'credit') then v_billing_mode else 'free' end;
    else
      v_fee := (v_calc ->> 'total_minor')::bigint;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  else
    -- Byte-identical legacy path
    v_raw_fee := public.current_service_price('dropship_request', 'USD');
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  end if;

  if v_fee > 0 then
    perform public.assert_org_kyc_verified(v_org, 'submit paid Dropship product requests');
  end if;

  v_details := array_to_string(
    array_remove(array[
      '[Dropship product request]',
      case when v_cat is not null then 'Category: ' || v_cat end,
      case when v_link is not null then 'Reference link: ' || v_link end,
      case when v_band is not null then 'Expected orders/month: ' || v_band end,
      'Ship to: ' || array_to_string(v_countries, ', '),
      case when coalesce(p_wants_brand, false) then 'Branding requested: Make My Brand (logo & packaging)' end,
      v_notes
    ], null),
    E'\n'
  );

  insert into public.rfqs (
    org_id, title, details, quantity, unit, destination_country, target_price_cents, incoterm,
    status, fee_minor, currency, expires_at, created_by, division_id, idempotency_key,
    pricing_status, paid_via, billing_mode
  ) values (
    v_org, v_title, v_details, v_qty, 'pcs', v_main_country,
    case when p_target_landed_cents is not null and p_target_landed_cents >= 0 then p_target_landed_cents else null end,
    'DDP', 'submitted', v_fee, 'USD', now() + interval '14 days', v_uid, division_id_of('SRC'),
    v_rfq_idem, v_pricing_status, v_paid_via, v_billing_mode
  )
  returning * into v_rfq;

  insert into public.dropship_product_requests (
    rfq_id, org_id, product_link, category_label, monthly_volume_band, ship_to_countries, wants_brand, images
  ) values (
    v_rfq.id, v_org, v_link, v_cat, v_band, v_countries, coalesce(p_wants_brand, false), coalesce(p_images, '{}'::text[])
  );

  v_ev_key := 'ds_req:' || coalesce(v_org::text || ':' || v_idem, v_rfq.id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', null, 'quote', 'rfq', v_rfq.id, 'Dropship product request quote required', 'dropship_request_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Dropship product request needs pricing quote',
      'Dropship product request ' || v_title || ' accepted as QUOTE_REQUIRED because dropship_request price is unset.',
      '/office/rfqs/' || v_rfq.id::text, 'rfq', v_rfq.id::text, 'quote-req:ds-req:' || v_rfq.id::text
    );
  elsif v_pricing_status = 'FREE' then
    if v_billing_mode = 'trial' then
      update public.rfq_trial_usage set used_count = used_count + 1, updated_at = now()
       where org_id = v_org and (allowance_granted is null or used_count < allowance_granted);
    elsif v_billing_mode = 'credit' then
      update public.rfq_credit_balances set credits_remaining = credits_remaining - 1, updated_at = now()
       where org_id = v_org and credits_remaining > 0;
      insert into public.rfq_credit_ledger (org_id, delta, reason, ref_type, ref_id, created_by)
      values (v_org, -1, 'Dropship product request credit consumed', 'rfq', v_rfq.id::text, v_uid);
    end if;
    perform public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', 0, 'explicit', 'rfq', v_rfq.id, 'Dropship product request fee (Free)', 'usage', 'dropship_request_fees', division_id_of('SRC')
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'explicit', 'rfq', v_rfq.id, 'Dropship product request fee', 'usage', 'dropship_request_fees', division_id_of('SRC')
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'usage', 'rfq', v_rfq.id, 'Dropship product request fee (awaiting invoice)', 'dropship_request_fees', division_id_of('SRC')
    );
  end if;

  perform public.log_status('rfq', v_rfq.id, null, 'submitted', 'dropship');
  perform public.emit_event('rfq.submitted', 'rfq', v_rfq.id, jsonb_build_object('org_id', v_org, 'source', 'dropship', 'code', v_rfq.code, 'pricing_status', v_pricing_status));

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'rfq_id', v_rfq.id,
    'rfq_code', v_rfq.code,
    'fee_cents', v_fee,
    'pricing_status', v_pricing_status
  );
end $function$;

revoke all on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) from public, anon;
grant execute on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) to authenticated, service_role;

-- ───────────────────────── 4. get_dropship_order_quote ─────────────────────────
create or replace function public.get_dropship_order_quote(
  p_lines jsonb,
  p_country text,
  p_method text,
  p_incoterm text default 'DDP'::text,
  p_buyer_currency text default 'USD'::text,
  p_fx_rate_to_usd numeric default null::numeric,
  p_quote_mode text default 'order'::text
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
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
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  v_buyer_price_missing boolean := false;

  -- PV2 typed override detection
  v_has_typed boolean := false;
  v_df public.dropship_fee_versions;
  v_srv public.shipping_rate_versions;
  v_comm public.commercial_rule_versions;
  v_contract public.customer_contract_rates;
  v_divisor numeric := 5000;
  v_step_g integer := 100;
  v_max_weight_g integer;
  v_base_ship bigint := 0;
  v_per_step_ship bigint := 0;
  v_fuel_bp integer := 0;
  v_days_min integer;
  v_days_max integer;
  v_remote_may boolean := false;
  v_df_id uuid := null;
  v_srv_id uuid := null;
  v_ship_res jsonb;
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
     or v_method not in ('economy', 'standard', 'express', 'self_ship')
     or (v_method <> 'self_ship' and v_incoterm not in ('DDP', 'DAP'))
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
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

  -- Check if any approved+active typed PV2 dropship/shipping rule applies
  select df.* into v_df from public.dropship_fee_versions df
   where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, now(), false)
     and df.currency = 'USD' and (df.country is null or df.country = v_country)
   order by (df.country is not null) desc, df.effective_from desc nulls last, df.version desc limit 1;

  if v_method <> 'self_ship' then
    select s.* into v_srv from public.shipping_rate_versions s
     where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
       and s.currency = 'USD' and (s.division_code is null or s.division_code in ('DS', 'ALL'))
       and (s.country is null or s.country = v_country) and (s.method is null or s.method = v_method)
     order by ((s.division_code = 'DS')::int * 4 + (s.country is not null)::int * 2 + (s.method is not null)::int) desc,
              s.effective_from desc nulls last, s.version desc limit 1;
  end if;

  select cr.* into v_comm from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, now(), false)
     and cr.currency = 'USD' and (cr.ds_shipping_markup_bp is not null or cr.ds_shipping_markup_fixed_minor is not null)
   order by (cr.scope_key = 'default') desc, cr.version desc limit 1;

  v_contract := public._pricing_resolve_contract_rate(v_org, 'dropship', null, null, v_country, null, 'DS', now(), false);

  v_has_typed := (v_df.id is not null or v_srv.id is not null or v_comm.id is not null or v_contract.id is not null);

  if not v_has_typed then
    -- 100% Byte-identical legacy path
    if v_method = 'self_ship' then
      return public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
    end if;

    select * into v_rc from public.shipping_rate_cards rc
     where rc.active and rc.country = v_country and rc.method = v_method
     order by rc.base_cents asc, rc.created_at desc limit 1;
    if v_rc.id is null then return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set'); end if;

    select * into v_fv from public.fee_versions where status = 'active' limit 1;
    if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;

    for v_line in select * from jsonb_array_elements(p_lines) loop
      v_qty := coalesce((v_line ->> 'qty')::int, 0);
      if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
      if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
      select * into v_prod from public.dropship_products where id = v_var.product_id;
      if v_prod.id is null or (not v_is_staff and (v_prod.status <> 'active' or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org) or not public.dropship_product_supplier_eligible(v_prod))) then
        return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
      end if;
      select * into v_im from public.item_master where id = v_var.item_id;
      if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
        return jsonb_build_object('ok', false, 'code', 'WEIGHT_SIZE_MISSING', 'needs_data', true, 'message', 'Weight/size missing');
      end if;
      if (v_im.has_battery and not v_rc.allows_battery) or (v_im.has_liquid and not v_rc.allows_liquid) or (v_im.has_magnet and not v_rc.allows_magnet) or (v_im.has_powder and not v_rc.allows_powder) then
        return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
      end if;
      v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
      v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
      v_total_qty := v_total_qty + v_qty;

      v_tier_cents := null;
      select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
       where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
      if v_tier_cents is not null then
        v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
      elsif v_prod.product_price_cents is not null then
        v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
      else
        select * into v_route from public.dropship_routes r
         where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active limit 1;
        if v_route.id is null then return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination'); end if;
        v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents) + v_var.price_adjust_cents);
      end if;
      if v_var.pool_kind = 'private' then v_unit_prod_cents := 0; end if;

      v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
      v_product_cents := v_product_cents + v_line_prod_cents;

      if v_quote_mode = 'catalogue' then
        v_line_declared_usd_cents := null;
      elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
        v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
        if v_line_buyer_minor < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0'); end if;
        v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
      elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
        v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
        if v_line_buyer_minor < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0'); end if;
        v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
      else
        v_buyer_price_missing := true;
        v_line_declared_usd_cents := null;
      end if;
      v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    end loop;

    v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
    v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
    v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
    if v_billed_weight_g > v_rc.max_weight_g then
      return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
    end if;

    v_processing_cents := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
    v_shipping_cents := v_rc.base_cents + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
    v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
    v_ship_cost_cents := v_shipping_cents;
    v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

    return jsonb_build_object(
      'ok', true, 'option', 'octopus_shipping', 'fulfilment_mode', 'octopus_ships',
      'country', v_country, 'shipping_method', v_method, 'incoterm', v_incoterm,
      'total_qty', v_total_qty, 'actual_weight_g', v_sum_actual_weight_g, 'volumetric_weight_g', v_combined_vol_g, 'billed_weight_g', v_billed_weight_g,
      'days_min', v_rc.days_min, 'days_max', v_rc.days_max,
      'product_cents', v_product_cents, 'processing_cents', v_processing_cents, 'shipping_cents', v_shipping_cents,
      'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
      'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
      'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
      'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
      'duties_status', case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end,
      'duties_label', case when v_incoterm = 'DAP' then 'Duties paid by buyer' else 'Included in the shipping price' end,
      'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents,
      'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
      'version_ids', jsonb_build_object('shipping_rate_card_id', v_rc.id, 'fee_version_id', v_fv.id)
    ) || case when v_is_staff then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct) else '{}'::jsonb end;
  end if;

  -- Typed PV2 path (when dropship_fee_versions / shipping_rate_versions / commercial_rule_versions active)
  if v_method = 'self_ship' then
    v_ship_res := public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
    if v_df.id is not null and coalesce((v_ship_res ->> 'ok')::boolean, false) then
      v_total_qty := (v_ship_res ->> 'total_qty')::integer;
      v_processing_cents := coalesce(v_df.pick_pack_first_minor, 0)
        + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0))
        + coalesce(v_df.standard_packaging_minor, 0);
      v_product_cents := (v_ship_res ->> 'product_cents')::bigint;
      return v_ship_res || jsonb_build_object(
        'processing_cents', v_processing_cents,
        'total_known_cents', v_product_cents + v_processing_cents,
        'total_cents', v_product_cents + v_processing_cents,
        'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', null, 'dropship_fee_version_id', v_df.id)
      );
    end if;
    return v_ship_res;
  end if;

  if v_srv.id is not null then
    if v_srv.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      return jsonb_build_object('ok', false, 'code', 'QUOTE_REQUIRED', 'message', 'Shipping rate requires manual quote');
    elsif v_srv.rate_status = 'DISABLED' then
      return jsonb_build_object('ok', false, 'code', 'RATE_DISABLED', 'message', 'Shipping rate is disabled');
    end if;
    v_srv_id := v_srv.id;
    v_divisor := coalesce(v_srv.volumetric_divisor, 5000);
    v_step_g := greatest(1, coalesce(v_srv.step_g, 100));
    v_max_weight_g := coalesce(v_srv.max_weight_g, 999999999);
    v_base_ship := coalesce(v_srv.amount_minor, 0);
    v_per_step_ship := coalesce(v_srv.per_step_minor, 0);
    v_fuel_bp := coalesce(v_srv.fuel_surcharge_bp, 0);
    v_days_min := v_srv.days_min;
    v_days_max := v_srv.days_max;
    v_remote_may := coalesce(v_srv.remote_area_fee_minor, 0) > 0;
  else
    select * into v_rc from public.shipping_rate_cards rc
     where rc.active and rc.country = v_country and rc.method = v_method
     order by rc.base_cents asc, rc.created_at desc limit 1;
    if v_rc.id is null then return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set'); end if;
    v_divisor := v_rc.volumetric_divisor;
    v_step_g := v_rc.step_g;
    v_max_weight_g := v_rc.max_weight_g;
    v_base_ship := v_rc.base_cents;
    v_per_step_ship := v_rc.per_100g_cents;
    v_fuel_bp := coalesce(v_rc.fuel_surcharge_bp, 0);
    v_days_min := v_rc.days_min;
    v_days_max := v_rc.days_max;
    v_remote_may := coalesce(v_rc.remote_area_fee_cents, 0) > 0;
  end if;

  if v_df.id is null then
    select * into v_fv from public.fee_versions where status = 'active' limit 1;
    if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  else
    v_df_id := v_df.id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null or (not v_is_staff and (v_prod.status <> 'active' or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org) or not public.dropship_product_supplier_eligible(v_prod))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;
    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_divisor, v_step_g) is null then
      return jsonb_build_object('ok', false, 'code', 'WEIGHT_SIZE_MISSING', 'needs_data', true, 'message', 'Weight/size missing');
    end if;
    if v_rc.id is not null and (
      (v_im.has_battery and not v_rc.allows_battery) or (v_im.has_liquid and not v_rc.allows_liquid)
      or (v_im.has_magnet and not v_rc.allows_magnet) or (v_im.has_powder and not v_rc.allows_powder)
    ) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;
    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
     where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
    v_unit_prod_cents := greatest(0, coalesce(v_tier_cents, v_prod.product_price_cents, 0) + v_var.price_adjust_cents);
    if v_var.pool_kind = 'private' then v_unit_prod_cents := 0; end if;
    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_declared_usd_cents := round((v_line ->> 'buyer_paid_cents')::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_declared_usd_cents := round(((v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint)::numeric * v_fx)::bigint;
    else
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_step_g::numeric)::integer * v_step_g);
  if v_billed_weight_g > v_max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  if v_df.id is not null then
    v_processing_cents := coalesce(v_df.pick_pack_first_minor, 0)
      + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0))
      + coalesce(v_df.standard_packaging_minor, 0);
  else
    v_processing_cents := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  end if;

  v_shipping_cents := v_base_ship + ((v_billed_weight_g / v_step_g)::bigint * v_per_step_ship);
  v_shipping_cents := v_shipping_cents + public.pricing_apply_bp(v_shipping_cents, v_fuel_bp, 'USD');
  v_ship_cost_cents := v_shipping_cents;

  if v_srv.id is not null and v_srv.freight_markup_bp is not null then
    v_markup_pct := v_srv.freight_markup_bp::numeric / 100.0;
    v_shipping_cents := v_ship_cost_cents + public.pricing_apply_bp(v_ship_cost_cents, v_srv.freight_markup_bp, 'USD');
  elsif v_comm.id is not null and v_comm.ds_shipping_markup_bp is not null then
    v_markup_pct := v_comm.ds_shipping_markup_bp::numeric / 100.0;
    v_shipping_cents := v_ship_cost_cents + public.pricing_apply_bp(v_ship_cost_cents, v_comm.ds_shipping_markup_bp, 'USD')
      + coalesce(v_comm.ds_shipping_markup_fixed_minor, 0);
  else
    v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;
  end if;

  return jsonb_build_object(
    'ok', true, 'option', 'octopus_shipping', 'fulfilment_mode', 'octopus_ships',
    'country', v_country, 'shipping_method', v_method, 'incoterm', v_incoterm,
    'total_qty', v_total_qty, 'actual_weight_g', v_sum_actual_weight_g, 'volumetric_weight_g', v_combined_vol_g, 'billed_weight_g', v_billed_weight_g,
    'days_min', v_days_min, 'days_max', v_days_max,
    'product_cents', v_product_cents, 'processing_cents', v_processing_cents, 'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', v_fuel_bp,
    'remote_area_fee_may_apply', v_remote_may,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duties_status', case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end,
    'duties_label', case when v_incoterm = 'DAP' then 'Duties paid by buyer' else 'Included in the shipping price' end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'version_ids', jsonb_strip_nulls(jsonb_build_object(
      'shipping_rate_card_id', v_rc.id, 'fee_version_id', v_fv.id,
      'dropship_fee_version_id', v_df_id, 'shipping_rate_version_id', v_srv_id
    ))
  ) || case when v_is_staff then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct) else '{}'::jsonb end;
end $function$;

revoke all on function public.get_dropship_order_quote(jsonb, text, text, text, text, numeric, text) from public, anon;
grant execute on function public.get_dropship_order_quote(jsonb, text, text, text, text, numeric, text) to authenticated, service_role;

-- ───────────────────────── 5. wh_invoice_compute ─────────────────────────
create or replace function public.wh_invoice_compute(p_org uuid, p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c public.wh_clients;
  v_period date := public.wh_month_start(p_month);
  v_start timestamptz;
  v_end timestamptz;
  v_cut timestamptz;
  v_month_secs numeric;
  v_lines jsonb := '[]';
  v_storage jsonb := '[]';
  v_sub bigint;
  v_min public.wh_rate_versions;
  v_min_applies boolean;
  v_topup bigint := 0;
  v_all jsonb;
  v_has_typed boolean := false;
  v_wsr public.wh_service_rate_versions;
  v_contract public.customer_contract_rates;
  v_bound public.charge_bound_rules;
  v_min_monthly bigint := null;
  v_min_ver_id uuid := null;
  v_min_ver_num integer := null;
begin
  select * into c from public.wh_clients where org_id = p_org;
  if c.org_id is null then raise exception 'NOT_A_CLIENT: this company has no 3PL account'; end if;
  v_start := v_period::timestamp at time zone 'Asia/Shanghai';
  v_end := (v_period + interval '1 month')::timestamp at time zone 'Asia/Shanghai';
  v_cut := least(v_end, now());
  v_month_secs := extract(epoch from (v_end - v_start));

  select w.* into v_wsr from public.wh_service_rate_versions w
   where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, least(v_end, now()) - interval '1 second', false)
     and (w.org_id is null or w.org_id = p_org)
     and (w.plan_code is null or w.plan_code = c.plan_code)
   order by ((w.org_id is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1;

  v_contract := public._pricing_resolve_contract_rate(p_org, '3pl_storage', c.plan_code, c.preferred_warehouse, null, null, '3PL', least(v_end, now()), false);

  v_has_typed := (
    v_wsr.id is not null
    or v_contract.id is not null
    or exists (select 1 from public.wh_storage_age_tiers t where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, v_end, false))
    or exists (select 1 from public.wh_storage_class_surcharges sc where public._pricing_is_row_effective(sc.status, sc.approved_by, sc.effective_from, sc.effective_to, v_end, false))
    or exists (select 1 from public.charge_bound_rules b where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, v_end, false) and b.target_scope = 'monthly_account' and b.division_code = '3PL')
  );

  if not v_has_typed then
    -- Byte-identical legacy path
    with shipped_orders as (
      select o.id, o.code, o.external_ref, o.warehouse_code, o.shipped_at,
             coalesce(nullif((select sum(l.packed_qty) from public.wh_order_lines l where l.order_id = o.id), 0),
                      (select sum(greatest(l.qty - l.short_qty, 0)) from public.wh_order_lines l where l.order_id = o.id), 0)::integer units
        from public.wh_orders o
       where o.org_id = p_org and o.source <> 'dropship' and o.shipped_at >= v_start and o.shipped_at < v_end
    ), ev as (
      select 'receiving'::text kind, 1 ord, a.warehouse_code wh, r.id rv_id, r.version rv, ''::text label_key, 'carton'::text unit_label,
             r.receiving_per_carton_cents unit_cents, a.cartons::numeric qty, (a.cartons is null) unmeasured,
             jsonb_build_object('type', 'asn', 'id', a.id, 'code', a.code, 'at', a.received_at, 'qty', a.cartons) ref, a.received_at ev_at
        from public.wh_asns a
        left join lateral public.wh_rate_at(c.plan_code, a.warehouse_code, a.received_at) r on true
       where a.org_id = p_org and a.status = 'received' and a.received_at >= v_start and a.received_at < v_end
      union all
      select 'pick_first', 3, o.warehouse_code, r.id, r.version, '', 'order', r.pick_pack_first_cents, 1::numeric, false,
             jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', 1, 'units', o.units), o.shipped_at
        from shipped_orders o left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
       where o.units >= 1
      union all
      select 'pick_extra', 4, o.warehouse_code, r.id, r.version, '', 'item', r.pick_pack_extra_cents, (o.units - 1)::numeric, false,
             jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', o.units - 1, 'units', o.units), o.shipped_at
        from shipped_orders o left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
       where o.units > 1
      union all
      select 'materials', 5, u.warehouse_code, null::uuid, null::integer, m.name, coalesce(nullif(m.unit, ''), 'unit'), u.unit_charge_cents, u.qty::numeric, false,
             jsonb_build_object('type', 'material', 'id', u.id, 'name', m.name, 'order_id', u.order_id, 'order_code', o.code, 'at', u.created_at, 'qty', u.qty), u.created_at
        from public.wh_material_usage u
        join public.wh_materials m on m.id = u.material_id
        left join public.wh_orders o on o.id = u.order_id
       where u.org_id = p_org and u.voided_at is null and u.created_at >= v_start and u.created_at < v_end
      union all
      select 'returns', 6, t.warehouse_code, null::uuid, null::integer, '', 'item', t.charge_per_item_cents, x.units::numeric, false,
             jsonb_build_object('type', 'return', 'id', t.id, 'code', t.code, 'at', t.inspected_at, 'qty', x.units), t.inspected_at
        from public.wh_returns t
        cross join lateral (select coalesce(t.charge_units, (select sum(l.qty) from public.wh_return_lines l where l.return_id = t.id), 0)::integer units) x
       where t.org_id = p_org and t.inspected_at >= v_start and t.inspected_at < v_end and x.units > 0
    ), grp as (
      select kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured,
             sum(qty) qty, jsonb_agg(ref order by ev_at, ref ->> 'code') refs
        from ev
       group by kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'kind', g.kind, 'warehouse_code', g.wh, 'label_key', nullif(g.label_key, ''), 'unit_label', g.unit_label,
             'qty', g.qty, 'unit_cents', g.unit_cents, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
             'status', case when g.unmeasured then 'not_measured' when g.unit_cents is null then 'not_set' else 'billable' end,
             'amount_cents', case when g.unmeasured or g.unit_cents is null then null else round(g.unit_cents * g.qty)::bigint end,
             'refs', g.refs,
             'description', case g.kind
                when 'receiving' then 'Receiving per carton'
                when 'pick_first' then 'Pick and pack · first item per order'
                when 'pick_extra' then 'Pick and pack · each extra item'
                when 'materials' then 'Packaging · ' || g.label_key
                when 'returns' then 'Returns handling per item' end
                || ' · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
             'sort', g.ord)
           order by g.ord, g.wh, g.label_key, g.rv nulls first, g.unit_cents nulls first), '[]')
      into v_lines
      from grp g;

    with st as (
      select s.pallet_id, p.code, s.warehouse_code wh, greatest(s.started_at, v_start) f, least(coalesce(s.ended_at, v_cut), v_cut) t
        from public.wh_pallet_stays s join public.wh_pallets p on p.id = s.pallet_id
       where s.org_id = p_org and s.started_at < v_cut and coalesce(s.ended_at, v_cut) > v_start
    ), whs as (
      select distinct wh from st
    ), pts as (
      select distinct w.wh, x.pt_at
        from whs w
        cross join lateral (
          select v_start pt_at
          union select v_cut
          union select v.effective_from from public.wh_rate_versions v
                 where v.plan_code = c.plan_code and v.status in ('active', 'superseded') and v.effective_from > v_start and v.effective_from < v_cut
                   and (v.warehouse_code = w.wh or v.warehouse_code is null)) x
    ), seg as (
      select wh, pt_at s_from, lead(pt_at) over (partition by wh order by pt_at) s_to from pts
    ), piece as (
      select g.wh, g.s_from, st.pallet_id, st.code, greatest(st.f, g.s_from) pf, least(st.t, g.s_to) pt,
             extract(epoch from (least(st.t, g.s_to) - greatest(st.f, g.s_from))) secs
        from seg g join st on st.wh = g.wh and st.f < g.s_to and st.t > g.s_from
       where g.s_to is not null
    ), rated as (
      select pc.*, rv.id rv_id, rv.version rv, rv.storage_per_pallet_month_cents pal, rv.storage_per_cbm_month_cents cbm
        from piece pc left join lateral public.wh_rate_at(c.plan_code, pc.wh, pc.s_from) rv on true
       where pc.secs > 0
    ), grp as (
      select wh, rv_id, rv, pal, cbm, round(sum(secs) / v_month_secs, 4) qty,
             jsonb_agg(jsonb_build_object('type', 'pallet', 'id', pallet_id, 'code', code, 'from', pf, 'to', pt, 'days', round(secs / 86400.0, 2)) order by code, pf) refs
        from rated group by wh, rv_id, rv, pal, cbm
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'kind', 'storage', 'warehouse_code', g.wh, 'label_key', null, 'unit_label', 'pallet-month', 'qty', g.qty,
             'unit_cents', g.pal, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
             'status', case when g.pal is not null then 'billable' when g.cbm is not null then 'not_measured' else 'not_set' end,
             'amount_cents', case when g.pal is not null then round(g.pal * g.qty)::bigint end,
             'refs', g.refs,
             'description', 'Storage per pallet per month · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')'
                            || case when g.pal is null and g.cbm is not null then ' — priced per m³, pallet volumes are not measured' else '' end,
             'sort', 2)
           order by g.wh, g.rv nulls first), '[]')
      into v_storage
      from grp g where g.qty > 0;

    select coalesce(jsonb_agg(x order by (x ->> 'sort')::integer, x ->> 'warehouse_code', coalesce(x ->> 'label_key', ''), coalesce((x ->> 'rate_version')::integer, 0)), '[]')
      into v_all
      from jsonb_array_elements(v_lines || v_storage) x;
    select coalesce(sum((x ->> 'amount_cents')::bigint), 0) into v_sub from jsonb_array_elements(v_all) x where x ->> 'status' = 'billable';

    select * into v_min from public.wh_rate_at(c.plan_code, coalesce(c.preferred_warehouse, public.default_warehouse_code()), least(v_end, now()) - interval '1 second');
    v_min_applies := v_min.min_monthly_cents is not null and c.created_at < v_end and (c.status = 'active' or v_sub > 0);
    if v_min_applies and v_sub < v_min.min_monthly_cents then
      v_topup := v_min.min_monthly_cents - v_sub;
      v_all := v_all || jsonb_build_array(jsonb_build_object(
        'kind', 'minimum', 'warehouse_code', null, 'label_key', null, 'unit_label', 'month', 'qty', 1, 'unit_cents', v_topup,
        'rate_version_id', v_min.id, 'rate_version', v_min.version, 'status', 'billable', 'amount_cents', v_topup, 'refs', '[]'::jsonb,
        'description', 'Monthly minimum top-up (plan minimum ' || to_char(v_min.min_monthly_cents / 100.0, 'FM999,999,990.00') || ' USD)', 'sort', 7));
    end if;

    return jsonb_build_object(
      'org_id', p_org, 'period', v_period, 'plan', c.plan_code, 'client_status', c.status,
      'month_closed', v_end <= now(), 'lines', v_all,
      'subtotal_cents', v_sub,
      'minimum', jsonb_build_object('cents', v_min.min_monthly_cents, 'rate_version', v_min.version, 'applies', v_min_applies,
                                    'status', case when v_min.id is null or v_min.min_monthly_cents is null then 'not_set' else 'set' end),
      'topup_cents', v_topup,
      'total_cents', v_sub + v_topup,
      'unbilled_count', (select count(*) from jsonb_array_elements(v_all) x where x ->> 'status' <> 'billable'));
  end if;

  -- PV2 typed 3PL computation over real events (prefers wh_service_rate_versions, falls back to wh_rate_at per warehouse)
  with shipped_orders as (
    select o.id, o.code, o.external_ref, o.warehouse_code, o.shipped_at,
           coalesce(nullif((select sum(l.packed_qty) from public.wh_order_lines l where l.order_id = o.id), 0),
                    (select sum(greatest(l.qty - l.short_qty, 0)) from public.wh_order_lines l where l.order_id = o.id), 0)::integer units
      from public.wh_orders o
     where o.org_id = p_org and o.source <> 'dropship' and o.shipped_at >= v_start and o.shipped_at < v_end
  ), ev as (
    select 'receiving'::text kind, 1 ord, a.warehouse_code wh, coalesce(wsr.id, r.id) rv_id, coalesce(wsr.version, r.version) rv,
           ''::text label_key, 'carton'::text unit_label,
           coalesce(wsr.receiving_per_carton_minor, r.receiving_per_carton_cents) unit_cents,
           coalesce(a.counted_cartons, a.cartons)::numeric qty,
           (coalesce(a.counted_cartons, a.cartons) is null) unmeasured,
           jsonb_build_object('type', 'asn', 'id', a.id, 'code', a.code, 'at', a.received_at, 'qty', coalesce(a.counted_cartons, a.cartons)) ref, a.received_at ev_at
      from public.wh_asns a
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, a.received_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = a.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, a.warehouse_code, a.received_at) r on true
     where a.org_id = p_org and a.status = 'received' and a.received_at >= v_start and a.received_at < v_end
    union all
    select 'pick_first', 3, o.warehouse_code, coalesce(wsr.id, r.id), coalesce(wsr.version, r.version), '', 'order',
           coalesce(wsr.pick_pack_first_minor, r.pick_pack_first_cents), 1::numeric, false,
           jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', 1, 'units', o.units), o.shipped_at
      from shipped_orders o
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, o.shipped_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = o.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
     where o.units >= 1
    union all
    select 'pick_extra', 4, o.warehouse_code, coalesce(wsr.id, r.id), coalesce(wsr.version, r.version), '', 'item',
           coalesce(wsr.pick_pack_extra_minor, r.pick_pack_extra_cents), (o.units - 1)::numeric, false,
           jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', o.units - 1, 'units', o.units), o.shipped_at
      from shipped_orders o
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, o.shipped_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = o.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
     where o.units > 1
    union all
    select 'materials', 5, u.warehouse_code, null::uuid, null::integer, m.name, coalesce(nullif(m.unit, ''), 'unit'), u.unit_charge_cents, u.qty::numeric, false,
           jsonb_build_object('type', 'material', 'id', u.id, 'name', m.name, 'order_id', u.order_id, 'order_code', o.code, 'at', u.created_at, 'qty', u.qty), u.created_at
      from public.wh_material_usage u
      join public.wh_materials m on m.id = u.material_id
      left join public.wh_orders o on o.id = u.order_id
     where u.org_id = p_org and u.voided_at is null and u.created_at >= v_start and u.created_at < v_end
    union all
    select 'returns', 6, t.warehouse_code, wsr.id, wsr.version, '', 'item',
           coalesce(wsr.returns_per_item_minor, t.charge_per_item_cents), x.units::numeric, false,
           jsonb_build_object('type', 'return', 'id', t.id, 'code', t.code, 'at', t.inspected_at, 'qty', x.units), t.inspected_at
      from public.wh_returns t
      cross join lateral (select coalesce(t.charge_units, (select sum(l.qty) from public.wh_return_lines l where l.return_id = t.id), 0)::integer units) x
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, t.inspected_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = t.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
     where t.org_id = p_org and t.inspected_at >= v_start and t.inspected_at < v_end and x.units > 0
  ), grp as (
    select kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured,
           sum(qty) qty, jsonb_agg(ref order by ev_at, ref ->> 'code') refs
      from ev
     group by kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', g.kind, 'warehouse_code', g.wh, 'label_key', nullif(g.label_key, ''), 'unit_label', g.unit_label,
           'qty', g.qty, 'unit_cents', g.unit_cents, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
           'status', case when g.unmeasured then 'not_measured' when g.unit_cents is null then 'not_set' else 'billable' end,
           'amount_cents', case when g.unmeasured or g.unit_cents is null then null else round(g.unit_cents * g.qty)::bigint end,
           'refs', g.refs,
           'description', case g.kind
              when 'receiving' then 'Receiving per carton'
              when 'pick_first' then 'Pick and pack · first item per order'
              when 'pick_extra' then 'Pick and pack · each extra item'
              when 'materials' then 'Packaging · ' || g.label_key
              when 'returns' then 'Returns handling per item' end
              || ' · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
           'sort', g.ord)
         order by g.ord, g.wh, g.label_key, g.rv nulls first, g.unit_cents nulls first), '[]')
    into v_lines
    from grp g;

  with st as (
    select s.pallet_id, p.code, s.warehouse_code wh, greatest(s.started_at, v_start) f, least(coalesce(s.ended_at, v_cut), v_cut) t
      from public.wh_pallet_stays s join public.wh_pallets p on p.id = s.pallet_id
     where s.org_id = p_org and s.started_at < v_cut and coalesce(s.ended_at, v_cut) > v_start
  ), rated as (
    select st.wh, st.pallet_id, st.code, st.f, st.t,
           extract(epoch from (st.t - st.f)) secs,
           coalesce(wsr.id, rv.id) rv_id, coalesce(wsr.version, rv.version) rv,
           coalesce(
             case when v_contract.id is not null and v_contract.unit = 'per_pallet_month' then v_contract.amount_minor end,
             wsr.storage_per_pallet_month_minor,
             rv.storage_per_pallet_month_cents
           ) pal,
           coalesce(wsr.storage_per_cbm_month_minor, rv.storage_per_cbm_month_cents) cbm
      from st
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, st.f, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = st.wh)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, st.wh, st.f) rv on true
  ), grp as (
    select wh, rv_id, rv, pal, cbm, round(sum(secs) / v_month_secs, 4) qty,
           jsonb_agg(jsonb_build_object('type', 'pallet', 'id', pallet_id, 'code', code, 'from', f, 'to', t, 'days', round(secs / 86400.0, 2)) order by code, f) refs
      from rated where secs > 0 group by wh, rv_id, rv, pal, cbm
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', 'storage', 'warehouse_code', g.wh, 'label_key', null, 'unit_label', 'pallet-month', 'qty', g.qty,
           'unit_cents', g.pal, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
           'status', case when g.pal is not null then 'billable' when g.cbm is not null then 'not_measured' else 'not_set' end,
           'amount_cents', case when g.pal is not null then round(g.pal * g.qty)::bigint end,
           'refs', g.refs,
           'description', 'Storage per pallet per month · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
           'sort', 2)
         order by g.wh, g.rv nulls first), '[]')
    into v_storage
    from grp g where g.qty > 0;

  select coalesce(jsonb_agg(x order by (x ->> 'sort')::integer, x ->> 'warehouse_code', coalesce(x ->> 'label_key', ''), coalesce((x ->> 'rate_version')::integer, 0)), '[]')
    into v_all
    from jsonb_array_elements(v_lines || v_storage) x;
  select coalesce(sum((x ->> 'amount_cents')::bigint), 0) into v_sub from jsonb_array_elements(v_all) x where x ->> 'status' = 'billable';

  select * into v_min from public.wh_rate_at(c.plan_code, coalesce(c.preferred_warehouse, public.default_warehouse_code()), least(v_end, now()) - interval '1 second');
  select b.* into v_bound from public.charge_bound_rules b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, least(v_end, now()), false)
     and b.target_scope = 'monthly_account' and b.division_code = '3PL'
     and (b.org_id is null or b.org_id = p_org)
   order by (b.org_id is not null) desc, b.version desc limit 1;

  v_min_monthly := coalesce(v_contract.min_monthly_minor, v_bound.min_monthly_minor, v_wsr.min_monthly_minor, v_min.min_monthly_cents);
  v_min_ver_id := coalesce(v_wsr.id, v_min.id);
  v_min_ver_num := coalesce(v_wsr.version, v_min.version);
  v_min_applies := v_min_monthly is not null and c.created_at < v_end and (c.status = 'active' or v_sub > 0);
  if v_min_applies and v_sub < v_min_monthly then
    v_topup := v_min_monthly - v_sub;
    v_all := v_all || jsonb_build_array(jsonb_build_object(
      'kind', 'minimum', 'warehouse_code', null, 'label_key', null, 'unit_label', 'month', 'qty', 1, 'unit_cents', v_topup,
      'rate_version_id', v_min_ver_id, 'rate_version', v_min_ver_num, 'status', 'billable', 'amount_cents', v_topup, 'refs', '[]'::jsonb,
      'description', 'Monthly minimum top-up (plan minimum ' || to_char(v_min_monthly / 100.0, 'FM999,999,990.00') || ' USD)', 'sort', 7));
  end if;

  return jsonb_build_object(
    'org_id', p_org, 'period', v_period, 'plan', c.plan_code, 'client_status', c.status,
    'month_closed', v_end <= now(), 'lines', v_all,
    'subtotal_cents', v_sub,
    'minimum', jsonb_build_object('cents', v_min_monthly, 'rate_version', v_min_ver_num, 'applies', v_min_applies,
                                  'status', case when v_min_monthly is null then 'not_set' else 'set' end),
    'topup_cents', v_topup,
    'total_cents', v_sub + v_topup,
    'unbilled_count', (select count(*) from jsonb_array_elements(v_all) x where x ->> 'status' <> 'billable'));
end $$;

revoke all on function public.wh_invoice_compute(uuid, date) from public, anon, authenticated;
grant execute on function public.wh_invoice_compute(uuid, date) to service_role;

-- ───────────────────────── 6. quote_carrier_rates ─────────────────────────
create or replace function public.quote_carrier_rates(
  p_carrier_code text,
  p_country text,
  p_weight_g integer,
  p_parcels integer default 1
)
returns table (
  rate_card_id uuid,
  carrier_code text,
  method text,
  carrier_service_code text,
  service_label text,
  price_cents bigint,
  days_min integer,
  days_max integer,
  version integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_carrier text := lower(btrim(coalesce(p_carrier_code, '')));
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_weight integer := coalesce(p_weight_g, 0);
  v_parcels integer := greatest(1, coalesce(p_parcels, 1));
  v_has_typed boolean := false;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    is_staff()
    and not distributor_restricted()
    and (
      is_admin()
      or can('orders', 'edit')
      or can('warehouse', 'view')
      or can('finance', 'view')
      or dropship_can_see_costs(division_id_of('DS'))
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_weight <= 0 or v_country !~ '^[A-Z]{2}$' then
    return;
  end if;

  select exists (
    select 1 from public.shipping_rate_versions srv
     where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
       and lower(btrim(coalesce(srv.carrier_code, ''))) = v_carrier
       and srv.country = v_country
       and (srv.max_weight_g is null or v_weight <= srv.max_weight_g)
  ) into v_has_typed;

  if v_has_typed then
    return query
      select srv.id as rate_card_id,
             srv.carrier_code,
             coalesce(srv.method, 'standard') as method,
             coalesce(srv.carrier_service_code, 'DEFAULT') as carrier_service_code,
             initcap(coalesce(srv.method, 'standard')) || ' (' || coalesce(srv.carrier_service_code, srv.carrier_code) || ')' as service_label,
             (
               public.pricing_round_half_up(
                 (
                   coalesce(srv.amount_minor, 0)
                   + (ceil(v_weight::numeric / greatest(1, coalesce(srv.step_g, 100))::numeric)::bigint * coalesce(srv.per_step_minor, 0))
                 )::numeric * (10000 + coalesce(srv.fuel_surcharge_bp, 0)) / 10000.0,
                 srv.currency
               ) * v_parcels::bigint
             ) as price_cents,
             srv.days_min,
             srv.days_max,
             srv.version
        from public.shipping_rate_versions srv
       where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
         and lower(btrim(coalesce(srv.carrier_code, ''))) = v_carrier
         and srv.country = v_country
         and (srv.max_weight_g is null or v_weight <= srv.max_weight_g)
       order by srv.days_min asc nulls last, price_cents asc;
    return;
  end if;

  -- Byte-identical legacy path
  return query
    select rc.id as rate_card_id,
           rc.carrier_code,
           rc.method,
           rc.carrier_service_code,
           coalesce(rc.service_label, initcap(rc.method) || ' (' || rc.carrier_service_code || ')') as service_label,
           (
             round(
               (
                 rc.base_cents
                 + (ceil(v_weight::numeric / rc.step_g::numeric)::bigint * rc.per_100g_cents)
               )::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0
             )::bigint * v_parcels::bigint
           ) as price_cents,
           rc.days_min,
           rc.days_max,
           rc.version
      from public.shipping_rate_cards rc
     where rc.active
       and lower(btrim(rc.carrier_code)) = v_carrier
       and rc.country = v_country
       and v_weight <= rc.max_weight_g
     order by rc.days_min asc, price_cents asc;
end $$;

revoke all on function public.quote_carrier_rates(text, text, integer, integer) from public, anon;
grant execute on function public.quote_carrier_rates(text, text, integer, integer) to authenticated, service_role;

-- ───────────────────────── 7. dropship_rate_estimate ─────────────────────────
create or replace function public.dropship_rate_estimate(p_weight_g integer, p_country text, p_method text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  rc public.shipping_rate_cards;
  fv public.fee_versions;
  v_srv public.shipping_rate_versions;
  v_df public.dropship_fee_versions;
  v_step_units bigint;
  v_ship bigint;
  v_fee bigint;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_w integer := greatest(1, coalesce(p_weight_g, 250));
begin
  if auth.uid() is not null and not (is_staff() and dropship_can_see_costs(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select s.* into v_srv
    from public.shipping_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
     and (s.division_code is null or s.division_code in ('DS', 'ALL'))
     and s.country = v_country and s.method = v_method
     and (s.max_weight_g is null or v_w <= s.max_weight_g)
   order by s.amount_minor asc nulls last, s.version desc limit 1;

  select d.* into v_df
    from public.dropship_fee_versions d
   where public._pricing_is_row_effective(d.status, d.approved_by, d.effective_from, d.effective_to, now(), false)
     and (d.country is null or d.country = v_country)
   order by (d.country is not null) desc, d.version desc limit 1;

  if v_srv.id is null and v_df.id is null then
    -- Byte-identical legacy path
    select * into rc
      from public.shipping_rate_cards
     where active
       and country = v_country
       and method = v_method
       and v_w <= max_weight_g
     order by base_cents asc
     limit 1;

    if rc.id is null then
      return null;
    end if;

    select * into fv from public.fee_versions where status = 'active' limit 1;
    v_fee := coalesce(fv.pick_pack_first_cents + fv.packaging_cents, 0);
    v_step_units := ceil(v_w::numeric / rc.step_g::numeric)::bigint;
    v_ship := round((rc.base_cents + (v_step_units * rc.per_100g_cents))::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0)::bigint + v_fee;

    return jsonb_build_object(
      'country', rc.country,
      'shipping_method', rc.method,
      'est_shipping_cents', v_ship,
      'fee_cents', v_fee,
      'est_days_min', rc.days_min,
      'est_days_max', rc.days_max,
      'allows_battery', rc.allows_battery,
      'allows_liquid', rc.allows_liquid
    );
  end if;

  if v_df.id is not null then
    v_fee := coalesce(v_df.pick_pack_first_minor + coalesce(v_df.standard_packaging_minor, 0), 0);
  else
    select * into fv from public.fee_versions where status = 'active' limit 1;
    v_fee := coalesce(fv.pick_pack_first_cents + fv.packaging_cents, 0);
  end if;

  if v_srv.id is not null then
    v_step_units := ceil(v_w::numeric / greatest(1, coalesce(v_srv.step_g, 100))::numeric)::bigint;
    v_ship := public.pricing_round_half_up(
      (coalesce(v_srv.amount_minor, 0) + (v_step_units * coalesce(v_srv.per_step_minor, 0)))::numeric
      * (10000 + coalesce(v_srv.fuel_surcharge_bp, 0)) / 10000.0,
      v_srv.currency
    ) + v_fee;
    return jsonb_build_object(
      'country', coalesce(v_srv.country, v_country),
      'shipping_method', coalesce(v_srv.method, v_method),
      'est_shipping_cents', v_ship,
      'fee_cents', v_fee,
      'est_days_min', v_srv.days_min,
      'est_days_max', v_srv.days_max,
      'allows_battery', false,
      'allows_liquid', false
    );
  end if;

  select * into rc
    from public.shipping_rate_cards
   where active and country = v_country and method = v_method and v_w <= max_weight_g
   order by base_cents asc limit 1;
  if rc.id is null then return null; end if;
  v_step_units := ceil(v_w::numeric / rc.step_g::numeric)::bigint;
  v_ship := round((rc.base_cents + (v_step_units * rc.per_100g_cents))::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0)::bigint + v_fee;

  return jsonb_build_object(
    'country', rc.country,
    'shipping_method', rc.method,
    'est_shipping_cents', v_ship,
    'fee_cents', v_fee,
    'est_days_min', rc.days_min,
    'est_days_max', rc.days_max,
    'allows_battery', rc.allows_battery,
    'allows_liquid', rc.allows_liquid
  );
end $function$;

revoke all on function public.dropship_rate_estimate(integer, text, text) from public, anon;
grant execute on function public.dropship_rate_estimate(integer, text, text) to authenticated, service_role;

-- ───────────────────────── 8. create_payment_checkout (amount & freeze validation + typed processor fee/surcharge) ─────────────────────────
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
  v_bound public.charge_bound_rules;
  v_freeze public.pricing_quote_freezes;
  v_frozen_total bigint;
  v_pcv public.processor_cost_versions;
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

  -- PV2 charge_bound_rules validation (active only; no-op when table empty)
  select b.* into v_bound
    from public.charge_bound_rules b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, now(), false)
     and b.target_scope in ('order', 'invoice')
     and b.currency = upper(coalesce(p_currency, 'USD'))
     and (b.org_id is null or b.org_id = p_org)
     and (b.service_code is null or b.service_code = p_service)
   order by ((b.org_id is not null)::int * 2 + (b.service_code is not null)::int) desc, b.version desc limit 1;
  if v_bound.id is not null then
    if (v_bound.min_amount_minor is not null and p_base_amount_cents < v_bound.min_amount_minor)
       or (v_bound.max_amount_minor is not null and p_base_amount_cents > v_bound.max_amount_minor) then
      raise exception 'AMOUNT_OUT_OF_RANGE';
    end if;
  end if;

  -- PV2 frozen quote validation (no-op unless freeze exists for this target)
  select * into v_freeze
    from public.pricing_quote_freezes f
   where f.target_type = case when p_target_type = 'dropship_order' then 'store_order' else p_target_type end
     and f.target_id = p_target_id
   limit 1;
  if v_freeze.id is not null then
    v_frozen_total := (v_freeze.frozen_payload ->> 'total_minor')::bigint;
    if v_frozen_total is not null and p_base_amount_cents > v_frozen_total then
      raise exception 'AMOUNT_MISMATCH: checkout amount % exceeds frozen calculation %', p_base_amount_cents, v_frozen_total;
    end if;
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

  -- Check typed processor_cost_versions override; else byte-identical legacy provider fee
  select pc.* into v_pcv
    from public.processor_cost_versions pc
   where public._pricing_is_row_effective(pc.status, pc.approved_by, pc.effective_from, pc.effective_to, now(), false)
     and pc.provider_code = prov.provider
     and pc.currency = upper(coalesce(p_currency, 'USD'))
     and (pc.payment_method is null or pc.payment_method = coalesce(p_method_kind, 'card'))
   order by (pc.payment_method is not null) desc, pc.version desc limit 1;

  if v_pcv.id is not null then
    v_fee := coalesce(public.pricing_apply_bp(p_base_amount_cents, v_pcv.rate_bp, upper(coalesce(p_currency, 'USD'))), 0)
      + coalesce(v_pcv.fixed_cost_minor, v_pcv.amount_minor, 0);
    if v_pcv.fee_direction = 'customer_surcharge' and v_pcv.rate_status <> 'INTERNAL_COST' then
      v_surcharge := v_fee;
    else
      v_surcharge := 0;
    end if;
  else
    v_fee := round((p_base_amount_cents * prov.fee_bp) / 10000.0)::bigint + prov.fee_fixed_cents;
    if prov.fee_mode = 'surcharge' then v_surcharge := v_fee; else v_surcharge := 0; end if;
  end if;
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
