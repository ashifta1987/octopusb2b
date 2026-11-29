-- Migration 267 · DS Open Access (owner decision, 29 Nov 02:13):
--  "Everyone can open and use all Dropship pages (find products, import, pricing, landed cost, connect store)
--   straight away; only placing real orders and paying needs a verified company. No staff approval step."
--
-- Changes:
--  1. Self-serve activation (`activate_my_dropship`): signed-in customers with a company get Dropship switched on
--     immediately on first visit (audited as dropship.self_serve_activated, seeds default market if empty). Existing
--     staff-paused and closed states (`status = 'paused'` or `status = 'off' and started_at is not null`) cannot
--     self-reactivate and raise DROPSHIP_PAUSED.
--  2. Remove KYC auto-pause trigger (`trg_dropship_kyc_autopause` / `dropship_kyc_autopause`) and old activation/reactivation
--     KYC blocks (`set_dropship_merchant_status`, `decide_dropship_access_request`, `request_dropship_access`). Losing KYC
--     no longer pauses Dropship access. Restore any existing rows paused solely for 'KYC no longer verified'.
--  3. Enforce verified KYC (`assert_org_kyc_verified`) on money & real-order RPCs only:
--     - Real store orders & CSV imports (`ds_order_intake_core` when not p_test, `create_dropship_store_order`,
--       `c0_csv_orders_import`)
--     - Paying for Dropship orders / plans / online checkout / escrow (`ds_order_charge_core`, `ds_order_autopay_waiting`,
--       `mark_store_order_paid` when unpaid, `create_payment_checkout` & `create_escrow_hold_internal` for dropship,
--       `ds_billing_charge`; `checkout_pay_later` already checks KYC)
--     - Dropship wallet bank transfer top-ups (`submit_dropship_bank_transfer`; keeps `submit_bank_transfer` untouched for
--       general My account / Sourcing wallet)
--     - Sample orders (`create_dropship_sample_order`)
--     - Paid product requests (`create_dropship_product_request` only when fee > 0; free $0 requests stay open)
--     - Withdrawals (`trg_wallet_withdrawals_kyc_guard` BEFORE INSERT on `wallet_withdrawals`, `request_finance_approval`,
--       and `decide_finance_approval` when kind = 'withdrawal').
--     Refunds and order cancellations remain allowed even if KYC was lost.

create or replace function public.assert_org_kyc_verified(
  p_org uuid,
  p_action text default 'complete this action'::text
)
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_kyc text;
  v_act text := coalesce(nullif(btrim(coalesce(p_action, '')), ''), 'complete this action');
begin
  if p_org is null then
    raise exception 'NO_ORG';
  end if;
  select o.kyc_status::text
    into v_kyc
    from public.organizations o
   where o.id = p_org
     and o.archived_at is null;
  if v_kyc is null then
    raise exception 'NOT_FOUND: Organisation not found.';
  end if;
  if v_kyc <> 'verified' then
    raise exception 'KYC_NOT_VERIFIED: Complete company verification (KYC) first to %.', v_act;
  end if;
end
$function$;

revoke all on function public.assert_org_kyc_verified(uuid, text) from public, anon, authenticated;
grant execute on function public.assert_org_kyc_verified(uuid, text) to service_role;

create or replace function public.activate_my_dropship()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org public.organizations;
  v_cs public.company_services;
  v_supported text[];
  v_pref_country text;
  v_default_country text;
begin
  if v_uid is null or user_is_staff(v_uid) then
    raise exception 'FORBIDDEN';
  end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role_code = 'supplier')
     or exists (select 1 from public.suppliers where user_id = v_uid) then
    raise exception 'FORBIDDEN';
  end if;

  select o.*
    into v_org
    from public.org_members m
    join public.organizations o on o.id = m.org_id and o.archived_at is null
   where m.user_id = v_uid
   order by m.created_at asc
   limit 1;

  if v_org.id is null then
    raise exception 'NO_ORG';
  end if;

  perform pg_advisory_xact_lock(hashtext('ds-activate:' || v_org.id::text));

  select *
    into v_cs
    from public.company_services
   where org_id = v_org.id
     and service = 'dropship'
   for update;

  if v_cs.status = 'paused' or (v_cs.status = 'off' and v_cs.started_at is not null) then
    raise exception 'DROPSHIP_PAUSED: Dropshipping is paused or closed for this company; existing paid orders continue shipping.';
  end if;

  if v_cs.status = 'on' then
    return jsonb_build_object(
      'ok', true,
      'org_id', v_org.id,
      'status', 'on',
      'already_active', true
    );
  end if;

  select coalesce(array_agg(upper(x)), array['AE','SA','GB','US','DE','FR','NL','AU','CA','SG','KW','QA','BH','OM'])
    into v_supported
    from jsonb_array_elements_text(
      coalesce(
        (select value from public.site_settings where key = 'dropship.supported_countries'),
        '["AE","SA","GB","US","DE","FR","NL","AU","CA","SG","KW","QA","BH","OM"]'::jsonb
      )
    ) x;

  select upper(btrim(value #>> '{}'))
    into v_pref_country
    from public.site_settings
   where key = 'dropship.default_country'
   limit 1;

  if upper(btrim(coalesce(v_org.country, ''))) = any(v_supported) then
    v_default_country := upper(btrim(v_org.country));
  elsif v_pref_country is not null and v_pref_country = any(v_supported) then
    v_default_country := v_pref_country;
  elsif 'AE' = any(v_supported) then
    v_default_country := 'AE';
  else
    v_default_country := v_supported[1];
  end if;

  insert into public.company_services (
    org_id,
    service,
    status,
    status_reason,
    started_at,
    ended_at,
    updated_by,
    updated_at,
    division_id
  ) values (
    v_org.id,
    'dropship',
    'on',
    'Self-serve open access',
    now(),
    null,
    v_uid,
    now(),
    division_id_of('DS')
  )
  on conflict (org_id, service) do update
    set status = 'on',
        status_reason = excluded.status_reason,
        started_at = coalesce(public.company_services.started_at, now()),
        ended_at = null,
        updated_by = excluded.updated_by,
        updated_at = now();

  if not exists (select 1 from public.dropship_markets where org_id = v_org.id)
     and v_default_country is not null
     and v_default_country ~ '^[A-Z]{2}$' then
    insert into public.dropship_markets (org_id, country, locked_by_staff, updated_by)
    values (v_org.id, v_default_country::char(2), false, v_uid)
    on conflict (org_id, country) do nothing;
  end if;

  insert into public.audit_log (
    actor_id,
    actor_kind,
    action,
    entity,
    entity_id,
    org_id,
    service,
    before,
    after,
    details,
    division_id
  ) values (
    v_uid,
    'customer',
    'dropship.self_serve_activated',
    'company_services',
    v_org.id::text || ':dropship',
    v_org.id,
    'dropship',
    case when v_cs.org_id is null then null else jsonb_build_object('status', v_cs.status, 'reason', v_cs.status_reason) end,
    jsonb_build_object('status', 'on', 'reason', 'Self-serve open access', 'kyc_status', v_org.kyc_status::text, 'default_country', v_default_country),
    jsonb_build_object('kyc_status', v_org.kyc_status::text, 'default_country', v_default_country),
    division_id_of('DS')
  );

  return jsonb_build_object(
    'ok', true,
    'org_id', v_org.id,
    'status', 'on',
    'already_active', false,
    'default_country', v_default_country
  );
end
$function$;

revoke all on function public.activate_my_dropship() from public, anon;
grant execute on function public.activate_my_dropship() to authenticated, service_role;

create or replace function public.submit_dropship_bank_transfer(
  p_amount_cents bigint,
  p_slip_path text,
  p_bank_ref text default null::text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_ds_org uuid;
begin
  if not setting_bool('wallet_enabled') then
    raise exception 'WALLET_DISABLED';
  end if;
  if v_uid is null or user_is_staff(v_uid) then
    raise exception 'NO_ORG';
  end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role_code = 'supplier')
     or exists (select 1 from public.suppliers where user_id = v_uid) then
    raise exception 'FORBIDDEN';
  end if;
  v_org := my_org_id();
  if v_org is null then
    raise exception 'NO_ORG';
  end if;
  v_ds_org := public.dropship_merchant_any_org();
  if v_ds_org is null then
    raise exception 'DROPSHIP_NOT_ENABLED';
  end if;
  perform public.assert_org_kyc_verified(v_ds_org, 'top up your wallet for Dropshipping');
  return public.submit_bank_transfer(p_amount_cents, p_slip_path, p_bank_ref);
end
$function$;

revoke all on function public.submit_dropship_bank_transfer(bigint, text, text) from public, anon;
grant execute on function public.submit_dropship_bank_transfer(bigint, text, text) to authenticated, service_role;

-- ───────── Remove KYC auto-pause and activation KYC gates ─────────

drop trigger if exists trg_dropship_kyc_autopause on public.organizations;
drop function if exists public.dropship_kyc_autopause();

-- Un-pause any account previously paused strictly by the old KYC auto-pause rule (staff pauses/closures remain intact).
update public.company_services
   set status = 'on',
       status_reason = 'Open access: KYC no longer pauses service',
       ended_at = null,
       updated_at = now()
 where service = 'dropship'
   and status = 'paused'
   and status_reason = 'KYC no longer verified';

create or replace function public.set_dropship_merchant_status(p_org_id uuid, p_status text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_org public.organizations;
  v_old public.company_services;
begin
  if v_reason is null then
    raise exception 'REASON_REQUIRED: Enter a reason for changing merchant status.';
  end if;
  if v_status not in ('on', 'paused', 'off') then
    raise exception 'INVALID_STATUS: Dropship status must be on, paused, or off.';
  end if;

  select * into v_org from public.organizations where id = p_org_id;
  if v_org.id is null then
    raise exception 'NOT_FOUND';
  end if;

  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    v_uid is not null
    and is_staff()
    and staff_aal_ok()
    and not distributor_restricted()
    and (dropship_can_edit(division_id_of('DS')) or is_my_customer(p_org_id))
  ) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_old from public.company_services where org_id = p_org_id and service = 'dropship' for update;

  insert into public.company_services (
    org_id,
    service,
    status,
    status_reason,
    started_at,
    ended_at,
    updated_by,
    updated_at,
    division_id
  ) values (
    p_org_id,
    'dropship',
    v_status,
    v_reason,
    case when v_status = 'on' then now() else null end,
    case when v_status = 'off' then now() else null end,
    v_uid,
    now(),
    division_id_of('DS')
  )
  on conflict (org_id, service) do update
    set status = excluded.status,
        status_reason = excluded.status_reason,
        started_at = case
          when excluded.status = 'on' then coalesce(public.company_services.started_at, now())
          else public.company_services.started_at
        end,
        ended_at = case
          when excluded.status = 'off' then now()
          else null
        end,
        updated_by = excluded.updated_by,
        updated_at = now();

  insert into public.notifications (org_id, division_id, service, title, body, link)
  values (
    p_org_id,
    division_id_of('DS'),
    'dropship',
    case v_status
      when 'on' then 'Dropshipping is active'
      when 'paused' then 'Dropshipping is paused'
      else 'Dropshipping account closed'
    end,
    v_reason,
    '/account/dropship'
  );

  insert into public.audit_log (
    actor_id,
    actor_kind,
    action,
    entity,
    entity_id,
    org_id,
    service,
    before,
    after,
    details,
    division_id
  ) values (
    v_uid,
    'staff',
    'dropship.merchant_status_changed',
    'company_services',
    p_org_id::text || ':dropship',
    p_org_id,
    'dropship',
    case when v_old.org_id is null then null else jsonb_build_object('status', v_old.status, 'reason', v_old.status_reason) end,
    jsonb_build_object('status', v_status, 'reason', v_reason),
    jsonb_build_object('status', v_status, 'reason', v_reason),
    division_id_of('DS')
  );

  return jsonb_build_object('ok', true, 'org_id', p_org_id, 'status', v_status, 'reason', v_reason);
end
$function$;

create or replace function public.decide_dropship_access_request(p_request_id uuid, p_decision text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_dec text := lower(btrim(coalesce(p_decision, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_req public.dropship_access_requests;
  v_org public.organizations;
  v_old_cs public.company_services;
  v_locked boolean;
  c text;
begin
  if v_reason is null then
    raise exception 'REASON_REQUIRED: Enter a reason for this decision.';
  end if;
  if v_dec not in ('approve', 'reject') then
    raise exception 'INVALID_DECISION';
  end if;

  select * into v_req from public.dropship_access_requests where id = p_request_id for update;
  if v_req.id is null then
    raise exception 'NOT_FOUND';
  end if;

  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    v_uid is not null
    and is_staff()
    and staff_aal_ok()
    and not distributor_restricted()
    and (dropship_can_edit(division_id_of('DS')) or is_my_customer(v_req.org_id))
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_req.status <> 'pending' then
    raise exception 'ALREADY_DECIDED: Request is already %', v_req.status;
  end if;

  select * into v_org from public.organizations where id = v_req.org_id;
  if v_org.id is null then
    raise exception 'NOT_FOUND';
  end if;

  select * into v_old_cs from public.company_services where org_id = v_req.org_id and service = 'dropship' for update;

  if v_dec = 'approve' then
    update public.dropship_access_requests
       set status = 'approved',
           decided_by = v_uid,
           decided_at = now(),
           decision_reason = v_reason,
           updated_at = now()
     where id = p_request_id;

    insert into public.company_services (
      org_id,
      service,
      status,
      status_reason,
      started_at,
      ended_at,
      updated_by,
      updated_at,
      division_id
    ) values (
      v_req.org_id,
      'dropship',
      'on',
      v_reason,
      now(),
      null,
      v_uid,
      now(),
      division_id_of('DS')
    )
    on conflict (org_id, service) do update
      set status = 'on',
          status_reason = excluded.status_reason,
          started_at = coalesce(public.company_services.started_at, now()),
          ended_at = null,
          updated_by = excluded.updated_by,
          updated_at = now();

    select coalesce(bool_or(locked_by_staff), false)
      into v_locked
      from public.dropship_markets
     where org_id = v_req.org_id;

    if not v_locked and coalesce(array_length(v_req.countries, 1), 0) > 0 then
      foreach c in array v_req.countries loop
        insert into public.dropship_markets (org_id, country, locked_by_staff, updated_by)
        values (v_req.org_id, upper(btrim(c))::char(2), false, v_uid)
        on conflict (org_id, country) do nothing;
      end loop;
    end if;

    insert into public.notifications (org_id, division_id, service, title, body, link)
    values (
      v_req.org_id,
      division_id_of('DS'),
      'dropship',
      'Dropshipping is switched on',
      'Your request was approved (' || v_reason || '). Finish onboarding to set your return address and selling countries.',
      '/account/dropship/onboarding'
    );

    insert into public.audit_log (
      actor_id,
      actor_kind,
      action,
      entity,
      entity_id,
      org_id,
      service,
      before,
      after,
      details,
      division_id
    ) values (
      v_uid,
      'staff',
      'dropship.access_approved',
      'dropship_access_requests',
      v_req.id::text,
      v_req.org_id,
      'dropship',
      jsonb_build_object('request_status', v_req.status, 'service_status', coalesce(v_old_cs.status, 'off')),
      jsonb_build_object('request_status', 'approved', 'service_status', 'on', 'reason', v_reason),
      jsonb_build_object('reason', v_reason, 'countries', to_jsonb(v_req.countries)),
      division_id_of('DS')
    );

    return jsonb_build_object('ok', true, 'request_id', v_req.id, 'org_id', v_req.org_id, 'status', 'approved', 'service_status', 'on');
  else
    update public.dropship_access_requests
       set status = 'rejected',
           decided_by = v_uid,
           decided_at = now(),
           decision_reason = v_reason,
           updated_at = now()
     where id = p_request_id;

    if v_old_cs.org_id is null or (v_old_cs.status = 'off' and v_old_cs.started_at is null) then
      insert into public.company_services (
        org_id,
        service,
        status,
        status_reason,
        started_at,
        ended_at,
        updated_by,
        updated_at,
        division_id
      ) values (
        v_req.org_id,
        'dropship',
        'off',
        v_reason,
        null,
        null,
        v_uid,
        now(),
        division_id_of('DS')
      )
      on conflict (org_id, service) do update
        set status = 'off',
            status_reason = excluded.status_reason,
            updated_by = excluded.updated_by,
            updated_at = now();
    end if;

    insert into public.audit_log (
      actor_id,
      actor_kind,
      action,
      entity,
      entity_id,
      org_id,
      service,
      before,
      after,
      details,
      division_id
    ) values (
      v_uid,
      'staff',
      'dropship.access_rejected',
      'dropship_access_requests',
      v_req.id::text,
      v_req.org_id,
      'dropship',
      jsonb_build_object('request_status', v_req.status, 'service_status', coalesce(v_old_cs.status, 'off')),
      jsonb_build_object('request_status', 'rejected', 'service_status', coalesce(v_old_cs.status, 'off'), 'reason', v_reason),
      jsonb_build_object('reason', v_reason),
      division_id_of('DS')
    );

    return jsonb_build_object('ok', true, 'request_id', v_req.id, 'org_id', v_req.org_id, 'status', 'rejected', 'service_status', coalesce(v_old_cs.status, 'off'));
  end if;
end
$function$;

create or replace function public.request_dropship_access(
  p_store_platform text default 'shopify'::text,
  p_store_address text default null::text,
  p_expected_orders_band text default 'Under 100'::text,
  p_countries text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_platform text := lower(btrim(coalesce(p_store_platform, 'shopify')));
  v_supported text[];
  v_clean text[];
  v_res jsonb;
  v_org_id uuid;
  v_locked boolean;
  c text;
begin
  if v_platform not in ('shopify', 'woocommerce', 'wix') then
    raise exception 'INVALID_PLATFORM';
  end if;

  select coalesce(array_agg(upper(x)), array['AE','SA','GB','US','DE','FR','NL','AU','CA','SG','KW','QA','BH','OM'])
    into v_supported
    from jsonb_array_elements_text(
      coalesce((select value from public.site_settings where key = 'dropship.supported_countries'), '["AE","SA","GB","US","DE","FR","NL","AU","CA","SG","KW","QA","BH","OM"]'::jsonb)
    ) x;

  select coalesce(array_agg(distinct upper(btrim(x)) order by upper(btrim(x))), '{}'::text[])
    into v_clean
    from unnest(coalesce(p_countries, '{}'::text[])) x
   where btrim(x) <> '';

  foreach c in array v_clean loop
    if c !~ '^[A-Z]{2}$' or not (c = any(v_supported)) then
      raise exception 'MARKET_UNSUPPORTED: % is not in the supported Dropshipping countries list', c;
    end if;
  end loop;

  v_res := public.activate_my_dropship();
  v_org_id := (v_res ->> 'org_id')::uuid;

  select coalesce(bool_or(locked_by_staff), false)
    into v_locked
    from public.dropship_markets
   where org_id = v_org_id;

  if not v_locked and coalesce(array_length(v_clean, 1), 0) > 0 then
    foreach c in array v_clean loop
      insert into public.dropship_markets (org_id, country, locked_by_staff, updated_by)
      values (v_org_id, c::char(2), false, v_uid)
      on conflict (org_id, country) do nothing;
    end loop;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', 'approved',
    'service_status', 'on',
    'countries', to_jsonb(v_clean)
  );
end
$function$;

-- ───────── Enforce verified KYC on real orders, payments, samples, plans & withdrawals ─────────

create or replace function public.ds_order_intake_core(p_org uuid, p_channel text, p_order jsonb, p_test boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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
  if v_method not in ('economy', 'standard', 'express') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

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
  elsif v_addr_problem is not null then
    v_hold := 'address'; v_hold_msg := v_addr_problem;
  elsif v_so.total_cents is null then
    v_hold := 'duty_unknown'; v_hold_msg := 'Duties for this country are not known yet, so the order can''t be charged.';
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
$function$;

create or replace function public.create_dropship_store_order(
  p_org_id uuid,
  p_channel text,
  p_external_order_id text,
  p_external_order_name text,
  p_buyer_name text,
  p_buyer_phone text,
  p_shipping_address jsonb,
  p_destination_country text,
  p_buyer_currency text,
  p_fx_rate_to_usd numeric,
  p_shipping_method text,
  p_incoterm text,
  p_lines jsonb,
  p_is_test boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS')));
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext_id text := nullif(btrim(coalesce(p_external_order_id, '')), '');
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_cur char(3) := upper(btrim(coalesce(p_buyer_currency, '')))::char(3);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_fx numeric := p_fx_rate_to_usd;
  v_existing public.store_orders;
  v_quote jsonb;
  v_order_id uuid;
  v_order_no text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_qty integer;
  v_unit_prod bigint;
  v_buyer_unit bigint;
  v_decl_usd bigint;
  v_fx_mult numeric;
begin
  if not v_is_staff then
    if v_uid is null or p_org_id is null or p_org_id not in (select my_org_ids()) then
      raise exception 'FORBIDDEN';
    end if;
    perform public.assert_dropship_new_activity(p_org_id);
  else
    -- Even webhook / automated ingestion refuses creating new store orders when merchant is paused or closed
    if exists (
      select 1 from public.company_services cs
       where cs.org_id = p_org_id
         and cs.service = 'dropship'
         and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))
    ) then
      raise exception 'DROPSHIP_PAUSED: Dropshipping is paused or closed for this company; existing paid orders continue shipping.';
    end if;
  end if;

  if not v_is_staff or not coalesce(p_is_test, false) then
    perform public.assert_org_kyc_verified(p_org_id, 'create real Dropship orders');
  end if;

  if v_cur !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_CURRENCY: buyer_currency must be a 3-letter ISO code';
  end if;
  if v_cur <> 'USD' and (v_fx is null or v_fx <= 0) then
    raise exception 'FX_RATE_REQUIRED: fx_rate_to_usd is required and must be > 0 when buyer_currency <> USD';
  end if;
  if v_cur = 'USD' and v_fx is not null and v_fx <= 0 then
    raise exception 'INVALID_FX_RATE: fx_rate_to_usd must be > 0';
  end if;

  if v_ext_id is not null then
    select * into v_existing
      from public.store_orders
     where org_id = p_org_id
       and channel = v_channel
       and external_order_id = v_ext_id
     limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'store_order_id', v_existing.id,
        'order_number', v_existing.order_number,
        'merchant_status', v_existing.merchant_status,
        'total_cents', v_existing.total_cents
      );
    end if;
  end if;

  v_quote := public.get_dropship_order_quote(
    p_lines,
    v_country,
    v_method,
    v_incoterm,
    v_cur,
    v_fx,
    'order'
  );

  if not coalesce((v_quote ->> 'ok')::boolean, false) then
    return v_quote;
  end if;

  -- C0 (customs): the declared value is ALWAYS what the buyer paid. A line without the buyer's price is refused with a clear
  -- reason; it never falls back to the product (cost) price.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not ((v_line ? 'buyer_paid_cents' and v_line -> 'buyer_paid_cents' <> 'null'::jsonb)
            or (v_line ? 'buyer_unit_price_cents' and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb)) then
      return jsonb_build_object('ok', false, 'code', 'BUYER_PRICE_MISSING',
        'message', format('The price the buyer paid is missing for %s. The customs value must be what the buyer paid, so this order was not taken. Send it again with the buyer''s price.',
                          coalesce((select dv.model_no from public.dropship_variants dv where dv.id = (v_line ->> 'variant_id')::uuid), 'a line')));
    end if;
  end loop;

  insert into public.store_orders (
    org_id,
    channel,
    external_order_id,
    external_order_name,
    buyer_name,
    buyer_phone,
    shipping_address,
    destination_country,
    buyer_currency,
    fx_rate_to_usd,
    shipping_method,
    incoterm,
    billed_weight_g,
    product_cents,
    processing_cents,
    shipping_cents,
    duties_cents,
    total_cents,
    shipping_rate_card_id,
    fee_version_id,
    duty_rate_version_id,
    payment_state,
    merchant_status,
    staff_stage,
    is_test,
    created_by
  ) values (
    p_org_id,
    v_channel,
    v_ext_id,
    nullif(btrim(coalesce(p_external_order_name, '')), ''),
    btrim(p_buyer_name),
    nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address,
    v_country,
    v_cur,
    v_fx,
    v_method,
    v_incoterm,
    (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint,
    (v_quote ->> 'processing_cents')::bigint,
    (v_quote ->> 'shipping_cents')::bigint,
    (v_quote ->> 'duties_cents')::bigint,
    (v_quote ->> 'total_cents')::bigint,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid,
    (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid,
    (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'unpaid',
    'awaiting_payment',
    'unpaid',
    coalesce(p_is_test, false),
    v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards
       set used_count = used_count + 1
     where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_fx_mult := case when v_cur = 'USD' then coalesce(v_fx, 1.0) else v_fx end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    select * into v_prod from public.dropship_products where id = v_var.product_id;

    if v_prod.product_price_cents is not null then
      v_unit_prod := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id
         and r.destination_country = v_country
         and r.shipping_method = v_method
         and r.is_active
       limit 1;
      v_unit_prod := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    v_buyer_unit := (v_line ->> 'buyer_unit_price_cents')::bigint;
    if (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_decl_usd := round(((v_line ->> 'buyer_paid_cents')::bigint)::numeric * v_fx_mult)::bigint;
    elsif v_buyer_unit is not null then
      v_decl_usd := round((v_buyer_unit * v_qty::bigint)::numeric * v_fx_mult)::bigint;
    else
      -- C0: unreachable (refused above); never the cost price
      raise exception 'BUYER_PRICE_MISSING: no buyer price for %', v_var.model_no;
    end if;

    insert into public.store_order_items (
      store_order_id,
      product_id,
      variant_id,
      item_id,
      model_no,
      title_snapshot,
      variant_label,
      fulfilment_type,
      qty,
      unit_product_cents,
      line_product_cents,
      buyer_unit_price_cents,
      declared_usd_cents
    ) values (
      v_order_id,
      v_prod.id,
      v_var.id,
      v_var.item_id,
      v_var.model_no,
      v_prod.title,
      nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''),
      v_prod.fulfilment_type,
      v_qty,
      v_unit_prod,
      v_unit_prod * v_qty::bigint,
      v_buyer_unit,
      v_decl_usd
    );
  end loop;

  perform write_audit(
    'dropship.store_order_created',
    'store_orders',
    v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'channel', v_channel, 'total_cents', (v_quote ->> 'total_cents')::bigint)
  );

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'store_order_id', v_order_id,
    'order_number', v_order_no,
    'merchant_status', 'awaiting_payment',
    'staff_stage', 'unpaid',
    'quote', v_quote
  );
end
$function$;

create or replace function public.c0_csv_orders_import(
  p_file_name text,
  p_file_sha text,
  p_total_rows integer,
  p_orders jsonb,
  p_parse_errors jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_id uuid;
  v_name text := left(btrim(regexp_replace(coalesce(p_file_name, ''), '[^A-Za-z0-9 ._()-]', '', 'g')), 120);
  v_o jsonb;
  v_res jsonb;
  v_rows jsonb;
  v_results jsonb := '[]'::jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_n integer;
  v_ok integer := 0;
  v_dup integer := 0;
  v_failed integer := 0;
  v_msg text;
begin
  perform ds_feature_guard('stores');
  perform ds_feature_guard('orders');
  v_org := ds_org_read();
  perform ds_assert_role(v_org, 'pay_orders');
  perform assert_dropship_new_activity(v_org);
  perform public.assert_org_kyc_verified(v_org, 'import Dropship orders');
  if v_name = '' then v_name := 'orders.csv'; end if;
  if coalesce(p_file_sha, '') !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT: The file could not be read. Choose it again.'; end if;
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' then raise exception 'INVALID_INPUT: No orders in the file.'; end if;
  v_n := jsonb_array_length(p_orders);
  if v_n = 0 then raise exception 'INVALID_INPUT: No orders in the file.'; end if;
  if v_n > 200 then raise exception 'TOO_MANY: Up to 200 orders per file. Split the file and import each part.'; end if;
  if p_parse_errors is not null and jsonb_typeof(p_parse_errors) = 'array' then
    select coalesce(jsonb_agg(jsonb_build_object('rows', jsonb_build_array(greatest(0, least(100000, coalesce((e ->> 'row')::int, 0)))),
                                                 'message', left(coalesce(e ->> 'message', 'Row not read.'), 300))), '[]'::jsonb)
      into v_errors from (select e from jsonb_array_elements(p_parse_errors) e limit 200) x;
  end if;
  for v_o in select * from jsonb_array_elements(p_orders) loop
    v_rows := case when jsonb_typeof(v_o -> 'rows') = 'array' then v_o -> 'rows' else '[]'::jsonb end;
    begin
      if jsonb_typeof(v_o -> 'order') <> 'object' then raise exception 'INVALID_INPUT: This order could not be read.'; end if;
      v_res := public.ds_order_intake_core(v_org, 'csv', v_o -> 'order', false);
    exception when others then
      v_res := jsonb_build_object('ok', false, 'code', coalesce(substring(sqlerrm from '^([A-Z_]+):'), 'INVALID_INPUT'),
                                  'message', regexp_replace(sqlerrm, '^[A-Z_]+:\s*', ''));
    end;
    if coalesce((v_res ->> 'ok')::boolean, false) and coalesce((v_res ->> 'ignored')::boolean, false) then
      v_res := jsonb_build_object('ok', false, 'code', 'NO_OCTOPUS_ITEMS', 'message', 'None of these SKUs is an Octopus product (use the DS variant model no., like DS-000001-01).');
    end if;
    if coalesce((v_res ->> 'ok')::boolean, false) then
      if coalesce((v_res ->> 'duplicate')::boolean, false) then v_dup := v_dup + 1; else v_ok := v_ok + 1; end if;
    else
      v_failed := v_failed + 1;
      v_msg := left(coalesce(v_res ->> 'message', v_res ->> 'code', 'Not imported.'), 300);
      if jsonb_array_length(v_errors) < 200 then v_errors := v_errors || jsonb_build_array(jsonb_build_object('rows', v_rows, 'message', v_msg)); end if;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'rows', v_rows, 'external_order_id', left(v_o #>> '{order,external_order_id}', 64), 'ok', coalesce((v_res ->> 'ok')::boolean, false),
      'duplicate', coalesce((v_res ->> 'duplicate')::boolean, false), 'code', v_res ->> 'code', 'message', left(v_res ->> 'message', 300),
      'order_number', v_res ->> 'order_number', 'hold_code', v_res ->> 'hold_code')));
  end loop;
  insert into public.dropship_csv_imports (org_id, kind, file_name, file_sha, total_rows, orders_count, created_count, duplicate_count, failed_count, errors)
  values (v_org, 'orders', v_name, p_file_sha, greatest(0, least(100000, coalesce(p_total_rows, 0))), v_n, v_ok, v_dup, v_failed, v_errors)
  returning id into v_id;
  perform write_audit('ds_csv.orders_imported', 'dropship_csv_imports', v_id::text,
    jsonb_build_object('org_id', v_org, 'file', v_name, 'orders', v_n, 'created', v_ok, 'duplicates', v_dup, 'failed', v_failed));
  return jsonb_build_object('id', v_id, 'orders', v_n, 'created', v_ok, 'duplicates', v_dup, 'failed', v_failed, 'results', v_results, 'errors', v_errors);
end
$function$;

create or replace function public.ds_order_charge_core(p_so uuid, p_option text, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  st public.dropship_order_settings;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_opt text;
  v_amt bigint;
  v_avail bigint;
  v_inv_id uuid;
  v_inv_no text;
  v_j uuid;
  v_hold uuid;
  v_res jsonb;
  v_net int;
  v_due timestamptz;
  v_items text;
  v_units int;
  v_inv_status text;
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
  if x.hold_code = 'duty_unknown' or so.total_cents is null then
    raise exception 'DUTY_UNKNOWN: Duties for this country are not known yet, so the order can''t be charged. Octopus adds them soon, or choose duties paid by the buyer (DAP) in Packing and shipping for new orders.';
  end if;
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
    -- never reveal pay later: an explicit request is refused as unavailable; the saved setting falls back to the wallet
    if nullif(btrim(coalesce(p_option, '')), '') is not null then raise exception 'OPTION_UNAVAILABLE: This payment option is not available.'; end if;
    v_opt := 'wallet';
  end if;
  v_amt := so.total_cents;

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

  -- a merchant's explicit Charge and ship clears the high-risk hold (they checked the order in their store)
  if x.hold_code is not null then
    perform public.ds_order_set_hold(so.id, null, case when x.hold_code = 'high_risk' then 'You checked the order and chose Charge and ship.' else null end);
  end if;

  select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
         coalesce(sum(i.qty), 0)::int
    into v_items, v_units
    from public.store_order_items i where i.store_order_id = so.id;

  if v_opt = 'protection' then
    v_hold := public.create_escrow_hold_internal(so.org_id, v_div, 'dropship', 'dropship_order', so.id, 'wallet', v_amt, 'USD', 'ds-prot:' || so.id::text, null);
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold;
  else
    if v_opt = 'pay_later' then
      v_res := public.checkout_pay_later(so.org_id, 'dropship', 'dropship_order', so.id, v_amt, 'USD', 'ds-paylater:' || so.id::text);
      v_net := coalesce((v_res ->> 'net_days')::int, 30);
      v_due := now() + make_interval(days => v_net);
      v_inv_status := 'awaiting_payment';
    else
      v_inv_status := 'paid';
    end if;
    v_inv_no := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents (org_id, division_id, legal_entity_id, doc_type, number, amount_cents, paid_cents, currency, status,
                                  payment_option, due_at, credit_terms_days, data)
    values (so.org_id, v_div, v_entity, 'commercial_invoice', v_inv_no, v_amt, case when v_opt = 'wallet' then v_amt else 0 end, 'USD', v_inv_status,
            case when v_opt = 'wallet' then 'pay_now' else 'pay_later' end, v_due, v_net,
            jsonb_build_object('service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number,
              'external_order_name', so.external_order_name, 'title', 'Dropship order ' || so.order_number,
              'payment_option', case when v_opt = 'wallet' then 'wallet' else 'pay_later' end,
              'product_cents', so.product_cents, 'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents,
              'duties_cents', so.duties_cents, 'incoterm', so.incoterm, 'destination_country', so.destination_country,
              'shipping_method', so.shipping_method, 'billed_weight_g', so.billed_weight_g,
              'buyer_currency', so.buyer_currency, 'fx_rate_to_usd', so.fx_rate_to_usd, 'net_days', v_net, 'due_at', v_due))
    returning id into v_inv_id;
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select v_inv_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (4, 'Duties and tax (DDP)', case when so.incoterm = 'DDP' then so.duties_cents end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;
    if v_opt = 'wallet' then
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · paid from wallet',
        jsonb_build_array(
          jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
          jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_amt)),
        'ds-charge:' || so.id::text, 'dropship', 'store_order', so.id);
    else
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · pay later (Net ' || v_net || ')',
        jsonb_build_array(
          jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
          jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_amt)),
        'ds-paylater-ar:' || so.id::text, 'dropship', 'store_order', so.id);
      update public.credit_reservations set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
       where id = (v_res ->> 'reservation_id')::uuid and status = 'reserved';
    end if;
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    perform public.mark_store_order_paid(so.id, null, null);
  end if;

  update public.dropship_order_intake
     set payment_option = v_opt, charged_cents = v_amt, charged_at = now(), charge_journal_id = v_j, invoice_id = v_inv_id,
         legal_entity_id = v_entity, last_charge_error = null, updated_at = now()
   where store_order_id = so.id;
  select * into so from public.store_orders where id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'charged',
    case v_opt when 'wallet' then 'Paid from your wallet' when 'protection' then 'Paid with payment protection' else 'Pay later' end,
    case v_opt when 'wallet' then format('%s charged. Invoice %s.', public.ds_order_usd(v_amt), v_inv_no)
               when 'protection' then format('%s held until 7 days after delivery, then released. The invoice is issued on release.', public.ds_order_usd(v_amt))
               else format('%s on invoice %s, due %s.', public.ds_order_usd(v_amt), v_inv_no, to_char(v_due at time zone 'UTC', 'DD Mon YYYY')) end,
    v_amt);
  if so.staff_stage in ('packing', 'sourcing', 'paid_to_assign') then
    perform public.ds_order_event(so.id, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
      case when so.staff_stage = 'sourcing' then 'Some items are being sourced first; packing starts when they arrive.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  elsif so.hold_reason = 'stock_shortage' then
    update public.dropship_order_intake set hold_code = 'stock_shortage', hold_message = 'Paid. Waiting for stock before packing.', updated_at = now() where store_order_id = so.id;
  end if;
  perform write_audit('ds_order.charged', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'order_number', so.order_number, 'option', v_opt, 'amount_cents', v_amt, 'invoice', v_inv_no,
                       'journal_id', v_j, 'hold_id', v_hold, 'mode', p_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'store_order_id', so.id, 'order_number', so.order_number, 'option', v_opt, 'amount_cents', v_amt,
    'invoice_number', v_inv_no, 'payment_state', so.payment_state, 'merchant_status', so.merchant_status);
end
$function$;

create or replace function public.ds_order_autopay_waiting()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  o record;
  r record;
  v jsonb;
  n int := 0;
begin
  for o in
    select distinct so.org_id
      from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id
      join public.company_services cs on cs.org_id = so.org_id and cs.service = 'dropship' and cs.status = 'on'
      join public.organizations org on org.id = so.org_id and org.kyc_status = 'verified'::public.kyc_status
     where so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null
       and not exists (select 1 from public.dropship_order_settings s where s.org_id = so.org_id and not s.auto_pay)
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
      elsif v ->> 'code' = 'WALLET_INSUFFICIENT' then exit;
      end if;
    end loop;
  end loop;
  return n;
end
$function$;

create or replace function public.mark_store_order_paid(
  p_store_order_id uuid,
  p_wallet_hold_id uuid default null::uuid,
  p_escrow_hold_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and (dropship_can_edit(division_id_of('DS')) or can('finance', 'edit')));
  v_so public.store_orders;
  v_ev_id uuid;
begin
  select * into v_so from public.store_orders where id = p_store_order_id for update;
  if v_so.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if not v_is_staff and v_so.org_id not in (select my_org_ids()) then
    raise exception 'FORBIDDEN';
  end if;
  if v_so.cancelled_at is not null then
    raise exception 'ORDER_CANCELLED';
  end if;

  if v_so.payment_state = 'unpaid' then
    perform public.assert_dropship_new_activity(v_so.org_id);
    perform public.assert_org_kyc_verified(v_so.org_id, 'pay for Dropship orders');
  end if;

  update public.store_orders
     set payment_state = case when p_escrow_hold_id is not null or p_wallet_hold_id is not null then 'held' else 'paid' end,
         wallet_hold_id = coalesce(p_wallet_hold_id, wallet_hold_id),
         escrow_hold_id = coalesce(p_escrow_hold_id, escrow_hold_id),
         staff_stage = case when staff_stage = 'unpaid' then 'paid_to_assign' else staff_stage end,
         updated_at = now()
   where id = p_store_order_id;

  v_ev_id := public.emit_dropship_domain_event(
    'store_order.paid',
    'store_order',
    v_so.id,
    'store_order:' || v_so.id::text || ':paid',
    jsonb_build_object('store_order_id', v_so.id, 'order_number', v_so.order_number),
    division_id_of('DS'),
    false
  );

  perform public.process_dropship_domain_events(25);
  select * into v_so from public.store_orders where id = p_store_order_id;

  perform write_audit(
    'dropship.store_order_paid',
    'store_orders',
    v_so.id::text,
    jsonb_build_object(
      'order_number', v_so.order_number,
      'merchant_status', v_so.merchant_status,
      'staff_stage', v_so.staff_stage,
      'hold_reason', v_so.hold_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'store_order_id', v_so.id,
    'event_id', v_ev_id,
    'payment_state', v_so.payment_state,
    'merchant_status', v_so.merchant_status,
    'staff_stage', v_so.staff_stage,
    'hold_reason', v_so.hold_reason
  );
end
$function$;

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
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_surcharge bigint := 0;
  v_fee bigint := 0;
  v_total bigint;
  v_div uuid;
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
      'checkout_id', v_existing.id,
      'order_id', v_existing.order_id,
      'store_order_id', v_existing.store_order_id,
      'provider', v_existing.provider,
      'base_amount_cents', v_existing.base_amount_cents,
      'surcharge_cents', v_existing.surcharge_cents,
      'total_amount_cents', v_existing.total_amount_cents,
      'currency', v_existing.currency,
      'status', v_existing.status,
      'repeated', true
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
  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id;
    if v_ord.id is null or v_ord.org_id <> p_org then
      raise exception 'ORDER_NOT_FOUND';
    end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id;
    if v_so.id is null or v_so.org_id <> p_org then
      raise exception 'STORE_ORDER_NOT_FOUND';
    end if;
    if v_so.cancelled_at is not null then
      raise exception 'ORDER_CANCELLED';
    end if;
    if coalesce(v_so.kind, 'store') = 'sample' then
      raise exception 'SAMPLE_ORDER_WALLET_ONLY: Sample orders pay directly from your wallet';
    end if;
    if v_so.payment_state <> 'unpaid' then
      raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state;
    end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_base_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_base_amount_cents;
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay or top up for Dropshipping');
  end if;

  -- Pick enabled provider supporting p_method_kind (preferring p_preferred_provider if enabled, else by priority).
  -- Fail closed on environment: 'mock' is ONLY eligible when site_settings.app_environment = 'staging' exactly.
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

  v_fee := round((p_base_amount_cents * prov.fee_bp) / 10000.0)::bigint + prov.fee_fixed_cents;
  if prov.fee_mode = 'surcharge' then
    v_surcharge := v_fee;
  else
    v_surcharge := 0;
  end if;
  v_total := p_base_amount_cents + v_surcharge;

  insert into public.payment_checkouts (
    org_id, division_id, legal_entity_id, service, payment_option, target_type, target_id,
    order_id, store_order_id,
    base_amount_cents, surcharge_cents, provider_fee_cents, total_amount_cents, currency,
    provider, method_kind, save_payment_method, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, prov.legal_entity_id, p_service, p_payment_option, p_target_type, p_target_id,
    v_order_id, v_store_order_id,
    p_base_amount_cents, v_surcharge, v_fee, v_total, upper(coalesce(p_currency, 'USD'))::char(3),
    prov.provider, coalesce(p_method_kind, 'card'), coalesce(p_save_payment_method, false), 'pending', v_key, auth.uid()
  )
  returning id into v_id;

  update public.payment_checkouts set provider_session_id = prov.provider || '_sess_' || replace(v_id::text, '-', '') where id = v_id;

  return jsonb_build_object(
    'checkout_id', v_id,
    'order_id', v_order_id,
    'store_order_id', v_store_order_id,
    'provider', prov.provider,
    'provider_session_id', prov.provider || '_sess_' || replace(v_id::text, '-', ''),
    'base_amount_cents', p_base_amount_cents,
    'surcharge_cents', v_surcharge,
    'total_amount_cents', v_total,
    'currency', upper(coalesce(p_currency, 'USD')),
    'status', 'pending',
    'repeated', false
  );
end
$function$;

create or replace function public.create_escrow_hold_internal(
  p_org uuid,
  p_division uuid,
  p_service text,
  p_target_type text,
  p_target_id uuid,
  p_funding_method text,
  p_amount_cents bigint,
  p_currency text,
  p_idempotency_key text,
  p_checkout_id uuid default null::uuid
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing uuid;
  v_hold_id uuid;
  v_div uuid := payment_division_for_service(p_service, p_division);
  m payment_option_settings;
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
    if v_ord.id is null or v_ord.org_id <> p_org then
      raise exception 'ORDER_NOT_FOUND';
    end if;
    v_order_id := v_ord.id;
    v_store_order_id := null;
    v_div := coalesce(v_ord.division_id, v_div);
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then
      raise exception 'STORE_ORDER_NOT_FOUND';
    end if;
    if v_so.cancelled_at is not null then
      raise exception 'ORDER_CANCELLED';
    end if;
    if coalesce(v_so.kind, 'store') = 'sample' then
      raise exception 'SAMPLE_ORDER_NO_ESCROW: Sample orders pay directly from your wallet';
    end if;
    if v_so.payment_state <> 'unpaid' then
      raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state;
    end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_amount_cents;
    end if;
    v_store_order_id := v_so.id;
    v_order_id := null;
    v_div := division_id_of('DS');
  elsif p_target_type = 'proforma' then
    v_doc_id := p_target_id;
    select order_id into v_order_id from public.documents where id = p_target_id;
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
    org_id, division_id, service, target_type, target_id, order_id, store_order_id, document_id, pool_id,
    checkout_id, funding_method, amount_cents, currency, release_rule, milestone_label,
    milestones, auto_release_days, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, p_service, p_target_type, p_target_id, v_order_id, v_store_order_id, v_doc_id, v_pool_id,
    p_checkout_id, p_funding_method, p_amount_cents, upper(p_currency)::char(3), v_rule, v_label,
    v_milestones, v_days, 'held', p_idempotency_key, auth.uid()
  )
  returning id into v_hold_id;

  -- Book to Held (payment protection) liability account — NEVER revenue!
  v_j := post_journal(
    'Held (payment protection) · ' || p_service || ' · ' || coalesce(v_so.order_number, p_target_id::text),
    jsonb_build_array(
      jsonb_build_object('account', v_debit_acct, 'debit', p_amount_cents, 'credit', 0, 'org', case when p_funding_method = 'wallet' then p_org::text else '' end),
      jsonb_build_object('account', protection_hold_account(p_org, p_currency), 'debit', 0, 'credit', p_amount_cents, 'org', p_org)
    ),
    'escrow-hold:' || v_hold_id::text,
    'hold',
    'wallet_hold',
    v_hold_id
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
    'payment_protection.held',
    'escrow_holds',
    v_hold_id::text,
    jsonb_build_object(
      'org_id', p_org,
      'service', p_service,
      'target_type', p_target_type,
      'target_id', p_target_id,
      'order_id', v_order_id,
      'store_order_id', v_store_order_id,
      'amount_cents', p_amount_cents,
      'funding_method', p_funding_method,
      'release_rule', v_rule
    )
  );
  return v_hold_id;
end
$function$;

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
set search_path to 'public'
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
  v_lines jsonb;
  v_quote jsonb;
  v_total_cents bigint;
  v_cash_balance bigint;
  v_spendable_cash bigint;
  v_unit_prod bigint;
  v_var_label text;
  v_order_id uuid;
  v_order_no text;
  v_journal_id uuid;
begin
  v_org := public.assert_dropship_new_activity();
  perform public.assert_org_kyc_verified(v_org, 'place Dropship sample orders');

  if p_qty is null or p_qty < 1 or p_qty > 3 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SAMPLE_QTY',
      'message', 'Sample quantity must be between 1 and 3 per product.'
    );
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

  select *
    into v_existing
    from public.store_orders
   where org_id = v_org
     and kind = 'sample'
     and channel = 'manual'
     and external_order_id = v_idem
   limit 1;

  if v_existing.id is not null then
    return jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'store_order_id', v_existing.id,
      'order_number', v_existing.order_number,
      'kind', v_existing.kind,
      'merchant_status', v_existing.merchant_status,
      'payment_state', v_existing.payment_state,
      'total_cents', v_existing.total_cents
    );
  end if;

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then
    return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.');
  end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null
     or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
  end if;

  select *
    into v_route
    from public.dropship_routes r
   where r.product_id = v_prod.id
     and r.destination_country = v_country
     and r.shipping_method = v_method
     and r.is_active
   limit 1;

  if v_route.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ROUTE', 'message', 'No active shipping route for this country and method.');
  end if;

  v_incoterm := upper(btrim(coalesce(nullif(btrim(coalesce(p_incoterm, '')), ''), v_route.incoterm, 'DDP')));

  v_lines := jsonb_build_array(jsonb_build_object('variant_id', p_variant_id, 'qty', p_qty));
  v_quote := public.get_dropship_order_quote(
    v_lines,
    v_country,
    v_method,
    v_incoterm,
    'USD',
    null,
    'order'
  );

  if not coalesce((v_quote ->> 'ok')::boolean, false) then
    return v_quote;
  end if;

  if v_incoterm = 'DDP' and (
    coalesce(v_quote ->> 'duties_status', '') = 'not_known_yet'
    or v_quote -> 'duties_cents' is null
    or v_quote -> 'duties_cents' = 'null'::jsonb
    or v_quote -> 'total_cents' is null
    or v_quote -> 'total_cents' = 'null'::jsonb
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'DUTIES_NOT_SET',
      'message', 'Duties for this country aren''t set yet, choose another country or method'
    );
  end if;

  v_total_cents := (v_quote ->> 'total_cents')::bigint;
  v_cash_balance := public.wallet_balance(v_org, 'USD');
  v_spendable_cash := v_cash_balance;

  if v_spendable_cash < v_total_cents then
    return jsonb_build_object(
      'ok', false,
      'code', 'WALLET_INSUFFICIENT',
      'wallet_balance_cents', greatest(0, v_spendable_cash),
      'required_cents', v_total_cents,
      'shortfall_cents', v_total_cents - greatest(0, v_spendable_cash),
      'message', 'Not enough in your wallet'
    );
  end if;

  insert into public.store_orders (
    org_id,
    kind,
    channel,
    external_order_id,
    external_order_name,
    buyer_name,
    buyer_phone,
    shipping_address,
    destination_country,
    buyer_currency,
    fx_rate_to_usd,
    shipping_method,
    incoterm,
    billed_weight_g,
    product_cents,
    processing_cents,
    shipping_cents,
    duties_cents,
    total_cents,
    shipping_rate_card_id,
    fee_version_id,
    duty_rate_version_id,
    payment_state,
    merchant_status,
    staff_stage,
    is_test,
    created_by
  ) values (
    v_org,
    'sample',
    'manual',
    v_idem,
    'SAMPLE · ' || v_prod.model_no,
    btrim(p_buyer_name),
    nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address,
    v_country,
    'USD',
    null,
    v_method,
    v_incoterm,
    (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint,
    (v_quote ->> 'processing_cents')::bigint,
    (v_quote ->> 'shipping_cents')::bigint,
    (v_quote ->> 'duties_cents')::bigint,
    v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid,
    (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid,
    (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'paid',
    'processing',
    'paid_to_assign',
    coalesce(p_is_test, false),
    v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards
       set used_count = used_count + 1
     where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_unit_prod := ((v_quote ->> 'product_cents')::bigint / p_qty::bigint);
  select string_agg(value, ' / ')
    into v_var_label
    from jsonb_each_text(coalesce(v_var.options, '{}'::jsonb));

  insert into public.store_order_items (
    store_order_id,
    product_id,
    variant_id,
    item_id,
    model_no,
    title_snapshot,
    variant_label,
    fulfilment_type,
    qty,
    unit_product_cents,
    line_product_cents,
    buyer_unit_price_cents,
    declared_usd_cents
  ) values (
    v_order_id,
    v_prod.id,
    v_var.id,
    v_var.item_id,
    v_var.model_no,
    v_prod.title,
    v_var_label,
    v_prod.fulfilment_type,
    p_qty,
    v_unit_prod,
    (v_quote ->> 'product_cents')::bigint,
    v_unit_prod,
    (v_quote ->> 'product_cents')::bigint
  );

  if v_total_cents > 0 then
    v_journal_id := public.post_journal(
      'Dropship sample order ' || v_order_no,
      jsonb_build_array(
        jsonb_build_object('account', public.wallet_account(v_org, 'USD'), 'debit', v_total_cents, 'credit', 0, 'org', v_org),
        jsonb_build_object('account', public.revenue_account('dropship_samples', 'USD'), 'debit', 0, 'credit', v_total_cents)
      ),
      'dropship_sample:' || v_order_id::text,
      'dropship',
      'store_order',
      v_order_id
    );
  end if;

  perform public.emit_dropship_domain_event(
    'store_order.paid',
    'store_order',
    v_order_id,
    'store_order:' || v_order_id::text || ':paid',
    jsonb_build_object('store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample'),
    division_id_of('DS'),
    false
  );
  perform public.process_dropship_domain_events(25);

  select * into v_existing from public.store_orders where id = v_order_id;

  perform write_audit(
    'dropship.sample_order_paid',
    'store_orders',
    v_order_id::text,
    jsonb_build_object(
      'order_number', v_order_no,
      'kind', 'sample',
      'total_cents', v_total_cents,
      'journal_id', v_journal_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'store_order_id', v_order_id,
    'order_number', v_order_no,
    'kind', 'sample',
    'payment_state', v_existing.payment_state,
    'merchant_status', v_existing.merchant_status,
    'total_cents', v_total_cents,
    'quote', v_quote
  );
end
$function$;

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
  v_countries text[];
  v_main_country text;
  v_qty integer;
  v_fee bigint;
  v_details text;
  v_rfq public.rfqs;
begin
  v_org := public.assert_dropship_new_activity();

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

  v_fee := greatest(0, coalesce(public.current_service_price('dropship_request', 'USD'), 0));

  -- Free requests remain unlocked for unverified orgs; paid requests enforce verified KYC before wallet charge.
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
    org_id,
    title,
    details,
    quantity,
    unit,
    destination_country,
    target_price_cents,
    incoterm,
    status,
    fee_minor,
    currency,
    expires_at,
    created_by,
    division_id
  ) values (
    v_org,
    v_title,
    v_details,
    v_qty,
    'pcs',
    v_main_country,
    case when p_target_landed_cents is not null and p_target_landed_cents >= 0 then p_target_landed_cents else null end,
    'DDP',
    'submitted',
    v_fee,
    'USD',
    now() + interval '14 days',
    v_uid,
    division_id_of('SRC')
  )
  returning * into v_rfq;

  insert into public.dropship_product_requests (
    rfq_id,
    org_id,
    product_link,
    category_label,
    monthly_volume_band,
    ship_to_countries,
    wants_brand,
    images
  ) values (
    v_rfq.id,
    v_org,
    v_link,
    v_cat,
    v_band,
    v_countries,
    coalesce(p_wants_brand, false),
    coalesce(p_images, '{}'::text[])
  );

  if v_fee > 0 and setting_bool('wallet_enabled') then
    perform public.wallet_charge(
      v_org,
      v_fee,
      'Dropship product request fee',
      'dropship_request_fees',
      coalesce(nullif(btrim(coalesce(p_idem, '')), ''), 'ds_req:' || v_rfq.id::text),
      'rfq',
      v_rfq.id,
      'USD'
    );
  end if;

  perform public.log_status('rfq', v_rfq.id, null, 'submitted', 'dropship');
  perform public.emit_event('rfq.submitted', 'rfq', v_rfq.id, jsonb_build_object('org_id', v_org, 'source', 'dropship', 'code', v_rfq.code));

  return jsonb_build_object(
    'ok', true,
    'rfq_id', v_rfq.id,
    'rfq_code', v_rfq.code,
    'fee_cents', v_fee
  );
end
$function$;

create or replace function public.ds_billing_charge(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s public.saas_billing_settings;
  sub public.dropship_plan_subscriptions;
  p public.dropship_plans;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_start timestamptz;
  v_end timestamptz;
  v_avail bigint;
  v_charge uuid;
  v_inv uuid;
  v_no text;
  v_j uuid;
  v_desc text;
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
  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, 'USD')));
  v_avail := wallet_balance(p_org, 'USD');
  if v_avail < p.price_cents then
    update public.dropship_plan_subscriptions
       set last_charge_error = 'WALLET_INSUFFICIENT',
           status = case when status in ('grace', 'paused') then status else 'grace' end,
           grace_ends_at = case when status in ('grace', 'paused') then grace_ends_at else now() + make_interval(days => s.grace_days) end,
           updated_at = now()
     where org_id = p_org returning * into sub;
    perform ds_notify(p_org, null, 'Plan fee not paid: add funds',
      format('Your %s plan costs %s a month and your wallet has %s. Add funds before %s; after that new pushes pause. Paid orders keep shipping.',
             p.name, ds12_usd(p.price_cents), ds12_usd(v_avail), to_char(coalesce(sub.grace_ends_at, now()) at time zone 'UTC', 'DD Mon YYYY')),
      '/account/dropship/wallet#add-funds', 'ds-plan-unpaid:' || p_org::text || ':' || to_char(coalesce(sub.grace_ends_at, v_start), 'YYYYMMDD'));
    return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'available_cents', v_avail, 'needed_cents', p.price_cents,
      'message', format('Not enough in your wallet: you have %s and the plan costs %s.', ds12_usd(v_avail), ds12_usd(p.price_cents)));
  end if;

  insert into public.dropship_plan_charges (org_id, plan_code, period_start, period_end, amount_cents, legal_entity_id)
  values (p_org, p.code, v_start, v_end, p.price_cents, v_entity) returning id into v_charge;
  v_no := next_document_number('invoice', v_div, now(), v_entity);
  v_desc := format('Octopus Dropship plan · %s · %s – %s', p.name, to_char(v_start at time zone 'UTC', 'DD Mon YYYY'), to_char(v_end at time zone 'UTC', 'DD Mon YYYY'));
  insert into public.documents (org_id, division_id, legal_entity_id, doc_type, number, amount_cents, paid_cents, currency, status, payment_option, data)
  values (p_org, v_div, v_entity, 'commercial_invoice', v_no, p.price_cents, p.price_cents, 'USD', 'paid', 'pay_now',
          jsonb_build_object('service', 'dropship', 'kind', 'plan_fee', 'title', v_desc, 'plan_code', p.code, 'plan_name', p.name,
                             'period_start', v_start, 'period_end', v_end, 'payment_option', 'wallet', 'plan_charge_id', v_charge))
  returning id into v_inv;
  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_inv, 'dropship', v_desc, 1, p.price_cents, p.price_cents, 'dropship_plan_charge', v_charge::text);
  v_j := post_journal(v_desc || ' · ' || v_no || ' · paid from wallet',
    jsonb_build_array(
      jsonb_build_object('account', wallet_account(p_org, 'USD'), 'debit', p.price_cents, 'credit', 0, 'org', p_org),
      jsonb_build_object('account', revenue_account('service_fees', 'USD'), 'debit', 0, 'credit', p.price_cents)),
    'ds-plan:' || p_org::text || ':' || to_char(v_start at time zone 'UTC', 'YYYYMMDDHH24MISS'), 'dropship', 'dropship_plan_charge', v_charge);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;
  update public.dropship_plan_charges set journal_id = v_j, invoice_id = v_inv where id = v_charge;
  update public.dropship_plan_subscriptions
     set status = 'active', channel = 'wallet', current_period_start = v_start, current_period_end = v_end,
         grace_ends_at = null, paused_at = null, last_charge_error = null, updated_at = now()
   where org_id = p_org;
  perform ds_notify(p_org, null, format('Plan invoice %s: %s', v_no, ds12_usd(p.price_cents)),
    format('%s paid from your wallet. It is on your weekly statement.', v_desc), '/account/dropship/billing', 'ds-plan-paid:' || v_charge::text);
  perform write_audit('ds_plan.charged', 'dropship_plan_charges', v_charge::text,
    jsonb_build_object('org_id', p_org, 'plan', p.code, 'amount_cents', p.price_cents, 'invoice', v_no, 'journal_id', v_j,
                       'period_start', v_start, 'period_end', v_end, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'invoice_number', v_no, 'invoice_id', v_inv, 'amount_cents', p.price_cents, 'period_start', v_start, 'period_end', v_end);
end
$function$;

-- ───────── Withdrawals KYC guard ─────────

create or replace function public.guard_withdrawal_kyc()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.assert_org_kyc_verified(new.org_id, 'withdraw wallet funds');
  return new;
end
$function$;

revoke all on function public.guard_withdrawal_kyc() from public, anon, authenticated;
grant execute on function public.guard_withdrawal_kyc() to service_role;

drop trigger if exists trg_wallet_withdrawals_kyc_guard on public.wallet_withdrawals;
create trigger trg_wallet_withdrawals_kyc_guard
  before insert on public.wallet_withdrawals
  for each row execute function public.guard_withdrawal_kyc();

create or replace function public.request_finance_approval(
  p_kind text,
  p_amount bigint,
  p_reason text,
  p_org uuid default null::uuid,
  p_order uuid default null::uuid,
  p_supplier uuid default null::uuid
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_cur text := coalesce((select currency from orders where id = p_order), current_platform_currency());
begin
  if not (can('finance','create') or can('support','create')) then raise exception 'FORBIDDEN'; end if;
  if p_kind = 'withdrawal' then
    perform public.assert_org_kyc_verified(p_org, 'request a wallet withdrawal');
  end if;
  insert into finance_approvals(kind, org_id, order_id, supplier_id, amount_cents, currency, reason, requested_by)
    values (p_kind, p_org, p_order, p_supplier, p_amount, v_cur, p_reason, auth.uid()) returning id into v_id;
  perform write_audit('finance.request', 'finance_approvals', v_id::text, jsonb_build_object('kind', p_kind, 'amount', p_amount, 'currency', v_cur));
  return v_id;
end
$function$;

create or replace function public.decide_finance_approval(
  p_id uuid,
  p_approve boolean,
  p_note text default null::text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a record;
  v_inv record;
  v_limit bigint := coalesce((setting('finance_approval_limit_cents'))::text::bigint, 100000);
  v_j uuid;
  v_div uuid;
  v_amt_usd bigint;
begin
  perform require_step_up();
  if not can('finance','approve') then raise exception 'FORBIDDEN'; end if;
  select * into a from finance_approvals where id = p_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if a.requested_by = auth.uid() then raise exception 'MAKER_CANNOT_APPROVE'; end if;
  v_amt_usd := convert_amount(a.amount_cents, a.currency, 'USD');   -- limit is set in USD
  if p_approve and v_amt_usd > v_limit and not is_admin() then raise exception 'OVER_LIMIT_NEEDS_ADMIN'; end if;
  if not p_approve then
    update finance_approvals set status = 'rejected', approved_by = auth.uid(), decided_at = now() where id = p_id;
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
      v_j := post_journal(initcap(replace(a.kind,'_',' ')) || ' · ' || a.reason, jsonb_build_array(
        jsonb_build_object('account', refunds_account(a.currency), 'debit', a.amount_cents, 'credit', 0),
        jsonb_build_object('account', wallet_account(a.org_id, a.currency), 'debit', 0, 'credit', a.amount_cents, 'org', a.org_id)
      ), 'fa:' || p_id, 'refunds', 'finance_approval', p_id);
      if v_div is not null then
        update public.journals set division_id = v_div where id = v_j and division_id is null;
        update public.ledger_entries set division_id = v_div where journal_id = v_j and division_id is null;
      end if;
      if a.kind = 'credit_note' then
        -- a credit note always credits an issued tax invoice (the order's latest commercial invoice)
        select id, number, division_id into v_inv from documents
         where order_id = a.order_id and doc_type = 'commercial_invoice' and status <> 'void' order by created_at desc limit 1;
        if v_inv.id is null then raise exception 'CREDIT_NOTE_NEEDS_INVOICE: a credit note must reference an issued invoice of this order'; end if;
        insert into documents(org_id, doc_type, number, order_id, amount_cents, currency, status, data, original_document_id)
        values (a.org_id, 'credit_note', next_document_number('credit_note', v_inv.division_id), a.order_id, a.amount_cents, a.currency, 'issued',
                jsonb_build_object('reason', a.reason, 'currency', a.currency, 'original_invoice', v_inv.number), v_inv.id);
      end if;
    elsif a.kind = 'payout' then
      insert into payouts(supplier_id, amount_cents, currency, status, approval_id) values (a.supplier_id, a.amount_cents, a.currency, 'approved', p_id);
    end if;
    update finance_approvals set status = (case when v_j is not null or a.kind = 'payout' then 'executed' else 'approved' end)::approval_status,
      approved_by = auth.uid(), decided_at = now(), executed_journal_id = v_j where id = p_id;
  end if;
  perform write_audit('finance.decide', 'finance_approvals', p_id::text, jsonb_build_object('approve', p_approve, 'note', p_note));
end
$function$;
