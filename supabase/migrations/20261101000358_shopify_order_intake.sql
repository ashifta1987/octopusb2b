-- Shopify order intake (11 Dec 2026): the Octopus Dropship Shopify app (separate deployment, holds the Shopify token) forwards
-- fulfilment requests and cancellation requests for fulfilment orders assigned to our fulfilment service. octopusb2b decides
-- with the EXISTING Dropship rules — ds_order_intake (landed cost, wallet charge with its own idempotent journal key,
-- stock reservation on payment, holds) and ds_order_channel_cancel → ds_order_cancel_core (refund + stock release). No new
-- wallet, pricing, stock or order system.
--
-- 1. store_orders.store_connection_id (nullable FK, ON DELETE SET NULL like every other operational reference to a store
--    connection: webhook_inbox, dropship_channel_tasks. Connections are never deleted in practice — disconnect keeps the
--    row — and an order must outlive its store link.)
--    store_orders.external_parent_order_id: the store's own order id when external_order_id is a sub-document. Shopify:
--    external_order_id = the FulfillmentOrder GID (the unit Shopify asks us to fulfil, cancel and track), this = the Order GID.
-- 2. Uniqueness. The existing key store_orders_org_channel_ext_uidx (org_id, channel, external_order_id) stays untouched.
--    The Shopify path stores the FulfillmentOrder GID as external_order_id; Shopify GIDs are global across shops, so two
--    stores of one org that both have order "#1001" never collide (the order name lives in external_order_name, which is not
--    unique). New partial unique index (store_connection_id, external_order_id) WHERE store_connection_id IS NOT NULL is the
--    per-store idempotency key; it also serves the FK (leading column), so no separate index is needed.
-- 3. Backfill: store_connection_id only where the org has exactly ONE connection (any status) for the order's channel.
-- 4. ds_order_channel_task: the store task now goes to the order's own connection when it has one (two Shopify stores in
--    one org would otherwise both resolve to the newest connection). Falls back to c1_active_connection as before.
-- 5. ds_shopify_fulfillment_request / ds_shopify_cancellation_request: service_role only (internal routes, Bearer
--    OCTOPUS_INTERNAL_CONNECT_SECRET). Idempotent on (store_connection_id, fulfillment order GID) under an advisory lock.
--    Lines are matched by Shopify variant GID through this store's dropship_variant_links only — never by SKU (rule on
--    dropship_variant_links since 240). A refused request leaves nothing behind (intake runs in a sub-transaction that is
--    rolled back on OUT_OF_STOCK / PRODUCT_UNAVAILABLE). Audit rows carry ids and codes only — no names, addresses, phones.
-- RLS: no policy or grant on store_orders changes; the new columns are not granted to authenticated (column grants), so
-- merchants see exactly what they saw before.
-- Depends only on objects in main's migrations up to 353. Down: supabase/migrations/down/20261101000358_shopify_order_intake.down.sql

-- ───────── 1. columns ─────────
alter table public.store_orders add column if not exists store_connection_id uuid
  references public.store_connections(id) on delete set null;
alter table public.store_orders add column if not exists external_parent_order_id text
  check (external_parent_order_id is null or (btrim(external_parent_order_id) <> '' and length(external_parent_order_id) <= 255));
comment on column public.store_orders.store_connection_id is
  'The store connection the order came from (Shopify app intake, connectors). Null for CSV / manual / API orders and for old orders of orgs with several connections.';
comment on column public.store_orders.external_parent_order_id is
  'The store''s own order id when external_order_id is a sub-document. Shopify: external_order_id = FulfillmentOrder GID, this = Order GID.';

-- ───────── 2. per-store idempotency key ─────────
create unique index if not exists store_orders_connection_ext_uidx
  on public.store_orders (store_connection_id, external_order_id)
  where store_connection_id is not null;

-- ───────── 3. safe backfill ─────────
update public.store_orders so
   set store_connection_id = one.id
  from (select c.org_id, c.platform, (array_agg(c.id))[1] as id
          from public.store_connections c
         group by c.org_id, c.platform
        having count(*) = 1) one
 where so.store_connection_id is null
   and so.org_id = one.org_id
   and so.channel = one.platform;

-- ───────── 4. store tasks follow the order's own connection ─────────
CREATE OR REPLACE FUNCTION public.ds_order_channel_task(p_so uuid, p_org uuid, p_channel text, p_action text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- CONN S1: every channel with an ACTIVE store connection waits for the store (Shopify keeps waiting for its Step 5 app)
  -- 358: the order's own connection first (two stores of one org on the same platform), else the org's active connection
  insert into public.dropship_channel_tasks (store_order_id, org_id, channel, action, status, detail, store_connection_id)
  select p_so, p_org, p_channel, p_action,
         case when p_channel = 'shopify' or c.conn is not null then 'waiting_store' else 'not_needed' end,
         coalesce(p_detail, '{}'::jsonb), c.conn
    from (select coalesce((select so.store_connection_id from public.store_orders so where so.id = p_so),
                          public.c1_active_connection(p_org, p_channel)) as conn) c
  on conflict (store_order_id, action) do nothing
$function$;

-- ───────── 5. outcome of a Shopify order as the app reports it to Shopify ─────────
create or replace function public.ds_shopify_order_outcome(p_so uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  v_hold text;
  v_ref text;
begin
  select * into so from public.store_orders where id = p_so;
  if so.id is null then return jsonb_build_object('hold_reason', null, 'message', null); end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id;
  v_ref := so.order_number;
  if so.cancelled_at is not null then
    return jsonb_build_object('hold_reason', null, 'message', format('Octopus order %s is cancelled.', v_ref));
  end if;
  if so.payment_state <> 'unpaid' then
    return jsonb_build_object('hold_reason', null, 'message', format('Accepted as Octopus order %s.', v_ref));
  end if;
  if x.hold_code is not null then
    v_hold := upper(x.hold_code);
  elsif x.last_charge_error = 'WALLET_INSUFFICIENT' then
    v_hold := 'INSUFFICIENT_BALANCE';
  else
    v_hold := 'AWAITING_PAYMENT';
  end if;
  return jsonb_build_object('hold_reason', v_hold, 'message',
    case v_hold
      when 'INSUFFICIENT_BALANCE' then format('Accepted as Octopus order %s. It ships after your Octopus wallet is topped up.', v_ref)
      when 'AWAITING_PAYMENT' then format('Accepted as Octopus order %s. It ships after you pay it in Octopus.', v_ref)
      when 'ADDRESS' then format('Accepted as Octopus order %s, on hold: check the delivery address in Octopus.', v_ref)
      when 'DELIVERY_CHOICE' then format('Accepted as Octopus order %s, on hold: confirm the delivery option in Octopus.', v_ref)
      else format('Accepted as Octopus order %s, on hold in Octopus.', v_ref) end);
end $$;

-- ───────── 6. fulfilment request ─────────
create or replace function public.ds_shopify_fulfillment_request(p_shop_domain text, p_request jsonb, p_webhook_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
  v_fo text := btrim(coalesce(p_request ->> 'fulfillment_order_id', ''));
  v_parent text := nullif(btrim(coalesce(p_request ->> 'external_order_id', '')), '');
  v_name text := left(nullif(btrim(coalesce(p_request ->> 'external_order_name', '')), ''), 64);
  v_cur text := upper(btrim(coalesce(p_request ->> 'buyer_currency', '')));
  v_addr jsonb := coalesce(p_request -> 'shipping_address', '{}'::jsonb);
  v_country text;
  v_person text;
  v_phone text;
  conn public.store_connections;
  so public.store_orders;
  v_line jsonb;
  v_var uuid;
  v_lines jsonb := '[]'::jsonb;
  v_unmapped int := 0;
  v_fx numeric;
  v_rate numeric;
  v_order jsonb;
  v_res jsonb;
  v_so uuid;
  v_already boolean := false;
  v_decision text;
  v_code text;
  v_msg text;
  v_hold text;
  v_out jsonb;
  v_reject text;
begin
  if v_shop !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then raise exception 'INVALID_INPUT: shop_domain'; end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then raise exception 'INVALID_INPUT: request'; end if;
  if v_fo !~ '^gid://shopify/FulfillmentOrder/[0-9]{1,20}$' then raise exception 'INVALID_INPUT: fulfillment_order_id'; end if;
  if v_parent is not null and v_parent !~ '^gid://shopify/Order/[0-9]{1,20}$' then raise exception 'INVALID_INPUT: external_order_id'; end if;
  if jsonb_typeof(p_request -> 'lines') is distinct from 'array' or jsonb_array_length(p_request -> 'lines') not between 1 and 250 then
    raise exception 'INVALID_INPUT: lines';
  end if;
  if jsonb_typeof(v_addr) <> 'object' then v_addr := '{}'::jsonb; end if;

  select * into conn from public.store_connections c
   where c.platform = 'shopify' and lower(c.shop_domain) = v_shop and c.status = 'active'
   order by c.connected_at desc nulls last, c.created_at desc limit 1;
  if conn.id is null then
    return jsonb_build_object('ok', false, 'code', 'STORE_NOT_CONNECTED', 'message', 'This shop is not connected to Octopus.');
  end if;

  -- one decision at a time per fulfilment order (webhook retries arrive in parallel)
  perform pg_advisory_xact_lock(hashtext('ds-shopify-fo:' || conn.id::text || ':' || v_fo));

  select * into so from public.store_orders where store_connection_id = conn.id and external_order_id = v_fo;
  if so.id is null then
    -- recorded before the connection id was known (backfill gap): same org, same channel, same GID
    select * into so from public.store_orders
     where org_id = conn.org_id and channel = 'shopify' and external_order_id = v_fo and store_connection_id is null;
    if so.id is not null then
      update public.store_orders set store_connection_id = conn.id, updated_at = now() where id = so.id;
    end if;
  end if;
  if so.id is not null then
    v_already := true; v_so := so.id; v_decision := 'accept';
  end if;

  if v_so is null then
    -- validation (nothing is recorded when the request is refused)
    v_country := upper(btrim(coalesce(v_addr ->> 'country_code', '')));
    v_person := nullif(btrim(concat_ws(' ', nullif(btrim(coalesce(v_addr ->> 'first_name', '')), ''), nullif(btrim(coalesce(v_addr ->> 'last_name', '')), ''))), '');
    v_phone := left(coalesce(nullif(btrim(coalesce(v_addr ->> 'phone', '')), ''), nullif(btrim(coalesce(p_request ->> 'buyer_phone', '')), '')), 40);
    if coalesce((p_request ->> 'truncated')::boolean, true) then
      v_decision := 'reject'; v_code := 'TRUNCATED';
      v_msg := 'This fulfilment request has more lines than Octopus could read. Split the order and request fulfilment again.';
    elsif v_person is null or length(btrim(coalesce(v_addr ->> 'address1', ''))) < 3 or length(btrim(coalesce(v_addr ->> 'city', ''))) < 2
          or v_country !~ '^[A-Z]{2}$' then
      v_decision := 'reject'; v_code := 'INVALID_ADDRESS';
      v_msg := 'The shipping address needs a name, street address, city and country. Fix it in Shopify and request fulfilment again.';
    elsif v_cur !~ '^[A-Z]{3}$' then
      raise exception 'INVALID_INPUT: buyer_currency';
    end if;

    if v_decision is null then
      for v_line in select * from jsonb_array_elements(p_request -> 'lines') loop
        if jsonb_typeof(v_line) <> 'object' or coalesce(v_line ->> 'quantity', '') !~ '^[1-9][0-9]{0,4}$' then raise exception 'INVALID_INPUT: line quantity'; end if;
        if nullif(v_line ->> 'buyer_price_currency', '') is not null and upper(v_line ->> 'buyer_price_currency') <> v_cur then
          v_decision := 'reject'; v_code := 'CURRENCY_MISMATCH';
          v_msg := 'The line prices are in a different currency from the order. Octopus could not take this request.';
          exit;
        end if;
        v_var := null;
        -- Shopify variant GID → this store's pushed variant (never by SKU)
        select vl.variant_id into v_var
          from public.dropship_variant_links vl
          join public.dropship_product_links pl on pl.id = vl.product_link_id
         where pl.store_connection_id = conn.id and pl.org_id = conn.org_id and pl.status = 'linked'
           and vl.variant_gid = btrim(coalesce(v_line ->> 'variant_gid', ''))
         order by vl.updated_at desc
         limit 1;
        if v_var is null then v_unmapped := v_unmapped + 1; continue; end if;
        v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'variant_id', v_var, 'qty', (v_line ->> 'quantity')::int,
          'buyer_unit_price_cents', case when coalesce(v_line ->> 'buyer_unit_price_minor', '') ~ '^[0-9]{1,15}$' then (v_line ->> 'buyer_unit_price_minor')::bigint end)));
      end loop;
    end if;
    if v_decision is null and v_unmapped > 0 then
      v_decision := 'reject'; v_code := 'UNMAPPED_LINE';
      v_msg := format('%s line%s %s not linked to an Octopus product in this store. Octopus fulfils only products pushed from Octopus.',
                      v_unmapped, case when v_unmapped = 1 then '' else 's' end, case when v_unmapped = 1 then 'is' else 'are' end);
    end if;

    if v_decision is null and v_cur <> 'USD' then
      v_rate := nullif(public.ds_fx_for(v_cur) ->> 'rate', '')::numeric;
      v_fx := case when v_rate > 0 then round(1.0 / v_rate, 8) end;
      if v_fx is null or v_fx <= 0 then
        v_decision := 'reject'; v_code := 'FX_RATE_MISSING';
        v_msg := format('Octopus has no exchange rate for %s yet, so this order can''t be priced.', v_cur);
      end if;
    end if;

    if v_decision is null then
      v_order := jsonb_strip_nulls(jsonb_build_object(
        'external_order_id', v_fo,
        'external_order_name', v_name,
        'currency', v_cur,
        'fx_rate_to_usd', v_fx,
        'buyer_name', left(v_person, 120),
        'buyer_phone', v_phone,
        'address', jsonb_strip_nulls(jsonb_build_object(
          'name', left(v_person, 120), 'phone', v_phone,
          'company', left(nullif(btrim(coalesce(v_addr ->> 'company', '')), ''), 120),
          'line1', left(btrim(v_addr ->> 'address1'), 255),
          'line2', left(nullif(btrim(coalesce(v_addr ->> 'address2', '')), ''), 255),
          'city', left(btrim(v_addr ->> 'city'), 120),
          'region', left(nullif(btrim(coalesce(v_addr ->> 'province', '')), ''), 120),
          'postcode', left(nullif(btrim(coalesce(v_addr ->> 'zip', '')), ''), 20),
          'country', v_country)),
        'lines', v_lines));
      begin
        v_res := public.ds_order_intake(conn.org_id, 'shopify', v_order);
        if coalesce((v_res ->> 'ok')::boolean, false) and coalesce((v_res ->> 'ignored')::boolean, false) then
          v_decision := 'reject'; v_code := 'PRODUCT_UNAVAILABLE';
          v_msg := 'These products are no longer available from Octopus.';
        elsif coalesce((v_res ->> 'ok')::boolean, false) then
          v_so := (v_res ->> 'store_order_id')::uuid;
          select * into so from public.store_orders where id = v_so;
          if coalesce((v_res ->> 'duplicate')::boolean, false) then
            if so.store_connection_id is not null and so.store_connection_id <> conn.id then
              v_so := null; v_decision := 'reject'; v_code := 'ORDER_CONFLICT';
              v_msg := 'Octopus already has this fulfilment order from another store.';
            else
              v_already := true; v_decision := 'accept';
            end if;
          elsif coalesce((v_res ->> 'other_items')::int, 0) > 0 then
            v_reject := 'PRODUCT_UNAVAILABLE';
            raise exception 'DS_SHOPIFY_UNDO';
          elsif so.payment_state = 'unpaid' and public.ds_order_stock_short(v_so) then
            -- the existing stock rule (pool owner's free units at the default warehouse); a paid order already holds its stock
            v_reject := 'OUT_OF_STOCK';
            raise exception 'DS_SHOPIFY_UNDO';
          else
            v_decision := 'accept';
          end if;
          if v_decision = 'accept' then
            update public.store_orders
               set store_connection_id = conn.id, external_parent_order_id = coalesce(external_parent_order_id, v_parent), updated_at = now()
             where id = v_so and (store_connection_id is null or store_connection_id = conn.id);
          end if;
        else
          -- intake refused it on purpose (feature off, paused, KYC, no price, ...): nothing was recorded
          v_decision := 'reject'; v_code := coalesce(nullif(v_res ->> 'code', ''), 'NOT_TAKEN');
          v_msg := left(coalesce(nullif(v_res ->> 'message', ''), 'Octopus could not take this order.'), 300);
        end if;
      exception when raise_exception then
        -- everything intake wrote is undone; a business refusal raised deeper becomes a reject with its code
        v_so := null; v_already := false; v_decision := 'reject';
        if v_reject = 'OUT_OF_STOCK' then
          v_code := 'OUT_OF_STOCK'; v_msg := 'Octopus does not have enough stock for this order right now. Nothing was charged.';
        elsif v_reject = 'PRODUCT_UNAVAILABLE' then
          v_code := 'PRODUCT_UNAVAILABLE'; v_msg := 'Some products in this order are no longer available from Octopus. Nothing was charged.';
        else
          v_res := public.ds_order_err(sqlerrm);
          v_code := coalesce(nullif(v_res ->> 'code', ''), 'NOT_TAKEN');
          if v_code = 'ERROR' then v_code := 'NOT_TAKEN'; end if;
          v_msg := left(coalesce(nullif(v_res ->> 'message', ''), 'Octopus could not take this order.'), 300);
        end if;
      end;
    end if;
  end if;

  if v_decision = 'accept' and exists (select 1 from public.store_orders where id = v_so and cancelled_at is not null) then
    -- a repeat for an order cancelled since: never tell Shopify we are fulfilling it
    v_decision := 'reject'; v_code := 'ORDER_CANCELLED';
    v_msg := 'Octopus cancelled this order earlier. Request fulfilment again with a new fulfilment order.';
  elsif v_decision = 'accept' then
    v_out := public.ds_shopify_order_outcome(v_so);
    v_hold := v_out ->> 'hold_reason';
    v_msg := v_out ->> 'message';
    v_code := null;
  end if;

  perform write_audit('ds_shopify.fulfillment_request', 'store_connections', conn.id::text, jsonb_build_object(
    'org_id', conn.org_id, 'store_connection_id', conn.id, 'fulfillment_order_id', v_fo, 'webhook_id', left(p_webhook_id, 128),
    'store_order_id', v_so, 'already', v_already, 'decision', v_decision, 'code', v_code, 'hold_reason', v_hold));
  return jsonb_build_object('ok', true, 'already', v_already, 'store_order_id', v_so, 'decision', v_decision,
    'code', v_code, 'message', v_msg, 'hold_reason', v_hold);
end $$;

-- ───────── 7. cancellation request ─────────
create or replace function public.ds_shopify_cancellation_request(p_shop_domain text, p_fulfillment_order_id text, p_webhook_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
  v_fo text := btrim(coalesce(p_fulfillment_order_id, ''));
  conn public.store_connections;
  so public.store_orders;
  x public.dropship_order_intake;
  v_res jsonb;
  v_already boolean := false;
  v_accepted boolean;
  v_reason text;
begin
  if v_shop !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then raise exception 'INVALID_INPUT: shop_domain'; end if;
  if v_fo !~ '^gid://shopify/FulfillmentOrder/[0-9]{1,20}$' then raise exception 'INVALID_INPUT: fulfillment_order_id'; end if;

  select * into conn from public.store_connections c
   where c.platform = 'shopify' and lower(c.shop_domain) = v_shop and c.status = 'active'
   order by c.connected_at desc nulls last, c.created_at desc limit 1;
  if conn.id is null then
    return jsonb_build_object('ok', false, 'code', 'STORE_NOT_CONNECTED', 'message', 'This shop is not connected to Octopus.');
  end if;

  perform pg_advisory_xact_lock(hashtext('ds-shopify-fo:' || conn.id::text || ':' || v_fo));
  select * into so from public.store_orders where store_connection_id = conn.id and external_order_id = v_fo;

  if so.id is null then
    -- nothing on our side: Shopify may cancel freely
    v_accepted := true;
  elsif so.cancelled_at is not null then
    v_already := true; v_accepted := true;
  else
    select * into x from public.dropship_order_intake where store_order_id = so.id;
    -- the existing rules: refused once packing started, otherwise cancelled with refund + stock release.
    -- The merchant's free text is not stored (it may name the buyer).
    v_res := public.ds_order_channel_cancel(conn.org_id, 'shopify', v_fo, 'Cancellation requested in Shopify');
    v_accepted := coalesce((v_res ->> 'accepted')::boolean, false);
    v_already := coalesce((v_res ->> 'already')::boolean, false) or (not v_accepted and x.cancel_state = 'rejected');
    if not v_accepted then
      v_reason := left(coalesce(nullif(v_res ->> 'message', ''), 'Octopus can no longer cancel this order.'), 300);
    end if;
    -- the app answers Shopify synchronously from this result, so the store task is already done
    update public.dropship_channel_tasks
       set status = 'done', done_at = now(), store_connection_id = coalesce(store_connection_id, conn.id)
     where store_order_id = so.id and action in ('accept_cancellation', 'reject_cancellation') and status = 'waiting_store';
  end if;

  perform write_audit('ds_shopify.cancellation_request', 'store_connections', conn.id::text, jsonb_build_object(
    'org_id', conn.org_id, 'store_connection_id', conn.id, 'fulfillment_order_id', v_fo, 'webhook_id', left(p_webhook_id, 128),
    'store_order_id', so.id, 'already', v_already, 'accepted', v_accepted));
  return jsonb_build_object('ok', true, 'already', v_already, 'accepted', v_accepted, 'reason', v_reason, 'store_order_id', so.id);
end $$;

-- ───────── 8. grants: service role only ─────────
revoke all on function public.ds_shopify_order_outcome(uuid) from public, anon, authenticated;
revoke all on function public.ds_shopify_fulfillment_request(text, jsonb, text) from public, anon, authenticated;
revoke all on function public.ds_shopify_cancellation_request(text, text, text) from public, anon, authenticated;
grant execute on function public.ds_shopify_order_outcome(uuid) to service_role;
grant execute on function public.ds_shopify_fulfillment_request(text, jsonb, text) to service_role;
grant execute on function public.ds_shopify_cancellation_request(text, text, text) to service_role;
