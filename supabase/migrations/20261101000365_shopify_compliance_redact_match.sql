-- 365: Shopify compliance — make customers/redact and shop/redact actually erase Shopify-intake orders, and stop keeping
-- buyer email/phone from compliance payloads. Functions + a one-off data minimisation; no table changes.
--
-- 1. customers/redact matched Shopify's numeric order ids against store_orders.external_order_id. Since 358 that column holds
--    the FulfillmentOrder GID (the Order GID is in external_parent_order_id), so automatic erasure changed 0 rows and the request
--    was still marked complete. Now: match 'gid://shopify/Order/<id>' against external_parent_order_id (plus the plain id for
--    older rows), scoped to the shop's own connections.
-- 2. shop/redact handed everything to staff when the company had another Shopify store, because orders did not record their
--    store. They do now (store_connection_id, 358/359): this store's orders are erased; only legacy rows without a store need a
--    person.
-- 3. dropship_compliance_requests.payload keeps identifiers only (shop, customer id, order ids, data request id). Existing rows
--    are minimised the same way below.
-- Rollback: down/20261101000365_shopify_compliance_redact_match.down.sql (restores 284's function).

create or replace function public.s5_compliance_record(
  p_topic text,
  p_shop_domain text,
  p_event_id text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_domain text := lower(btrim(coalesce(p_shop_domain, '')));
  v_org uuid;
  v_id uuid;
  v_affected integer := 0;
  v_needs_staff boolean := false;
  v_note text;
  v_due timestamptz;
  v_other_shopify integer := 0;
  v_order_ids text[];
  v_order_gids text[];
  v_conns uuid[];
  v_payload jsonb;
  v_unscoped integer := 0;
begin
  if not v_service then
    raise exception 'NOT_SUPPORTED: Compliance requests arrive from the Shopify app.';
  end if;
  if p_topic not in ('customers/data_request', 'customers/redact', 'shop/redact') then
    raise exception 'INVALID_INPUT: Unknown compliance topic.';
  end if;
  if v_domain !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then
    raise exception 'INVALID_INPUT: Not a .myshopify.com address.';
  end if;
  if coalesce(btrim(p_event_id), '') = '' then
    raise exception 'INVALID_INPUT: Missing event id.';
  end if;

  -- 365: keep identifiers only. Shopify's compliance payloads carry the buyer's email and phone; Octopus never requests the
  -- email and needs neither to act on these requests.
  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'shop_id', p_payload -> 'shop_id',
    'shop_domain', p_payload -> 'shop_domain',
    'customer', case when p_payload -> 'customer' ? 'id' then jsonb_build_object('id', p_payload -> 'customer' -> 'id') end,
    'orders_to_redact', p_payload -> 'orders_to_redact',
    'orders_requested', p_payload -> 'orders_requested',
    'data_request', case when p_payload -> 'data_request' ? 'id' then jsonb_build_object('id', p_payload -> 'data_request' -> 'id') end));

  -- Shopify retries for up to 48 hours; the same delivery must not erase twice
  -- or open a second obligation
  select id into v_id from public.dropship_compliance_requests where event_id = btrim(p_event_id);
  if v_id is not null then
    return jsonb_build_object('recorded', false, 'already', true, 'id', v_id);
  end if;

  -- any row for this shop, disconnected included: shop/redact arrives 48 hours
  -- AFTER the uninstall, by which time the connection is already disconnected
  select c.org_id into v_org from public.store_connections c
   where c.platform = 'shopify' and c.shop_domain = v_domain
   order by c.connected_at desc nulls last, c.created_at desc
   limit 1;
  select array_agg(c.id) into v_conns from public.store_connections c
   where c.platform = 'shopify' and c.shop_domain = v_domain and c.org_id = v_org;

  if p_topic = 'customers/data_request' then
    -- nothing to erase: the merchant must be given what we hold, by a person
    v_due := now() + interval '30 days';
    v_needs_staff := true;
    v_note := 'Supply the buyer shipping data held for the listed orders to the merchant.';

  elsif p_topic = 'customers/redact' then
    if v_org is null then
      v_needs_staff := true;
      v_note := 'No store connection found for this shop; nothing could be matched automatically.';
    else
      select array_agg(value::text) into v_order_ids
        from jsonb_array_elements_text(coalesce(p_payload -> 'orders_to_redact', '[]'::jsonb)) as value;

      if v_order_ids is null or array_length(v_order_ids, 1) is null then
        v_note := 'Shopify listed no orders to redact.';
      else
        -- 365: Shopify sends numeric order ids. Shopify intake (358) stores the FulfillmentOrder GID in external_order_id and
        -- the Order GID in external_parent_order_id, so match the Order GID; keep the plain-id match for older rows.
        -- Scoped to this shop's connections; rows without a connection (pre-359) only when the company has no other store.
        select array_agg('gid://shopify/Order/' || x) into v_order_gids from unnest(v_order_ids) x;
        select count(*)::int into v_other_shopify from public.store_connections c
         where c.org_id = v_org and c.platform = 'shopify' and c.shop_domain <> v_domain and c.status <> 'disconnected';
        update public.store_orders o set
          buyer_name       = '[redacted]',
          buyer_phone      = null,
          shipping_address = '{}'::jsonb,
          updated_at       = now()
         where o.org_id = v_org
           and o.channel = 'shopify'
           and (o.store_connection_id = any (coalesce(v_conns, '{}'::uuid[]))
                or (o.store_connection_id is null and v_other_shopify = 0))
           and (o.external_parent_order_id = any (v_order_gids) or o.external_order_id = any (v_order_ids))
           and o.buyer_name <> '[redacted]';
        -- rows this call actually changed; a count of '[redacted]' rows would
        -- also sweep up orders redacted by an earlier request
        get diagnostics v_affected = row_count;
      end if;
    end if;

  else -- shop/redact
    if v_org is null then
      v_note := 'No store connection found for this shop; nothing to erase.';
    else
      -- 365: store_orders.store_connection_id (358/359) says which store an order came from, so this store's orders are
      -- erased even when the company has other Shopify stores. Only legacy rows without a connection need a person then.
      select count(*)::int into v_other_shopify from public.store_connections c
       where c.org_id = v_org and c.platform = 'shopify' and c.shop_domain <> v_domain
         and c.status <> 'disconnected';

      update public.store_orders o set
        buyer_name       = '[redacted]',
        buyer_phone      = null,
        shipping_address = '{}'::jsonb,
        updated_at       = now()
       where o.org_id = v_org
         and o.channel = 'shopify'
         and (o.store_connection_id = any (coalesce(v_conns, '{}'::uuid[]))
              or (o.store_connection_id is null and v_other_shopify = 0))
         and o.buyer_name <> '[redacted]';
      get diagnostics v_affected = row_count;

      if v_other_shopify > 0 then
        select count(*)::int into v_unscoped from public.store_orders o
         where o.org_id = v_org and o.channel = 'shopify' and o.store_connection_id is null and o.buyer_name <> '[redacted]';
        if v_unscoped > 0 then
          v_needs_staff := true;
          v_note := format('%s older Shopify order(s) of this company have no store recorded; erase this store''s ones by hand.', v_unscoped);
        end if;
      end if;

      begin
        -- the token is void anyway once the app is uninstalled
        delete from public.store_credentials sc
         using public.store_connections c
         where sc.connection_id = c.id
           and c.platform = 'shopify' and c.shop_domain = v_domain;
      end;
    end if;
  end if;

  insert into public.dropship_compliance_requests
    (event_id, topic, shop_domain, org_id, payload, due_at, completed_at, orders_affected, needs_staff, note)
  values
    (btrim(p_event_id), p_topic, v_domain, v_org, coalesce(v_payload, '{}'::jsonb), v_due,
     case when v_needs_staff then null else now() end, v_affected, v_needs_staff, v_note)
  returning id into v_id;

  perform write_audit('dropship.compliance_received', 'dropship_compliance_requests', v_id::text,
    jsonb_build_object('topic', p_topic, 'shop', v_domain, 'org_id', v_org,
                       'orders_affected', v_affected, 'needs_staff', v_needs_staff));

  return jsonb_build_object(
    'recorded', true, 'already', false, 'id', v_id,
    'orders_affected', v_affected, 'needs_staff', v_needs_staff, 'due_at', v_due);
end $$;

comment on function public.s5_compliance_record(text, text, text, jsonb) is
  'Dropship Step 5 (365): records a Shopify compliance webhook and carries out what can be done automatically. customers/redact overwrites buyer_name / buyer_phone / shipping_address on the listed Shopify orders, matched by Order GID (external_parent_order_id) or the plain id for older rows, scoped to the shop''s own connections. shop/redact does the same for every order of that store (store_connection_id) and drops its credentials; only legacy orders without a store go to staff. customers/data_request opens a 30-day obligation. Stored payload is identifiers only (no email/phone). Idempotent on Shopify''s event id. Service role only.';

revoke all on function public.s5_compliance_record(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.s5_compliance_record(text, text, text, jsonb) to service_role;

-- existing compliance rows: drop everything but identifiers
update public.dropship_compliance_requests r set payload = jsonb_strip_nulls(jsonb_build_object(
    'shop_id', r.payload -> 'shop_id',
    'shop_domain', r.payload -> 'shop_domain',
    'customer', case when r.payload -> 'customer' ? 'id' then jsonb_build_object('id', r.payload -> 'customer' -> 'id') end,
    'orders_to_redact', r.payload -> 'orders_to_redact',
    'orders_requested', r.payload -> 'orders_requested',
    'data_request', case when r.payload -> 'data_request' ? 'id' then jsonb_build_object('id', r.payload -> 'data_request' -> 'id') end))
 where r.payload ?| array['customer', 'shop_id', 'shop_domain', 'orders_to_redact', 'orders_requested', 'data_request']
    or r.payload <> '{}'::jsonb;
