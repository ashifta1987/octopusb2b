-- Down for 20261101000365_shopify_compliance_redact_match.sql: restores 284's s5_compliance_record exactly (matching
-- orders_to_redact against external_order_id, shop/redact handed to staff when the company has another Shopify store, full
-- payload stored). Rows already redacted by 365 stay redacted; stored payloads stay minimised.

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
        update public.store_orders o set
          buyer_name       = '[redacted]',
          buyer_phone      = null,
          shipping_address = '{}'::jsonb,
          updated_at       = now()
         where o.org_id = v_org
           and o.channel = 'shopify'
           and o.external_order_id = any (v_order_ids)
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
      -- store_orders records the org and the channel, not which Shopify store.
      -- With two Shopify stores on one org we cannot tell their orders apart, so
      -- rather than erase a store that was NOT redacted, hand it to a person.
      select count(*)::int into v_other_shopify from public.store_connections c
       where c.org_id = v_org and c.platform = 'shopify' and c.shop_domain <> v_domain
         and c.status <> 'disconnected';

      if v_other_shopify > 0 then
        v_needs_staff := true;
        v_note := format('This company has %s other connected Shopify store(s); erase this store''s orders by hand so the others are not affected.', v_other_shopify);
      else
        update public.store_orders o set
          buyer_name       = '[redacted]',
          buyer_phone      = null,
          shipping_address = '{}'::jsonb,
          updated_at       = now()
         where o.org_id = v_org
           and o.channel = 'shopify'
           and o.buyer_name <> '[redacted]';
        get diagnostics v_affected = row_count;

        -- the token is void anyway once the app is uninstalled
        delete from public.store_credentials sc
         using public.store_connections c
         where sc.connection_id = c.id
           and c.platform = 'shopify' and c.shop_domain = v_domain;
      end if;
    end if;
  end if;

  insert into public.dropship_compliance_requests
    (event_id, topic, shop_domain, org_id, payload, due_at, completed_at, orders_affected, needs_staff, note)
  values
    (btrim(p_event_id), p_topic, v_domain, v_org, coalesce(p_payload, '{}'::jsonb), v_due,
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
  'Dropship Step 5: records a Shopify compliance webhook and carries out what can be done automatically. customers/redact overwrites buyer_name / buyer_phone / shipping_address on the listed Shopify orders (NOT NULL columns, so overwritten not nulled) and keeps the commercial record. shop/redact does the same for the whole store and drops its credentials, unless the company has another connected Shopify store, in which case it is left for staff. customers/data_request only opens a 30-day obligation. Idempotent on Shopify''s event id. Service role only.';

revoke all on function public.s5_compliance_record(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.s5_compliance_record(text, text, text, jsonb) to service_role;
