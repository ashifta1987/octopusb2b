-- Down for 20261101000335_pv2_billing_protections.sql

-- 1. Drop new functions & views
drop function if exists public.get_configurable_billing_policy_rules();
drop function if exists public.pricing_refund_cap_audit();
drop view if exists public.order_status_breakdown;

drop trigger if exists trg_sync_wh_allocation_state on public.wh_orders;
drop function if exists public.trg_sync_wh_allocation_state();
drop trigger if exists trg_sync_order_billing_state on public.documents;
drop function if exists public.trg_sync_order_billing_state();
drop trigger if exists trg_guard_store_orders_payment_separation on public.store_orders;
drop function if exists public.trg_guard_store_orders_payment_separation();

drop function if exists public.cancel_rfq(uuid, text);
drop function if exists public.rfq_reverse_charge(uuid, text);

drop trigger if exists trg_guard_wh_material_overlap on public.wh_material_usage;
drop function if exists public.trg_guard_wh_material_overlap();
drop trigger if exists trg_guard_wh_counts_overlap on public.wh_counts;
drop function if exists public.trg_guard_wh_counts_overlap();
drop function if exists public.pay_event_with_overlap_key(text, text, text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid, text);
drop function if exists public.release_charge_event_key(text, text);
drop function if exists public.claim_charge_event_key(text, text, uuid, text, text, text, uuid);
drop function if exists public.canonical_overlap_charge_key(text, text, text);
drop table if exists public.charge_event_keys;

drop function if exists public._refresh_org_service_allowance(uuid, text, timestamptz);
drop function if exists public.configure_org_service_allowance(uuid, text, integer, text, text, timestamptz);
drop trigger if exists trg_rfq_trial_preserve_subscriptions on public.subscriptions;
drop trigger if exists trg_rfq_trial_preserve_company_services on public.company_services;
drop function if exists public.trg_preserve_rfq_trial_on_lifecycle();
drop function if exists public.decide_trial_duplicate_flag(uuid, boolean, text, integer);
drop function if exists public.grant_rfq_trial_allowance(uuid, integer, text);
drop function if exists public.normalize_identity_token(text);
drop function if exists public.normalize_company_name(text);

drop table if exists public.trial_duplicate_flags;
drop trigger if exists trg_guard_rfq_trial_usage_del on public.rfq_trial_usage;
drop function if exists public.guard_rfq_trial_usage_no_delete();
drop table if exists public.rfq_trial_history;

-- 2. Drop new columns & constraints
alter table public.commercial_rule_versions
  drop column if exists disputed_rules_status,
  drop column if exists subscription_refund_rule,
  drop column if exists service_fee_refund_rule,
  drop column if exists rfq_fee_refund_rule,
  drop column if exists pool_rollover_rule,
  drop column if exists allowance_rollover_cap,
  drop column if exists allowance_rollover_enabled,
  drop column if exists subscription_downgrade_rule,
  drop column if exists subscription_proration_rule;

alter table public.orders
  drop column if exists settlement_state,
  drop column if exists refund_state,
  drop column if exists fulfilment_gate,
  drop column if exists allocation_state,
  drop column if exists payment_state,
  drop column if exists billing_state;

alter table public.store_orders
  drop column if exists merchant_store_payment_status,
  drop column if exists settlement_state,
  drop column if exists refund_state,
  drop column if exists fulfilment_gate,
  drop column if exists allocation_state,
  drop column if exists billing_state;

alter table public.rfqs
  drop constraint if exists rfqs_billing_mode_shape_check,
  drop constraint if exists rfqs_trial_xor_credit_fee_check,
  drop constraint if exists rfqs_credit_xor_fee_check,
  drop column if exists billable_event_id,
  drop column if exists charge_restored_at,
  drop column if exists credit_consumed,
  drop column if exists trial_consumed;

drop index if exists public.rfq_trial_usage_name_country_idx;
drop index if exists public.rfq_trial_usage_tax_idx;
drop index if exists public.rfq_trial_usage_reg_idx;

alter table public.rfq_trial_usage
  drop constraint if exists rfq_trial_usage_flagged_no_allowance,
  drop column if exists suspended_at,
  drop column if exists last_service_status,
  drop column if exists duplicate_matched_org_id,
  drop column if exists review_status,
  drop column if exists country_norm,
  drop column if exists company_name_norm,
  drop column if exists tax_id_norm,
  drop column if exists registration_no_norm;

alter table public.organizations
  drop column if exists tax_id;

-- 3. Restore exact previous definitions + ACLs of replaced functions (from M332 / M314 / M272 / M308 / M177)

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

CREATE OR REPLACE FUNCTION public.decline_dropship_product_request(p_rfq_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rfq public.rfqs;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null or not (
    is_staff() and not distributor_restricted()
    and (dropship_can_edit(division_id_of('DS')) or (in_division(division_id_of('SRC')) and can('requests', 'edit')))
  ) then
    raise exception 'FORBIDDEN';
  end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why the request is declined'; end if;
  select r.* into v_rfq from public.rfqs r join public.dropship_product_requests d on d.rfq_id = r.id where r.id = p_rfq_id for update of r;
  if v_rfq.id is null then raise exception 'NOT_FOUND'; end if;
  if v_rfq.status not in ('submitted'::rfq_status, 'assigned'::rfq_status, 'quoting'::rfq_status, 'quoted'::rfq_status) then
    raise exception 'INVALID_STATE: only open requests can be declined';
  end if;
  update public.rfqs set status = 'cancelled'::rfq_status, updated_at = now() where id = p_rfq_id;
  perform public.log_status('rfq', p_rfq_id, v_rfq.status::text, 'cancelled', 'dropship_staff');
  perform write_audit('dropship_request.declined', 'rfqs', p_rfq_id::text,
    jsonb_build_object('rfq_code', v_rfq.code, 'from', v_rfq.status::text, 'reason', v_reason));
  return jsonb_build_object('rfq_id', p_rfq_id, 'rfq_code', v_rfq.code, 'status', 'cancelled');
end $function$;

revoke all on function public.decline_dropship_product_request(uuid, text) from public, anon;
grant execute on function public.decline_dropship_product_request(uuid, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ds_order_intake_core(p_org uuid, p_channel text, p_order jsonb, p_test boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext text := nullif(btrim(coalesce(p_order ->> 'external_order_id', '')), '');
  v_addr jsonb := p_order -> 'address';
  v_country text;
  v_cur text := upper(coalesce(nullif(btrim(p_order ->> 'currency'), ''), 'USD'));
  v_method text;
  v_incoterm text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_lines jsonb := '[]'::jsonb;
  v_other int := greatest(0, coalesce((p_order ->> 'other_items')::int, 0));
  v_qty int;
  v_res jsonb;
  v_so public.store_orders;
  v_risk text := lower(coalesce(nullif(btrim(p_order ->> 'risk'), ''), 'unknown'));
  v_addr_problem text;
  v_hold text;
  v_hold_msg text;
  v_pay jsonb;
  v_existing public.store_orders;
  v_q jsonb;
  v_sq jsonb;
  v_fallback text;
begin
  if p_org is null or not exists (select 1 from public.organizations where id = p_org) then raise exception 'NOT_FOUND: Organisation not found.'; end if;
  if v_channel not in ('shopify', 'woocommerce', 'csv', 'manual', 'api', 'wix', 'bigcommerce', 'magento', 'prestashop', 'opencart', 'ebay', 'tiktok_shop', 'amazon', 'walmart', 'etsy') then raise exception 'INVALID_INPUT: Unknown sales channel.'; end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' or jsonb_typeof(p_order -> 'lines') is distinct from 'array' then
    raise exception 'INVALID_INPUT: The order needs a list of lines.';
  end if;
  if v_ext is null then
    if v_channel = 'manual' then v_ext := 'TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    else raise exception 'INVALID_INPUT: external_order_id is required.'; end if;
  end if;
  if v_risk not in ('low', 'medium', 'high', 'unknown') then v_risk := 'unknown'; end if;
  if not dropship_feature_on('orders') then
    return jsonb_build_object('ok', false, 'code', 'FEATURE_OFF', 'message', 'Orders are not switched on yet.');
  end if;

  -- dedupe on (org, channel, external order id): the second delivery of the same order (webhook retry, hourly catch-up) is ignored
  perform pg_advisory_xact_lock(hashtext('ds-intake:' || p_org::text || ':' || v_channel || ':' || v_ext));
  select * into v_existing from public.store_orders where org_id = p_org and channel = v_channel and external_order_id = v_ext limit 1;
  if v_existing.id is not null then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number);
  end if;

  if exists (select 1 from public.company_services cs where cs.org_id = p_org and cs.service = 'dropship'
                and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'DROPSHIP_PAUSED'));
    return jsonb_build_object('ok', false, 'code', 'DROPSHIP_PAUSED', 'message', 'Dropshipping is paused or closed for this company, so new orders are not taken. Fulfil this order in your store.');
  end if;

  if not coalesce(p_test, false)
     and not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'KYC_NOT_VERIFIED'));
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to accept real Dropship orders.');
  end if;

  -- only Octopus lines are stored; everything else is counted
  for v_line in select * from jsonb_array_elements(p_order -> 'lines') loop
    v_qty := greatest(0, coalesce((v_line ->> 'qty')::int, 0));
    if v_qty = 0 then continue; end if;
    v_var := null;
    if nullif(v_line ->> 'variant_id', '') is not null and (v_line ->> 'variant_id') ~ '^[0-9a-fA-F-]{36}$' then
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    elsif upper(btrim(coalesce(v_line ->> 'model_no', ''))) ~ '^DS-\d{6}-\d{2}$' then
      select * into v_var from public.dropship_variants where model_no = upper(btrim(v_line ->> 'model_no'));
    end if;
    if v_var.id is not null then
      select * into v_prod from public.dropship_products where id = v_var.product_id;
    end if;
    if v_var.id is null or v_prod.id is null or not public.ds_product_visible(v_prod, p_org) then
      v_other := v_other + v_qty;
      continue;
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant_id', v_var.id, 'qty', v_qty,
      'buyer_unit_price_cents', nullif(v_line ->> 'buyer_unit_price_cents', '')::bigint,
      -- C0: the line total the buyer paid (after discounts) is the customs value when the store sends it
      'buyer_paid_cents', nullif(v_line ->> 'buyer_paid_cents', '')::bigint,
      'variant_label', nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''))));
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    return jsonb_build_object('ok', true, 'ignored', true, 'code', 'NO_OCTOPUS_ITEMS', 'message', 'No Octopus items in this order; nothing to do.', 'other_items', v_other);
  end if;

  v_country := upper(btrim(coalesce(nullif(v_addr ->> 'country', ''), p_order ->> 'country', '')));
  if v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_INPUT: The delivery country is missing.'; end if;
  v_method := lower(coalesce(nullif(btrim(p_order ->> 'shipping_method'), ''), public.ds_default_method(p_org)));
  if v_method not in ('economy', 'standard', 'express', 'self_ship') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

  -- 304: Octopus shipping is used only when it can actually be priced — an active rate card for this destination and method
  -- (308: DDP / DAP is a label only, it never stops a quote). Otherwise, when every item is stocked in our warehouse, the order arrives as
  -- Self ship (the customer's courier collects) and is held until the merchant confirms it; it is never charged on its own.
  if v_method <> 'self_ship' then
    v_q := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
    if not coalesce((v_q ->> 'ok')::boolean, false) then
      v_sq := public.get_dropship_order_quote(v_lines, v_country, 'self_ship', v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
      if coalesce((v_sq ->> 'ok')::boolean, false) then
        v_method := 'self_ship';
        v_fallback := coalesce(nullif(btrim(v_q ->> 'message'), ''), 'it can''t be priced');
      end if;
    end if;
  end if;

  v_res := public.create_dropship_store_order(
    p_org, v_channel, v_ext, nullif(btrim(coalesce(p_order ->> 'external_order_name', '')), ''),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_name', '')), ''), nullif(btrim(coalesce(v_addr ->> 'name', '')), ''), 'Buyer'),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_phone', '')), ''), nullif(btrim(coalesce(v_addr ->> 'phone', '')), '')),
    coalesce(v_addr, '{}'::jsonb), v_country, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, v_method, v_incoterm, v_lines, coalesce(p_test, false));
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text,
      jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', v_res ->> 'code'));
    return jsonb_build_object('ok', false, 'code', coalesce(v_res ->> 'code', 'QUOTE_FAILED'), 'message', coalesce(v_res ->> 'message', 'This order could not be priced.'));
  end if;
  if coalesce((v_res ->> 'idempotent')::boolean, false) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_res ->> 'store_order_id', 'order_number', v_res ->> 'order_number');
  end if;
  select * into v_so from public.store_orders where id = (v_res ->> 'store_order_id')::uuid;

  v_addr_problem := case when lower(coalesce(p_order ->> 'address_check', '')) = 'failed'
                         then coalesce(nullif(btrim(p_order ->> 'address_issue'), ''), 'The store''s address check failed. Check the address with the buyer.')
                         else public.ds_order_address_problem(v_addr, v_country) end;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, other_items_count, risk_level, address_ok, address_issue, payment_due_at, test_order)
  values (v_so.id, p_org, v_channel, v_other, v_risk, v_addr_problem is null, left(v_addr_problem, 300),
          now() + make_interval(days => public.ds_order_expiry_days()), coalesce(p_test, false));
  perform public.ds_order_event(v_so.id, p_org, 'received', 'Order received',
    case when v_other > 0 then format('%s from %s. +%s item%s not from Octopus stay with you.', coalesce(v_so.external_order_name, v_so.order_number), v_channel, v_other, case when v_other = 1 then '' else 's' end)
         else format('%s from %s.', coalesce(v_so.external_order_name, v_so.order_number), v_channel) end,
    v_so.total_cents);

  -- holds with exact reasons (before the wallet is charged, so cancelling needs no refund)
  if v_risk = 'high' then
    v_hold := 'high_risk'; v_hold_msg := 'Your store rated this order high risk. It is not charged and not shipped. Check it in your store, then choose.';
  elsif v_fallback is not null then
    v_hold := 'delivery_choice';
    v_hold_msg := format('Octopus shipping isn''t available for this order (%s). It is set to Self ship: your courier collects from the Octopus warehouse and you pay product and processing only. Pay the order to confirm, or cancel it.', v_fallback);
  elsif v_addr_problem is not null and v_so.fulfilment_mode <> 'buyer_collects' then
    v_hold := 'address'; v_hold_msg := v_addr_problem;
  elsif public.ds_order_stock_short(v_so.id) then
    v_hold := 'stock_shortage'; v_hold_msg := 'Not enough stock for this order right now. It is not charged.';
  end if;
  if v_hold is not null then
    perform public.ds_order_set_hold(v_so.id, v_hold, v_hold_msg);
  else
    v_pay := public.ds_order_try_auto(v_so.id);
  end if;
  select * into v_so from public.store_orders where id = v_so.id;
  perform write_audit('ds_order.received', 'store_orders', v_so.id::text,
    jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'order_number', v_so.order_number,
                       'other_items', v_other, 'hold', v_hold, 'charged', coalesce((v_pay ->> 'ok')::boolean, false), 'test', coalesce(p_test, false)));
  return jsonb_build_object('ok', true, 'duplicate', false, 'store_order_id', v_so.id, 'order_number', v_so.order_number,
    'other_items', v_other, 'hold_code', v_hold, 'total_cents', v_so.total_cents, 'payment_state', v_so.payment_state,
    'merchant_status', v_so.merchant_status, 'payment', v_pay);
end
$function$
;

revoke all on function public.ds_order_intake_core(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.ds_order_intake_core(uuid, text, jsonb, boolean) to service_role;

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
end $function$
;

revoke all on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) from public, anon;
grant execute on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.decide_finance_approval(p_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a record;
  v_inv record;
  v_limit bigint := coalesce((setting('finance_approval_limit_cents'))::text::bigint, 100000);
  v_j uuid;
  v_div uuid;
  v_amt_usd bigint;
  v_sub bigint;
  v_vat bigint := 0;
  v_entries jsonb;
begin
  perform require_step_up();
  if not can('finance','approve') then raise exception 'FORBIDDEN'; end if;
  select * into a from public.finance_approvals where id = p_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if a.requested_by = auth.uid() then raise exception 'MAKER_CANNOT_APPROVE'; end if;
  v_amt_usd := convert_amount(a.amount_cents, a.currency, 'USD');
  if p_approve and v_amt_usd > v_limit and not is_admin() then raise exception 'OVER_LIMIT_NEEDS_ADMIN'; end if;
  if not p_approve then
    update public.finance_approvals set status = 'rejected', approved_by = auth.uid(), decided_at = now() where id = p_id;
  else
    if a.kind = 'withdrawal' then
      perform public.assert_org_kyc_verified(a.org_id, 'approve a wallet withdrawal');
    end if;
    if a.kind in ('refund','credit_note','adjustment') and a.org_id is not null then
      v_div := coalesce(
        (select o.division_id from public.orders o where o.id = a.order_id),
        (select o2.division_id from public.orders o2 where o2.org_id = a.org_id order by o2.created_at desc limit 1),
        case
          when exists (select 1 from public.company_services cs where cs.org_id = a.org_id and cs.service = 'dropship')
            then public.division_id_of('DS')
          else public.division_id_of('SRC')
        end
      );
      v_sub := a.amount_cents;
      if a.kind = 'credit_note' then
        select id, number, division_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents
          into v_inv
          from public.documents
         where order_id = a.order_id and doc_type = 'commercial_invoice' and status <> 'void' order by created_at desc limit 1;
        if v_inv.id is null then raise exception 'CREDIT_NOTE_NEEDS_INVOICE: a credit note must reference an issued invoice of this order'; end if;
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(a.amount_cents, coalesce(v_inv.subtotal_cents, greatest(0::bigint, coalesce(v_inv.amount_cents, 0) - coalesce(v_inv.vat_cents, 0))), coalesce(v_inv.vat_cents, 0)) s;
      end if;

      v_entries := jsonb_build_array(
        jsonb_build_object('account', refunds_account(a.currency), 'debit', v_sub, 'credit', 0)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(a.currency), 'debit', v_vat, 'credit', 0)
        );
      end if;
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', wallet_account(a.org_id, a.currency), 'debit', 0, 'credit', a.amount_cents, 'org', a.org_id)
      );

      v_j := post_journal(initcap(replace(a.kind,'_',' ')) || ' · ' || a.reason, v_entries, 'fa:' || p_id, 'refunds', 'finance_approval', p_id);
      if v_div is not null then
        update public.journals set division_id = v_div where id = v_j and division_id is null;
        update public.ledger_entries set division_id = v_div where journal_id = v_j and division_id is null;
      end if;

      if a.kind = 'credit_note' then
        insert into public.documents(
          org_id, legal_entity_id, doc_type, number, order_id,
          subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
          currency, status, data, original_document_id
        )
        values (
          a.org_id, v_inv.legal_entity_id, 'credit_note', next_document_number('credit_note', v_inv.division_id, now(), v_inv.legal_entity_id), a.order_id,
          v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label, a.amount_cents,
          a.currency, 'issued',
          jsonb_build_object('reason', a.reason, 'currency', a.currency, 'original_invoice', v_inv.number)
            || public.uae_vat_json(v_inv.legal_entity_id, v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label),
          v_inv.id
        );
      end if;
    elsif a.kind = 'payout' then
      insert into public.payouts(supplier_id, amount_cents, currency, status, approval_id) values (a.supplier_id, a.amount_cents, a.currency, 'approved', p_id);
    end if;
    update public.finance_approvals set status = (case when v_j is not null or a.kind = 'payout' then 'executed' else 'approved' end)::approval_status,
      approved_by = auth.uid(), decided_at = now(), executed_journal_id = v_j where id = p_id;
  end if;
  perform write_audit('finance.decide', 'finance_approvals', p_id::text, jsonb_build_object('approve', p_approve, 'note', p_note));
end $function$;

revoke all on function public.decide_finance_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_finance_approval(uuid, boolean, text) to authenticated, service_role;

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
end $function$
;

revoke all on function public.ds10_refund_execute(uuid) from public, anon, authenticated;
grant execute on function public.ds10_refund_execute(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.ds10_reweigh_dispute_decide(p_reweigh uuid, p_refund boolean, p_answer text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r public.dropship_reweighs;
  so public.store_orders;
  inv public.documents;
  v_ans text := btrim(coalesce(p_answer, ''));
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if not public.ds10_staff_edit() then raise exception 'FORBIDDEN: Support or Dropship editors decide re-weigh disputes.'; end if;
  if length(v_ans) < 5 or length(v_ans) > 600 then raise exception 'INVALID_INPUT: Write the answer for the merchant (5 to 600 characters).'; end if;
  select * into r from public.dropship_reweighs where id = p_reweigh for update;
  if r.id is null or r.dispute_state is distinct from 'open' then raise exception 'NOT_OPEN: This dispute is not open.'; end if;
  select * into so from public.store_orders where id = r.store_order_id;
  if p_refund then
    if r.amount_cents > public.ds10_approval_limit_cents() then raise exception 'NEEDS_FINANCE: Refunds above US$1,000 go through Finance.'; end if;
    select * into inv from public.documents where id = r.invoice_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(r.amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', wallet_account(r.org_id, 'USD'), 'debit', 0, 'credit', r.amount_cents, 'org', r.org_id)
    );
    v_j := post_journal('Dropship re-weigh refund · order ' || so.order_number,
      v_entries, 'ds10-reweigh-refund:' || r.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    v_cn := public.ds10_credit_note(so.id, r.invoice_id, r.amount_cents, 'Re-weigh dispute accepted', 'wallet', 'reweigh');
    update public.dropship_reweighs set dispute_state = 'refunded', refund_cents = amount_cents, credit_document_id = v_cn, refund_journal_id = v_j,
           dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
    perform public.ds_order_event(so.id, so.org_id, 'refunded', 'Re-weigh refunded to your wallet', v_ans, r.amount_cents);
  else
    update public.dropship_reweighs set dispute_state = 'rejected', dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
  end if;
  perform public.ds10_notify(r.org_id, 'Re-weigh dispute on order ' || coalesce(so.external_order_name, so.order_number) || ': ' || case when p_refund then 'refunded' else 'not accepted' end,
    v_ans, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_reweigh.dispute_' || case when p_refund then 'refunded' else 'rejected' end, 'dropship_reweighs', r.id::text,
    jsonb_build_object('org_id', r.org_id, 'store_order_id', so.id, 'journal_id', v_j, 'credit_note_id', v_cn));
  return jsonb_build_object('ok', true, 'state', case when p_refund then 'refunded' else 'rejected' end,
    'credit_note', (select number from public.documents where id = v_cn));
end $function$;

revoke all on function public.ds10_reweigh_dispute_decide(uuid, boolean, text) from public, anon;
grant execute on function public.ds10_reweigh_dispute_decide(uuid, boolean, text) to authenticated, service_role;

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

CREATE OR REPLACE FUNCTION public.finance_act_on_escrow_hold(p_hold_id uuid, p_action text, p_amount_cents bigint DEFAULT NULL::bigint, p_reason text DEFAULT 'Milestone confirmed'::text, p_refund_destination text DEFAULT 'wallet'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  h escrow_holds;
  v_amt bigint;
  v_threshold bigint := coalesce((select (value #>> '{}')::bigint from site_settings where key = 'payments.approval_threshold_cents'), 100000);
  v_app_id uuid;
begin
  if v_uid is null or not (is_staff() and (can('finance', 'approve') or can('finance', 'edit') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;
  select * into h from escrow_holds where id = p_hold_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if not in_division(h.division_id) then raise exception 'FORBIDDEN_DIVISION'; end if;
  if p_action not in ('release', 'partial_release', 'refund') then
    raise exception 'INVALID_ACTION';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'REASON_REQUIRED';
  end if;

  v_amt := coalesce(p_amount_cents, h.amount_cents - h.released_cents - h.refunded_cents);
  if v_amt <= 0 or v_amt > (h.amount_cents - h.released_cents - h.refunded_cents) then
    raise exception 'INVALID_AMOUNT';
  end if;

  if convert_amount(v_amt, h.currency, 'USD') > v_threshold then
    insert into escrow_hold_approvals (
      hold_id, action, amount_cents, refund_destination, reason, status, proposed_by
    )
    values (
      p_hold_id, p_action, v_amt, case when p_action = 'refund' then coalesce(p_refund_destination, 'wallet') else null end,
      btrim(p_reason), 'pending', v_uid
    )
    returning id into v_app_id;

    insert into escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values (p_hold_id, h.org_id, 'approval_requested', 'Two-person Finance approval requested (' || replace(p_action, '_', ' ') || ')', btrim(p_reason), v_amt, v_uid);

    perform write_audit(
      'payment_protection.approval_proposed',
      'escrow_hold_approvals',
      v_app_id::text,
      jsonb_build_object('hold_id', p_hold_id, 'action', p_action, 'amount_cents', v_amt, 'reason', p_reason)
    );
    return jsonb_build_object('requires_second_approver', true, 'approval_id', v_app_id, 'hold_id', p_hold_id);
  end if;

  return execute_escrow_action_internal(p_hold_id, p_action, v_amt, btrim(p_reason), v_uid, p_refund_destination)
         || jsonb_build_object('requires_second_approver', false);
end $function$;

revoke all on function public.finance_act_on_escrow_hold(uuid, text, bigint, text, text) from public, anon;
grant execute on function public.finance_act_on_escrow_hold(uuid, text, bigint, text, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.decide_escrow_hold_approval(p_approval_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  a escrow_hold_approvals;
  v_res jsonb;
begin
  if v_uid is null or not (is_staff() and (can('finance', 'approve') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;
  select * into a from escrow_hold_approvals where id = p_approval_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if a.proposed_by = v_uid then
    raise exception 'MAKER_CANNOT_APPROVE: releases and refunds above the threshold require a second Finance approver';
  end if;

  if not p_approve then
    update escrow_hold_approvals
       set status = 'rejected', approved_by = v_uid, decision_note = p_note, decided_at = now()
     where id = p_approval_id;
    perform write_audit('payment_protection.approval_rejected', 'escrow_hold_approvals', p_approval_id::text, jsonb_build_object('hold_id', a.hold_id, 'note', p_note));
    return jsonb_build_object('approval_id', p_approval_id, 'status', 'rejected');
  end if;

  update escrow_hold_approvals
     set status = 'approved', approved_by = v_uid, decision_note = p_note, decided_at = now()
   where id = p_approval_id;

  v_res := execute_escrow_action_internal(a.hold_id, a.action, a.amount_cents, a.reason, v_uid, coalesce(a.refund_destination, 'wallet'));
  perform write_audit('payment_protection.approval_approved', 'escrow_hold_approvals', p_approval_id::text, jsonb_build_object('hold_id', a.hold_id, 'note', p_note));
  return v_res || jsonb_build_object('approval_id', p_approval_id, 'approval_status', 'approved');
end $function$;

revoke all on function public.decide_escrow_hold_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_escrow_hold_approval(uuid, boolean, text) to authenticated, service_role;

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
end $function$
;

revoke all on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.refund_capture(p_hold uuid, p_amount_cents bigint, p_reason text, p_idem text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare h wallet_holds;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  if coalesce(p_idem, '') = '' then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if exists(select 1 from journals where idempotency_key = 'refund:' || p_idem) then return; end if;
  select * into h from wallet_holds where id = p_hold for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if h.status <> 'captured' then raise exception 'NOT_CAPTURED'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 or h.refunded_cents + p_amount_cents > h.captured_cents then raise exception 'INVALID_AMOUNT'; end if;
  perform post_journal('Refund · ' || hold_subject(h.service, h.ref_type, h.ref_id) || ' · ' || p_reason, jsonb_build_array(
    jsonb_build_object('account', revenue_account(h.stream, h.currency), 'debit', p_amount_cents, 'credit', 0),
    jsonb_build_object('account', wallet_account(h.org_id, h.currency), 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id)
  ), 'refund:' || p_idem, h.stream, 'wallet_hold', p_hold);
  update wallet_holds set refunded_cents = refunded_cents + p_amount_cents where id = p_hold;
  perform audit('wallet.refund', h.org_id, h.service, h.ref_type, h.ref_id, null,
                jsonb_build_object('hold_id', p_hold, 'amount_cents', p_amount_cents, 'reason', p_reason));
end $function$;

revoke all on function public.refund_capture(uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.refund_capture(uuid, bigint, text, text) to service_role;

CREATE OR REPLACE FUNCTION public.pool_refund_deposit(pl pool_pledges, p_memo text, p_idem text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

CREATE OR REPLACE FUNCTION public.transition_service_request(p_id uuid, p_to service_request_status, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s record; ok boolean;
begin
  if not can('requests','edit') then raise exception 'FORBIDDEN'; end if;
  select * into s from service_requests where id = p_id for update;
  ok := (s.status, p_to) in (
    ('requested','paid'),('requested','rejected'),('paid','accepted'),('paid','rejected'),('accepted','in_progress'),
    ('in_progress','report_ready'),('report_ready','completed'),('in_progress','completed'),('rejected','refunded'));
  if not ok then raise exception 'INVALID_TRANSITION: % → %', s.status, p_to; end if;
  update service_requests set status = p_to where id = p_id;
  if p_to = 'rejected' and s.paid_via = 'wallet' and s.fee_minor > 0 then
    perform post_journal('Refund · ' || s.code, jsonb_build_array(
      jsonb_build_object('account', revenue_account('service_fees', s.currency), 'debit', s.fee_minor, 'credit', 0),
      jsonb_build_object('account', wallet_account(s.org_id, s.currency), 'debit', 0, 'credit', s.fee_minor, 'org', s.org_id)
    ), 'svc-refund:' || p_id, 'service_fees', 'service_request', p_id);
    update service_requests set status = 'refunded' where id = p_id;
  end if;
  perform log_status('service_request', p_id, s.status::text, p_to::text, p_reason);
  perform emit_event('service_request.updated', 'service_request', p_id, jsonb_build_object('org_id', s.org_id, 'to', p_to));
end $function$;

revoke all on function public.transition_service_request(uuid, service_request_status, text) from public, anon;
grant execute on function public.transition_service_request(uuid, service_request_status, text) to authenticated, service_role;
