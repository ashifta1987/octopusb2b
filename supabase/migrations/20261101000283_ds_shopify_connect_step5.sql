-- ═══════════════════════════════════════════════════════════════════════════════
-- Octopus Dropship · Step 5 — Shopify store connection
--
-- Fills the slot the platform reserved: store_connections' own comment calls itself the
-- "contract for Step 5", c1_connection_upsert refuses Shopify ("connects through its own
-- app"), and c2_connect_start only admits the pasted-key / approval-link platforms. The
-- Shopify app (separate Remix app, Shopify OAuth + token exchange) is the only writer here,
-- and it reaches these through the service role.
--
-- Two functions, one reused:
--   s5_connect_start(shop_domain)   merchant, in the portal: issues the one-time state that
--                                   carries their org through the Shopify install.
--   c2_connect_claim('shopify', s)  REUSED UNCHANGED — already platform-generic.
--   s5_connection_activate(...)     service role, after token exchange: records the store and
--                                   the Shopify-side ids (location + fulfilment service).
--
-- The access token NEVER passes through this migration. It is sealed by the token box
-- (lib/crypto/token-box.ts) into store_credentials by the internal connect endpoint.
-- ═══════════════════════════════════════════════════════════════════════════════

-- ───────────────────────── 1. connect start (merchant) ─────────────────────────
-- Mirrors c2_connect_start's guards, but for a .myshopify.com domain. Shopify's own install
-- screen is the consent step, so nothing here talks to Shopify.
create or replace function public.s5_connect_start(p_shop_domain text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_domain text := lower(btrim(coalesce(p_shop_domain, '')));
  v_plan jsonb;
  v_limit int;
  v_used int;
  v_token text;
begin
  perform ds_feature_guard('stores');
  v_org := ds_org_read();
  if v_org is null then raise exception 'NOT_FOUND: No company found for this account.'; end if;
  perform ds_assert_role(v_org, 'setup');

  -- the shop's permanent .myshopify.com address (not a custom domain): same shape as
  -- store_connections.shop_domain's CHECK, so a row can never fail to insert later
  if v_domain !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then
    raise exception 'INVALID_INPUT: Use your .myshopify.com address, like mystore.myshopify.com. You will find it in Shopify under Settings › Domains.';
  end if;

  if exists (select 1 from public.store_connections c
              where c.platform = 'shopify' and c.shop_domain = v_domain
                and c.status <> 'disconnected' and c.org_id <> v_org) then
    raise exception 'ALREADY_LINKED: This store is already linked to another Octopus account.';
  end if;

  -- plan store limit (DS12), checked before the merchant leaves for Shopify; the activation
  -- trigger checks again, so a merchant who buys a store slot mid-flow is not punished
  if not exists (select 1 from public.store_connections c
                  where c.org_id = v_org and c.platform = 'shopify'
                    and c.shop_domain = v_domain and c.status = 'active') then
    v_plan := ds_plan_state(v_org);
    if coalesce((v_plan ->> 'limits_apply')::boolean, false) then
      v_limit := nullif(v_plan ->> 'stores_limit', '')::int;
      select count(*)::int into v_used from public.store_connections c
       where c.org_id = v_org and c.status = 'active';
      if v_limit is not null and v_used >= v_limit then
        raise exception 'PLAN_LIMIT: Your plan allows % connected store(s). Disconnect a store or change your plan.', v_limit;
      end if;
    end if;
  end if;

  if (select count(*) from public.store_oauth_states s
       where s.org_id = v_org and s.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'RATE_LIMITED: Too many connection attempts. Try again in an hour.';
  end if;

  delete from public.store_oauth_states s where s.expires_at < now() - interval '1 day';

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.store_oauth_states (state_hash, org_id, platform, shop_domain, created_by, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_org, 'shopify', v_domain, auth.uid(),
          now() + interval '30 minutes');

  perform write_audit('store_connection.connect_started', 'organizations', v_org::text,
    jsonb_build_object('org_id', v_org, 'platform', 'shopify', 'shop', v_domain));

  return jsonb_build_object('state', v_token, 'shop_domain', v_domain, 'expires_in_s', 1800);
end $$;

comment on function public.s5_connect_start(text) is
  'Dropship Step 5: issues the one-time state that carries the merchant''s org through the Shopify install. Claimed afterwards by c2_connect_claim(''shopify'', state). Merchant-callable; guards feature flag, role, already-linked, plan store limit and attempt rate.';

-- ───────────────────────── 2. connection activate (service role) ─────────────────────────
-- Called by the internal connect endpoint once token exchange has succeeded. Unlike the
-- generic c1_connection_upsert the row goes straight to 'active': for Shopify the completed
-- token exchange IS the successful connection test.
--
-- Idempotent, and deliberately so. Shopify DELETES the fulfilment service and its location
-- when the app is uninstalled, so a reinstall arrives with brand-new ids — the reinstall must
-- overwrite them, not keep the dead ones.
create or replace function public.s5_connection_activate(
  p_org uuid,
  p_shop_domain text,
  p_shop_name text default null,
  p_currency text default null,
  p_external_store_id text default null,
  p_scopes text[] default null,
  p_location_id text default null,
  p_fulfillment_service_id text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_service boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
  v_domain text := lower(btrim(coalesce(p_shop_domain, '')));
  v_id uuid;
  v_other uuid;
  v_reinstall boolean := false;
begin
  -- the Shopify app holds the service role; a merchant can never write a connection directly
  if not v_service then
    raise exception 'NOT_SUPPORTED: Connect Shopify from the Octopus Dropship app in your Shopify admin.';
  end if;
  if p_org is null or not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'NOT_FOUND: Organisation not found.';
  end if;
  if v_domain !~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' then
    raise exception 'INVALID_INPUT: Not a .myshopify.com address.';
  end if;

  -- re-check at activation: the state was issued up to 30 minutes ago, and another org may
  -- have linked this store in between
  select c.org_id into v_other from public.store_connections c
   where c.platform = 'shopify' and c.shop_domain = v_domain
     and c.status <> 'disconnected' and c.org_id <> p_org
   limit 1;
  if v_other is not null then
    raise exception 'ALREADY_LINKED: This store is already linked to another Octopus account.';
  end if;

  select c.id into v_id from public.store_connections c
   where c.org_id = p_org and c.platform = 'shopify' and c.shop_domain = v_domain
   order by case when c.status <> 'disconnected' then 0 else 1 end, c.created_at desc
   limit 1;

  if v_id is null then
    insert into public.store_connections (
      org_id, platform, shop_domain, store_url, detected_platform, shop_name, shop_currency,
      external_store_id, scopes, octopus_location_id, fulfillment_service_id, status, connected_at)
    values (
      p_org, 'shopify', v_domain, 'https://' || v_domain, 'shopify',
      left(nullif(btrim(coalesce(p_shop_name, '')), ''), 120),
      nullif(upper(btrim(coalesce(p_currency, ''))), '')::char(3),
      nullif(btrim(coalesce(p_external_store_id, '')), ''),
      p_scopes,
      nullif(btrim(coalesce(p_location_id, '')), ''),
      nullif(btrim(coalesce(p_fulfillment_service_id, '')), ''),
      'active', now())
    returning id into v_id;
  else
    select (c.status = 'disconnected') into v_reinstall from public.store_connections c where c.id = v_id;
    update public.store_connections c set
      shop_name              = coalesce(left(nullif(btrim(coalesce(p_shop_name, '')), ''), 120), c.shop_name),
      shop_currency          = coalesce(nullif(upper(btrim(coalesce(p_currency, ''))), '')::char(3), c.shop_currency),
      external_store_id      = coalesce(nullif(btrim(coalesce(p_external_store_id, '')), ''), c.external_store_id),
      scopes                 = coalesce(p_scopes, c.scopes),
      -- overwritten, never coalesced: Shopify destroys these on uninstall
      octopus_location_id    = nullif(btrim(coalesce(p_location_id, '')), ''),
      fulfillment_service_id = nullif(btrim(coalesce(p_fulfillment_service_id, '')), ''),
      status                 = 'active',
      status_reason          = null,
      connected_at           = coalesce(c.connected_at, now()),
      disconnected_at        = null,
      updated_at             = now()
     where c.id = v_id;
  end if;

  perform write_audit(
    case when v_reinstall then 'store_connection.reconnected' else 'store_connection.connected' end,
    'store_connections', v_id::text,
    jsonb_build_object('org_id', p_org, 'platform', 'shopify', 'shop', v_domain,
                       'location_id', nullif(btrim(coalesce(p_location_id, '')), ''),
                       'fulfillment_service_id', nullif(btrim(coalesce(p_fulfillment_service_id, '')), '')));

  return v_id;
end $$;

comment on function public.s5_connection_activate(uuid, text, text, text, text, text[], text, text) is
  'Dropship Step 5: records a connected Shopify store after token exchange (status active — the exchange is the connection test). Service role only. Idempotent: a reinstall OVERWRITES octopus_location_id and fulfillment_service_id, because Shopify deletes the fulfilment service and its location on uninstall. The access token is not handled here; it is sealed into store_credentials.';

-- ───────────────────────── 3. grants ─────────────────────────
do $$
declare f text;
begin
  foreach f in array array['s5_connect_start(text)',
                           's5_connection_activate(uuid, text, text, text, text, text[], text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  -- the merchant starts the connection from the portal; activation stays service-role only
  execute 'grant execute on function public.s5_connect_start(text) to authenticated';
end $$;
