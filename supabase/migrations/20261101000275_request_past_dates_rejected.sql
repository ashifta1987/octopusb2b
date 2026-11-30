-- QA BUG-5 (owner 30 Nov 2026):
--  1. Add rfqs.needed_by (date) + customer select grant (matching rfqs column grants in 195).
--  2. core_submit_rfq / submit_rfq accept optional p_needed_by date, validate >= (now() at time zone 'Etc/GMT+12')::date
--     (raising NEEDED_BY_PAST), and store it in rfqs.needed_by.
--  3. core_request_service validates p_details->>'inspection_date' (qc) and p_details->>'audit_date' (factory_audit).
-- Latest base definitions:
--   core_submit_rfq & submit_rfq: 20261101000060_currency.sql
--   core_request_service: 20261101000134_request_service_idempotency.sql
-- Down: supabase/migrations/down/20261101000275_request_past_dates_rejected.down.sql

alter table public.rfqs add column if not exists needed_by date;
grant select (needed_by) on table public.rfqs to authenticated;

drop function if exists public.submit_rfq(text, integer, text, uuid, text, text, bigint, text, text);
drop function if exists public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text);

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
  p_source text default null,
  p_needed_by date default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur text := current_platform_currency();
  v_fee bigint := coalesce(current_service_price('rfq', v_cur), 0);
  v_id uuid;
  v_unit text;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_needed_by is not null and p_needed_by < (now() at time zone 'Etc/GMT+12')::date then
    raise exception 'NEEDED_BY_PAST';
  end if;
  if p_product is not null and not exists(select 1 from products where id = p_product and status = 'live' and archived_at is null) then
    raise exception 'NOT_FOUND: product';
  end if;
  select unit into v_unit from products where id = p_product;
  insert into rfqs(org_id, product_id, title, details, quantity, unit, destination_country, destination_city, target_price_cents, incoterm,
                   needed_by, status, fee_minor, currency, expires_at, created_by, category_id)
    values (p_org, p_product, p_title, p_details, p_quantity, coalesce(v_unit,'pcs'), p_destination_country, p_destination_city,
            p_target_price_minor, p_incoterm, p_needed_by, 'submitted', v_fee, v_cur, now() + interval '14 days', p_actor,
            (select category_id from products where id = p_product))
    returning id into v_id;
  if v_fee > 0 and setting_bool('wallet_enabled') then
    perform wallet_charge(p_org, v_fee, 'RFQ fee', 'rfq_fees', coalesce(p_idem, 'rfq:' || v_id::text), 'rfq', v_id, v_cur);
  end if;
  perform log_status('rfq', v_id, null, 'submitted', p_source);
  perform emit_event('rfq.submitted', 'rfq', v_id, jsonb_build_object('org_id', p_org, 'source', coalesce(p_source,'web')));
  return v_id;
end $$;

create or replace function public.submit_rfq(
  p_title text,
  p_quantity integer,
  p_details text,
  p_product uuid default null,
  p_destination_country text default null,
  p_destination_city text default null,
  p_target_price_cents bigint default null,
  p_incoterm text default null,
  p_idem text default null,
  p_needed_by date default null
)
returns uuid
language sql
security definer
set search_path = public
as $$
  select public.core_submit_rfq(
    my_org_id(), auth.uid(), p_title, p_quantity, p_details, p_product,
    p_destination_country, p_destination_city, p_target_price_cents, p_incoterm, p_idem, null, p_needed_by
  );
$$;

create or replace function public.core_request_service(
  p_org uuid,
  p_actor uuid,
  p_service text,
  p_details jsonb,
  p_product uuid,
  p_idem text,
  p_source text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur text := current_platform_currency();
  v_fee bigint;
  v_id uuid;
  v_wallet boolean := setting_bool('wallet_enabled');
  v_status service_request_status;
  v_date_raw text;
  v_date_val date;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;
  if p_idem is not null then
    -- replay of the same request: return it, charge nothing, emit nothing
    select id into v_id from service_requests where org_id = p_org and idempotency_key = p_idem;
    if v_id is not null then
      insert into idempotency_hits(scope, key, original_trace_id, detail)
        select 'request_service', p_idem, trace_id, jsonb_build_object('service_request_id', id) from service_requests where id = v_id;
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
  v_fee := coalesce(current_service_price(p_service, v_cur), 0);
  v_status := case when v_fee = 0 or v_wallet then 'paid' else 'requested' end;
  insert into service_requests(org_id, service_code, product_id, details, fee_minor, currency, fx_rate_id, paid_via, status, created_by, idempotency_key)
    values (p_org, p_service, p_product, coalesce(p_details,'{}'), v_fee, v_cur, current_fx_rate_id(),
            case when v_fee = 0 then 'free' when v_wallet then 'wallet' else 'invoice' end, v_status, p_actor, p_idem)
    returning id into v_id;
  if v_fee > 0 and v_wallet then
    perform wallet_charge(p_org, v_fee, 'Service fee · ' || p_service, 'service_fees', coalesce(p_idem, 'svc:' || v_id::text), 'service_request', v_id, v_cur);
  end if;
  perform log_status('service_request', v_id, null, v_status::text, p_source);
  perform emit_event('service_request.' || v_status, 'service_request', v_id, jsonb_build_object('org_id', p_org, 'service', p_service, 'source', coalesce(p_source,'web')));
  return v_id;
end $$;

revoke all on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) from public, anon, authenticated;
grant execute on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) to service_role;

revoke all on function public.submit_rfq(text, integer, text, uuid, text, text, bigint, text, text, date) from public, anon;
grant execute on function public.submit_rfq(text, integer, text, uuid, text, text, bigint, text, text, date) to authenticated, service_role;

revoke all on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
