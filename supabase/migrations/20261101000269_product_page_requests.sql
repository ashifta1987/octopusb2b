-- Product Page v2 Request Enhancements (29 Nov 2026)
-- 1. shop_submit_rfq: accept p_incoterm (EXW/FOB/CIF/DDP, forwarded into core_submit_rfq so rfqs.incoterm stores it).
-- 2. pool_pledges + join_pool / open_pool: record buyer's optional variant, max_unit_price_minor, and rollover_next
--    preferences without altering existing wallet-hold escrow mechanics or breaking legacy callers.
-- Down: supabase/migrations/down/20261101000269_product_page_requests.down.sql

alter table public.pool_pledges
  add column if not exists variant text,
  add column if not exists max_unit_price_minor bigint check (max_unit_price_minor is null or max_unit_price_minor >= 0),
  add column if not exists rollover_next boolean not null default false;

grant select (variant, max_unit_price_minor, rollover_next) on table public.pool_pledges to authenticated;

drop function if exists public.shop_submit_rfq(uuid, integer, text, text, bigint, text[], text, text);

create or replace function public.shop_submit_rfq(
  p_product uuid,
  p_quantity integer,
  p_destination_country text,
  p_destination_city text default null,
  p_target_price_cents bigint default null,
  p_customisation text[] default '{}',
  p_notes text default null,
  p_idem text default null,
  p_incoterm text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.shop_guard();
  v_key text;
  v_rfq uuid;
  v_p record;
  v_country text := upper(btrim(coalesce(p_destination_country, '')));
  v_city text := public.shop_clean(p_destination_city, 80);
  v_notes text := public.shop_clean(p_notes, 2000);
  v_incoterm text := nullif(upper(btrim(coalesce(p_incoterm, ''))), '');
  v_custom text[];
  v_details text;
begin
  if p_idem is not null and p_idem !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'INVALID_INPUT: request key';
  end if;
  if v_incoterm is not null and v_incoterm not in ('EXW', 'FOB', 'CIF', 'DDP') then
    raise exception 'INVALID_INPUT: incoterm';
  end if;
  v_key := case when p_idem is null then null else v_org::text || ':' || p_idem end;
  if v_key is not null then
    select l.rfq_id into v_rfq from public.rfq_lines l where l.idem_key = v_key;
    if v_rfq is not null then
      return jsonb_build_object('id', v_rfq, 'code', (select code from public.rfqs where id = v_rfq), 'lines', 1, 'duplicate', true);
    end if;
  end if;
  select id, title, unit, moq into v_p from public.products where id = p_product and status = 'live' and archived_at is null;
  if v_p.id is null then
    raise exception 'NOT_FOUND: product';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'INVALID_QUANTITY';
  end if;
  if p_quantity < coalesce(v_p.moq, 1) then
    raise exception 'BELOW_MOQ: % | %', coalesce(v_p.moq, 1), v_p.title;
  end if;
  if v_country !~ '^[A-Z]{2}$' then
    raise exception 'SHIP_TO_REQUIRED';
  end if;
  if p_target_price_cents is not null and p_target_price_cents < 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  select coalesce(array_agg(x), '{}') into v_custom
    from (select distinct public.shop_clean(c, 60) x from unnest(coalesce(p_customisation, '{}')) c) s
   where x is not null;
  if cardinality(v_custom) > 8 then
    raise exception 'INVALID_INPUT: at most 8 customisation options';
  end if;
  v_details := concat_ws(
    E'\n\n',
    v_notes,
    case when cardinality(v_custom) > 0 then 'Customisation: ' || array_to_string(v_custom, ', ') end
  );
  v_rfq := public.core_submit_rfq(
    v_org, auth.uid(), v_p.title, p_quantity, v_details, v_p.id, v_country, v_city,
    p_target_price_cents, v_incoterm, case when v_key is null then null else 'rfq:' || v_key end, 'shop'
  );
  insert into public.rfq_lines (rfq_id, line_no, product_id, title, quantity, unit, target_price_minor, customisation, notes, idem_key)
    values (v_rfq, 1, v_p.id, v_p.title, p_quantity, coalesce(v_p.unit, 'pcs'), p_target_price_cents, v_custom, v_notes, v_key);
  perform public.write_audit(
    'shop.rfq_submitted',
    'rfq',
    v_rfq::text,
    jsonb_build_object('lines', 1, 'source', 'shop', 'incoterm', v_incoterm)
  );
  return jsonb_build_object('id', v_rfq, 'code', (select code from public.rfqs where id = v_rfq), 'lines', 1, 'duplicate', false);
end $$;

revoke all on function public.shop_submit_rfq(uuid, integer, text, text, bigint, text[], text, text, text) from public, anon, authenticated;
grant execute on function public.shop_submit_rfq(uuid, integer, text, text, bigint, text[], text, text, text) to service_role, authenticated;

drop function if exists public.open_pool(uuid, integer, timestamp with time zone, integer, uuid, integer, text);
drop function if exists public.join_pool(uuid, integer, uuid, text, uuid);

create or replace function public.join_pool(
  p_pool uuid,
  p_qty integer,
  p_address uuid default null,
  p_pay_source text default 'wallet',
  p_terms uuid default null,
  p_variant text default null,
  p_max_unit_price_minor bigint default null,
  p_rollover_next boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  p pools;
  v_org uuid := my_org_id();
  v_id uuid;
  v_price bigint;
  v_dep bigint;
  v_buyers int;
  v_terms uuid;
  v_status pledge_status;
  v_variant text := nullif(left(btrim(coalesce(p_variant, '')), 120), '');
begin
  if not setting_bool('pool_enabled') then raise exception 'POOLS_DISABLED'; end if;
  if v_org is null then raise exception 'NO_ORG'; end if;
  if p_max_unit_price_minor is not null and p_max_unit_price_minor < 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into p from pools where id = p_pool for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'open' then raise exception 'POOL_NOT_OPEN: %', p.status; end if;
  if p.deadline_at <= now() then raise exception 'POOL_DEADLINE_PASSED'; end if;
  if p.currency <> current_platform_currency() then raise exception 'POOL_CURRENCY_MISMATCH: pool % vs platform %', p.currency, current_platform_currency(); end if;
  if p_qty is null or p_qty < p.min_pledge then raise exception 'PLEDGE_BELOW_MINIMUM: %', p.min_pledge; end if;
  if p_address is not null and not exists(select 1 from addresses where id = p_address and org_id = v_org) then raise exception 'INVALID_ADDRESS'; end if;
  if exists(select 1 from pool_pledges where pool_id = p_pool and org_id = v_org and status in ('pending','paid')) then raise exception 'ALREADY_PLEDGED'; end if;
  select count(*) into v_buyers from pool_pledges where pool_id = p_pool and status in ('pending','paid');
  if v_buyers >= p.max_buyers then raise exception 'POOL_FULL_BUYERS: %', p.max_buyers; end if;
  if p_pay_source = 'wallet' and not setting_bool('wallet_enabled') then raise exception 'WALLET_DISABLED'; end if;
  v_terms := coalesce(p_terms, p.terms_version_id, (select id from terms_versions where kind = 'group_buy' and status = 'published' order by published_at desc limit 1));
  -- deposit on the pool price at the quantity AFTER this pledge
  v_price := pool_unit_price(p.product_id, p.filled_qty + p_qty, p.currency, p.fx_rate_id);
  v_dep := round_minor(v_price::numeric * p_qty * p.deposit_pct / 100.0, p.currency);
  v_status := case when p_pay_source = 'wallet' then 'paid' else 'pending' end;
  insert into pool_pledges(pool_id, org_id, buyer_user_id, qty, deposit_minor, currency, address_id, pay_source, status, terms_version_id, paid_at, variant, max_unit_price_minor, rollover_next)
    values (p_pool, v_org, auth.uid(), p_qty, v_dep, p.currency, p_address, p_pay_source, v_status, v_terms, case when v_status = 'paid' then now() end, v_variant, p_max_unit_price_minor, coalesce(p_rollover_next, false))
    returning id into v_id;
  if p_pay_source = 'wallet' and v_dep > 0 then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || v_org, p.currency)));
    if wallet_available(v_org, p.currency) < v_dep then raise exception 'WALLET_INSUFFICIENT'; end if;
    perform post_journal('Group-buy deposit · ' || p.code, jsonb_build_array(
      jsonb_build_object('account', wallet_account(v_org, p.currency), 'debit', v_dep, 'credit', 0, 'org', v_org),
      jsonb_build_object('account', escrow_account(p.currency), 'debit', 0, 'credit', v_dep)
    ), 'pooldep:' || v_id, 'pools', 'pool_pledge', v_id);
  end if;
  -- pending (card) pledges reserve quantity too; they lapse if unpaid at fill time
  update pools set filled_qty = filled_qty + p_qty,
                   pool_price_minor = pool_unit_price(product_id, filled_qty + p_qty, currency, fx_rate_id)
    where id = p_pool returning * into p;
  perform pool_log(p_pool, 'joined', 'A buyer joined', (select buyer_code from organizations where id = v_org) || ' pledged ' || p_qty, p_qty);
  perform log_status('pool_pledge', v_id, null, v_status::text);
  perform emit_event('pool.joined', 'pool', p_pool, jsonb_build_object('org_id', v_org, 'pledge_id', v_id, 'qty', p_qty));
  return v_id;
end $$;

create or replace function public.open_pool(
  p_product uuid,
  p_target_qty integer default null,
  p_deadline timestamp with time zone default null,
  p_min_pledge integer default null,
  p_address uuid default null,
  p_qty integer default null,
  p_pay_source text default 'wallet',
  p_variant text default null,
  p_max_unit_price_minor bigint default null,
  p_rollover_next boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := my_org_id();
  pr products;
  v_moq int;
  v_days_min int := pool_setting_int('pool_min_days', 3);
  v_days_max int := pool_setting_int('pool_max_days', 30);
  v_deadline timestamptz;
  v_id uuid;
  v_cur text := current_platform_currency();
  v_fx uuid := current_fx_rate_id();
  v_min int;
begin
  if not setting_bool('pool_enabled') then raise exception 'POOLS_DISABLED'; end if;
  if v_org is null then raise exception 'NO_ORG'; end if;
  select * into pr from products where id = p_product and status = 'live' and archived_at is null;
  if pr.id is null then raise exception 'NOT_FOUND: product'; end if;
  v_moq := greatest(pr.moq, 1);
  if p_target_qty is not null and p_target_qty < v_moq then raise exception 'TARGET_BELOW_MOQ: %', v_moq; end if;
  v_deadline := coalesce(p_deadline, now() + make_interval(days => pool_setting_int('pool_default_days', 7)));
  if v_deadline < now() + make_interval(days => v_days_min) - interval '1 hour' or v_deadline > now() + make_interval(days => v_days_max) + interval '1 hour' then
    raise exception 'DEADLINE_OUT_OF_RANGE: % to % days', v_days_min, v_days_max;
  end if;
  v_min := coalesce(p_min_pledge, pr.pool_minimum_pledge, pool_setting_int('pool_min_pledge_default', 100));
  insert into pools(product_id, supplier_id, starter_user_id, starter_org_id, target_qty, min_pledge, max_buyers, deadline_at, currency, fx_rate_id,
                    deposit_pct, terms_version_id, pool_price_minor)
    values (p_product, pr.supplier_id, auth.uid(), v_org, coalesce(p_target_qty, v_moq), v_min, pool_setting_int('pool_max_buyers', 25), v_deadline,
            v_cur, v_fx, pool_setting_int('pool_deposit_pct', 10),
            (select id from terms_versions where kind = 'group_buy' and status = 'published' order by published_at desc limit 1),
            pool_unit_price(p_product, 0, v_cur, v_fx))
    returning id into v_id;
  perform pool_log(v_id, 'opened', 'Pool opened', 'Target ' || coalesce(p_target_qty, v_moq) || ' ' || pr.unit);
  perform log_status('pool', v_id, null, 'open');
  perform emit_event('pool.opened', 'pool', v_id, jsonb_build_object('org_id', v_org, 'product_id', p_product));
  if p_qty is not null then
    perform public.join_pool(v_id, p_qty, p_address, p_pay_source, null, p_variant, p_max_unit_price_minor, p_rollover_next);
  end if;
  return v_id;
end $$;

revoke all on function public.join_pool(uuid, integer, uuid, text, uuid, text, bigint, boolean) from public, anon;
grant execute on function public.join_pool(uuid, integer, uuid, text, uuid, text, bigint, boolean) to authenticated, service_role;

revoke all on function public.open_pool(uuid, integer, timestamp with time zone, integer, uuid, integer, text, text, bigint, boolean) from public, anon;
grant execute on function public.open_pool(uuid, integer, timestamp with time zone, integer, uuid, integer, text, text, bigint, boolean) to authenticated, service_role;
