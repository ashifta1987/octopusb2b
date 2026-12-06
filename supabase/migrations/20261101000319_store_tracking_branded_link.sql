-- 319 · Phase 0A remediation (W9, DS-006): Store tracking updates always send our branded /t/<token> link +
-- our internal shipment reference (SHP-… / WS-…), never raw carrier tracking numbers or carrier display names.
--   1. ds_sup_order_ship: emit {tracking_token, tracking_numbers: [SHP-…], carrier, shipped_at} on update_tracking
--      (respecting channel send_tracking setting) and record our SHP-… reference in ds_order_event instead of raw
--      carrier tracking numbers.
--   2. ds10_reship_create: stop enqueuing a premature empty update_tracking task at reship creation.
--   3. c1_wh_order_shipped: when a reship warehouse order (dropship_order_intake.problem_detail->>'reship_of') ships,
--      enqueue/refresh update_tracking on the ORIGINAL store order (with its channel and external_order_id) using
--      the reship's tracking_token and WS-… references.
-- Reversible: supabase/migrations/down/20261101000319_store_tracking_branded_link.down.sql
-- Rule 5: zero RLS policies modified. Migration 278 grants preserved from live staging definitions.

CREATE OR REPLACE FUNCTION public.ds_sup_order_ship(p_id uuid, p_carrier text, p_carrier_name text, p_tracking text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sup uuid := ds14_supplier();
  po public.dropship_partner_orders;
  so public.store_orders;
  v_ship uuid;
  v_open integer;
  r public.dropship_partner_orders;
  v_trk text := btrim(coalesce(p_tracking, ''));
begin
  select * into po from public.dropship_partner_orders where id = p_id and supplier_id = v_sup for update;
  if po.id is null then raise exception 'NOT_FOUND: This order is not yours.'; end if;
  if po.status not in ('to_ship', 'problem') then raise exception 'NOT_OPEN: This order is already %.', po.status; end if;
  if p_carrier is null or p_carrier not in ('yunexpress', '4px', 'other') then raise exception 'BAD_CARRIER: Choose YunExpress, 4PX or Other.'; end if;
  if p_carrier = 'other' and length(btrim(coalesce(p_carrier_name, ''))) not between 2 and 40 then raise exception 'BAD_CARRIER: Write the carrier name (2 to 40 characters).'; end if;
  if v_trk !~ '^[A-Za-z0-9-]{6,40}$' then raise exception 'BAD_TRACKING: Tracking number: 6 to 40 letters, digits or dashes, no spaces.'; end if;
  select * into so from public.store_orders where id = po.store_order_id for update;
  if so.cancelled_at is not null or so.merchant_status in ('cancelled', 'refunded') then raise exception 'ORDER_CANCELLED: This order was cancelled. Do not ship it.'; end if;
  if po.slip_at is null then raise exception 'SLIP_FIRST: Download the Octopus packing slip and put it in the parcel before you mark it shipped.'; end if;
  update public.dropship_partner_orders
     set status = 'shipped', carrier = p_carrier, tracking_no = v_trk, shipped_at = now(), problem_note = null, updated_at = now()
   where id = po.id;
  select count(*) into v_open from public.dropship_partner_orders where store_order_id = so.id and status in ('to_ship', 'problem');
  if v_open = 0 then
    -- every supplier of the order has shipped. Only now are the shipments created: the existing shipment event moves the staff stage to
    -- "handed over" (merchant label Shipped) at once, so a first parcel alone must not do it.
    for r in select * from public.dropship_partner_orders where store_order_id = so.id and status = 'shipped' and shipment_id is null order by shipped_at loop
      insert into public.shipments (org_id, carrier_code, tracking_no, status, store_order_id, division_id, last_event_at)
      values (so.org_id, r.carrier, r.tracking_no, 'picked_up', so.id, division_id_of('DS'), now())
      returning id into v_ship;
      update public.dropship_partner_orders set shipment_id = v_ship where id = r.id;
    end loop;
    update public.store_orders set staff_stage = 'handed_over', updated_at = now() where id = so.id and staff_stage in ('sourcing', 'paid_to_assign', 'packing');
    -- 319 (DS-006 / 281 white-label): merchant event and store push task use our SHP-… reference + /t/ token, never raw carrier tracking numbers
    perform public.ds_order_event(
      so.id, so.org_id, 'shipped', 'Shipped',
      'Shipment reference: ' || coalesce((
        select string_agg(s.code, ', ' order by x.shipped_at, x.id)
          from public.dropship_partner_orders x
          join public.shipments s on s.id = x.shipment_id
         where x.store_order_id = so.id and x.status = 'shipped'
      ), ''),
      null
    );
    if coalesce((select s.send_tracking from public.dropship_channel_settings s where s.org_id = so.org_id and s.channel = so.channel), true) then
      perform public.ds_order_channel_task(
        so.id, so.org_id, so.channel, 'update_tracking',
        jsonb_build_object(
          'tracking_token', (
            select s.tracking_token
              from public.dropship_partner_orders x
              join public.shipments s on s.id = x.shipment_id
             where x.store_order_id = so.id and x.status = 'shipped' and s.tracking_token is not null
             order by x.shipped_at, x.id limit 1
          ),
          'tracking_numbers', coalesce((
            select jsonb_agg(s.code order by x.shipped_at, x.id)
              from public.dropship_partner_orders x
              join public.shipments s on s.id = x.shipment_id
             where x.store_order_id = so.id and x.status = 'shipped'
          ), '[]'::jsonb),
          'carrier', (
            select s.carrier_code
              from public.dropship_partner_orders x
              join public.shipments s on s.id = x.shipment_id
             where x.store_order_id = so.id and x.status = 'shipped'
             order by x.shipped_at, x.id limit 1
          ),
          'shipped_at', coalesce((
            select max(x.shipped_at)
              from public.dropship_partner_orders x
             where x.store_order_id = so.id and x.status = 'shipped'
          ), now())
        )
      );
    end if;
  end if;
  perform write_audit('ds_partner_order.shipped', 'dropship_partner_orders', po.id::text, jsonb_build_object('carrier', p_carrier, 'tracking_no', v_trk, 'order', so.order_number));
  return jsonb_build_object('status', 'shipped', 'tracking_no', v_trk, 'all_shipped', v_open = 0);
end $function$;

revoke all on function public.ds_sup_order_ship(uuid, text, text, text) from public, anon;
grant execute on function public.ds_sup_order_ship(uuid, text, text, text) to authenticated, service_role;


CREATE OR REPLACE FUNCTION public.ds10_reship_create(p_case uuid, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.dropship_cases;
  so public.store_orders;
  v_new uuid;
  v_wo public.wh_orders;
  v_alloc text;
  v_l jsonb;
  v_n int := 0;
begin
  select * into c from public.dropship_cases where id = p_case for update;
  select * into so from public.store_orders where id = c.store_order_id for update;
  insert into public.store_orders (org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address, destination_country,
                                   buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g, product_cents, processing_cents, shipping_cents,
                                   total_cents, shipping_rate_card_id, fee_version_id, payment_state, staff_stage,
                                   is_test, created_by, kind)
  values (so.org_id, 'manual', null, left(coalesce(so.external_order_name, so.order_number) || ' · reship ' || c.code, 200), so.buyer_name, so.buyer_phone,
          so.shipping_address, so.destination_country, so.buyer_currency, so.fx_rate_to_usd, so.shipping_method, so.incoterm, so.billed_weight_g,
          0, 0, 0, 0, so.shipping_rate_card_id, so.fee_version_id, 'paid', 'packing',
          so.is_test, auth.uid(), 'store')
  returning id into v_new;
  if p_lines is not null and jsonb_typeof(p_lines) = 'array' and jsonb_array_length(p_lines) > 0 then
    for v_l in select * from jsonb_array_elements(p_lines) loop
      if coalesce(v_l ->> 'qty', '') !~ '^[0-9]{1,4}$' or (v_l ->> 'qty')::int <= 0 then raise exception 'INVALID_QTY: Every reship line needs a quantity.'; end if;
      if (v_l ->> 'qty')::int > coalesce((select sum(i.qty) from public.store_order_items i where i.store_order_id = so.id and i.item_id::text = v_l ->> 'item_id'), 0) then
        raise exception 'INVALID_QTY: A reship line asks for more units than the order had.';
      end if;
      insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty,
                                            unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
      select v_new, i.product_id, i.variant_id, i.item_id, i.model_no, i.title_snapshot, i.variant_label, i.fulfilment_type, (v_l ->> 'qty')::int, 0, 0, null,
             round(i.declared_usd_cents::numeric * (v_l ->> 'qty')::int / i.qty)::bigint
        from public.store_order_items i where i.store_order_id = so.id and i.item_id::text = v_l ->> 'item_id'
       order by i.created_at limit 1;
      v_n := v_n + 1;
    end loop;
  else
    insert into public.store_order_items (store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label, fulfilment_type, qty,
                                          unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents)
    select v_new, i.product_id, i.variant_id, i.item_id, i.model_no, i.title_snapshot, i.variant_label, i.fulfilment_type, i.qty, 0, 0, null, i.declared_usd_cents
      from public.store_order_items i where i.store_order_id = so.id;
    get diagnostics v_n = row_count;
  end if;
  if v_n = 0 then raise exception 'NO_LINES: This order has no Octopus items to reship.'; end if;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, charged_cents, charged_at, test_order, problem_detail)
  values (v_new, so.org_id, 'manual', 0, now(), coalesce(so.is_test, false), jsonb_build_object('reship_of', so.id, 'case', c.code));
  perform public.ds_order_event(v_new, so.org_id, 'received', 'Reship created by Octopus',
    format('Free reship of order %s (%s). Nothing is charged.', coalesce(so.external_order_name, so.order_number), c.code));
  -- the warehouse order: default warehouse, allocated by the Warehouse OS (waits as "new" when stock is short)
  insert into public.wh_orders (warehouse_code, source, store_order_id, ship_name, ship_phone, ship_address, ship_country, created_by)
  values (public.default_warehouse_code(), 'dropship', v_new, left(btrim(so.buyer_name), 120), left(nullif(btrim(coalesce(so.buyer_phone, '')), ''), 40),
          so.shipping_address, so.destination_country, auth.uid())
  returning * into v_wo;
  insert into public.wh_order_lines (order_id, item_id, sku, name, qty, unit_weight_g)
  select v_wo.id, i.item_id, left(min(i.model_no), 64), left(min(i.title_snapshot || coalesce(' · ' || nullif(btrim(i.variant_label), ''), '')), 300),
         sum(i.qty)::integer, (select m.weight_g from public.item_master m where m.id = i.item_id)
    from public.store_order_items i where i.store_order_id = v_new group by i.item_id;
  perform public.wh_refresh_dg(v_wo.id);
  perform write_audit('wh_order.created', 'wh_orders', v_wo.id::text,
    jsonb_build_object('code', v_wo.code, 'source', 'dropship', 'store_order_id', v_new, 'reship_of', so.id, 'case', c.code));
  v_alloc := public.wh_allocate(v_wo.id);
  perform public.ds_order_event(v_new, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
    case when v_alloc is null then 'Waiting for stock; packing starts when it arrives.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  -- 319 (DS-006): update_tracking is queued by c1_wh_order_shipped once the reship warehouse order actually ships
  return v_new;
end $function$;

revoke all on function public.ds10_reship_create(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ds10_reship_create(uuid, jsonb) to service_role;


CREATE OR REPLACE FUNCTION public.c1_wh_order_shipped()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
  v_orig public.store_orders;
  v_target public.store_orders;
  v_detail jsonb;
  v_conn uuid;
  v_status text;
  c public.ds_collections;
begin
  if new.status = 'shipped' and old.status is distinct from 'shipped' and new.store_order_id is not null then
    select * into so from public.store_orders where id = new.store_order_id;
    if so.id is not null then
      select orig.* into v_orig
        from public.dropship_order_intake i
        join public.store_orders orig on orig.id::text = i.problem_detail ->> 'reship_of'
       where i.store_order_id = so.id
       limit 1;
      if v_orig.id is not null then
        v_target := v_orig;
      else
        v_target := so;
      end if;

      if coalesce((select s.send_tracking from public.dropship_channel_settings s where s.org_id = v_target.org_id and s.channel = v_target.channel), true) then
        if v_orig.id is null and v_target.fulfilment_mode = 'buyer_collects' then
          select * into c from public.ds_collections where store_order_id = v_target.id;
          if c.carrier_ref is not null then
            perform public.ds_order_channel_task(v_target.id, v_target.org_id, v_target.channel, 'send_tracking', jsonb_build_object(
              'wh_order_code', new.code, 'tracking_token', null, 'tracking_numbers', jsonb_build_array(c.carrier_ref),
              'carrier', c.carrier_name, 'collected', true, 'shipped_at', coalesce(new.shipped_at, now())));
          end if;
        else
          v_detail := jsonb_build_object(
            'wh_order_code', new.code,
            'tracking_token', new.tracking_token,
            'tracking_numbers', coalesce((select jsonb_agg(s.code order by s.created_at)  -- 281: our reference, never the carrier's number
                                          from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided'), '[]'::jsonb),
            'carrier', (select s.carrier from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided' order by s.created_at limit 1),
            'shipped_at', coalesce(new.shipped_at, now()))
            || case when v_orig.id is not null then jsonb_build_object('reship_store_order_id', so.id) else '{}'::jsonb end;
          if v_orig.id is not null then
            v_conn := public.c1_active_connection(v_target.org_id, v_target.channel);
            v_status := case when v_target.channel = 'shopify' or v_conn is not null then 'waiting_store' else 'not_needed' end;
            insert into public.dropship_channel_tasks (store_order_id, org_id, channel, action, status, detail, store_connection_id)
            values (v_target.id, v_target.org_id, v_target.channel, 'update_tracking', v_status, v_detail, v_conn)
            on conflict (store_order_id, action) do update
              set org_id = excluded.org_id,
                  channel = excluded.channel,
                  status = excluded.status,
                  detail = excluded.detail,
                  store_connection_id = excluded.store_connection_id,
                  attempts = 0,
                  next_attempt_at = null,
                  last_error = null,
                  done_at = null;
          else
            perform public.ds_order_channel_task(v_target.id, v_target.org_id, v_target.channel, 'send_tracking', v_detail);
          end if;
        end if;
      end if;
    end if;
  end if;
  return new;
end $function$;

revoke all on function public.c1_wh_order_shipped() from public, anon, authenticated;
grant execute on function public.c1_wh_order_shipped() to service_role;
