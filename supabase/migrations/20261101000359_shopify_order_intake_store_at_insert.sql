-- Shopify order intake, follow-up to 358 (11 Dec 2026).
-- 1. The order's store is known at INSERT. 358 set store_orders.store_connection_id after ds_order_intake returned, but intake
--    already runs the automatic wallet charge inside that call; any rule that needs the order's store while charging (the
--    pricing-v2 auto-debit mandate is per store) saw NULL. ds_shopify_fulfillment_request now puts the resolved connection in
--    the transaction-local setting octopus.intake_store_connection for the duration of the intake call, and a BEFORE INSERT
--    trigger copies it onto the new store_orders row — only when the row has no connection yet, and only when that connection
--    belongs to the same org and the same platform as the order (a stale or foreign value is ignored, never trusted).
--    The setting is cleared right after intake; nothing else reads it.
-- 2. Out of stock stays an explicit, audited rejection with nothing recorded or charged; the message now tells the merchant how
--    to recover (request fulfilment again — the fulfilment order is re-evaluated, since refusals are not stored).
-- No policy, grant or column changes. Depends on 358.
-- Down: supabase/migrations/down/20261101000359_shopify_order_intake_store_at_insert.down.sql

create or replace function public.ds_store_order_connection_from_intake()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v text := nullif(current_setting('octopus.intake_store_connection', true), '');
begin
  if new.store_connection_id is null and v ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    if exists (select 1 from public.store_connections c where c.id = v::uuid and c.org_id = new.org_id and c.platform = new.channel) then
      new.store_connection_id := v::uuid;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ds_store_order_connection_from_intake() from public, anon, authenticated;

drop trigger if exists trg_store_orders_connection_from_intake on public.store_orders;
create trigger trg_store_orders_connection_from_intake
  before insert on public.store_orders
  for each row execute function public.ds_store_order_connection_from_intake();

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
      -- 359: the store_orders row gets this store at INSERT (trg_store_orders_connection_from_intake), so everything intake
      -- runs in the same call (the automatic wallet charge included) already sees the order's own store
      perform set_config('octopus.intake_store_connection', conn.id::text, true);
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
          v_code := 'OUT_OF_STOCK'; v_msg := 'Octopus does not have enough stock for this order right now. Nothing was charged. Request fulfilment again when the product is back in stock.';
        elsif v_reject = 'PRODUCT_UNAVAILABLE' then
          v_code := 'PRODUCT_UNAVAILABLE'; v_msg := 'Some products in this order are no longer available from Octopus. Nothing was charged.';
        else
          v_res := public.ds_order_err(sqlerrm);
          v_code := coalesce(nullif(v_res ->> 'code', ''), 'NOT_TAKEN');
          if v_code = 'ERROR' then v_code := 'NOT_TAKEN'; end if;
          v_msg := left(coalesce(nullif(v_res ->> 'message', ''), 'Octopus could not take this order.'), 300);
        end if;
      end;
      perform set_config('octopus.intake_store_connection', '', true);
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

